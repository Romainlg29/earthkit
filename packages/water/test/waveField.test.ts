import { DataUtils, Matrix4, PerspectiveCamera, Group, type Texture } from 'three'
import { describe, expect, it } from 'vitest'

import { type SeaStateOptions } from '../src/waves/spectrum.js'
import { WaveField } from '../src/waves/WaveField.js'
import { eastNorthAt } from '../src/waves/waveGeodesy.js'
import { WaveSurface } from '../src/waves/WaveSurface.js'

const openOcean: SeaStateOptions = {
  windSpeedMetersPerSecond: 10,
  windDirectionDegrees: 270,
  fetchKilometers: 300,
  temperatureCelsius: 15,
  salinityPartsPerThousand: 35,
}

describe('WaveField', () => {
  it('draws slopes whose variance matches the spectrum', () => {
    // Averaged over seeds: each draw is random, the mean must be the spectrum's.
    const ratios = [1, 2, 3, 4, 5, 6, 7, 8].map(seed => {
      const field = new WaveField({ seed })

      field.setSeaState(openOcean)
      field.update(12.5)
      const cascade = field.cascades[1]!
      const halves = cascade.slopes
      let sum = 0

      for (let index = 0; index < halves.length; index++) sum += DataUtils.fromHalfFloat(halves[index]!) ** 2

      return sum / (halves.length / 2) / cascade.meanSquareSlope
    })
    const mean = ratios.reduce((total, ratio) => total + ratio, 0) / ratios.length

    expect(mean).toBeGreaterThan(0.8)
    expect(mean).toBeLessThan(1.25)
  })

  it('moves each wave along its own direction, downwind', () => {
    const field = new WaveField()

    field.setSeaState(openOcean)
    const internals = field as unknown as { amplitudes: Float64Array[]; frequencies: Float64Array[]; activeCells: Uint32Array[] }
    // One wave in the second cascade, running east (+x): column 4, row 0.
    const size = field.gridSize
    const cascade = field.cascades[1]!
    const index = 4

    internals.amplitudes[1]!.fill(0)
    internals.amplitudes[1]![index * 2] = 1
    internals.activeCells[1] = Uint32Array.from([index, size - 4])
    ;(field as unknown as { nonzeroRows: Uint8Array[] }).nonzeroRows[1] = Uint8Array.from({ length: size }, (_value, row) => (row === 0 ? 1 : 0))
    const wavenumber = (2 * Math.PI * 4) / cascade.lengthMeters
    const speed = internals.frequencies[1]![index]! / wavenumber
    const peakColumn = (time: number): number => {
      field.update(time)
      const halves = cascade.slopes
      let best = 0

      for (let column = 0; column < size; column++) {
        if (DataUtils.fromHalfFloat(halves[column * 2]!) > DataUtils.fromHalfFloat(halves[best * 2]!)) best = column
      }

      return best
    }
    const texelMeters = cascade.lengthMeters / size
    const start = peakColumn(0)

    // Two texels later: the crest has moved two columns east.
    expect((peakColumn((2 * texelMeters) / speed) - start + size) % size).toBe(2)
  })
})

describe('WaveField, cascades and seeds', () => {
  it('splits the wavenumbers between cascades without overlap', () => {
    const field = new WaveField()

    for (let index = 1; index < field.cascades.length; index++) {
      expect(field.cascades[index]!.minimumWavenumber).toBe(field.cascades[index - 1]!.maximumWavenumber)
    }
  })

  it('draws the same sea for the same seed, and a calm one in still air', () => {
    const firstField = new WaveField({ seed: 7 })
    const secondField = new WaveField({ seed: 7 })

    firstField.setSeaState(openOcean)
    secondField.setSeaState(openOcean)
    firstField.update(3)
    secondField.update(3)
    expect(firstField.cascades[1]!.slopes).toEqual(secondField.cascades[1]!.slopes)
    const still = new WaveField()

    still.setSeaState({ ...openOcean, windSpeedMetersPerSecond: 0 })
    expect(still.cascades.every(cascade => cascade.meanSquareSlope === 0)).toBe(true)
  })
})

describe('WaveField, phase on any grid', () => {
  it('gives a wave the same phase on a grid of any size, so every device and quality level draws the same long waves', () => {
    const gaussiansOf = (field: WaveField) => (field as unknown as { gaussians: Float64Array[] }).gaussians
    const small = new WaveField({ seed: 3, gridSize: 32 })
    const large = new WaveField({ seed: 3, gridSize: 256 })
    let compared = 0

    for (const [waveX, waveY] of [
      [1, 0],
      [-3, 5],
      [7, -7],
      [-16, -2],
      [2, 1],
      [-4, 3],
    ] as const) {
      const at = (field: WaveField) => {
        const size = field.gridSize
        const index = ((waveY + size) % size) * size + ((waveX + size) % size)

        return gaussiansOf(field).map(values => [values[index * 2], values[index * 2 + 1]])
      }
      // Drawn only in each cascade's band (elsewhere no wave, 0): compared where both grids hold the wave.
      const [smallValues, largeValues] = [at(small), at(large)]

      for (const [cascade, values] of smallValues.entries()) {
        if (values[0] === 0 || largeValues[cascade]![0] === 0) continue

        compared++
        expect(values).toEqual(largeValues[cascade])
      }
    }

    expect(compared).toBeGreaterThan(2)
    // Another seed, another sea.
    expect(gaussiansOf(new WaveField({ seed: 4, gridSize: 32 }))[0]![2]).not.toBe(gaussiansOf(small)[0]![2])
    expect(gaussiansOf(small)[0]![2]).not.toBe(0)
  })
})

describe('WaveSurface', () => {
  it('lays the plane under the camera, with east and north along the ellipsoid', () => {
    const { east, north, up } = eastNorthAt({ x: 6378137, y: 0, z: 0 } as never)

    expect(east.distanceTo({ x: 0, y: 1, z: 0 } as never)).toBeCloseTo(0, 9)
    expect(north.distanceTo({ x: 0, y: 0, z: 1 } as never)).toBeCloseTo(0, 9)
    expect(up.distanceTo({ x: 1, y: 0, z: 0 } as never)).toBeCloseTo(0, 9)

    const surface = new WaveSurface()
    const earth = new Group()

    earth.updateMatrixWorld()
    const camera = new PerspectiveCamera()

    camera.position.set(6378137 + 500, 0, 0)
    camera.updateMatrixWorld()
    surface.update(0.016, camera, earth)
    const offset = (surface as unknown as { cameraFromAnchor: { value: { length(): number } } }).cameraFromAnchor.value

    expect(offset.length()).toBe(0)
    // Moving 5 km keeps the anchor; 30 km lays it again.
    camera.position.set(6378137 + 500, 5000, 0)
    camera.updateMatrixWorld()
    surface.update(0.016, camera, earth)
    expect(offset.length()).toBeCloseTo(5000, 3)
    camera.position.set(6378137 + 500, 35_000, 0)
    camera.updateMatrixWorld()
    surface.update(0.016, camera, earth)
    expect(offset.length()).toBe(0)
    expect(new Matrix4().identity().equals(earth.matrixWorld)).toBe(true)
    // From orbit no wave shows: nothing is simulated.
    camera.position.set(6378137 + 400_000, 0, 0)
    camera.updateMatrixWorld()
    expect(surface.update(0.016, camera, earth)).toBe(false)
  })
  it('sizes and steps the CPU simulation (WebGL2) by the quality level', () => {
    const surface = new WaveSurface({ computeGridSize: 256, seed: 5 })

    surface.setSeaState(openOcean)
    expect(surface.field.gridSize).toBe(64)
    const earth = new Group()

    earth.updateMatrixWorld()
    const camera = new PerspectiveCamera()

    camera.position.set(6378137 + 500, 0, 0)
    camera.updateMatrixWorld()
    const before = surface.field

    surface.setLevel({ computeGridSize: 128, framesPerSimulationStep: 2 })
    expect(surface.field.gridSize).toBe(32)
    expect(surface.field).not.toBe(before)
    expect(surface.field.seed).toBe(5)
    expect(surface.field.cascades[0]!.meanSquareSlope).toBeGreaterThan(0)
    const samplers = surface as unknown as { surfaceSampler: { value: Texture } }

    expect(samplers.surfaceSampler.value).toBe(surface.field.texture)
    let steps = 0
    const update = surface.field.update.bind(surface.field)

    surface.field.update = (time: number) => {
      steps++
      update(time)
    }
    for (let frame = 0; frame < 6; frame++) surface.update(0.016, camera, earth)

    // The first update steps at once, then every other one.
    expect(steps).toBe(3)
    surface.setLevel({ computeGridSize: 64 })
    expect(surface.field.gridSize).toBe(32)
    expect(new WaveSurface({ computeGridSize: 128, gridSize: 64 }).field.gridSize).toBe(64)
  })
})
