import { WGS84_ELLIPSOID } from '3d-tiles-renderer'
import { BoxGeometry, Color, Group, MathUtils, Matrix4, Mesh, MeshBasicMaterial, PerspectiveCamera, Vector3, Vector4, type InstancedMesh } from 'three'
import { describe, expect, it } from 'vitest'

import { setCameraView } from '../src/core/camera.js'
import type { Earth } from '../src/core/Earth.js'
import { GeographicInstances, type GeographicInstance } from '../src/core/GeographicInstances.js'
import { GeographicLines } from '../src/core/GeographicLines.js'
import { ViewMorph } from '../src/view/ViewMorph.js'

const earthPoint = (longitude: number, latitude: number, height: number) =>
  WGS84_ELLIPSOID.getCartographicToPosition(MathUtils.degToRad(latitude), MathUtils.degToRad(longitude), height, new Vector3())

const matrixAt = (mesh: InstancedMesh, index: number): Matrix4 => {
  const matrix = new Matrix4()

  mesh.getMatrixAt(index, matrix)

  return matrix
}

const cameraAbove = (longitude: number, latitude: number, heightMeters: number) => {
  const camera = new PerspectiveCamera(50, 1.5, 1, 1e8)

  setCameraView(camera, { center: [longitude, latitude], distanceMeters: heightMeters, pitchDegrees: -90 })
  camera.updateMatrixWorld()

  return camera
}

const frameOf = (camera: PerspectiveCamera, view = new ViewMorph()) => ({
  camera,
  deltaSeconds: 0.5,
  earth: {
    view,
    camera: { viewportWidthPixels: 900, viewportHeightPixels: 600 },
    atmosphere: null,
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as Earth,
})

/** The buffer a `GeographicLines` sends, and what its draw would place. */
const readLines = (lines: GeographicLines) => {
  const { buffer, uniforms } = lines as unknown as {
    buffer: { array: Float32Array; updateRanges: Array<{ start: number; count: number }>; clearUpdateRanges(): void }
    uniforms: { globeToView: { value: Matrix4 } }
  }

  return { buffer, uniforms }
}

const vertex = (longitudeDegrees: number, latitudeDegrees: number, value = 0) => ({ longitudeDegrees, latitudeDegrees, heightMeters: 0, value })

describe('GeographicLines', () => {
  it('places its vertices to the centimetre at ground level, seen from nearby', () => {
    const lines = new GeographicLines()
    const line = lines.addLine(4)
    const camera = cameraAbove(6.865, 45.833, 1500)
    const frame = frameOf(camera)

    lines.append(line, vertex(6.865, 45.833))
    lines.append(line, vertex(6.8651, 45.8331, 1))
    lines.update(frame)
    lines.mesh.onBeforeRender(null as never, null as never, camera, null as never, null as never, null as never)
    const { buffer, uniforms } = readLines(lines)
    const start = new Vector4(buffer.array[0], buffer.array[1], buffer.array[2], 1).applyMatrix4(uniforms.globeToView.value)
    const expected = earthPoint(6.865, 45.833, 0).applyMatrix4(camera.matrixWorldInverse)

    expect(new Vector3(start.x, start.y, start.z).distanceTo(expected)).toBeLessThan(0.01)
    expect(lines.mesh.visible).toBe(true)
  })

  it('keeps the last segments of a full line, and sends only what changed', () => {
    const lines = new GeographicLines()
    const line = lines.addLine(3)
    const other = lines.addLine(200)
    const frame = frameOf(cameraAbove(0, 0, 1000))

    for (let index = 0; index < 6; index++) lines.append(line, vertex(index * 1e-4, 0, index))

    for (let index = 0; index < 100; index++) lines.append(other, vertex(index * 1e-4, 1, index))

    expect(line.segmentCount).toBe(3)
    expect(lines.segmentCount).toBe(102)
    lines.update(frame)
    const { buffer } = readLines(lines)

    buffer.clearUpdateRanges()
    lines.append(line, vertex(7e-4, 0, 7))
    lines.update(frame)
    expect(buffer.updateRanges).toHaveLength(1)
    expect(buffer.updateRanges[0]!.count).toBe(buffer.array.length / 256)
  })

  it('crosses the antimeridian the short way on the flat map', () => {
    const lines = new GeographicLines()
    const line = lines.addLine(1)

    lines.append(line, vertex(179, 0))
    lines.append(line, vertex(-179, 0))
    const { positions } = lines as unknown as { positions: Float64Array }

    expect(positions[9]! - positions[3]!).toBeCloseTo((2 / 360) * 40_075_016.686, 0)
  })
})

describe('the lines of a GeographicLines', () => {
  it('gives the room of a removed line to the next', () => {
    const lines = new GeographicLines()
    const first = lines.addLine(10)

    lines.addLine(10)
    lines.removeLine(first)
    expect(() => lines.append(first, vertex(0, 0))).toThrow(/was removed/)
    expect(lines.addLine(6).start).toBe(first.start)
    expect(lines.addLine(4).start).toBe(first.start + 6)
    expect(() => lines.addLine(0)).toThrow(/1 or more/)
  })

  it('joins the room of removed neighbours for a longer line', () => {
    const lines = new GeographicLines()
    const [first, second, third] = [lines.addLine(4), lines.addLine(4), lines.addLine(4)]

    lines.addLine(1)
    lines.removeLine(first)
    lines.removeLine(third)
    lines.removeLine(second)
    expect(lines.addLine(12).start).toBe(first.start)
  })
})

describe('changing the lines of a GeographicLines', () => {
  it('draws nothing of the lines cleared before', () => {
    const lines = new GeographicLines()
    const frame = frameOf(cameraAbove(0, 0, 1000))
    const old = lines.addLine(3)

    for (let index = 0; index < 4; index++) lines.append(old, vertex(index, 0))

    lines.update(frame)
    lines.clear()
    const next = lines.addLine(3)

    lines.append(next, vertex(0, 1))
    lines.append(next, vertex(0, 2))
    lines.update(frame)
    const { buffer } = readLines(lines)

    expect(buffer.array.subarray(0, 24).some(value => value !== 0)).toBe(true)
    expect(buffer.array.subarray(24, 72).every(value => value === 0)).toBe(true)
  })

  it('takes vertices back from the end, in a full line too', () => {
    const lines = new GeographicLines()
    const line = lines.addLine(3)

    for (let index = 0; index < 6; index++) lines.append(line, vertex(index, 0, index))

    expect(lines.removeLast(line)).toBe(true)
    expect(line.last[6]).toBe(4)
    lines.append(line, vertex(9, 0, 9))
    expect(line.segmentCount).toBe(3)
    expect([lines.removeLast(line), lines.removeLast(line), lines.removeLast(line), lines.removeLast(line)]).toEqual([true, true, true, false])
    expect(
      readLines(lines)
        .buffer.array.subarray(0, 72)
        .every(value => value === 0),
    ).toBe(true)
  })
})

describe('a GeographicLines whose view or options change', () => {
  it('follows a zoomed-out flat map onto the next copy of the world', () => {
    const lines = new GeographicLines()
    const view = new ViewMorph()
    const camera = new PerspectiveCamera(50, 1.5, 1, 1e8)
    const line = lines.addLine(1)
    const flatXOfLine = (cameraX: number): number => {
      camera.position.set(cameraX, 0, 3e7).applyMatrix4(view.flatToEarth)
      camera.updateMatrixWorld()
      lines.update(frameOf(camera, view))
      const { rebase } = lines as unknown as { rebase: { flat: Vector3 } }

      return rebase.flat.x + readLines(lines).buffer.array[8]!
    }

    ;(view as unknown as { progress: number }).progress = 1
    lines.append(line, vertex(-170, 0))
    lines.append(line, vertex(-169, 0))
    expect(flatXOfLine(0)).toBeCloseTo(-18_924_313, -2)
    // Past the antimeridian, 170° W is just to the east.
    expect(flatXOfLine(1.9e7)).toBeCloseTo(-18_924_313 + 40_075_017, -2)
  })

  it('keeps the window it was moved to when other options change', () => {
    const lines = new GeographicLines()
    const { uniforms } = lines as unknown as { uniforms: { windowStart: { value: number } } }

    lines.setValueWindow(5, 9)
    lines.setOptions({ opacity: 0.5 })
    expect(uniforms.windowStart.value).toBe(5)
  })

  it('asks for frames while pulses run', () => {
    const lines = new GeographicLines({ pulses: { period: 10, perSecond: 1 } })
    const frame = frameOf(cameraAbove(0, 0, 1000))

    expect(lines.update(frame)).toBe(false)
    const line = lines.addLine(1)

    lines.append(line, vertex(0, 0))
    lines.append(line, vertex(1, 0))
    expect(lines.update(frame)).toBe(true)
    lines.setOptions({ pulses: null })
    expect(lines.update(frame)).toBe(false)
  })
})

describe('GeographicInstances', () => {
  const instance = (overrides: Partial<GeographicInstance> = {}): GeographicInstance => ({
    longitudeDegrees: 2,
    latitudeDegrees: 43,
    heightMeters: 100,
    headingDegrees: 0,
    pitchDegrees: 0,
    rollDegrees: 0,
    scaleX: 1,
    scaleY: 1,
    scaleZ: 1,
    ...overrides,
  })

  it('stands instances at their place, their nose along the heading', () => {
    const instances = new GeographicInstances({ model: new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial()) })
    const camera = cameraAbove(2, 43, 2000)
    const view = new ViewMorph()

    expect(instances.begin(camera, view)).toBe(true)
    instances.setAt(0, instance({ headingDegrees: 90 }))
    instances.commit(1)
    const [mesh] = instances.getMeshes()
    const nose = new Vector3(0, 100, 0).applyMatrix4(matrixAt(mesh!, 0)).add(instances.object.position)
    const base = new Vector3().applyMatrix4(matrixAt(mesh!, 0)).add(instances.object.position)

    expect(base.distanceTo(earthPoint(2, 43, 100))).toBeLessThan(0.01)
    // 100 m to the east.
    expect(nose.distanceTo(earthPoint(2 + 100 / (111_320 * Math.cos(MathUtils.degToRad(43)) * 1.0016), 43, 100))).toBeLessThan(0.5)
    // Nothing moved: nothing to place again, until the camera goes far.
    expect(instances.begin(camera, view)).toBe(false)
    expect(instances.begin(cameraAbove(20, 43, 2000), view)).toBe(true)
  })

  it('makes room as instances are placed, keeping colours', () => {
    const instances = new GeographicInstances({ model: new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial()), capacity: 2, colors: true })

    instances.begin(cameraAbove(2, 43, 2000), new ViewMorph())
    instances.setAt(0, instance())
    instances.setColorAt(0, new Color(1, 0, 0))
    instances.setAt(5, instance())
    instances.commit(6)
    expect(instances.capacity).toBeGreaterThanOrEqual(6)
    expect(instances.getMeshes()[0]!.count).toBe(6)
    expect([...instances.getMeshes()[0]!.instanceColor!.array.slice(0, 3)]).toEqual([1, 0, 0])
  })

  it('needs a mesh in the model', () => {
    expect(() => new GeographicInstances({ model: new Group() })).toThrow(/holds no mesh/)
  })
})
