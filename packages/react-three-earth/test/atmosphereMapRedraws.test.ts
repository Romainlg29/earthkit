import { PerspectiveCamera, Vector3, type Color } from 'three'
import { float, vec3, vec4 } from 'three/tsl'
import { MeshStandardNodeMaterial, type Node, type NodeFrame, type Renderer } from 'three/webgpu'
import { describe, expect, it, vi } from 'vitest'

import { mayReflectSky } from '../src/atmosphere/AtmosphereLight.js'
import { AtmosphereContext, AtmosphereParameters } from '../src/atmosphere/index.js'
import { DrawnValues } from '../src/atmosphere/DrawnValues.js'
import { SkyLayerMap } from '../src/atmosphere/SkyLayerMap.js'
import { SunShadowMap, type AtmosphereMapView } from '../src/atmosphere/SunShadowMap.js'
import { SkyLayerRegistry } from '../src/plugins/skyLayers.js'
import { SunShadowRegistry } from '../src/plugins/sunShadows.js'

const RADII_METERS = new Vector3(6_378_137, 6_378_137, 6_356_752.314245)

/** A renderer that counts its draws. */
const countingRenderer = () => {
  const render = vi.fn()
  const renderer = {
    autoClear: true,
    getRenderTarget: () => null,
    getActiveCubeFace: () => 0,
    getActiveMipmapLevel: () => 0,
    setRenderTarget: () => {},
    render,
    // What `RendererUtils.resetRendererState` saves and puts back around the sky layer map's draw from within a render.
    getRenderObjectFunction: () => null,
    setRenderObjectFunction: () => {},
    getPixelRatio: () => 1,
    setPixelRatio: () => {},
    getMRT: () => null,
    setMRT: () => {},
    getClearColor: (target: Color) => target.set(0),
    getClearAlpha: () => 1,
    setClearColor: () => {},
    getScissorTest: () => false,
    setScissorTest: () => {},
  }

  return { renderer: renderer as unknown as Renderer, render }
}

const viewAt = (altitudeKilometers: number): AtmosphereMapView => ({
  cameraPositionMeters: new Vector3(RADII_METERS.x + altitudeKilometers * 1000, 0, 0),
  sunDirection: new Vector3(1, 1, 0.3).normalize(),
  altitudeKilometers,
  lightRevision: 0,
})

/** Marks a map's pass compiled, as the renderer's background compilation would. */
const compiled = (map: SunShadowMap | SkyLayerMap): void => {
  ;(map as unknown as { built: boolean }).built = true
}

const camera = new PerspectiveCamera()

/** Updates a map for a frame and gives how many times it drew. */
const drawCounter = <Registry>(
  map: {
    update(renderer: Renderer, camera: PerspectiveCamera, registry: Registry, view: AtmosphereMapView): void
    drawForReader?(renderer: Renderer): boolean
  },
  registry: Registry,
  view: AtmosphereMapView,
) => {
  const { renderer, render } = countingRenderer()

  return (): number => {
    render.mockClear()
    map.update(renderer, camera, registry, view)
    // The sky layer map draws for the first object read with it in the frame.
    map.drawForReader?.(renderer)

    return render.mock.calls.length
  }
}

describe('DrawnValues', () => {
  it('goes stale past a tolerance from what was drawn, not from the last frame, and rests a limited time', () => {
    const values = new DrawnValues()
    const follow = (value: number): boolean => {
      values.begin()
      values.follow(value, 1)

      return values.stale
    }

    expect(follow(0)).toBe(true)
    values.drawn()
    // A slow drift adds up.
    expect(follow(0.6)).toBe(false)
    expect(follow(1.2)).toBe(true)
    values.drawn()
    let rests = 0

    while (!follow(1.2)) rests++

    expect(rests).toBe(29)
    values.drawn()
    expect(follow(Number.NaN)).toBe(true)
    values.drawn()
    expect(follow(Number.NaN)).toBe(true)
  })
})

describe('SunShadowMap', () => {
  const setup = (revision?: () => number) => {
    const registry = new SunShadowRegistry()
    const map = new SunShadowMap(RADII_METERS)
    const view = viewAt(0.1)

    registry.register({ name: 'shade', transmittance: () => float(0.5), ...(revision === undefined ? {} : { revision }) })
    const draws = drawCounter(map, registry, view)

    // While the pass compiles, each frame asks for it.
    expect(draws() + draws()).toBe(2)
    compiled(map)
    expect(draws()).toBe(1)

    return { map, registry, view, draws }
  }

  it('is drawn again only when its shadows, the sun or the camera ground moved', () => {
    let revision = 1
    const { map, registry, view, draws } = setup(() => revision)

    expect(draws()).toBe(0)
    expect(map.active.value).toBe(1)
    revision++
    expect(draws()).toBe(1)
    expect(draws()).toBe(0)
    // The sun by less than shows, then on past it.
    view.sunDirection.applyAxisAngle(new Vector3(0, 0, 1), 6e-5)
    expect(draws()).toBe(0)
    view.sunDirection.applyAxisAngle(new Vector3(0, 0, 1), 6e-5)
    expect(draws()).toBe(1)
    // Within a sixteenth of the near cascade (8 km either way: 500 m), though past its texels (31 m), then past it.
    view.cameraPositionMeters.z += 0.5
    draws()
    view.cameraPositionMeters.z += 40
    expect(draws()).toBe(0)
    view.cameraPositionMeters.z += 300
    expect(draws()).toBe(0)
    view.cameraPositionMeters.z += 400
    expect(draws()).toBe(1)
    // A wider cascade.
    view.altitudeKilometers = 10
    expect(draws()).toBe(1)
    // Off the globe and back: the readers were told there is no shadow.
    map.update(countingRenderer().renderer, camera, null, view)
    expect(map.active.value).toBe(0)
    expect(draws()).toBe(1)
    expect(map.active.value).toBe(1)
    // Another shadow without a revision: every frame.
    registry.register({ name: 'smoke', transmittance: () => float(0.9) })
    draws()
    compiled(map)
    expect(draws() + draws() + draws()).toBe(3)
  })

  it('is drawn every frame for a shadow without a revision', () => {
    const { draws } = setup()

    expect(draws() + draws()).toBe(2)
  })
})

describe('SkyLayerMap', () => {
  it('is drawn again only when its layers, their light or the ground point moved', () => {
    let revision = 1
    const registry = new SkyLayerRegistry()
    const map = new SkyLayerMap(RADII_METERS)
    const view = viewAt(0.1)
    const draws = drawCounter(map, registry, view)

    registry.register({ name: 'veil', radiance: () => vec4(0, 0, 0, 1), altitudeMeters: 2000, revision: () => revision })
    draws()
    compiled(map)
    expect(draws()).toBe(1)
    expect(draws()).toBe(0)
    revision++
    expect(draws()).toBe(1)
    view.lightRevision = 1
    expect(draws()).toBe(1)
    // 10 m, 0.5 % of the layer's height.
    view.cameraPositionMeters.y += 6
    expect(draws()).toBe(0)
    view.cameraPositionMeters.y += 6
    expect(draws()).toBe(1)
    view.sunDirection.applyAxisAngle(new Vector3(0, 0, 1), 2e-4)
    expect(draws()).toBe(1)
    expect(draws()).toBe(0)
  })
})

describe('SkyLayerMap, drawn for its readers', () => {
  const layers = () => {
    const registry = new SkyLayerRegistry()

    registry.register({ name: 'veil', radiance: () => vec4(0.1, 0.1, 0.1, 0.5) })

    return registry
  }

  it('draws only when a reader asks, once a frame, and only with the renderer `update` was given', () => {
    const map = new SkyLayerMap(RADII_METERS)
    const { renderer, render } = countingRenderer()
    const other = countingRenderer()

    map.update(renderer, camera, layers(), viewAt(0.1))
    expect(render).not.toHaveBeenCalled()
    expect(map.drawForReader(other.renderer)).toBe(false)
    expect(other.render).not.toHaveBeenCalled()
    expect(map.drawForReader(renderer)).toBe(true)
    expect(map.drawForReader(renderer)).toBe(true)
    expect(render).toHaveBeenCalledTimes(1)
    map.dispose()
  })

  it('draws for a reader whose material reflects the sky, not for a matte one', () => {
    const map = new SkyLayerMap(RADII_METERS)
    const { renderer, render } = countingRenderer()
    const read = map.radiance(vec3(6380, 0, 0) as unknown as Node<'vec3'>, vec3(1, 0, 0) as unknown as Node<'vec3'>, mayReflectSky) as unknown as {
      updateBefore(frame: NodeFrame): boolean
    }

    map.update(renderer, camera, layers(), viewAt(0.1))
    expect(read.updateBefore({ renderer, material: new MeshStandardNodeMaterial({ roughness: 1 }) } as unknown as NodeFrame)).toBe(false)
    expect(render).not.toHaveBeenCalled()
    expect(read.updateBefore({ renderer, material: new MeshStandardNodeMaterial({ roughness: 0.1 }) } as unknown as NodeFrame)).toBe(true)
    expect(render).toHaveBeenCalledTimes(1)
    map.dispose()
  })
})

describe('mayReflectSky', () => {
  it('counts a material that may be glossy when drawn: a roughness node, a map, or a number below the range', () => {
    const withNode = new MeshStandardNodeMaterial({ roughness: 1 })

    withNode.roughnessNode = float(1) as never
    expect(mayReflectSky(new MeshStandardNodeMaterial({ roughness: 1 }))).toBe(false)
    expect(mayReflectSky(new MeshStandardNodeMaterial({ roughness: 0.3 }))).toBe(true)
    expect(mayReflectSky(withNode)).toBe(true)
    expect(mayReflectSky(null)).toBe(true)
  })
})

describe('AtmosphereContext.followLight', () => {
  it('goes up with any haze parameter and with the moonlight as it will be drawn, and holds while nothing changes', () => {
    const context = new AtmosphereContext(AtmosphereParameters.create())
    const first = context.followLight()

    expect(context.followLight()).toBe(first)
    context.model.updateHaze()
    const hazed = context.followLight()

    expect(hazed).toBeGreaterThan(first)
    const share = vi.spyOn(context.nightSky, 'drawnMoonlightShare', 'get').mockReturnValue(0.5)

    expect(context.followLight()).toBeGreaterThan(hazed)
    share.mockRestore()
  })
})
