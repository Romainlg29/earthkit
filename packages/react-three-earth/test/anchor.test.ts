import { PerspectiveCamera, Vector3 } from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Anchor } from '../src/core/Anchor.js'
import { setCameraView, toCartesian } from '../src/core/camera.js'
import { Earth } from '../src/core/Earth.js'
import { getLocalCameraPosition } from '../src/core/sceneNodes.js'
import { PLUGIN_API_VERSION, type EarthPlugin, type PluginContext } from '../src/plugins/plugin.js'
import { mercatorScaleFactor } from '../src/view/webMercator.js'

const renderer = { getSize: (target: { set(x: number, y: number): void }) => target.set(800, 600) } as unknown as WebGPURenderer
const createCamera = (): PerspectiveCamera => {
  const camera = new PerspectiveCamera(60, 800 / 600, 1, 1e8)

  camera.position.set(0, 0, 2e7)
  camera.lookAt(0, 0, 0)
  camera.updateMatrixWorld()

  return camera
}
const plugin = (name: string, install: (context: PluginContext) => void | Promise<void>, extra: Partial<EarthPlugin> = {}): EarthPlugin => {
  return { name, apiVersion: PLUGIN_API_VERSION, install, ...extra }
}

afterEach(() => vi.restoreAllMocks())
const position: [number, number, number] = [10, 45, 1000]
const place: [number, number, number] = [10, 45, 1000]

describe('Anchor, placement and the flat map', () => {
  it('sits at the position, east-north-up, on the globe', () => {
    const anchor = new Anchor(position)

    anchor.update(null)
    expect(anchor.position.distanceTo(toCartesian(place))).toBeLessThan(1e-6)
    const up = new Vector3(0, 0, 1).applyQuaternion(anchor.quaternion)

    expect(up.dot(toCartesian(place).normalize())).toBeGreaterThan(0.99)
    const north = new Vector3(0, 1, 0).applyQuaternion(anchor.quaternion)

    expect(north.z).toBeGreaterThan(0) // north points towards the North Pole
  })

  it('turns clockwise with the heading', () => {
    const plain = new Anchor(position)
    const turned = new Anchor(position, { headingDegrees: 90 })

    plain.update(null)
    turned.update(null)
    // Heading 90°: the anchor's y axis points east.
    const east = new Vector3(1, 0, 0).applyQuaternion(plain.quaternion)
    const turnedY = new Vector3(0, 1, 0).applyQuaternion(turned.quaternion)

    expect(turnedY.dot(east)).toBeCloseTo(1, 6)
  })

  it('follows the flat map: same place as camera.toScenePosition, flat-frame axes, map scale', () => {
    const earth = new Earth({ view: '2d' })
    const camera = new PerspectiveCamera(60, 800 / 600, 1, 1e8)

    setCameraView(camera, { center: [10, 45], distanceMeters: 100_000, headingDegrees: 0, pitchDegrees: -90 })
    earth.update(camera, renderer, 0.016)
    const anchor = earth.createAnchor(position)

    earth.update(camera, renderer, 0.016)
    expect(earth.view.morph).toBe(1)
    expect(anchor.position.distanceTo(earth.camera.toScenePosition(place))).toBeLessThan(1e-3)
    const up = new Vector3(0, 0, 1).applyQuaternion(anchor.quaternion)

    expect(up.dot(earth.view.anchorUp)).toBeCloseTo(1, 6)
    expect(anchor.scale.x).toBeCloseTo(earth.view.scale * mercatorScaleFactor((45 * Math.PI) / 180), 9)
  })
})

describe('Anchor, disposal and the flat map', () => {
  it('is disposed with the plugin that added it, and stops updating', () => {
    const earth = new Earth()
    let anchor: Anchor | null = null

    earth.addPlugin(
      plugin('anchored', context => {
        anchor = context.earth.createAnchor(position)
        context.addObject(anchor)
      }),
    )
    expect(anchor!.parent).toBe(earth)
    earth.removePlugin('anchored')
    expect(anchor!.isDisposed).toBe(true)
    expect(anchor!.parent).toBeNull()
    anchor!.position.set(1, 2, 3)
    earth.update(createCamera(), renderer, 0.016)
    expect(anchor!.position.toArray()).toEqual([1, 2, 3])
  })

  it("keeps the flat map's distances away from the map's reference point", () => {
    const earth = new Earth({ view: '2d' })
    const camera = new PerspectiveCamera(60, 800 / 600, 1, 1e8)

    setCameraView(camera, { center: [10, 45], distanceMeters: 100_000, headingDegrees: 0, pitchDegrees: -90 })
    earth.update(camera, renderer, 0.016)
    // 2° north of the reference, and a point about 1 km further north (1 km of meridian is about 0.009°).
    const south = earth.createAnchor([10.3, 47, 0])
    const north = earth.createAnchor([10.3, 47 + 1000 / 111_170, 0])

    earth.update(camera, renderer, 0.016)
    expect(south.position.distanceTo(earth.camera.toScenePosition([10.3, 47]))).toBeLessThan(1e-3)
    // 1 km of ground, times the anchor's scale, is what separates them on the map.
    expect(south.position.distanceTo(north.position) / (1000 * south.scale.x)).toBeCloseTo(1, 2)
    const up = new Vector3(0, 0, 1).applyQuaternion(south.quaternion)

    expect(up.dot(earth.view.anchorUp)).toBeCloseTo(1, 6)
  })

  it('stops updating once disposed', () => {
    const earth = new Earth()
    const anchor = earth.createAnchor(position)

    earth.add(anchor)
    anchor.dispose()
    expect(anchor.parent).toBeNull()
    anchor.position.set(1, 2, 3)
    earth.update(createCamera(), renderer, 0.016)
    expect(anchor.position.toArray()).toEqual([1, 2, 3])
  })
})

describe('getLocalCameraPosition', () => {
  it('is small and exact near an object placed at planet scale', () => {
    const anchor = new Anchor([138.73, 35.36, 3776])

    anchor.update(null)
    anchor.updateMatrixWorld()
    const camera = new PerspectiveCamera()

    // 100 m above the anchor, along its up axis.
    camera.position.copy(new Vector3(0, 0, 100).applyMatrix4(anchor.matrixWorld))
    camera.updateMatrixWorld()
    const local = getLocalCameraPosition(anchor, camera)

    expect(local.x).toBeCloseTo(0, 6)
    expect(local.y).toBeCloseTo(0, 6)
    expect(local.z).toBeCloseTo(100, 6)
  })
})
