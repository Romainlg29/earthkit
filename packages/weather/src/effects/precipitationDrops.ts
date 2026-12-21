import { clamp, cos, dot, float, floor, hash, If, max, min, mix, sin, smoothstep, time, uint, vec2, vec3 } from 'three/tsl'
import type { Node } from 'three/webgpu'

import { CEILING_FADE_METERS } from './ceiling.js'

/**
 * The shells the drops are drawn on: their distances from the camera, metres, and their grids' cells, across, as shares of
 * the distance. Each cell holds one drop at most, so the rain is a few large blurred drops near by before many fine ones.
 */
export const SHELLS = [
  { distanceMeters: 1.3, cellShare: 1 / 7 },
  { distanceMeters: 2.1, cellShare: 1 / 11 },
  { distanceMeters: 3.4, cellShare: 1 / 16 },
  { distanceMeters: 5, cellShare: 1 / 23 },
  { distanceMeters: 7, cellShare: 1 / 30 },
  { distanceMeters: 9, cellShare: 1 / 37 },
  { distanceMeters: 11.5, cellShare: 1 / 44 },
  { distanceMeters: 14, cellShare: 1 / 50 },
] as const
/** The lens's opening, metres: focused far off, it blurs a drop over this radius, which shows on the near ones only. */
const APERTURE_RADIUS_METERS = 0.004
/** The smallest drops' radius over the largest's: most are small. */
const SMALLEST_DROP_SHARE = 0.35
/** How far a drop's streak slants from the others', a share of its fall: the air is never still. */
const TURBULENCE_SHARE = 0.07
/**
 * How uneven the rain is from place to place (0 even, 1 bare in places), and its waves: how many fit in the pattern's
 * period along each axis (10 to 13 m long), whole numbers or the period shows a seam.
 */
const UNEVENNESS = 0.45
const UNEVENNESS_WAVES = [
  { x: 23, y: -31, z: 11 },
  { x: -47, y: 13, z: 19 },
] as const
/** A cell's height over its width: tall enough for a streak to fit inside. */
const CELL_ASPECT = 4

/**
 * The drops' pattern repeats every this many metres, a whole number of cells on every shell, so that the offset the wind
 * and the camera's motion add can wrap around without a seam (and stays precise in 32-bit floats).
 */
export const PATTERN_PERIOD_METERS = 512

/** The per-pixel ray a drop's coverage is tested against: its direction in the local frame and the depth of the scene along it. */
export interface DropRay {
  direction: Node<'vec3'>
  horizontal: Node<'float'>
  sceneDistance: Node<'float'>
  pixelPerMeter: Node<'float'>
}

/** What the drops are and how they move: `Precipitation`'s uniforms, described there. */
export interface DropUniforms {
  patternOffset: Node<'vec3'>
  halfStreak: Node<'vec3'>
  density: Node<'float'>
  opacity: Node<'float'>
  visibility: Node<'float'>
  radiusMeters: Node<'float'>
  swayMeters: Node<'float'>
  snowShare: Node<'float'>
  cameraHeightMeters: Node<'float'>
  ceilingMeters: Node<'float'>
}

/** A shell's grid: its cells' width, metres, and how many it has per pattern period. */
interface ShellGrid {
  width: number
  cellSize: Node<'vec3'>
  cellCount: Node<'vec3'>
}

/** The drop of a cell: the middle of its streak from the camera, half the streak, metres, and its size over the largest's. */
interface Drop {
  middle: Node<'vec3'>
  halfStreak: Node<'vec3'>
  sizeShare: Node<'float'>
  /** Whether it stayed in its cell once moved onto the shell. */
  inCell: Node<'bool'>
}

/** A hash seed for one grid cell of a shell: the same cell always gives the same drop. */
const cellSeed = (wrapped: Node<'vec3'>, shell: number) =>
  wrapped.x
    .toUint()
    .mul(uint(73856093))
    .bitXor(wrapped.y.toUint().mul(uint(19349663)))
    .bitXor(wrapped.z.toUint().mul(uint(83492791)))
    .bitXor(uint((shell + 1) * 7919))
    .toConst()

/** A whole number of cells per pattern period, a multiple of the aspect so the cells' height divides it too. */
const shellGrid = (shell: number): ShellGrid => {
  const { distanceMeters, cellShare } = SHELLS[shell]!
  const cellsAcross = Math.max(CELL_ASPECT, CELL_ASPECT * Math.round(PATTERN_PERIOD_METERS / (distanceMeters * cellShare * CELL_ASPECT)))
  const width = PATTERN_PERIOD_METERS / cellsAcross

  return { width, cellSize: vec3(width, width, width * CELL_ASPECT), cellCount: vec3(cellsAcross, cellsAcross, cellsAcross / CELL_ASPECT) }
}

/** The share of the places that hold a drop around a place of the pattern: thicker here than there, and carried along. */
const localDensity = (place: Node<'vec3'>, density: Node<'float'>): Node<'float'> => {
  // Whole waves over the pattern's period, so without a seam.
  const wave = (waves: { x: number; y: number; z: number }) => sin(dot(place, vec3(waves.x, waves.y, waves.z)).mul((2 * Math.PI) / PATTERN_PERIOD_METERS))

  return density.mul(
    wave(UNEVENNESS_WAVES[0])
      .add(wave(UNEVENNESS_WAVES[1]))
      .mul(UNEVENNESS / 2)
      .add(1),
  )
}

/** Half of a drop's streak: the rain's, strayed a little, and shorter for a small drop, which falls slower. */
const dropStreak = (seed: Node<'uint'>, sizeShare: Node<'float'>, width: number, halfStreak: Node<'vec3'>): Node<'vec3'> => {
  // On the nearest shells a gale's streak is longer than a cell: shortened to fit (the drop is that close, the streak is
  // still many pixels long).
  const fit = min(float(width * 0.35).div(max(halfStreak.xy.length(), 1e-6)), float(width * CELL_ASPECT * 0.35).div(max(halfStreak.z.abs(), 1e-6)))
  const straying = vec3(hash(seed.add(uint(6))), hash(seed.add(uint(7))), 0.5)
    .sub(0.5)
    .mul(halfStreak.z.mul(2 * TURBULENCE_SHARE))

  return halfStreak.add(straying).mul(min(fit, 1)).mul(sizeShare.mul(0.6).add(0.4)).toConst()
}

/** Places the drop of a cell, moved onto the shell, where the rays that test it meet it. */
const placeDrop = (shell: number, cell: Node<'vec3'>, seed: Node<'uint'>, uniforms: DropUniforms): Drop => {
  const { width, cellSize } = shellGrid(shell)
  const { patternOffset, radiusMeters, swayMeters } = uniforms
  const jitter = vec3(hash(seed.add(uint(1))), hash(seed.add(uint(2))), hash(seed.add(uint(3))))
  const swayPhase = hash(seed.add(uint(4))).mul(2 * Math.PI)
  const spread = hash(seed.add(uint(5))).toConst()
  // Squared: many small drops for each large one.
  const sizeShare = mix(float(SMALLEST_DROP_SHARE), 1, spread.mul(spread)).toConst()
  const halfStreak = dropStreak(seed, sizeShare, width, uniforms.halfStreak)
  // The drop sits far enough inside its cell that its streak, its blur and its sway stay in it.
  const sideways = halfStreak.xy.length().add(swayMeters)
  const margin = clamp(vec3(sideways, sideways, halfStreak.z.abs()).add(radiusMeters).add(APERTURE_RADIUS_METERS).div(cellSize), 0.05, 0.45)
  const swaying = vec3(sin(time.mul(1.7).add(swayPhase)), cos(time.mul(1.3).add(swayPhase)), 0).mul(swayMeters)
  const jittered = cell
    .add(margin)
    .add(jitter.mul(margin.mul(-2).add(1)))
    .mul(cellSize)
    .sub(patternOffset)
    .add(swaying)
    .toConst()
  const middle = vec3(vec2(jittered.x, jittered.y).normalize().mul(SHELLS[shell]!.distanceMeters), jittered.z).toConst()
  const middleCell = floor(middle.add(patternOffset).div(cellSize))

  return { middle, halfStreak, sizeShare, inCell: middleCell.x.equal(cell.x).and(middleCell.y.equal(cell.y)).and(middleCell.z.equal(cell.z)) }
}

/** How much of the pixel a drop covers, 0 to 1: the ray against the streak the drop draws over the exposure. */
const dropCoverage = ({ middle, halfStreak, sizeShare, inCell }: Drop, ray: DropRay, uniforms: DropUniforms): Node<'float'> => {
  const { direction, sceneDistance, pixelPerMeter } = ray
  // The streak, seen across the ray: its nearest point to the ray, and how far from it the ray passes.
  const across = middle.sub(direction.mul(dot(middle, direction))).toConst()
  const halfAcross = halfStreak.sub(direction.mul(dot(halfStreak, direction))).toConst()
  const alongStreak = dot(across, halfAcross)
    .negate()
    .div(max(dot(halfAcross, halfAcross), 1e-12))
  const along = clamp(alongStreak, -1, 1).toConst()
  const missMeters = across.add(halfAcross.mul(along)).length()
  const dropDistance = dot(middle.add(halfStreak.mul(along)), direction).toConst()
  // Out of focus near by, thinner than a pixel far off: spread over the blur or the pixel, a drop fades, so it never
  // flickers.
  const dropRadius = uniforms.radiusMeters.mul(sizeShare)
  const radius = max(dropRadius.add(APERTURE_RADIUS_METERS), dropDistance.mul(pixelPerMeter).mul(0.75)).toConst()
  // A streak is faint where the exposure begins and ends. A flake, or a drop seen along its way, is a dot: even.
  const roundness = max(uniforms.snowShare, smoothstep(0.5, 2, halfAcross.length().div(radius)).oneMinus())
  const ends = mix(smoothstep(0.25, 1, along.abs()).oneMinus(), 1, roundness)
  const shape = smoothstep(0, radius, missMeters).oneMinus().mul(dropRadius.div(radius)).mul(ends)
  const inFront = dropDistance.lessThan(sceneDistance).and(dropDistance.greaterThan(0))
  const underCeiling = clamp(uniforms.ceilingMeters.sub(uniforms.cameraHeightMeters.add(middle.z)).div(CEILING_FADE_METERS), 0, 1)

  return shape.mul(uniforms.opacity).mul(underCeiling).mul(uniforms.visibility).mul(inCell.and(inFront).select(1, 0))
}

/**
 * How much of a pixel the drop of one shell covers, 0 to 1: the pixel's ray meets the shell in one cell, which may hold a drop.
 * @internal
 */
export const shellCoverage = (shell: number, ray: DropRay, uniforms: DropUniforms): Node<'float'> => {
  const { cellSize, cellCount } = shellGrid(shell)
  const alongRay = float(SHELLS[shell]!.distanceMeters).div(max(ray.horizontal, 1e-3))
  const cell = floor(ray.direction.mul(alongRay).add(uniforms.patternOffset).div(cellSize)).toConst()
  // Wrapped by the period, so the cells either side of the wrap are the same cells.
  // Half a cell over, so a float division just under a whole number cannot land on the wrong side.
  const wrapped = cell.sub(cellCount.mul(floor(cell.add(0.5).div(cellCount)))).toConst()
  const seed = cellSeed(wrapped, shell)
  const coverage = float(0).toVar()

  If(hash(seed).lessThan(localDensity(wrapped.mul(cellSize), uniforms.density)), () => {
    const drop = placeDrop(shell, cell, seed, uniforms)
    // Straight up or down, the shells are met far away and the grid is stretched: fade there.
    const sideways = smoothstep(0.08, 0.3, ray.horizontal)

    coverage.assign(dropCoverage(drop, ray, uniforms).mul(sideways))
  })

  return coverage
}
