import type { Node, UniformNode } from 'three/webgpu'
import { CLOUD_ASYMMETRY, WGS84_EQUATORIAL_RADIUS_METERS, WGS84_POLAR_RADIUS_METERS } from './shell.js'
import type { Vector3 } from 'three'
import { dot, float, max, pow, smoothstep, sqrt, uniform, vec3 } from 'three/tsl'
import { henyeyGreenstein } from '@earthkit/globe/nodes'

/**
 * The single-scattering albedo of cloud droplets in visible light: almost no absorption.
 *
 * @internal
 */
export const CLOUD_ALBEDO = 0.95
/**
 * The forward lobe's asymmetry for the light through thin cloud seen against the sun (its silver lining).
 *
 * @internal
 */
export const FORWARD_ASYMMETRY = 0.6
/**
 * How fast the clouds reshape: about once in the time the wind takes to cross four of the largest.
 *
 * @internal
 */
export const EVOLUTION_RATE = 0.25
/**
 * The evolution wraps after this many noise cells, keeping float32 precision (a jump every few days at 20 m/s).
 *
 * @internal
 */
export const EVOLUTION_PERIOD = 256
/** How many of its tiles the shape noise moves per cell of evolution, and the cells' texture against it: whole tiles a period, so the wrap shows no jump. @internal */
export const VOLUME_EVOLUTION_SHARE = 0.5
/** @internal */
export const HEAPED_CELL_EVOLUTION_SHARE = 0.5
/**
 * How far the weather noise spreads the coverage either way around its mean.
 *
 * @internal
 */
export const WEATHER_CONTRAST = 1.6
/**
 * Each octave of the clouds' noise against the one before: over a half, ragged edges and small clouds that show up close.
 *
 * @internal
 */
export const CLOUD_PERSISTENCE = 0.62
/**
 * The clouds' soft edge in noise units, with all their octaves drawn and with none (far away).
 *
 * @internal
 */
export const RESOLVED_EDGE_WIDTH = 0.03
/** @internal */
export const UNRESOLVED_EDGE_WIDTH = 0.2
/**
 * Share of a top lit at a low sun that the clouds' lumps, which a flat shell does not draw, catch anyway: their
 * flanks face the sun, so clouds stay bright towards sunset instead of fading with the sun's height.
 *
 * @internal
 */
const LUMP_LIGHT_SHARE = 0.35

/**
 * Scales the summed noise so that its spread matches `COVERAGE_NOISE_SPREAD`: three's Perlin noise mostly stays within
 * ±0.5, and octaves halving in amplitude narrow it further.
 *
 * @internal
 */
export const NOISE_GAIN = 1.25
/**
 * The noise skips octaves whose wavelength is under this many pixels: they would only shimmer.
 *
 * @internal
 */
export const SMALLEST_OCTAVE_PIXELS = 3
/**
 * Without an atmosphere: the clouds' colour from above and below, as a share of white.
 *
 * @internal
 */
export const UNLIT_TOP = 0.95
/** @internal */
export const UNLIT_BASE = 0.6

/**
 * Sets `target` to one over the radii (`power` 1) or their squares (2) of the ellipsoid lifted by `altitudeKilometers`.
 *
 * @internal
 */
export const setInverseRadii = (target: Vector3, altitudeKilometers: number, power: number): void => {
  const equatorial = WGS84_EQUATORIAL_RADIUS_METERS / 1000 + altitudeKilometers
  const polar = WGS84_POLAR_RADIUS_METERS / 1000 + altitudeKilometers

  target.set(1 / equatorial ** power, 1 / equatorial ** power, 1 / polar ** power)
}

/**
 * Heights above the clouds' top over which the overcast they set fades out, metres: gone by a low orbit's view.
 *
 * @internal
 */
export const OVERCAST_FADE_START_METERS = 20_000
/** @internal */
export const OVERCAST_FADE_END_METERS = 200_000

/**
 * Frames drawn after the view, the settings or the scene change, for the clouds rebuilt from the frames before to
 * converge: what the history still holds of the old view fades by `CLOUD_HISTORY_WEIGHT` each frame, under 3 % after these.
 *
 * @internal
 */
export const SETTLE_FRAMES = 32

/**
 * How much of a cloud's dome is lit as its top, by its density there: over 1 / this, all of it.
 *
 * @internal
 */
export const DOME_TOP_LIGHT_GAIN = 1.5
/**
 * The finest detail `reflectionRadiance` keeps, as a share of the distance to the clouds.
 *
 * @internal
 */
export const REFLECTION_DETAIL_SHARE = 0.004
/**
 * One over the WGS84 ellipsoid's radii, per kilometre: the ground `reflectionRadiance` lets no ray through.
 *
 * @internal
 */
export const GROUND_INVERSE_RADII = vec3(1000 / WGS84_EQUATORIAL_RADIUS_METERS, 1000 / WGS84_EQUATORIAL_RADIUS_METERS, 1000 / WGS84_POLAR_RADIUS_METERS)
/**
 * The share of a light from `cosine` (against the vertical) that a cloud's top catches: its flat share, plus what its
 * lumps facing the light catch at a low angle (`LUMP_LIGHT_SHARE`).
 *
 * @internal
 */
export const lightOnTop = (cosine: Node<'float'>): Node<'float'> => {
  return max(cosine, 0)
    .mul(1 - LUMP_LIGHT_SHARE)
    .add(smoothstep(-0.05, 0.15, cosine).mul(LUMP_LIGHT_SHARE)) as unknown as Node<'float'>
}

/**
 * What the volumetric march finds along a pixel's ray (`CloudMarch.marchVolume`): shader variables.
 *
 * @internal
 */
export interface CloudVolume {
  /** The light it scatters towards the camera, premultiplied. */
  radiance: Node<'vec3'>
  /** The share of what is behind it that it lets through. */
  transmittance: Node<'float'>
  /** The mean distance of its light, kilometres: where it is hazed from. */
  distanceKilometers: Node<'float'>
  /** How far the cloud a pixel mostly shows is, kilometres: where half of what is behind stops coming through, or its last cloud. */
  seenKilometers: Node<'float'>
}

/**
 * The layer's clouds over a point of the volume (`CloudShading.volumeEnvelope`): shader values.
 *
 * @internal
 */
export interface CloudEnvelope {
  /** The share of the sky the clouds cover, 0 to 1: the 3D shape noise's for stratus, the cells' for heaped clouds. */
  coverage: Node<'float'>
  /** How high the clouds may rise, as a share of the thickness. */
  top: Node<'float'>
  /** How heaped they are, 0 (stratus) to 1 (cumulus). */
  heaping: Node<'float'>
  /** How lumpy rather than smooth: 0 for stratus, 1 from stratocumulus up. */
  lumpiness: Node<'float'>
  /** How much the detail noise carves them, 0 (not at all) to 1. */
  carving: Node<'float'>
  /** Up at the point, in the drifted noise: the cells are read down their columns, at the layer's base. */
  upNoise: Node<'vec3'>
  /** How deep inside its cloud the point is, kilometres, from a field that knows its clouds' shapes. */
  insideKilometers?: Node<'float'>
}

/**
 * Under this thickness the layer is a sheet, never a volume, kilometres.
 *
 * @internal
 */
export const VOLUME_SMALLEST_THICKNESS_KILOMETERS = 0.1
/**
 * The volume's first steps against its mean step, at most: the steps lengthen from there to 2 - this at the far end.
 *
 * @internal
 */
export const VOLUME_NEAR_STEP_SHARE = 0.3
/**
 * The longest step the volume's march starts from near the camera, kilometres: about what they are looking up or down through the layer. Longer
 * when looking level, they shaded the cloud around the camera in lines along the horizon.
 *
 * @internal
 */
export const VOLUME_NEAR_STEP_KILOMETERS = 0.02
/**
 * The volume's steps along a short ray are about this long at least, kilometres, and at least this many.
 *
 * @internal
 */
export const VOLUME_SHORTEST_STEP_KILOMETERS = 0.08
/** @internal */
export const VOLUME_FEWEST_STEPS = 24
/**
 * The first stretch of a ray through the volume, kilometres, which takes all of the quality's steps. Past it more steps follow, even ones, as
 * long as the volume's whole reach over the quality's steps: spread over one long ray, they left the clouds nearby ragged.
 *
 * @internal
 */
export const VOLUME_NEAR_STRETCH_KILOMETERS = 50
/** The longest gap between two reads of the weather and the clouds' type along the volume's rays, kilometres. @internal */
export const VOLUME_LONGEST_WEATHER_GAP_KILOMETERS = 25
/**
 * Through clear air the volume's march strides this many steps at a time, after this many clear steps in a row.
 *
 * @internal
 */
export const VOLUME_CLEAR_STRIDE = 3
/** @internal */
export const VOLUME_CLEAR_STEPS_BEFORE_STRIDE = 2
/**
 * Inside a cloud each step is cut into this many, where it is longer than `VOLUME_LONGEST_CLOUD_STEP_KILOMETERS`: level with
 * the clouds steps grow past half a kilometre, and whole ones drew fur along their edges.
 *
 * @internal
 */
export const VOLUME_CLOUD_STEP_PARTS = 4
/** @internal */
export const VOLUME_LONGEST_CLOUD_STEP_KILOMETERS = 0.1
/** The most parts along a ray: past them (a long way through thin cloud) steps are whole again, so the ray still reaches its end. @internal */
export const VOLUME_MOST_CLOUD_STEP_PARTS = 48
/**
 * Iterations past the most steps and parts, for the steps back where a stride lands in a cloud.
 *
 * @internal
 */
export const VOLUME_STEP_BACK_BUDGET = 24
/**
 * The march ends once this little of the light from behind gets through.
 *
 * @internal
 */
export const VOLUME_OPAQUE_TRANSMITTANCE = 0.01
/**
 * Octaves of the clouds' noise that set the volume's envelope (20 to 5 km with the default size); the 3D noise does the rest.
 *
 * @internal
 */
export const VOLUME_CLOUD_OCTAVES = 3
/**
 * The tiles of the shape noise (lumps of about 1.5 km down to 375 m) and of the detail noise (375 m down to 90 m), kilometres.
 *
 * @internal
 */
export const VOLUME_SHAPE_TILE_KILOMETERS = 6
/** @internal */
export const VOLUME_DETAIL_TILE_KILOMETERS = 1.5
/**
 * How fast the density rises from the shape noise's threshold to the densest cloud.
 *
 * @internal
 */
export const VOLUME_DENSITY_CONTRAST = 4
/**
 * How far the detail noise eats into a heaped cloud's edges, in densities (`cloudAt`, 1 the densest): taken before the
 * density saturates, so it tears the outline instead of nibbling a hard one.
 *
 * @internal
 */
export const VOLUME_DETAIL_EROSION = 1.8
/** The share of the detail noise that only adds cloud back: the rest erodes, so the cover shrinks a little. @internal */
export const VOLUME_DETAIL_FLOOR = 0.15
/** The mean of the detail noise, which its finer read fades to. @internal */
export const DETAIL_NOISE_MEAN = 0.5
/**
 * A second, finer read of the detail noise near the camera (75 m down to 19 m), kilometres, and how far it eats either way.
 *
 * @internal
 */
export const VOLUME_FINE_TILE_KILOMETERS = 0.3
/** @internal */
export const VOLUME_FINE_EROSION = 1.6
/** How far the coarser noise bends the finer one, kilometres: round cells drawn out into wisps. @internal */
export const VOLUME_FINE_WARP_KILOMETERS = 0.12
/** Deeper inside a cloud than this, in densities, the detail noise could not show: it is not read. @internal */
export const VOLUME_DETAIL_REACH = 1 + VOLUME_DETAIL_EROSION * (1 - VOLUME_DETAIL_FLOOR) + VOLUME_FINE_EROSION * (1 - DETAIL_NOISE_MEAN)
/** How much light the creases of the detail noise lose, and its bumps gain, per density of relief. @internal */
export const VOLUME_CREASE_SHADE = 0.8
/** The density at the very edge of a cloud, against a straight rise. @internal */
export const VOLUME_EDGE_DENSITY = 0.3
/**
 * The detail noise turns from wisps at a cloud's base to billows by one over this share of its top's height.
 *
 * @internal
 */
export const VOLUME_BILLOW_RISE = 3
/**
 * How much denser the volume is than the far layer's optical depth over the same thickness: about 100 through a
 * 1.5 km cumulus, as real ones are, so its bases shade grey-blue under bright tops (the far layer keeps its calibration).
 * The sun's and Moon's path past the light steps divides by it near the tops, to keep them as white as the far layer's.
 *
 * @internal
 */
export const VOLUME_EXTINCTION_SCALE = 3
/**
 * How fast Beer-powder fades with the cloud's local density: 1 - e^(-scale × density) at a step.
 *
 * @internal
 */
export const VOLUME_POWDER_DENSITY_SCALE = 4.3

/**
 * The mean of the Beer-powder over the light a thick cloud reflects from its rounded top (seen from above under an
 * overhead sun, where it applies in full), for a `densityScale`: modelled by a march down columns of the volume under a
 * full cover, over the shape noise (0.78 at 0.5, 0.67 at 1, 0.54 at 2), within 3 %. Its thin, wispy top weighs more than
 * its saturated core.
 *
 * @internal
 */
export const cloudPowderMean = (densityScale: number): number => {
  return 0.67 * Math.max(densityScale, 0.05) ** -0.26
}
/**
 * Stratus' base fades in over this share of the thickness.
 *
 * @internal
 */
export const STRATUS_BASE_SOFTNESS = 0.06

/**
 * A heaped cloud's cell: the tile of the cells' texture, kilometres (clouds up to about 3 km across), and how far over the cover's threshold a
 * cell's core is, as a share of all columns.
 *
 * @internal
 */
export const HEAPED_CELL_TILE_KILOMETERS = 12
/** @internal */
export const HEAPED_CELL_SOFTNESS = 0.45
/**
 * How deep under its surface a heaped cloud is at its densest, kilometres, and how dense a cell's core is from its flanks alone.
 *
 * @internal
 */
export const HEAPED_EDGE_KILOMETERS = 0.15
/** @internal */
export const HEAPED_FLANK_DENSITY = 5
/** How high a heaped cell's edge stands against its core, stratocumulus and cumulus. @internal */
export const STRATOCUMULUS_LOWEST_TOP = 0.7
/** @internal */
export const CUMULUS_LOWEST_TOP = 0.15
/**
 * Heaped clouds' billows: the shape noise's tile for them, kilometres, no part of the cells' so the two never repeat together (lumps of about 1 km down to 60 m), and how far they push the
 * surface, in densities, at the base and at the head: a smooth underside under a cauliflower head.
 *
 * @internal
 */
export const HEAPED_BILLOW_TILE_KILOMETERS = 4.3
/** @internal */
export const HEAPED_BASE_BILLOWS = 1.5
/** @internal */
export const HEAPED_TOP_BILLOWS = 6
/** How far outside a cell its billows still reach, in the cell's strength. @internal */
export const HEAPED_BILLOW_REACH = 0.25
/** Noise fades out once a pixel or a step spans more than this share of its tile: finer, it would only shimmer. @internal */
export const NOISE_FADE_TILE_SHARE = 0.15
/**
 * How much of its height a cell's column is read straight down: the rest moves through the noise as it rises, so its
 * sides bulge and lean rather than stand as walls.
 *
 * @internal
 */
export const VOLUME_CELL_VERTICALITY = 0.75

/** A heaped cloud's base sits up to this share of its top's height higher at its edge than in its core: nearly flat, no two exactly in line. @internal */
export const VOLUME_BASE_LIFT = 0.05

/** The shape noise's mean over the stretched texture. @internal */
export const SHAPE_NOISE_MEAN = 0.56
/**
 * The volume's cover at the layer's cloud edge, and how fast it grows inwards (and shrinks outwards) per
 * `COVERAGE_NOISE_SPREAD` of the clouds' noise over its threshold.
 *
 * @internal
 */
export const VOLUME_EDGE_COVERAGE = 0.45
/** Under this cover hardly a cloud is left, of any type: the step is skipped. @internal */
export const VOLUME_SMALLEST_COVERAGE = 0.03
/** @internal */
export const VOLUME_COVERAGE_GAIN = 1
/**
 * The most cover in a cumulus field's core, so single clouds keep clear sky between them, and what it grows to under a full `coverage`.
 *
 * @internal
 */
export const VOLUME_HEAPED_MOST_COVERAGE = 0.38
/** @internal */
export const VOLUME_OVERCAST_MOST_COVERAGE = 0.7
/**
 * The share of the thickness the clouds' tops reach at a heaping (0 stratus, 0.5 stratocumulus, 1 cumulus): a fifth for
 * stratus, about two fifths for stratocumulus, all of it for cumulus.
 *
 * @internal
 */
export const heapedTop = (heaping: Node<'float'>): Node<'float'> => {
  return heaping
    .mul(heaping)
    .mul(1 - STRATUS_TOP_SHARE)
    .add(STRATUS_TOP_SHARE) as unknown as Node<'float'>
}
/**
 * `heapedTop` on the CPU.
 *
 * @internal
 */
export const heapedTopShare = (heaping: number): number => {
  return STRATUS_TOP_SHARE + (1 - STRATUS_TOP_SHARE) * heaping * heaping
}
/** @internal */
const STRATUS_TOP_SHARE = 0.2

/**
 * With `cloudType: 'varied'`, the regions of one type against `weatherSizeMeters`, how sharply the types part, and the
 * heaping at the noise's mean: above stratocumulus' half, so heaped clouds are the most common and flat decks the rarest.
 *
 * @internal
 */
export const HEAPING_REGION_SHARE = 0.5
/** @internal */
export const HEAPING_CONTRAST = 3
/** @internal */
export const HEAPING_MEAN = 0.9
/**
 * Stratus: the share of its top from which its profile narrows, the floor its shape noise is pressed to, its cover's gain, and its erosion against cumulus'.
 *
 * @internal
 */
export const STRATUS_TOP_NARROWING = 0.7
/** @internal */
export const STRATUS_SHAPE_FLOOR = 0.6
/** @internal */
export const STRATUS_COVERAGE_GAIN = 3
/** @internal */
export const STRATUS_EROSION_SHARE = 0.25
/**
 * The clouds' lowest tops, a third of `COVERAGE_NOISE_SPREAD` outside the layer's cloud edge, as a share of the thickness, and how fast they rise inwards.
 *
 * @internal
 */
export const VOLUME_LOWEST_TOP = 0.35
/** @internal */
export const VOLUME_TOP_GAIN = 1.5
/**
 * The clouds' mean density below their top, against their densest: what light crosses on its way down. Stratus' goes as the square of its
 * cover (measured on the raw shape noise, not on stratus itself); heaped clouds' were measured on `heapedDensity` over the real noise, and
 * go as the cover in stratocumulus and as its power `CUMULUS_MEAN_DENSITY_POWER` in cumulus, within 0.05 over the covers they reach, from 0.4 up.
 *
 * @internal
 */
export const VOLUME_MEAN_DENSITY = 0.75
/** @internal */
export const STRATOCUMULUS_MEAN_DENSITY = 0.67
/** @internal */
export const CUMULUS_MEAN_DENSITY = 0.83
/** @internal */
export const CUMULUS_MEAN_DENSITY_POWER = 1.7
/**
 * The longest path the light takes through a cloud to a point in it, kilometres: at a low light, it comes in through the
 * cloud's flank rather than down its column.
 *
 * @internal
 */
export const VOLUME_LONGEST_LIGHT_PATH_KILOMETERS = 1.5
/** @internal */
export const VOLUME_LOWEST_LIGHT_COSINE = 0.05
/**
 * A loop's iteration count as a uniform rather than a constant, so that shader compilers do not unroll the loop (and
 * copy its body, inlined noise calls included, once per iteration). The loops end on their own conditions.
 *
 * @internal
 */
export const loopBound = (count: number): UniformNode<'int', number> => {
  return uniform(count, 'int') as unknown as UniformNode<'int', number>
}

/**
 * The steps towards the sun from each lit point in the volume, each `LIGHT_STEP_GROWTH` times longer than the one before
 * (geometric steps along the ray, as in lightweightvk_ai). Three with these lengths light as sixteen do within 2 %, as six
 * of 1.9 did; two and four come out too dark (docs/spike/SPIKE.md, "Clouds: the volume's light").
 *
 * @internal
 */
export const LIGHT_STEPS = 3
/** @internal */
const LIGHT_STEP_GROWTH = 3.6

/** @internal */
const VOLUME_LIGHT_MARCH_KILOMETERS = 2.5

/**
 * Where the light march's step `index` starts, kilometres from the lit point: geometric spacing, the same at any distance
 * from the camera (fewer steps past 12 km drew a sharp line where the light changed).
 *
 * @internal
 */
export const lightStepStartKilometers = (index: number): number => {
  return (VOLUME_LIGHT_MARCH_KILOMETERS * (LIGHT_STEP_GROWTH ** index - 1)) / (LIGHT_STEP_GROWTH ** LIGHT_STEPS - 1)
}

/**
 * The light march stops past this optical depth towards the sun (under 2 % of the first octave gets through), and skips steps that add under this share of the light.
 *
 * @internal
 */
export const VOLUME_OPAQUE_LIGHT_DEPTH = 4
/** As `VOLUME_OPAQUE_LIGHT_DEPTH`, for single heaped clouds, whose shade is their steps' alone. @internal */
export const HEAPED_OPAQUE_LIGHT_DEPTH = 24
/** How much of each light step a pixel's own read moves along: all of it left grain on clouds close by. @internal */
export const HEAPED_LIGHT_JITTER = 0.6
/** The most optical depth a heaped cloud's shade counts: past a few, light diffuses round rather than through, which keeps the shaded side grey-blue. @internal */
export const HEAPED_DEEPEST_SHADE = 30
/** As `VOLUME_BASE_SKY_SHARE`, for single heaped clouds, open to the sky on their sides. @internal */
export const HEAPED_BASE_SKY_SHARE = 0.4
/** The density that dims the skylight on its way into a single heaped cloud, against the densest: most of it comes in by the nearest side. @internal */
export const HEAPED_SKY_DENSITY = 0.08
/** How much of `VOLUME_CREASE_SHADE` heaped clouds take: their billows shade themselves. @internal */
export const HEAPED_CREASE_SHARE = 0.5
/** @internal */
export const VOLUME_FAINTEST_STEP = 1e-3
/**
 * The share of the sunlight and skylight the ground reflects up into the clouds' bases: a mean over land and sea (0.06
 * to 0.25), halved for the ground the clouds shade.
 *
 * @internal
 */
export const VOLUME_GROUND_ALBEDO = 0.08
/**
 * The skylight a cloud's base gets against its top.
 *
 * @internal
 */
export const VOLUME_BASE_SKY_SHARE = 0.2
/**
 * How much of the cloud's optical depth above a point dims the skylight there (it comes from all around, not only from above).
 *
 * @internal
 */
export const VOLUME_SKY_DEPTH_SCALE = 0.5
/**
 * Without an atmosphere: the light on the volume, from overhead and from the sky.
 *
 * @internal
 */
export const UNLIT_VOLUME_SUN = 4
/** @internal */
export const UNLIT_VOLUME_SKY = 2
/**
 * Light scattered many times through a cloud (Wrenninge's octaves): each octave a share of the light, through a share
 * of the optical depth, with a share of the phase function's asymmetry.
 *
 * @internal
 */
export const MULTIPLE_SCATTERING_OCTAVES: readonly { share: number; depthScale: number; asymmetryScale: number }[] = [
  { share: 1, depthScale: 1, asymmetryScale: 1 },
  { share: 0.7, depthScale: 0.5, asymmetryScale: 0.5 },
  { share: 0.49, depthScale: 0.25, asymmetryScale: 0.25 },
  { share: 0.34, depthScale: 0.125, asymmetryScale: 0.125 },
]
/**
 * The lobes of the droplets' phase function (lightweightvk_ai's fit): forward, back, and a narrow forward one that
 * makes the silver lining of thin cloud against the sun. Each octave scales their asymmetries.
 *
 * @internal
 */
const PHASE_LOBES: readonly { share: number; asymmetry: number }[] = [
  { share: 0.5, asymmetry: 0.8 },
  { share: 0.4, asymmetry: -0.25 },
  { share: 0.1, asymmetry: 0.97 },
]

/**
 * How much of the optical depth dims the light scattered past the octaves: it reaches deeper than the last octave, not as deep as light through clear air, so cores shade themselves.
 *
 * @internal
 */
export const REMAINING_SCATTERING_DEPTH_SCALE = 1 / 4

/** @internal */
const remainingScatteringShare = (): number => {
  const phase = (cosine: number, asymmetry: number): number =>
    (1 - asymmetry * asymmetry) / (4 * Math.PI * (1 + asymmetry * asymmetry - 2 * asymmetry * cosine) ** 1.5)
  // Straight down, against an overhead sun: the view and the light cross the same optical depth t, so each octave adds
  // its share and phase times the integral of e^-t e^(-depthScale t), 1 / (1 + depthScale).
  const octaves = MULTIPLE_SCATTERING_OCTAVES.reduce((sum, { share, depthScale, asymmetryScale }) => {
    const backPhase = PHASE_LOBES.reduce((lobes, lobe) => lobes + lobe.share * phase(-1, lobe.asymmetry * asymmetryScale), 0)

    return sum + (share * backPhase) / (1 + depthScale)
  }, 0)

  return Math.max(1 / Math.PI - octaves, 0) * (1 + REMAINING_SCATTERING_DEPTH_SCALE) * 4 * Math.PI
}

/**
 * The share of that light, isotropic: what the octaves leave out of a thick cloud's reflection. Set so that a thick cloud
 * seen from straight above under an overhead sun reflects as the far layer does (a white diffuser, `CLOUD_ALBEDO / π`
 * of the irradiance): the four octaves alone give under a third of that, and the volume drew grey against the layer.
 *
 * @internal
 */
export const REMAINING_SCATTERING_SHARE = remainingScatteringShare()

/**
 * The droplets' phase function as Henyey-Greenstein lobes (`PHASE_LOBES`), their asymmetries scaled by `asymmetryScale`.
 *
 * @internal
 */
export const cloudPhase = (cosine: Node<'float'>, asymmetryScale: number): Node<'float'> => {
  let sum: Node<'float'> = float(0)

  for (const { share, asymmetry } of PHASE_LOBES) {
    sum = sum.add(henyeyGreenstein(cosine, asymmetry * asymmetryScale).mul(share)) as unknown as Node<'float'>
  }

  return sum
}

/**
 * How fast a far cloud's dome rises from its edge, against the noise's margin over the cover's threshold: full height two
 * thirds of the spread inside the edge, so the height keeps varying through most of a cloud.
 *
 * @internal
 */
export const DOME_RISE_GAIN = 1.5

/**
 * The share of a far cloud's density its dome keeps at least as its height, so the soft edge where the dome starts at 0
 * still stands tens of metres over the base and the steps through the thickness find it.
 *
 * @internal
 */
export const DOME_EDGE_HEIGHT_SHARE = 0.25

/**
 * How far apart the domes' normal reads their heights: this many pixels, kept between the shortest and longest
 * kilometres, so the slopes are the lumps the pixel resolves and not a pixel's grain.
 *
 * @internal
 */
export const HEIGHT_FIELD_NORMAL_PIXELS = 2
/** @internal */
export const HEIGHT_FIELD_NORMAL_SHORTEST_KILOMETERS = 0.2
/** @internal */
export const HEIGHT_FIELD_NORMAL_LONGEST_KILOMETERS = 4

/**
 * Octaves of the clouds' noise the steps through the thickness search with (20 to 5 km with the default size): the
 * cloud's outline at a slant. The fine octaves are read once, where the search ends.
 *
 * @internal
 */
export const MARCH_SEARCH_OCTAVES = 3
/**
 * The density drawn where the search ends is at least this share of the coarse density found there: the fine octaves
 * may thin a cloud's edge, not open a hole the search has already closed (the clouds behind are not searched).
 *
 * @internal
 */
export const MARCH_SEARCH_DENSITY_FLOOR = 0.5

/**
 * Below this density the steps through the thickness see clear air: no cloud rises from it.
 *
 * @internal
 */
export const MARCH_SMALLEST_DENSITY = 0.01

/**
 * What a cloud passes of the light along an optical depth, diffusely (two-stream, after the cloud's phase asymmetry).
 *
 * @internal
 */
export const diffuseTransmittance = (opticalDepth: Node<'float'>): Node<'float'> => {
  return float(1).div(opticalDepth.mul(0.75 * (1 - CLOUD_ASYMMETRY)).add(1)) as unknown as Node<'float'>
}

/**
 * `diffuseTransmittance` on the CPU.
 *
 * @internal
 */
export const diffuseTransmittanceShare = (opticalDepth: number): number => 1 / (1 + opticalDepth * 0.75 * (1 - CLOUD_ASYMMETRY))

/**
 * How fast the light that diffuses through a flat deck, or cumulus around the camera, takes over with the optical depth under its top: slowly enough
 * that the relief of its top stays.
 *
 * @internal
 */
export const DEEP_LIGHT_DEPTH_SCALE = 1 / 16

/**
 * How far from the camera cumulus still take the light that diffuses through them, kilometres: past the few hundred metres
 * seen from inside one, it would pale the grey bases and flanks they show from outside.
 *
 * @internal
 */
export const CUMULUS_INSIDE_REACH_KILOMETERS = 0.2

/**
 * The light in every direction inside a flat deck, as a share of the light falling on its top: the two-stream solution
 * over a dark ground, about even at the top and falling in a line, not exponentially, to half of what the deck lets through.
 *
 * @internal
 */
export const diffuseLightInside = (depthAbove: Node<'float'>, depthBelow: Node<'float'>): Node<'float'> => {
  const through = diffuseTransmittance(depthAbove.add(depthBelow) as unknown as Node<'float'>)

  return depthBelow
    .mul(3 * (1 - CLOUD_ASYMMETRY))
    .add(2)
    .mul(through)
    .div(4 * Math.PI) as unknown as Node<'float'>
}

/**
 * What a cloud hides of what is behind it, from its optical depth along the view: light through it diffusely (two-stream)
 * counts as hidden only in part, so thin cloud veils the ground instead of darkening it; thick cloud hides it all.
 *
 * @internal
 */
export const cloudOpacity = (viewOpticalDepth: Node<'float'>): Node<'float'> => {
  const transmitted = diffuseTransmittance(viewOpticalDepth)

  return float(1).sub(pow(transmitted, 3)) as unknown as Node<'float'>
}

/** The Earth's mean radius: near enough for a layer's curve over the clouds' reach. */
export const EARTH_RADIUS_KILOMETERS = 6371

/**
 * A ray from a camera against a shell scaled to a unit sphere (`scaledCamera`, `scaledOffset` from the CPU in double
 * precision; `scaledDirection` the direction over the shell's radii): whether it meets it and both roots, near and far.
 *
 * @internal
 */
export const shellCrossing = (
  scaledCamera: Node<'vec3'>,
  scaledOffset: Node<'float'>,
  scaledDirection: Node<'vec3'>,
): { hits: Node<'bool'>; near: Node<'float'>; far: Node<'float'> } => {
  const directionSquared = dot(scaledDirection, scaledDirection).toConst()
  const cameraAlong = dot(scaledCamera, scaledDirection).toConst()
  const discriminant = cameraAlong.mul(cameraAlong).sub(directionSquared.mul(scaledOffset)).toConst()
  const root = sqrt(max(discriminant, 0)).toConst()

  return {
    hits: discriminant.greaterThanEqual(0) as unknown as Node<'bool'>,
    near: cameraAlong.negate().sub(root).div(directionSquared).toConst() as unknown as Node<'float'>,
    far: cameraAlong.negate().add(root).div(directionSquared).toConst() as unknown as Node<'float'>,
  }
}

/** @internal */
export const fractional = (value: number): number => {
  return value - Math.floor(value)
}

/** The uniforms that follow one pipeline's camera (`Clouds.createViewNodes`). */
export interface CloudViewNodes {
  /** The camera's ECEF position, kilometres. */
  cameraKilometers: UniformNode<'vec3', Vector3>
  /**
   * The camera's position divided by the radii of the layer's mid-height shell, and `|that|² - 1` (above it when
   * positive); the same for the layer's base and top.
   */
  scaledCamera: UniformNode<'vec3', Vector3>
  scaledOffset: UniformNode<'float', number>
  scaledCameraBase: UniformNode<'vec3', Vector3>
  scaledOffsetBase: UniformNode<'float', number>
  scaledCameraTop: UniformNode<'vec3', Vector3>
  scaledOffsetTop: UniformNode<'float', number>
  /** 0 to 1: the flat map and the camera's nearness to the layer fade the clouds (hidden inside it). */
  visibility: UniformNode<'float', number>
  /** The most steps a layer of cirrus is drawn in: one from so far above that its thickness does not show. */
  cirrusSteps: UniformNode<'float', number>
  /** 0 to 1: the flat map's fade alone, for the rain shafts, which show right up to the base. */
  morphVisibility: UniformNode<'float', number>
}

/** What a pixel's ray finds of the clouds (`CloudPass.build`, `CloudMarch.marchThickness`): shader variables. */
export interface CloudHit {
  /** Along the ray, kilometres; negative while nothing is found. */
  distanceKilometers: Node<'float'>
  /** ECEF, kilometres. */
  point: Node<'vec3'>
  /** Upwards through the cloud, and along the view. */
  opticalDepth: Node<'float'>
  viewOpticalDepth: Node<'float'>
  /** 1 lit as a cloud's top, 0 as its base. */
  fromAbove: Node<'float'>
  /** The cloud's normal, ECEF: tilted by the height field where the steps through the thickness found it, its surface's where the near layer did, else up. */
  normal: Node<'vec3'>
  /** 1 where the near layer found the volume's clouds (`nearLayerThen`): their bases are lit as the volume's. Only where it is built. */
  volumeLook?: Node<'float'>
  /** The share of the sun's light that reaches the near layer's surface through its own cloud (1 elsewhere). Only where it is built. */
  sunShade?: Node<'float'>
}
