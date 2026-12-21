/** What `buildLightningChannel` takes. */
export interface LightningChannelOptions {
  /** Seeds the bolt's path and branches: the same seed draws the same bolt. */
  seed: number
  /** How high the bolt starts above the ground it strikes, metres: the clouds' base. */
  heightMeters: number
  /** How far below that ground the trunk runs on, metres, so it meets ground a little higher than sampled rather than stop above it. Default: 30. */
  belowGroundMeters?: number
}

/** A bolt's segments, in metres east, north and up from the point it strikes. */
export interface LightningChannel {
  /** Six numbers a segment: its start and end. */
  positions: Float32Array
  /** A segment's width, metres: the trunk's widest at the top, the branches' narrower. */
  widthsMeters: Float32Array
  /** How bright a segment glows, 0 to 1: 1 on the trunk, less out along the branches. */
  strengths: Float32Array
  segmentCount: number
}

/** Levels of midpoint splits: the trunk has 2 ** levels segments, a branch 2 ** `BRANCH_LEVELS`. */
const TRUNK_LEVELS = 7
const BRANCH_LEVELS = 5
/** The most branches a bolt forks into. */
const MOST_BRANCHES = 7
const FEWEST_BRANCHES = 3
/** The largest sideways jog of the first split, as a share of the segment it splits, and how it shrinks at each level. */
const FIRST_JOG_SHARE = 0.22
const JOG_DECAY = 0.56
/** The trunk's width at the top, metres (a channel a few centimetres across glows over metres). */
const TRUNK_WIDTH_METERS = 6
const BRANCH_WIDTH_SHARE = 0.45
const BRANCH_STRENGTH = 0.55

/**
 * The most segments a channel has, which `LightningBolt` holds room for.
 *
 * @internal
 */
export const LIGHTNING_CHANNEL_SEGMENT_CAPACITY = 2 ** TRUNK_LEVELS + MOST_BRANCHES * 2 ** BRANCH_LEVELS

/** Mulberry32: small, fast and the same everywhere, so a seed draws the same bolt. */
const createRandom = (seed: number): (() => number) => {
  let state = Math.imul(seed, 0x9e3779b1) >>> 0 || 1

  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = state

    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)

    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
}

/** A path being split: its points as x, y, z triples, the lowest a point may sink, and the bolt's random numbers. */
interface ChannelPath {
  points: Float64Array
  lowestMeters: number
  random: () => number
}

/** Splits `path` between its points `first` and `last` by midpoint displacement. */
const displaceMidpoints = (path: ChannelPath, first: number, last: number, jogMeters: number): void => {
  const { points, lowestMeters, random } = path

  if (last - first < 2) return

  const middle = (first + last) >> 1
  // A split a little off the middle keeps sharp elbows in the small forks as in the trunk.
  const along = (middle - first) / (last - first) + 0.18 * (random() - 0.5)

  for (let axis = 0; axis < 3; axis++) {
    const start = points[first * 3 + axis]!
    const end = points[last * 3 + axis]!
    // Mostly sideways: a channel wanders across more than it climbs.
    const jog = (random() - 0.5) * jogMeters * (axis === 2 ? 0.4 : 1)

    points[middle * 3 + axis] = start + (end - start) * along + jog
  }

  points[middle * 3 + 2] = Math.max(points[middle * 3 + 2]!, lowestMeters)
  displaceMidpoints(path, first, middle, jogMeters * JOG_DECAY)
  displaceMidpoints(path, middle, last, jogMeters * JOG_DECAY)
}

/**
 * A cloud-to-ground bolt's channel: a trunk that zigzags down from the clouds' base to the point it strikes (and a little
 * below, `belowGroundMeters`), and a few branches that fork from its upper part and die out in the air. Midpoint
 * displacement, seeded, so the same seed draws the same bolt; at most 352 segments.
 *
 * @example
 * import { buildLightningChannel } from '@earthkit/weather'
 *
 * const bolt = buildLightningChannel({ seed: 7, heightMeters: 1500 })
 * console.log(bolt.segmentCount, bolt.positions.slice(0, 6))
 */
export const buildLightningChannel = ({ seed, heightMeters, belowGroundMeters = 30 }: LightningChannelOptions): LightningChannel => {
  if (!(Number.isFinite(heightMeters) && heightMeters > 0)) {
    throw new Error(`buildLightningChannel: heightMeters must be over 0 (the clouds' base above the ground), got ${String(heightMeters)}.`)
  }

  const random = createRandom(seed)
  const positions = new Float32Array(LIGHTNING_CHANNEL_SEGMENT_CAPACITY * 6)
  const widthsMeters = new Float32Array(LIGHTNING_CHANNEL_SEGMENT_CAPACITY)
  const strengths = new Float32Array(LIGHTNING_CHANNEL_SEGMENT_CAPACITY)
  let segmentCount = 0
  // A branch tapers and fades towards its end; the trunk does neither.
  const addPath = (
    points: Float64Array,
    pointCount: number,
    { widthMeters, strength, taper }: { widthMeters: number; strength: number; taper: boolean },
  ): void => {
    for (let index = 0; index < pointCount - 1; index++) {
      for (let value = 0; value < 6; value++) positions[segmentCount * 6 + value] = points[index * 3 + value]!

      const share = taper ? 1 - index / (pointCount - 1) : 1

      widthsMeters[segmentCount] = widthMeters * (0.35 + 0.65 * share)
      strengths[segmentCount] = strength * (0.3 + 0.7 * share)
      segmentCount++
    }
  }

  const trunkPoints = 2 ** TRUNK_LEVELS + 1
  const trunk = new Float64Array(trunkPoints * 3)
  const lengthMeters = heightMeters + belowGroundMeters

  // The channel leaves the cloud up to a third of its height off to the side of where it strikes.
  trunk[0] = (random() - 0.5) * 0.6 * heightMeters
  trunk[1] = (random() - 0.5) * 0.6 * heightMeters
  trunk[2] = heightMeters
  trunk[trunkPoints * 3 - 1] = -belowGroundMeters
  displaceMidpoints({ points: trunk, lowestMeters: -belowGroundMeters, random }, 0, trunkPoints - 1, FIRST_JOG_SHARE * lengthMeters)
  addPath(trunk, trunkPoints, { widthMeters: TRUNK_WIDTH_METERS, strength: 1, taper: false })

  const branchCount = FEWEST_BRANCHES + Math.floor(random() * (MOST_BRANCHES - FEWEST_BRANCHES + 1))
  const branchPoints = 2 ** BRANCH_LEVELS + 1
  const branch = new Float64Array(branchPoints * 3)

  for (let index = 0; index < branchCount; index++) {
    // From the trunk's upper two thirds, down and outwards, dying out well above the ground.
    const from = Math.floor(random() * (trunkPoints * 0.65))
    const fromHeight = trunk[from * 3 + 2]!
    const reachMeters = (0.15 + 0.3 * random()) * heightMeters
    const heading = random() * 2 * Math.PI
    const drop = 0.4 + 0.5 * random()

    for (let axis = 0; axis < 3; axis++) branch[axis] = trunk[from * 3 + axis]!

    branch[branchPoints * 3 - 3] = branch[0]! + Math.sin(heading) * reachMeters
    branch[branchPoints * 3 - 2] = branch[1]! + Math.cos(heading) * reachMeters
    branch[branchPoints * 3 - 1] = Math.max(fromHeight - drop * reachMeters, heightMeters * 0.1)
    displaceMidpoints({ points: branch, lowestMeters: heightMeters * 0.05, random }, 0, branchPoints - 1, FIRST_JOG_SHARE * reachMeters)
    addPath(branch, branchPoints, { widthMeters: TRUNK_WIDTH_METERS * BRANCH_WIDTH_SHARE, strength: BRANCH_STRENGTH, taper: true })
  }

  return { positions, widthsMeters, strengths, segmentCount }
}
