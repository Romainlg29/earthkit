import type { InstancedMesh } from 'three'
import { Matrix4, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { compileScatterExpression, resolveScatterSettings, Scatter, type ScatterExpression, type ScatterExpressionContext } from '../src/index.js'
import { createHarness, createTile, geometry, up } from './harness.js'

const place: ScatterExpressionContext = {
  elevation: 800,
  slope: 20,
  aspect: 90,
  longitude: 6,
  latitude: 45,
  weight: 0.5,
  random: salt => (salt % 10) / 10,
  get: name => (name === 'height' ? 12 : 0),
}
const evaluate = (expression: ScatterExpression, context = place): number => compileScatterExpression(expression, 'scale', 7)(context)

describe('compileScatterExpression', () => {
  it('evaluates numbers, ranges, inputs and math', () => {
    expect(evaluate(2)).toBe(2)
    // A range reads the setting's own random number (salt 7 here: 0.7).
    expect(evaluate([1, 2])).toBeCloseTo(1.7)
    expect(evaluate(['random'])).toBeCloseTo(0.7)
    // A keyed random is shared by every setting using the key, apart from the setting's own.
    expect(compileScatterExpression(['random', 3], 'scale', 7)(place)).toBe(compileScatterExpression(['random', 3], 'tiltDegrees', 10)(place))
    expect(evaluate(['elevation'])).toBe(800)
    expect(evaluate(['*', 2, ['get', 'height']])).toBe(24)
    expect(evaluate(['get', 'missing'])).toBe(0)
    expect(evaluate(['+', ['slope'], 1, 2])).toBe(23)
    expect(evaluate(['-', 5])).toBe(-5)
    expect(evaluate(['*', ['weight'], ['/', ['aspect'], 9]])).toBe(5)
    expect(evaluate(['max', 1, ['sqrt', 16], ['^', 2, 3]])).toBe(8)
    // Not a number (a division by 0) places as 0, not NaN.
    expect(evaluate(['/', 1, 0])).toBe(0)
  })

  it('evaluates conditions, match, step and interpolate as MapLibre', () => {
    expect(evaluate(['case', ['>', ['slope'], 30], 1, ['all', ['>=', ['elevation'], 500], ['!', ['<', ['weight'], 0.2]]], 2, 3])).toBe(2)
    expect(evaluate(['match', ['round', ['aspect']], [0, 360], 1, 90, 2, 3])).toBe(2)
    expect(evaluate(['step', ['elevation'], 1, 500, 2, 1000, 3])).toBe(2)
    expect(evaluate(['interpolate', ['linear'], ['elevation'], 0, 1, 1000, 2])).toBeCloseTo(1.8)
    expect(evaluate(['interpolate', ['linear'], ['elevation'], 0, 1, 1000, 2], { ...place, elevation: 5000 })).toBe(2)
    expect(evaluate(['interpolate', ['exponential', 2], ['slope'], 0, 0, 20, 1])).toBe(1)
    // Over metres, where the powers of the base would overflow: still between the stops, and monotonic.
    const exponential = (elevation: number, base: number) =>
      evaluate(['interpolate', ['exponential', base], ['elevation'], 0, 1, 2000, 3], { ...place, elevation })

    for (const base of [2, 1.5, 0.5]) {
      const values = [0, 500, 1000, 1500, 1999, 2000, 3000].map(elevation => exponential(elevation, base))

      expect(values.every(value => Number.isFinite(value))).toBe(true)
      expect(values[0]).toBe(1)
      expect(values.at(-1)).toBe(3)
      for (let index = 1; index < values.length; index++) expect(values[index]!).toBeGreaterThanOrEqual(values[index - 1]!)
    }

    expect(exponential(1000, 1.001)).toBeCloseTo(1 + (2 * (1.001 ** 1000 - 1)) / (1.001 ** 2000 - 1), 6)
  })

  it('names the setting, the place and the fix in its errors', () => {
    expect(() => evaluate(['height'])).toThrow(/`scale` .*"height".*\(at the root\); it takes .*\["elevation"\]/)
    expect(() => evaluate(['+', 1, ['>', 1, 2]])).toThrow(/at \[2\]/)
    expect(() => evaluate([2, 1])).toThrow('a range must be [minimum, maximum] with the minimum no larger')
    expect(() => evaluate(['>', 1])).toThrow('takes 2 arguments')
    expect(() => evaluate(['case', ['>', ['slope'], 1], 'tall', 1])).toThrow()
    expect(() => evaluate(true)).toThrow('number')
    expect(() => evaluate(['get', 3])).toThrow('the name of "get" must be a literal string')
  })
})

/** The world matrix of each object of a scatter's first tile. */
const objects = (settings: ConstructorParameters<typeof Scatter>[0], heightMeters = 300, slopeDegrees = 0) => {
  const tile = createTile(heightMeters, slopeDegrees)
  const harness = createHarness([tile])
  const scatter = new Scatter({ createWorker: null, name: 'trees', patchCoverage: 1, density: 1, spacingMeters: 40, ...settings })

  scatter.install(harness.context)
  harness.settle(tile.center.clone().add(up(0.1, 0.7).multiplyScalar(200)))
  // A tile holding no object has no mesh.
  const mesh = harness.meshes()[0] as InstancedMesh | undefined

  if (mesh === undefined) return { tile, matrices: [] as Matrix4[], scatter, harness }

  const matrices = Array.from({ length: mesh.count }, (_value, index) =>
    new Matrix4().fromArray(mesh.instanceMatrix.array, index * 16).premultiply(mesh.matrix),
  )

  return { tile, matrices, scatter, harness }
}

const axis = (matrix: Matrix4, index: 0 | 1 | 2) => new Vector3().setFromMatrixColumn(matrix, index)
const origin = (matrix: Matrix4) => new Vector3().setFromMatrixPosition(matrix)
const north = (normal: Vector3) => new Vector3(0, 0, 1).sub(normal.clone().multiplyScalar(normal.z)).normalize()
const east = (normal: Vector3) => north(normal).cross(normal)

describe('Scatter object settings', () => {
  it('turns +z to the north at rotation 0 and to the east at 90, upright and unscaled', () => {
    for (const [rotationDegrees, toward] of [
      [0, north],
      [90, east],
    ] as const) {
      const { matrices, harness } = objects({ geometry, rotationDegrees, scale: 1 })

      expect(matrices.length).toBeGreaterThan(100)
      for (const matrix of [matrices[0]!, matrices.at(-1)!]) {
        const normal = origin(matrix).normalize()

        expect(axis(matrix, 1).length()).toBeCloseTo(1, 4)
        expect(axis(matrix, 1).normalize().dot(normal)).toBeGreaterThan(0.9999)
        expect(axis(matrix, 2).normalize().dot(toward(normal))).toBeGreaterThan(0.9999)
        // Right-handed: +x = +y × +z, so no object is mirrored.
        expect(matrix.determinant()).toBeGreaterThan(0)
      }

      harness.dispose()
    }
  })
})

describe('Scatter object settings, scale and tilt', () => {
  it('scales, raises and tilts objects from expressions over the ground', () => {
    const { tile, matrices, scatter, harness } = objects({
      geometry,
      scale: ['interpolate', ['linear'], ['elevation'], 0, 1, 600, 3],
      heightOffsetMeters: 2,
      tiltDegrees: 90,
      tiltDirectionDegrees: 0,
    })

    for (const matrix of matrices.slice(0, 20)) {
      const normal = origin(matrix).normalize()

      // 300 m up: halfway, scale 2.
      expect(axis(matrix, 1).length()).toBeCloseTo(2, 2)
      // Leaning a quarter turn to the north: +y lies along the north.
      expect(axis(matrix, 1).normalize().dot(north(normal))).toBeGreaterThan(0.999)
    }

    // 2 m above where each object stands without the offset.
    const grounded = objects({ geometry })

    for (const [index, matrix] of matrices.slice(0, 20).entries()) {
      const ground = origin(grounded.matrices[index]!)

      expect(origin(matrix).sub(ground).dot(ground.clone().normalize())).toBeCloseTo(2, 3)
    }

    grounded.harness.dispose()
    // A new expression places the objects again.
    scatter.setSettings({ scale: 1, heightOffsetMeters: 0, tiltDegrees: 0 })
    harness.settle(tile.center.clone().add(up(0.1, 0.7).multiplyScalar(200)))
    const replaced = new Matrix4().fromArray((harness.meshes()[0] as InstancedMesh).instanceMatrix.array, 0)

    expect(axis(replaced, 1).length()).toBeCloseTo(1, 4)
    harness.dispose()
  })

  it("reads the ground's slope and ties settings with keyed randoms", () => {
    // The test tile's surface holds a 30° slope (its normals stay up).
    const sloped = objects({ geometry, scale: ['slope'], slopeDegrees: [0, 90] }, 300, 30)

    expect(axis(sloped.matrices[0]!, 1).length()).toBeCloseTo(30, 1)
    sloped.harness.dispose()

    // The same key gives the same random number: scale equals the height offset for every object.
    const tied = objects({ geometry, scale: ['+', 1, ['random', 1]], heightOffsetMeters: ['+', 1, ['random', 1]] })
    const grounded = objects({ geometry })

    for (const [index, matrix] of tied.matrices.slice(0, 10).entries()) {
      const ground = origin(grounded.matrices[index]!)

      expect(origin(matrix).sub(ground).dot(ground.clone().normalize())).toBeCloseTo(axis(matrix, 1).length(), 3)
    }

    tied.harness.dispose()
    grounded.harness.dispose()
  })
})

describe('Scatter object settings, heading and density', () => {
  it('keeps the heading steady as an object leans flat towards the north, and clamps scales below 0', () => {
    const forwards = [89.999, 90].map(tiltDegrees => {
      const { matrices, harness } = objects({ geometry, tiltDegrees, tiltDirectionDegrees: 0, rotationDegrees: 0, scale: 1 })

      harness.dispose()

      return matrices[0]!
    })

    expect(axis(forwards[0]!, 2).normalize().dot(axis(forwards[1]!, 2).normalize())).toBeGreaterThan(0.999)
    // Leaning north and facing north: +z points down into the ground.
    expect(axis(forwards[1]!, 2).normalize().dot(origin(forwards[1]!).normalize())).toBeLessThan(-0.999)
    // A scale of -1 places as 0, never mirrored.
    const negative = objects({ geometry, scale: ['-', 1, 2] })

    expect(axis(negative.matrices[0]!, 1).length()).toBe(0)
    negative.harness.dispose()
  })

  it('takes density as an expression over the ground, tested per object', () => {
    // The test tile's surface holds a 30° slope: none where density falls to 0 past 20°, all at a number.
    const steep = objects({ geometry, density: ['case', ['>', ['slope'], 20], 0, 1], slopeDegrees: [0, 90] }, 300, 30)

    expect(steep.matrices.length).toBe(0)
    steep.harness.dispose()
    const gentle = objects({ geometry, density: ['case', ['>', ['slope'], 40], 0, 1], slopeDegrees: [0, 90] }, 300, 30)
    const constant = objects({ geometry, density: 1, slopeDegrees: [0, 90] }, 300, 30)

    expect(gentle.matrices.length).toBe(constant.matrices.length)
    gentle.harness.dispose()
    constant.harness.dispose()
    expect(() => resolveScatterSettings({ density: 2 })).toThrow('density must be between 0 and 1, or an expression')
    expect(() => resolveScatterSettings({ density: ['slope', 1] })).toThrow('`density`')
  })

  it('checks expressions when they are set, naming the setting', () => {
    expect(() => resolveScatterSettings({ rotationDegrees: ['heading'] })).toThrow('`rotationDegrees`')
    expect(() => resolveScatterSettings({ scale: [2, 1] })).toThrow('`scale` a range must be')
    expect(resolveScatterSettings({}).rotationDegrees).toEqual([0, 360])
  })
})
