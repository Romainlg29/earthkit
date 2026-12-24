import {
  clamp,
  dot,
  float,
  floor,
  Fn,
  fract,
  hash,
  If,
  log2,
  max,
  min,
  mix,
  screenSize,
  screenUV,
  sin,
  smoothstep,
  sqrt,
  time,
  uint,
  vec2,
  vec3,
} from 'three/tsl'
import type { Node } from 'three/webgpu'

/**
 * The drops at rest, by layer: a drop's largest size as a share of `radius`, the share of the layer's places that hold one
 * at an amount of 1 (over 1, the layer is full before that), and how long one stays, on average.
 */
const RESTING_LAYERS = [
  { share: 0.95, density: 0.9, lifeSeconds: 16 },
  { share: 0.42, density: 1, lifeSeconds: 22 },
  { share: 0.17, density: 1.6, lifeSeconds: 28 },
]
/** A resting drop's cell over its largest radius: room for one drop, anywhere but against the cell's edges. */
const RESTING_CELL_RADII = 4.4
/** A layer's smallest drop over its largest. */
const SMALLEST_SHARE = 0.35
/** A running drop's column over `radius`: its path wanders inside. */
const RUNNING_COLUMN_RADII = 7
/** How far apart two running drops of a column are, in heights of the screen: over one, so a column shows one at a time. */
const RUNNING_SPACING = 1.7
/** The share of the columns that hold running drops at an amount of 1. */
const RUNNING_DENSITY = 0.8
/** How far the view is bent at a drop's rim, in heights of the screen: a wide-angle lens, however small the drop. */
const BEND_AT_RIM = 0.62
/** The light a drop lets through at its middle, and at its rim, where most of it leaves for elsewhere. */
const TRANSMITTANCE = 0.94
const TRANSMITTANCE_AT_RIM = 0.42

/** What the drops need of the frame. Lengths are in heights of the screen, y down. */
export interface LensDropletsInputs {
  /** The picture behind the lens at the pixel. */
  color: Node<'vec3'>
  /** Reads the picture elsewhere on the screen, at a mip level. */
  sampleScene: (uv: Node<'vec2'>, level: Node<'float'>) => Node<'vec3'>
  wetness: Node<'float'>
  /** A large drop's radius. */
  radius: Node<'float'>
  /** Which way is down on the screen, of length 1. */
  down: Node<'vec2'>
  /** How far the running drops have run. */
  travel: Node<'float'>
}

/** The drop that covers a pixel the most, of those tested so far. */
interface DropFound {
  /** Where the pixel is in the drop: 0 at its middle, of length 1 at its rim. */
  inDrop: Node<'vec2'>
  radius: Node<'float'>
  covered: Node<'float'>
}

/** The running drop whose stretch of a column a point is in. */
interface RunningDrop {
  present: Node<'bool'>
  seed: Node<'uint'>
  radius: Node<'float'>
  /** The point's place down the screen, the drop's, and how far above the drop (on its trail) the point is. */
  along: Node<'float'>
  dropAlong: Node<'float'>
  behind: Node<'float'>
  /** How long its trail can be, and how far along it the point is, 0 to 1. */
  trailLength: Node<'float'>
  trailShare: Node<'float'>
  /** How far the point is to the side of the drop's path. */
  side: Node<'float'>
}

/** A cell's own seed. Through a signed integer: a negative float has no defined unsigned value. */
const cellSeed = (x: Node<'float'>, y: Node<'float'>, layer: number): Node<'uint'> =>
  x
    .toInt()
    .toUint()
    .mul(uint(73856093))
    .bitXor(y.toInt().toUint().mul(uint(19349663)))
    .bitXor(uint((layer + 1) * 83492791))
    .toConst()

const random = (seed: Node<'uint'>, index: number): Node<'float'> => hash(seed.add(uint(index)))

/** Keeps a drop that covers the pixel more than the one found: its soft edge never cuts into the drop beneath. */
const keepDrop = (found: DropFound, inDrop: Node<'vec2'>, radius: Node<'float'>, share: Node<'float'>): void => {
  // Soft over a pixel and a half, and a little out of focus.
  const softness = clamp(float(1.5).div(radius.mul(screenSize.y)).add(0.04), 0.05, 0.9)
  const covered = smoothstep(softness.oneMinus(), 1, inDrop.length()).oneMinus().mul(share).toConst()

  If(covered.greaterThan(found.covered), () => {
    found.inDrop.assign(inDrop)
    found.radius.assign(radius)
    found.covered.assign(covered)
  })
}

/** Glass wets unevenly: wavers a round drop's outline, and hangs the drop below its middle. */
const wetOutline = (fromMiddle: Node<'vec2'>, seed: Node<'uint'>, down: Node<'vec2'>): Node<'vec2'> => {
  const phases = vec2(random(seed, 6), random(seed, 7)).mul(2 * Math.PI)
  const waver = sin(fromMiddle.yx.mul(2.1).add(phases)).sub(sin(phases)).mul(0.16)
  // Clamped: far below a drop its scale would come back through 0, and draw a line.
  const below = clamp(dot(fromMiddle, down), -1.5, 1.5)

  return fromMiddle
    .add(waver)
    .mul(float(1.12).sub(below.mul(0.13)))
    .toConst()
}

/** The running drop of a point's column: it clings, lets go and clings again, along a path that wanders. */
const findRunningDrop = (point: Node<'vec2'>, { radius: largeRadius, down, travel, wetness }: LensDropletsInputs): RunningDrop => {
  const along = dot(point, down).toConst()
  const across = point.x.mul(down.y).sub(point.y.mul(down.x)).toConst()
  const columnWidth = largeRadius.mul(RUNNING_COLUMN_RADII).toConst()
  const column = floor(across.div(columnWidth)).toConst()
  const columnSeed = cellSeed(column, float(0), 11)
  const steady = travel.mul(random(columnSeed, 1).mul(0.9).add(0.55)).add(random(columnSeed, 2).mul(8)).toConst()
  // Its derivative stays over 0: nearly still for a moment, never backwards.
  const run = steady.add(sin(steady.mul(17)).mul(0.055)).toConst()
  // A drop's stretch reaches below its middle, past its own front.
  const reach = largeRadius.mul(1.6)
  const index = floor(along.sub(run).sub(reach).div(RUNNING_SPACING)).add(1).toConst()
  const seed = cellSeed(column, index, 12)
  const dropAlong = run.add(index.mul(RUNNING_SPACING)).toConst()
  const behind = dropAlong.sub(along).toConst()
  const trailLength = float(RUNNING_SPACING).sub(reach)
  const wander = sin(along.mul(9).add(random(seed, 2).mul(6.3))).add(sin(along.mul(23).add(random(seed, 3).mul(6.3))).mul(0.4))
  const path = column.add(0.5).add(wander.mul(0.17)).mul(columnWidth)

  return {
    present: random(seed, 0).lessThan(wetness.mul(RUNNING_DENSITY)),
    seed,
    radius: largeRadius.mul(random(seed, 1).mul(0.45).add(0.5)).toConst(),
    along,
    dropAlong,
    behind,
    trailLength,
    trailShare: behind.div(trailLength),
    side: across.sub(path).toConst(),
  }
}

/** How much of a drop at rest at a point a running drop has taken with it, 0 to 1. */
const wipedShare = (point: Node<'vec2'>, inputs: LensDropletsInputs): Node<'float'> => {
  const { present, radius, behind, trailShare, side } = findRunningDrop(point, inputs)
  const onPath = smoothstep(radius.mul(1.1), radius.mul(1.6), side.abs()).oneMinus()
  const reached = smoothstep(radius.mul(-0.5), radius.mul(0.5), behind)
  // New drops land there in time.
  const dried = smoothstep(0.5, 0.9, trailShare)

  return onPath.mul(reached).mul(dried.oneMinus()).mul(present.select(1, 0))
}

/** One layer of drops at rest: each lands, lingers, then dries, and another lands elsewhere in its cell. */
const findRestingDrop = (found: DropFound, point: Node<'vec2'>, layer: number, inputs: LensDropletsInputs): void => {
  const { share, density, lifeSeconds } = RESTING_LAYERS[layer]!
  const largest = inputs.radius.mul(share)
  const cellSize = largest.mul(RESTING_CELL_RADII)
  const cell = floor(point.div(cellSize)).toConst()
  const seed = cellSeed(cell.x, cell.y, layer)
  const cycles = time.div(random(seed, 3).mul(0.6).add(0.7).mul(lifeSeconds)).add(random(seed, 4)).toConst()
  const age = fract(cycles).toConst()
  const lifeSeed = seed.bitXor(floor(cycles).toUint().mul(uint(2654435761))).toConst()

  If(random(lifeSeed, 0).lessThan(inputs.wetness.mul(density)), () => {
    const spread = random(lifeSeed, 5).toConst()
    const life = smoothstep(0, 0.012, age).mul(smoothstep(0.55, 1, age).oneMinus())
    // Squared: many small drops for each large one.
    const radius = largest
      .mul(mix(float(SMALLEST_SHARE), 1, spread.mul(spread)))
      .mul(life)
      .toConst()
    const middle = cell
      .add(vec2(random(lifeSeed, 1), random(lifeSeed, 2)).mul(0.5).add(0.25))
      .mul(cellSize)
      .toConst()
    const fromMiddle = point.sub(middle).div(max(radius, 1e-5)).toConst()

    // Asked at the drop's middle, so that a running drop takes it whole, and only where the drop may be.
    If(fromMiddle.length().lessThan(1.5).and(radius.greaterThan(1e-5)), () => {
      keepDrop(found, wetOutline(fromMiddle, lifeSeed, inputs.down), radius, wipedShare(middle, inputs).oneMinus())
    })
  })
}

/** The film of water right behind a running drop, drawn out thinner until it breaks. */
const findTrailFilm = (found: DropFound, { radius, along, behind, side }: RunningDrop, down: Node<'vec2'>): void => {
  const share = clamp(behind.div(radius.mul(7)), 0, 1).toConst()

  If(behind.greaterThan(radius).and(share.lessThan(1)), () => {
    const uneven = sin(along.div(radius).mul(2.3)).mul(0.14).add(1)
    const width = radius
      .mul(mix(float(0.62), 0.12, sqrt(share)))
      .mul(uneven)
      .toConst()
    const inFilm = side.div(width)

    keepDrop(
      found,
      vec2(inFilm.mul(down.y), inFilm.mul(down.x).negate()),
      width,
      smoothstep(1, 1.6, behind.div(radius)).mul(smoothstep(0.7, 1, share).oneMinus()),
    )
  })
}

/** The beads a running drop leaves on its path, which dry one by one. */
const findTrailBead = (found: DropFound, { seed, radius, along, dropAlong, trailLength, side }: RunningDrop, down: Node<'vec2'>): void => {
  const spacing = radius.mul(1.15).toConst()
  const bead = floor(along.div(spacing)).toConst()
  const beadSeed = seed.bitXor(bead.toInt().toUint().mul(uint(2654435761))).toConst()
  const beadAlong = bead.add(0.5).mul(spacing).toConst()
  const behind = dropAlong.sub(beadAlong).toConst()
  const trailShare = behind.div(trailLength)
  const dried = smoothstep(0.35, 1, trailShare.div(0.95).add(random(beadSeed, 1).mul(0.35)))
  const spread = random(beadSeed, 2).toConst()
  const beadRadius = radius
    .mul(spread.mul(spread).mul(0.36).add(0.12))
    .mul(smoothstep(0, radius.mul(3), behind))
    .mul(dried.oneMinus())
    .toConst()

  If(beadRadius.greaterThan(1e-5), () => {
    const beadSide = side.sub(random(beadSeed, 3).sub(0.5).mul(radius).mul(0.5))
    const inBead = turnedDown(beadSide.div(beadRadius), along.sub(beadAlong).div(beadRadius), down)

    keepDrop(found, wetOutline(inBead, beadSeed, down), beadRadius, float(1))
  })
}

/** A place given across and down a running drop's way, on the screen. */
const turnedDown = (across: Node<'float'>, along: Node<'float'>, down: Node<'vec2'>): Node<'vec2'> => {
  const acrossTerm = across.toConst()
  const alongTerm = along.toConst()

  return vec2(acrossTerm.mul(down.y).add(alongTerm.mul(down.x)), alongTerm.mul(down.y).sub(acrossTerm.mul(down.x))).toConst()
}

/** The running drop at a pixel, if any, and what it leaves behind. */
const findRunning = (found: DropFound, point: Node<'vec2'>, inputs: LensDropletsInputs): void => {
  const drop = findRunningDrop(point, inputs)
  const { down } = inputs

  // Nothing of a drop reaches further to the side of its path than the drop: most of a column is skipped.
  If(drop.present.and(drop.side.abs().lessThan(drop.radius.mul(1.1))), () => {
    findTrailFilm(found, drop, down)
    findTrailBead(found, drop, down)
    // Round in front, half as long again behind, where it narrows.
    const ahead = drop.behind.div(drop.radius).negate().toConst()
    const narrowing = clamp(ahead.negate(), 0, 1.5).mul(0.42).add(1)

    keepDrop(found, turnedDown(drop.side.div(drop.radius).mul(narrowing), max(ahead, ahead.div(1.5)), down), drop.radius, float(1))
  })
}

/**
 * The picture through a wet lens. A drop is a lens of a very short focal length: it shows the whole scene, upside down and
 * tiny, a bead as much as a large drop.
 * @internal
 */
export const createLensDropletsNode = (inputs: LensDropletsInputs): Node<'vec3'> =>
  Fn(() => {
    const result = vec3(inputs.color).toVar()
    const aspect = screenSize.x.div(screenSize.y)
    // From the middle of the screen, about which the drops' way down turns as the camera rolls.
    const point = vec2(screenUV.x.sub(0.5).mul(aspect), screenUV.y.sub(0.5)).toConst()
    const found: DropFound = { inDrop: vec2(0).toVar(), radius: float(1).toVar(), covered: float(0).toVar() }

    findRunning(found, point, inputs)
    for (let layer = 0; layer < RESTING_LAYERS.length; layer++) findRestingDrop(found, point, layer, inputs)

    If(found.covered.greaterThan(0), () => {
      const squared = min(dot(found.inDrop, found.inDrop), 1).toConst()
      const bend = mix(float(0.55), 1, squared).mul(BEND_AT_RIM).toConst()
      const seen = point.sub(found.inDrop.mul(bend.add(found.radius)))
      const uv = vec2(seen.x.div(aspect), seen.y).add(0.5)
      // Nothing is known past the screen's edges: the picture is mirrored there.
      const mirrored = uv.abs().sub(1).abs().oneMinus().abs()
      // The scene shrinks into the drop: the level whose texels are about a pixel wide there.
      const level = max(log2(bend.div(found.radius)).sub(0.4), 0)
      const transmittance = mix(float(TRANSMITTANCE), TRANSMITTANCE_AT_RIM, smoothstep(0.55, 1, squared))

      result.assign(mix(result, inputs.sampleScene(mirrored, level).mul(transmittance), found.covered))
    })

    return result
  })()
