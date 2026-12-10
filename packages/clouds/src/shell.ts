import type { Vector3 } from 'three'

/** WGS84's semi-major axis, metres: the cloud shell's equatorial radius is this plus its altitude. */
export const WGS84_EQUATORIAL_RADIUS_METERS = 6_378_137
/** WGS84's semi-minor axis, metres: the cloud shell's polar radius is this plus its altitude. */
export const WGS84_POLAR_RADIUS_METERS = 6_356_752.314245

/**
 * Where a ray from the camera meets a cloud shell (the ellipsoid lifted by a height in the layer: its base, mid-height
 * or top), as `{ distance, outside }` in the units of the inputs, or null when it misses.
 *
 * - Outside the shell (above the clouds), the near hit: the shell's top, seen from above.
 * - Inside it (under the clouds), the far hit: the shell's base, seen from below.
 *
 * The shader solves the same quadratic on the GPU, in float32, with `scaledOffset` (`|o / r|² - 1`) given
 * from here in double precision: it is the camera's height above the shell relative to its radius, and
 * computing it in float32 from an ECEF position would round away metres.
 *
 * @param origin The camera's ECEF position.
 * @param direction The ray's direction, unit.
 * @param radii The shell's semi-axes (x, y, z), in the units of `origin`.
 *
 * @example
 * import { intersectCloudShell } from '@earthkit/clouds'
 * import { Vector3 } from 'three'
 *
 * // From 10 kilometres above the equator, looking straight down at a shell 3 kilometres up.
 * const radii = new Vector3(6_381_137, 6_381_137, 6_359_752)
 * const hit = intersectCloudShell(new Vector3(6_388_137, 0, 0), new Vector3(-1, 0, 0), radii)
 * // hit.distance is about 7000 metres and hit.outside is true.
 */
export const intersectCloudShell = (origin: Vector3, direction: Vector3, radii: Vector3): { distance: number; outside: boolean } | null => {
  const ox = origin.x / radii.x
  const oy = origin.y / radii.y
  const oz = origin.z / radii.z
  const dx = direction.x / radii.x
  const dy = direction.y / radii.y
  const dz = direction.z / radii.z
  const a = dx * dx + dy * dy + dz * dz
  const b = ox * dx + oy * dy + oz * dz
  const scaledOffset = ox * ox + oy * oy + oz * oz - 1
  const discriminant = b * b - a * scaledOffset

  if (discriminant < 0) return null

  const root = Math.sqrt(discriminant)
  const outside = scaledOffset > 0
  const distance = outside ? (-b - root) / a : (-b + root) / a

  if (!(distance > 0)) return null

  return { distance, outside }
}

/**
 * The coverage noise's threshold for a share of the sky under cloud: the fractal noise is about normally
 * distributed around 0.5 with a spread of `COVERAGE_NOISE_SPREAD`, so the share of it above the threshold
 * follows the coverage. 0 coverage puts the threshold above every value, 1 below every value.
 *
 * @example
 * import { coverageThreshold } from '@earthkit/clouds'
 *
 * const threshold = coverageThreshold(0.5)
 */
export const coverageThreshold = (coverage: number): number => {
  return 0.5 + (0.5 - coverage) * 2 * COVERAGE_NOISE_SPREAD
}

/**
 * The procedural weather's spread of the local coverage around its mean, as one standard deviation: the weather noise's
 * (about 0.21, measured over many of its cells) times its contrast.
 */
export const WEATHER_COVERAGE_DEVIATION = 0.34

/**
 * The mean of the procedural weather's local coverage that covers `coverage` of the sky. The weather spreads the local
 * coverage either way and it is clamped to 0 to 1, so with the mean as given clear skies came out cloudier (0.1 covered
 * about a fifth) and overcast ones clearer: the mean is solved for so that the clamped coverage averages `coverage`.
 *
 * @example
 * import { weatherCoverageMean } from '@earthkit/clouds'
 *
 * const mean = weatherCoverageMean(0.1)
 */
export const weatherCoverageMean = (coverage: number): number => {
  const target = Math.min(Math.max(coverage, 0), 1)
  let low = -1
  let high = 2

  for (let iteration = 0; iteration < 40; iteration++) {
    const middle = (low + high) / 2

    if (meanClampedCoverage(middle) < target) low = middle
    else high = middle
  }

  return (low + high) / 2
}

/**
 * The mean of the local coverage clamped to 0 to 1, for a mean before clamping: the integral of P(coverage > t) over t.
 *
 * @example
 * import { meanClampedCoverage } from '@earthkit/clouds'
 *
 * const mean = meanClampedCoverage(0.5)
 */
export const meanClampedCoverage = (mean: number): number => {
  const steps = 64
  let sum = 0

  for (let step = 0; step < steps; step++) sum += normalDistribution((mean - (step + 0.5) / steps) / WEATHER_COVERAGE_DEVIATION)

  return sum / steps
}

/** The standard normal distribution function (Abramowitz and Stegun 7.1.26, within 1.5e-7). */
const normalDistribution = (x: number): number => {
  const z = Math.abs(x) / Math.SQRT2
  const t = 1 / (1 + 0.3275911 * z)
  const erf = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z)

  return x >= 0 ? (1 + erf) / 2 : (1 - erf) / 2
}

/** About two standard deviations of the normalised fractal noise around its mean of 0.5. */
export const COVERAGE_NOISE_SPREAD = 0.32

/**
 * The share of diffuse light a cloud layer of optical depth `opticalDepth` lets through, by the two-stream
 * approximation for conservative scattering: `1 / (1 + 3/4 (1 - g) τ)`, with the asymmetry `g` of cloud
 * droplets (about 0.85). The rest is reflected: a thick cloud is bright from above and grey from below.
 *
 * @example
 * import { cloudDiffuseTransmittance } from '@earthkit/clouds'
 *
 * const share = cloudDiffuseTransmittance(8)
 */
export const cloudDiffuseTransmittance = (opticalDepth: number): number => {
  return 1 / (1 + 0.75 * (1 - CLOUD_ASYMMETRY) * opticalDepth)
}

/** Mean cosine of the scattering angle of cloud droplets (Mie scattering of visible light by 10 µm droplets). */
export const CLOUD_ASYMMETRY = 0.85

/**
 * How much the camera's nearness to the cloud layer fades it, 0 to 1, from its distance to the layer (0 inside it): the
 * clouds read as a sheet within a kilometre or so, so they fade out from `CLOUD_FADE_END_METERS` above or below the
 * layer to `CLOUD_FADE_START_METERS`.
 *
 * @example
 * import { cloudNearFade } from '@earthkit/clouds'
 *
 * const fade = cloudNearFade(900)
 */
export const cloudNearFade = (metersFromShell: number): number => {
  const t = Math.min(Math.max((Math.abs(metersFromShell) - CLOUD_FADE_START_METERS) / (CLOUD_FADE_END_METERS - CLOUD_FADE_START_METERS), 0), 1)

  return t * t * (3 - 2 * t)
}

/** Within this distance of the shell, metres, the clouds are hidden. */
export const CLOUD_FADE_START_METERS = 300
/** Farther than this from the shell, metres, the clouds show in full. */
export const CLOUD_FADE_END_METERS = 1500

/**
 * Where the coverage noise is read for a point of the shell after the wind has turned the clouds `angleRadians` about
 * the polar axis (eastward when positive): the point turned back by that angle. The shader does the same in
 * `Clouds.density`, so that a cloud drawn at longitude λ shows at λ + angle after the turn.
 *
 * @example
 * import { noisePointForWind } from '@earthkit/clouds'
 * import { Vector3 } from 'three'
 *
 * const point = noisePointForWind(new Vector3(1, 0, 0), Math.PI / 180, new Vector3())
 */
export const noisePointForWind = (point: Vector3, angleRadians: number, target: Vector3): Vector3 => {
  const cosine = Math.cos(angleRadians)
  const sine = Math.sin(angleRadians)

  return target.set(point.x * cosine + point.y * sine, point.y * cosine - point.x * sine, point.z)
}
