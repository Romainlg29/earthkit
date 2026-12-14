import type { Vector2, Vector4 } from 'three'
import { float, Fn, If, int, ivec2, Loop, max, pow, select, sqrt, storageTexture, tanh, vec2, vec4 } from 'three/tsl'
import type { ComputeNode, Node, StorageBufferNode, StorageTexture, UniformNode } from 'three/webgpu'

import {
  SURF_REFRACTION_DEEP_SHARE,
  SURF_REFRACTION_UNREACHED,
  surfRefractionDirection,
  surfRefractionEdgeWave,
  type SurfRefractionArithmetic,
  type SurfRefractionNeighbours,
} from './surfRefraction.js'

/**
 * A sample's index, column and row (from the south-west), and its neighbours' indices held inside the map.
 *
 * @internal
 */
export interface SampleIndices {
  index: Node<'int'>
  column: Node<'int'>
  row: Node<'int'>
  west: Node<'int'>
  east: Node<'int'>
  south: Node<'int'>
  north: Node<'int'>
}

/**
 * What `WaveSurfRefraction`'s edge and finishing kernels read and write (its buffers and uniforms), with its index helpers.
 *
 * @internal
 */
export interface SurfRefractionSolveNodes {
  samples: number
  field: StorageTexture
  ghosts: StorageBufferNode<'vec2'>
  statics: StorageBufferNode<'vec4'>
  state: StorageBufferNode<'vec2'>
  results: StorageBufferNode<'vec4'>[]
  solvePlaneStep: UniformNode<'vec2', Vector2>
  solveDeepWavenumber: UniformNode<'float', number>
  solveSampleMeters: UniformNode<'float', number>
  solveDirection: UniformNode<'vec2', Vector2>
  openEdges: UniformNode<'vec4', Vector4>
  indices(): SampleIndices
  neighbours(source: StorageBufferNode<'vec2'>): SurfRefractionNeighbours<Node<'float'>>
}

/**
 * The ghosts beyond one edge (0 west, 1 east, 2 south, 3 north): `surfRefractionEdgeGhosts` on the GPU, one thread
 * walking along the edge from where the swell comes along it. Closed edges get nothing (unreached, unlit).
 *
 * @internal
 */
export const createEdgeGhostKernel = (solve: SurfRefractionSolveNodes, side: number): ComputeNode => {
  const { samples } = solve
  const last = samples - 1
  const sampleAt = (along: Node<'int'>) =>
    (side === 0 ? along.mul(samples) : side === 1 ? along.mul(samples).add(last) : side === 2 ? along : along.add(last * samples)) as unknown as Node<'int'>
  const inwardOffset = [1, -1, samples, -samples][side]!
  const alongOffset = side < 2 ? samples : 1
  const planeStepAlong = (side < 2 ? solve.solvePlaneStep.y : solve.solvePlaneStep.x) as unknown as Node<'float'>
  const planeStepInward = [solve.solvePlaneStep.x, solve.solvePlaneStep.x.negate(), solve.solvePlaneStep.y, solve.solvePlaneStep.y.negate()][
    side
  ] as unknown as Node<'float'>
  const open = [solve.openEdges.x, solve.openEdges.y, solve.openEdges.z, solve.openEdges.w][side]!
  const unreached = vec2(SURF_REFRACTION_UNREACHED, 0)

  return Fn(() => {
    const forward = planeStepAlong.greaterThanEqual(0)
    const line = float(0).toVar()
    const blocked = float(0).toVar()
    const first = float(1).toVar()
    const deepStep = solve.solveDeepWavenumber.mul(solve.solveSampleMeters).mul(1 + SURF_REFRACTION_DEEP_SHARE)

    Loop(samples, ({ i }: { i: Node<'int'> }) => {
      const along = select(forward, i, int(last).sub(i)) as unknown as Node<'int'>
      const at = sampleAt(along)
      const ghost = solve.ghosts.element(along.add(side * samples))
      const here = solve.statics.element(at)

      If(open.lessThan(0.5), () => {
        ghost.assign(unreached)
      })
        .ElseIf(here.z.lessThan(0.5), () => {
          ghost.assign(unreached)
          blocked.assign(1)
        })
        .Else(() => {
          const step = here.x
          const neighbourStep = (inside: Node<'bool'>, index: Node<'int'>) => {
            const neighbour = solve.statics.element(select(inside, index, at))

            return select(inside.and(neighbour.z.greaterThan(0.5)), neighbour.x, step)
          }
          const before = neighbourStep(along.greaterThan(0) as never, at.sub(alongOffset) as never)
          const after = neighbourStep(along.lessThan(last) as never, at.add(alongOffset) as never)
          const inner = neighbourStep(float(1).greaterThan(0) as never, at.add(inwardOffset) as never)
          const wave = surfRefractionEdgeWave(
            step as unknown as Node<'float'>,
            { along: after.sub(before).mul(0.5) as unknown as Node<'float'>, inward: inner.sub(step) as unknown as Node<'float'> },
            { along: planeStepAlong, inward: planeStepInward },
            nodeArithmetic,
          )

          If(step.lessThanEqual(deepStep), () => {
            line.assign(0)
            blocked.assign(0)
          }).ElseIf(first.lessThan(0.5), () => {
            line.addAssign(select(forward, float(1), float(-1)).mul(wave.along.sub(planeStepAlong)))
          })
          first.assign(0)
          ghost.assign(select(blocked.greaterThan(0.5), unreached, vec2(line.sub(wave.inward.sub(planeStepInward)), 1)))
        })
    })
  })().compute(1)
}

/**
 * The way the waves run where the swell reaches (`surfRefractionDirection`), then two passes giving each sample of land
 * (or water no wave reaches) beside a solved one their mean, the phase extrapolated along the wave, the last into
 * `field` (what nothing reaches gets the plane wave, unlit).
 *
 * @internal
 */
export const createFinishKernels = (solve: SurfRefractionSolveNodes): ComputeNode[] => {
  const { index, column, row, west, east, south, north } = solve.indices()
  const { samples } = solve
  const count = samples * samples
  const unreached = vec4(SURF_REFRACTION_UNREACHED, 0, 0, 0)
  const direct = Fn(() => {
    const here = solve.state.element(index)
    const reached = solve.statics
      .element(index)
      .z.greaterThan(0.5)
      .and(here.x.lessThan(SURF_REFRACTION_UNREACHED / 2))
    const neighbours = solve.neighbours(solve.state)
    const planeStep = { planeStepX: solve.solvePlaneStep.x as unknown as Node<'float'>, planeStepY: solve.solvePlaneStep.y as unknown as Node<'float'> }
    const [x, y] = surfRefractionDirection(here.x as unknown as Node<'float'>, neighbours, planeStep, nodeArithmetic)

    solve.results[0]!.element(index).assign(select(reached, vec4(here.x, x, y, here.y), unreached))
  })().compute(count)
  const spread = (from: StorageBufferNode<'vec4'>, write: (value: Node<'vec4'>) => void) =>
    Fn(() => {
      const here = from.element(index)
      const sum = vec4(0).toVar()
      const found = float(0).toVar()
      const gather = (inside: Node<'bool'>, at: Node<'int'>, offsetX: number, offsetY: number) => {
        const value = from.element(at)

        If(inside.and(value.x.lessThan(SURF_REFRACTION_UNREACHED / 2)), () => {
          // The phase one sample on, along the wave: `k h` along its way, less the plane wave's own step.
          const step = solve.statics.element(at).x
          const rise = value.y.mul(step).sub(solve.solvePlaneStep.x).mul(offsetX).add(value.z.mul(step).sub(solve.solvePlaneStep.y).mul(offsetY))

          sum.addAssign(vec4(value.x.add(rise), value.y, value.z, value.w))
          found.addAssign(1)
        })
      }

      If(here.x.lessThan(SURF_REFRACTION_UNREACHED / 2), () => {
        write(here as unknown as Node<'vec4'>)
      }).Else(() => {
        gather(column.greaterThan(0) as never, west as never, 1, 0)
        gather(column.lessThan(samples - 1) as never, east as never, -1, 0)
        gather(row.greaterThan(0) as never, south as never, 0, 1)
        gather(row.lessThan(samples - 1) as never, north as never, 0, -1)
        const mean = sum.div(max(found, 1))
        const way = mean.yz.div(max(mean.yz.length(), 1e-6))

        write(select(found.greaterThan(0), vec4(mean.x, way, mean.w), unreached) as unknown as Node<'vec4'>)
      })
    })().compute(count)
  const first = spread(solve.results[0]!, value => solve.results[1]!.element(index).assign(value))
  const last = spread(solve.results[1]!, value => {
    const known = value.x.lessThan(SURF_REFRACTION_UNREACHED / 2)

    storageTexture(solve.field, ivec2(column, row), select(known, value, vec4(0, solve.solveDirection, 0))).toStack()
  })

  return [direct, first, last]
}

/**
 * `SurfRefractionArithmetic` on float nodes.
 *
 * @internal
 */
export const nodeArithmetic: SurfRefractionArithmetic<Node<'float'>, Node<'bool'>> = {
  /** `value + other`. */
  add: (value, other) => value.add(other) as unknown as Node<'float'>,
  /** `value - other`. */
  subtract: (value, other) => value.sub(other) as unknown as Node<'float'>,
  /** `value * other`. */
  multiply: (value, other) => value.mul(other) as unknown as Node<'float'>,
  /** `value / other`. */
  divide: (value, other) => value.div(other) as unknown as Node<'float'>,
  /** The smaller of the two. */
  minimum: (value, other) => value.min(other) as unknown as Node<'float'>,
  /** The larger of the two. */
  maximum: (value, other) => value.max(other) as unknown as Node<'float'>,
  /** `|value|`. */
  absolute: value => value.abs() as unknown as Node<'float'>,
  /** `√value`. */
  squareRoot: value => sqrt(value) as unknown as Node<'float'>,
  /** `value ^ exponent`. */
  power: (value, exponent) => pow(value, exponent) as unknown as Node<'float'>,
  /** `tanh(value)`, bounded by the callers at 10, where some GPUs' tanh would overflow. */
  hyperbolicTangent: value => tanh(value) as unknown as Node<'float'>,
  /** `value >= other`. */
  atLeast: (value, other) => value.greaterThanEqual(other) as unknown as Node<'bool'>,
  /** `whenTrue` where `condition` holds, else `whenFalse`. */
  select: (condition, whenTrue, whenFalse) => select(condition, whenTrue, whenFalse) as unknown as Node<'float'>,
}
