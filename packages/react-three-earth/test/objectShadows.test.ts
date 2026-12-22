import {
  Box3,
  BoxGeometry,
  Float32BufferAttribute,
  Group,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  type OrthographicCamera,
  PerspectiveCamera,
  Scene,
  Texture,
  Vector3,
  WebGPUCoordinateSystem,
} from 'three'
import type { NodeFrame, Renderer } from 'three/webgpu'
import { describe, expect, it, vi } from 'vitest'

import { ObjectShadowMap } from '../src/atmosphere/ObjectShadowMap.js'
import { setShadowCasterBounds } from '../src/atmosphere/shadowCasters.js'
import { CascadePlacement, cascadeRange, cascadeSlice } from '../src/atmosphere/shadowCascades.js'

const EARTH_RADIUS_METERS = 6_371_000
const SUN = new Vector3(1, 0.5, 0.2).normalize()

/** A renderer that notes what each draw was given. */
const recordingRenderer = () => {
  const drawn: string[][] = []
  const render = vi.fn((scene: Scene) => {
    const names: string[] = []

    for (const child of scene.children) child.traverse(object => void names.push(object.name))

    drawn.push(names)
  })
  const nothing = (): void => {}
  const renderer = {
    coordinateSystem: WebGPUCoordinateSystem,
    reversedDepthBuffer: false,
    getRenderTarget: () => null,
    getActiveCubeFace: () => 0,
    getActiveMipmapLevel: () => 0,
    getRenderObjectFunction: () => null,
    getPixelRatio: () => 1,
    getMRT: () => null,
    getClearColor: (target: unknown) => target,
    getClearAlpha: () => 1,
    getScissorTest: () => false,
    setMRT: nothing,
    setRenderObjectFunction: nothing,
    setClearColor: nothing,
    setRenderTarget: nothing,
    setPixelRatio: nothing,
    setScissorTest: nothing,
    render,
  }

  return { renderer: renderer as unknown as Renderer, drawn }
}

/** A box of 20 m, 100 m in front of a camera that stands on the Earth's surface and looks north. */
const createScene = () => {
  const camera = new PerspectiveCamera(60, 4 / 3, 1, 1e8)

  camera.up.set(1, 0, 0)
  camera.position.set(EARTH_RADIUS_METERS, 0, 0)
  camera.lookAt(EARTH_RADIUS_METERS, 0, 1000)
  camera.updateMatrixWorld()
  const scene = new Scene()
  const box = new Mesh(new BoxGeometry(20, 20, 20), new MeshBasicMaterial())

  box.name = 'box'
  box.castShadow = true
  box.position.set(EARTH_RADIUS_METERS, 0, 100)
  scene.add(box)
  scene.updateMatrixWorld()

  return { camera, scene, box }
}

/** Runs frames of a scene through a shadow map; each call gives the draws of one frame. */
const createFrames = (shadows: ObjectShadowMap, { camera, scene }: { camera: PerspectiveCamera; scene: Scene }) => {
  const { renderer, drawn } = recordingRenderer()
  let frameId = 0

  return (sun = SUN, opacity = 1): string[][] => {
    drawn.length = 0
    scene.updateMatrixWorld()
    camera.updateMatrixWorld()
    shadows.update({ renderer, scene, camera, frameId: frameId++ } as unknown as NodeFrame, sun, opacity)

    return [...drawn]
  }
}

describe('ObjectShadowMap', () => {
  it('draws nothing while off', () => {
    const shadows = new ObjectShadowMap()

    expect(createFrames(shadows, createScene())()).toEqual([])
    expect(shadows.strength.value).toBe(0)
  })

  it('draws every cascade once, then rests while nothing moves', () => {
    const shadows = new ObjectShadowMap()
    const frame = createFrames(shadows, createScene())

    shadows.set()
    expect(frame()).toEqual([['box'], ['box'], ['box']])
    expect(shadows.strength.value).toBe(1)
    expect(frame()).toEqual([])
    expect(shadows.needsFrame).toBe(false)
  })

  it('draws a moving caster in the nearest cascade at once and in one other a frame, until all show it', () => {
    const shadows = new ObjectShadowMap()
    const view = createScene()
    const frame = createFrames(shadows, view)

    shadows.set()
    frame()
    view.box.position.y += 5
    expect(frame()).toHaveLength(2)
    expect(shadows.needsFrame).toBe(true)
    expect(frame()).toHaveLength(1)
    expect(shadows.needsFrame).toBe(false)
    expect(frame()).toEqual([])
  })

  it('draws again when a caster goes, or the sun turns', () => {
    const shadows = new ObjectShadowMap()
    const view = createScene()
    const other = view.box.clone()

    other.position.y += 30
    view.scene.add(other)
    const frame = createFrames(shadows, view)

    shadows.set({ cascades: 1 })
    expect(frame()).toEqual([['box', 'box']])
    other.visible = false
    expect(frame()).toEqual([['box']])
    expect(
      frame(
        SUN.clone()
          .add(new Vector3(0, 0.01, 0))
          .normalize(),
      ),
    ).toHaveLength(1)
  })
})

/** Renders as an app on demand does: a frame now, then one for each time the shadows ask. Gives the draws of each. */
const renderOnDemand = (shadows: ObjectShadowMap, frame: () => string[][]): number[] => {
  const draws: number[] = []
  let asked = true

  shadows.requestFrame = () => {
    asked = true
  }
  while (asked && draws.length < 20) {
    asked = false
    draws.push(frame().length)
  }

  return draws
}

describe('ObjectShadowMap with a caster that hardly moves', () => {
  it('draws a wide cascade again only once a caster has moved enough to show in it', () => {
    const shadows = new ObjectShadowMap()
    const view = createScene()
    const frame = createFrames(shadows, view)
    const turned: number[] = []

    shadows.set()
    frame()
    // A tenth of a millimetre at the box's corners.
    view.box.rotation.z += 1e-5
    expect(frame()).toEqual([])
    for (let count = 1; count <= 200; count++) {
      view.box.rotation.z += 1e-3
      turned.push(frame().length)
    }

    // The nearest follows the turn; none is left behind for good, however slow it is.
    expect(turned.filter(draws => draws > 0).length).toBeGreaterThan(10)
    expect(turned.filter(draws => draws > 1).length).toBeGreaterThan(0)
    expect(turned.filter(draws => draws > 1).length).toBeLessThan(turned.filter(draws => draws > 0).length)
  })

  it('draws the nearest cascade again within a texel of a slow drift, and for a growing or broken caster', () => {
    const shadows = new ObjectShadowMap()
    const view = createScene()
    const frame = createFrames(shadows, view)

    shadows.set()
    frame()
    let meters = 0

    while (frame().length === 0 && meters < 10) {
      view.box.position.y += 0.01
      meters += 0.01
    }

    expect(meters).toBeGreaterThan(0.01)
    expect(meters).toBeLessThan(1)
    while (shadows.needsFrame) frame()

    view.box.scale.setScalar(1.5)
    expect(frame().length).toBeGreaterThan(0)
    while (shadows.needsFrame) frame()

    view.box.scale.setScalar(Number.NaN)
    expect(frame().length).toBeGreaterThan(0)
  })
})

describe('ObjectShadowMap on demand', () => {
  it('asks for the frames that bring every cascade up to date, then rests for good', () => {
    const shadows = new ObjectShadowMap()
    const view = createScene()
    const frame = createFrames(shadows, view)

    shadows.set()
    renderOnDemand(shadows, frame)
    view.box.position.y += 5
    expect(renderOnDemand(shadows, frame)).toEqual([2, 1])
    for (let count = 0; count < 100; count++) expect(frame()).toEqual([])
  })

  it('draws a mesh that may be animated in every frame there is, without asking for more', () => {
    const shadows = new ObjectShadowMap()
    const view = createScene()

    view.box.geometry.morphAttributes.position = [new Float32BufferAttribute(new Float32Array(72), 3)]
    view.box.updateMorphTargets()
    const frame = createFrames(shadows, view)

    shadows.set()
    frame()
    expect(renderOnDemand(shadows, frame)).toEqual([2])
    expect(renderOnDemand(shadows, frame)).toEqual([2])
  })

  it('draws again after `invalidate`, and after `dispose` with the settings kept', () => {
    const shadows = new ObjectShadowMap()
    const frame = createFrames(shadows, createScene())

    shadows.set({ cascades: 2 })
    frame()
    shadows.invalidate()
    expect(frame()).toHaveLength(2)
    shadows.dispose()
    expect(shadows.enabled).toBe(true)
    expect(frame()).toHaveLength(2)
  })
})

describe('ObjectShadowMap casters', () => {
  it('sees a new material, a part of the geometry and moved bounds', () => {
    const shadows = new ObjectShadowMap()
    const view = createScene()
    const frame = createFrames(shadows, view)
    const bounds = { box: new Box3().setFromObject(new Mesh(new BoxGeometry(20, 20, 20))), revision: 0 }

    shadows.set({ cascades: 1 })
    frame()
    view.box.material = new MeshBasicMaterial({ alphaTest: 0.5 })
    expect(frame()).toHaveLength(1)
    view.box.material.map = new Texture()
    expect(frame()).toHaveLength(1)
    // Its image has loaded.
    view.box.material.map.needsUpdate = true
    expect(frame()).toHaveLength(1)
    // Opaque, its pictures (a video's) change no shadow.
    view.box.material.alphaTest = 0
    expect(frame()).toHaveLength(1)
    view.box.material.map.needsUpdate = true
    expect(frame()).toEqual([])
    view.box.geometry.setDrawRange(0, 6)
    expect(frame()).toHaveLength(1)
    // Bounds alone make it cast.
    view.box.castShadow = false
    setShadowCasterBounds(view.box, bounds)
    expect(frame()).toEqual([])
    bounds.revision++
    expect(frame()).toHaveLength(1)
  })

  it('keeps its reach over a city with a mesh elsewhere that is never culled', () => {
    const shadows = new ObjectShadowMap()
    const view = createScene()
    const elsewhere = view.box.clone()

    elsewhere.name = 'elsewhere'
    elsewhere.frustumCulled = false
    elsewhere.position.set(-EARTH_RADIUS_METERS, 0, 0)
    view.scene.add(elsewhere)
    // 5 km from the box: past the 1500 m that the shadows reach from the camera on.
    view.box.position.z = 5000
    shadows.set({ cascades: 1 })
    expect(createFrames(shadows, view)()[0]).toContain('box')
  })
})

describe('ObjectShadowMap depth and transitions', () => {
  it('keeps its depth fine with a mesh never culled far towards the sun', () => {
    const farthest = (elsewhere: boolean): number => {
      const shadows = new ObjectShadowMap()
      const view = createScene()
      const { renderer } = recordingRenderer()
      let far = 0

      renderer.render = ((_scene: Scene, camera: OrthographicCamera) => {
        far = camera.far
      }) as unknown as Renderer['render']
      if (elsewhere) {
        const mesh = view.box.clone()

        mesh.frustumCulled = false
        mesh.position.addScaledVector(SUN, 3e6).add(new Vector3(0, 0, 1e6))
        view.scene.add(mesh)
        view.scene.updateMatrixWorld()
      }

      shadows.set({ cascades: 1 })
      shadows.update({ renderer, scene: view.scene, camera: view.camera, frameId: 0 } as unknown as NodeFrame, SUN, 1)

      return far
    }

    expect(farthest(true)).toBeCloseTo(farthest(false), 0)
  })

  it('draws every cascade again once the globe is whole, and holds no mesh on the flat map', () => {
    const shadows = new ObjectShadowMap()
    const frame = createFrames(shadows, createScene())

    shadows.set()
    frame(SUN, 0.5)
    frame(SUN, 0.5)
    expect(frame(SUN, 1)).toHaveLength(3)
    expect(frame(SUN, 0)).toEqual([])
    expect(shadows.inspect().casters).toBe(0)
  })
})

describe('ObjectShadowMap settings', () => {
  it('leaves out casters whose shadow falls outside, and draws a model with its parts once', () => {
    const shadows = new ObjectShadowMap()
    const view = createScene()
    const model = new Group()
    const body = view.box.clone()
    const wing = view.box.clone()
    const distant = view.box.clone()

    body.name = 'body'
    wing.name = 'wing'
    distant.name = 'distant'
    wing.position.set(0, 10, 0)
    body.add(wing)
    model.add(body)
    distant.position.y += 50_000
    view.scene.add(model, distant)
    shadows.set({ cascades: 1 })
    expect(createFrames(shadows, view)()).toEqual([['box', 'body', 'wing']])
    expect(shadows.inspect().casters).toBe(4)
  })

  it('has no shadows at night, on the flat map or without a caster', () => {
    const shadows = new ObjectShadowMap()
    const view = createScene()
    const frame = createFrames(shadows, view)

    shadows.set()
    expect(frame(new Vector3(-1, 0, 0))).toEqual([])
    expect(frame(SUN, 0)).toEqual([])
    view.box.castShadow = false
    expect(frame()).toEqual([])
    expect(shadows.strength.value).toBe(0)
  })

  it('refuses settings it cannot draw, stating the range', () => {
    const shadows = new ObjectShadowMap()

    expect(() => shadows.set({ cascades: 4 })).toThrow('cascades must be 1, 2 or 3')
    expect(() => shadows.set({ mapSize: 0.5 })).toThrow('mapSize must be a whole number of texels')
    expect(() => shadows.set({ distanceMeters: -1 })).toThrow('distanceMeters must be a positive number')
    expect(shadows.enabled).toBe(false)
  })
})

describe('shadow cascades', () => {
  const projection = new PerspectiveCamera(60, 16 / 9, 1, 1e8).projectionMatrix
  const range = (index: number, startMeters = 0) => cascadeRange(index, { count: 3, startMeters, distanceMeters: 1500 }, { nearMeters: 0, farMeters: 0 })

  it('covers the view from the nearest caster to the reach without a gap', () => {
    for (const start of [0, 2000]) {
      expect(range(0, start).nearMeters).toBe(start)
      expect(range(1, start).nearMeters).toBeLessThan(range(0, start).farMeters)
      expect(range(2, start).nearMeters).toBeLessThan(range(1, start).farMeters)
    }

    expect(range(2).farMeters).toBeCloseTo(1500)
  })

  it('holds every corner of its part of the view', () => {
    const inverse = new Matrix4().copy(projection).invert()

    for (const index of [0, 1, 2]) {
      const { nearMeters, farMeters } = range(index, 50)
      const { centerDepthMeters, radiusMeters } = cascadeSlice(projection, { nearMeters, farMeters }, { centerDepthMeters: 0, radiusMeters: 0 })
      const center = new Vector3(0, 0, -centerDepthMeters)

      for (const depth of [nearMeters, farMeters]) {
        const corner = new Vector3(1, 1, 0.5).applyMatrix4(inverse)

        corner.multiplyScalar(-depth / corner.z)
        expect(corner.distanceTo(center)).toBeLessThanOrEqual(radiusMeters * (1 + 1e-9))
      }
    }
  })

  it('keeps its texels in place as it follows the view, and its size while that fits', () => {
    const placement = new CascadePlacement()
    const center = new Vector3(EARTH_RADIUS_METERS, 0, 0)

    placement.place(center, 100, SUN, 1024)
    const { extent, centerU } = placement
    const texel = (2 * extent) / 1024

    expect(placement.covers(center, 100)).toBe(true)
    center.addScaledVector(placement.axisU, 50.3)
    expect(placement.covers(center, 100)).toBe(false)
    placement.place(center, 104, SUN, 1024)
    expect(placement.extent).toBe(extent)
    expect(Math.abs((placement.centerU - centerU) / texel - Math.round((placement.centerU - centerU) / texel))).toBeLessThan(1e-3)
  })
})
