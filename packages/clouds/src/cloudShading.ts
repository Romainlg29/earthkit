import type { Node } from 'three/webgpu'
import {
  Break,
  If,
  Loop,
  asin,
  atan,
  float,
  max,
  min,
  mix,
  mx_noise_float,
  pow,
  saturate,
  select,
  sin,
  smoothstep,
  texture,
  uniform,
  vec2,
  vec3,
} from 'three/tsl'
import { CloudBands } from './cloudBands.js'
import { CLOUD_MAXIMUM_OPTICAL_DEPTH, CLOUD_QUALITY_LEVELS, CLOUD_VOLUME_FADE_SHARE, type CloudQuality, DEFAULTS } from './cloudSettings.js'
import {
  CLOUD_PERSISTENCE,
  type CloudEnvelope,
  type CloudViewNodes,
  HEAPING_CONTRAST,
  HEAPING_MEAN,
  HEAPING_REGION_SHARE,
  NOISE_GAIN,
  RESOLVED_EDGE_WIDTH,
  SMALLEST_OCTAVE_PIXELS,
  STRATUS_COVERAGE_GAIN,
  STRATUS_EROSION_SHARE,
  UNRESOLVED_EDGE_WIDTH,
  VOLUME_COVERAGE_GAIN,
  VOLUME_EDGE_COVERAGE,
  VOLUME_EVOLUTION_SHARE,
  VOLUME_LOWEST_TOP,
  VOLUME_MEAN_DENSITY,
  STRATOCUMULUS_MEAN_DENSITY,
  CUMULUS_MEAN_DENSITY,
  CUMULUS_MEAN_DENSITY_POWER,
  VOLUME_TOP_GAIN,
  WEATHER_CONTRAST,
  cloudPowderMean,
  heapedTop,
  loopBound,
  shellCrossing,
} from './cloudNodes.js'
import { cirrusField } from './cirrus.js'
import { COVERAGE_NOISE_SPREAD, weatherCoverageMean } from './shell.js'
import { DataTexture, LinearFilter, Matrix3, Vector3 } from 'three'
import { CLOUD_TYPE_HEAPING, type CloudState, drawnThicknessMeters, typeDensityScale } from './cloudSettings.js'
import {
  DOME_EDGE_HEIGHT_SHARE,
  DOME_RISE_GAIN,
  VOLUME_EXTINCTION_SCALE,
  VOLUME_SMALLEST_THICKNESS_KILOMETERS,
  fractional,
  setInverseRadii,
} from './cloudNodes.js'
import { type CloudNoiseTextures } from './cloudMarchTypes.js'
import { type CloudPoint, heapedDensity, stratusDensity } from './cloudVolumeShape.js'
import { VOLUME_HEAPED_MOST_COVERAGE, VOLUME_OVERCAST_MOST_COVERAGE, VOLUME_LONGEST_LIGHT_PATH_KILOMETERS, VOLUME_SHAPE_TILE_KILOMETERS } from './cloudNodes.js'
import { texture3D } from 'three/tsl'

/**
 * Bound until a coverage map loads: one clear texel.
 *
 * @internal
 */
export const PLACEHOLDER_TEXTURE = new DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1)

// Filtered as the maps are, so that swapping one in never changes the shader's cache key.
PLACEHOLDER_TEXTURE.minFilter = LinearFilter
PLACEHOLDER_TEXTURE.magFilter = LinearFilter
PLACEHOLDER_TEXTURE.needsUpdate = true

/**
 * A pixel's ray through the layer, from `start` to `end` kilometres along it (`end` past `start`), and a pixel's width
 * at one kilometre: what `CloudShading.alongRay` reads a slowly changing field over.
 *
 * @internal
 */
export interface CloudRaySpan {
  cameraKilometers: Node<'vec3'>
  direction: Node<'vec3'>
  start: Node<'float'>
  end: Node<'float'>
  pixelPerKilometer: Node<'float'>
  /** A ray no longer than this, kilometres, reads what changes slowly along it once, halfway, instead of three times. Default: never. */
  readOnceKilometers?: number
}

/**
 * The octaves of `CloudShading.fractalNoise`: how many, from which corner of the noise (`offset`), how fast they drift
 * as the clouds reshape (`evolution`), each one's amplitude against the one before, and how many it is normalised over.
 *
 * @internal
 */
export interface CloudFractalOctaves {
  octaves: number
  offset: number
  evolution: number
  persistence: number
  normalizingOctaves?: number
}

/** Where a stretch of a ray starts and ends, kilometres from the camera. @internal */
export interface CloudSpan {
  start: Node<'float'>
  end: Node<'float'>
}

/** The rain over a point: the density of the cloud it falls from, 0 to 1, and how hard it falls, 0 to 1. @internal */
export interface CloudRain {
  core: Node<'float'>
  rain: Node<'float'>
}

/** The cloud's density over which it rains, and where the rain is at its heaviest. */
const RAIN_DENSITY_START = 0.25
const RAIN_DENSITY_FULL = 0.6

/**
 * The cloud layer's uniforms, which `Clouds` sets from its settings and each frame, and the node graphs of its cloud
 * field over them: the weather, the clouds' noise and density, and where a ray crosses the layer.
 *
 * @internal
 */
export class CloudShading {
  /** Turns a point back by the wind since the coverage map loaded. */
  readonly mapWindTurn = uniform(new Matrix3())

  /** 1 once the coverage map has loaded: it replaces the procedural weather. */
  readonly mapWeight = uniform(0)

  readonly coverageTexture = texture(PLACEHOLDER_TEXTURE)

  /** The layer's mid-height shell (the sheet drawn when the thickness does not show, and where shadows are read), one over its radii. */
  readonly inverseRadii = uniform(new Vector3(1, 1, 1))

  readonly inverseSquaredRadii = uniform(new Vector3(1, 1, 1))

  /** The layer's base (`altitudeMeters`) and top (plus `thicknessMeters`), one over their radii. */
  readonly inverseBaseRadii = uniform(new Vector3(1, 1, 1))

  readonly inverseTopRadii = uniform(new Vector3(1, 1, 1))

  readonly thicknessKilometers = uniform(DEFAULTS.thicknessMeters / 1000)

  /** The clouds' fade on the way to the flat map, for their shadows (the light stays on until the map is flat). */
  readonly shadowVisibility = uniform(1)

  /** 1 while the clouds are installed: an effect that reads them (`createTransmittanceAlongRay`) may outlive them. */
  readonly installed = uniform(0)

  /** The share of this layer behind clouds nearer the camera that are not drawn: those show there as the atmosphere's deck. */
  readonly undrawnInFront = uniform(0)

  /** 1 while `shadows` is on: the sun shadow is read only then. */
  readonly shadowsOn = uniform(1)

  readonly coverage = uniform(DEFAULTS.coverage)

  /** The procedural weather's mean local coverage that covers `coverage` of the sky (`weatherCoverageMean`). */
  readonly weatherCoverage = uniform(weatherCoverageMean(DEFAULTS.coverage))

  readonly maximumOpticalDepth = uniform(CLOUD_MAXIMUM_OPTICAL_DEPTH)
  /** The rain's or snow's extinction under the thickest clouds, per kilometre: 0 for no shafts. */
  readonly showerExtinction = uniform(0)
  /** The layer's base above the ellipsoid, kilometres. */
  readonly baseKilometers = uniform(DEFAULTS.altitudeMeters / 1000)

  readonly weatherSizeKilometers = uniform(DEFAULTS.weatherSizeMeters / 1000)

  readonly cloudSizeKilometers = uniform(DEFAULTS.cloudSizeMeters / 1000)

  /** The clouds' heaping, 0 (stratus) to 1 (cumulus), when one type is set, and whether it varies over the globe instead (1). */
  readonly fixedHeaping = uniform(1)

  readonly heapingVaries = uniform(1)

  /** 1 for cirrus' streaks, 0 for the other types. */
  readonly streaks = uniform(0)

  readonly seedOffset = uniform(new Vector3())

  /** Turns a point back by the wind's drift (`CloudWind`). */
  readonly windTurn = uniform(new Matrix3())
  /** Turns a drifted point so that east there is downwind, for the cirrus' fibres. */
  readonly fibreTurn = uniform(new Matrix3())

  /** Moves the finer octaves through the noise, so small clouds form and fade as they drift. */
  readonly evolution = uniform(0)

  readonly sunDirection = uniform(new Vector3(0, 0, 1))

  /** How far from the camera the clouds are volumetric, kilometres: 0 until the noise is ready, and for a flat sheet. */
  readonly volumeRangeKilometers = uniform(0)

  /** The extinction of the densest cloud in the volume, per kilometre: its optical depth through the layer's thickness. */
  readonly volumeExtinction = uniform(1)

  /** `cloudPowderMean` for the density scale. */
  readonly powderMean = uniform(cloudPowderMean(1))

  /** How far from the camera the rain is drawn, kilometres, read when a shader is built: beyond, the haze has hidden it. */
  readonly rainRangeKilometers: number = 40

  /** The bands of the globe with a cover of their own (`Clouds.createBand`). */
  readonly bands = new CloudBands()

  /** The quality level the clouds draw at, read when a shader is built. */
  protected readonly quality: () => CloudQuality

  constructor(quality: () => CloudQuality) {
    this.quality = quality
  }

  /** Sets the uniforms from resolved settings: the layer's shells, its cover and density, the clouds' sizes, type and seed. */
  applyState(state: CloudState): void {
    const baseKilometers = state.altitudeMeters / 1000
    const thicknessKilometers = drawnThicknessMeters(state) / 1000

    setInverseRadii(this.inverseRadii.value, baseKilometers + thicknessKilometers / 2, 1)
    setInverseRadii(this.inverseSquaredRadii.value, baseKilometers + thicknessKilometers / 2, 2)
    setInverseRadii(this.inverseBaseRadii.value, baseKilometers, 1)
    setInverseRadii(this.inverseTopRadii.value, baseKilometers + thicknessKilometers, 1)
    this.thicknessKilometers.value = thicknessKilometers
    this.baseKilometers.value = baseKilometers
    // Koschmieder's law: a black object fades to 2 % contrast at the visibility, so the extinction is ln 50 over it.
    this.showerExtinction.value = Number.isFinite(state.showerVisibilityMeters) ? Math.log(50) / (state.showerVisibilityMeters / 1000) : 0
    this.coverage.value = state.coverage
    this.weatherCoverage.value = weatherCoverageMean(state.coverage)
    this.maximumOpticalDepth.value = CLOUD_MAXIMUM_OPTICAL_DEPTH * typeDensityScale(state.densityScale, state.cloudType)
    this.volumeExtinction.value =
      (VOLUME_EXTINCTION_SCALE * this.maximumOpticalDepth.value) / Math.max(thicknessKilometers, VOLUME_SMALLEST_THICKNESS_KILOMETERS)
    this.powderMean.value = cloudPowderMean(typeDensityScale(state.densityScale, state.cloudType))
    this.weatherSizeKilometers.value = state.weatherSizeMeters / 1000
    this.cloudSizeKilometers.value = state.cloudSizeMeters / 1000
    this.heapingVaries.value = state.cloudType === 'varied' ? 1 : 0
    this.fixedHeaping.value = state.cloudType === 'varied' ? 1 : CLOUD_TYPE_HEAPING[state.cloudType]
    this.streaks.value = state.cloudType === 'cirrus' ? 1 : 0
    // Far apart in the noise for neighbouring seeds; small enough to keep float32 precision.
    const seed = state.seed

    this.seedOffset.value.set(fractional(seed * 0.618034) * 97, fractional(seed * 0.414214) * 89, fractional(seed * 0.732051) * 83)
  }

  /**
   * The weather's coverage along a pixel's ray from `start` to `end` (kilometres, `end` past `start`), read at both ends
   * and halfway and mixed between: its finest octave is about 60 km, so it changes little over a ray through the layer,
   * and reading it at every step would cost five octaves of noise each. The bands, as narrow as the app likes, are read where asked.
   */
  weatherAlongRay(span: CloudRaySpan): (distanceKilometers: Node<'float'>) => Node<'float'> {
    const weather = this.alongRay(span, (point, drifted, footprintKilometers) => this.layerCoverage(point, drifted, footprintKilometers))

    return distanceKilometers => this.bandedCoverage(span.cameraKilometers.add(span.direction.mul(distanceKilometers)), weather(distanceKilometers))
  }

  /**
   * The clouds' heaping (`heaping`) along a pixel's ray, read as `weatherAlongRay` reads the coverage: it changes over
   * regions hundreds of kilometres across.
   */
  heapingAlongRay(span: CloudRaySpan): (distanceKilometers: Node<'float'>) => Node<'float'> {
    return this.alongRay(span, (_point, drifted, footprintKilometers) => this.heaping(drifted, footprintKilometers))
  }

  /** A field that changes slowly over the globe along a ray from `start` to `end`: read at both ends and halfway, and mixed between. */
  alongRay(
    { cameraKilometers, direction, start, end, pixelPerKilometer, readOnceKilometers }: CloudRaySpan,
    sample: (point: Node<'vec3'>, drifted: Node<'vec3'>, footprintKilometers: Node<'float'>) => Node<'float'>,
  ): (distanceKilometers: Node<'float'>) => Node<'float'> {
    const sampleAt = (distanceKilometers: Node<'float'>): Node<'float'> => {
      const point = cameraKilometers.add(direction.mul(distanceKilometers)).toConst()

      return sample(point, this.driftedPoint(point), distanceKilometers.mul(pixelPerKilometer)).toConst() as unknown as Node<'float'>
    }
    // The three reads in a loop in the shader rather than three copies: shader compilers inline every noise call, and
    // each read is a fractal noise or two.
    const first = float(0).toVar()
    const middle = float(0).toVar()
    const last = float(0).toVar()
    const halfway = start.add(end).mul(0.5).toConst()
    const nearest = readOnceKilometers === undefined ? start : select(end.sub(start).lessThan(readOnceKilometers), halfway, start).toConst()

    Loop(loopBound(3), ({ i }) => {
      // A constant before the reads: their own noise loops count with an `i` of their own, which would shadow this one.
      const distanceKilometers = select(i.equal(0), nearest, select(i.equal(1), halfway, end)).toConst() as unknown as Node<'float'>
      const value = sampleAt(distanceKilometers).toConst()

      If(i.equal(0), () => {
        first.assign(value)
        if (readOnceKilometers !== undefined) {
          If(end.sub(start).lessThan(readOnceKilometers), () => {
            middle.assign(value)
            last.assign(value)
            Break()
          })
        }
      })
        .ElseIf(i.equal(1), () => {
          middle.assign(value)
        })
        .Else(() => {
          last.assign(value)
        })
    })
    const inverseLength = float(1)
      .div(max(end.sub(start), 1e-6))
      .toConst()

    return distanceKilometers => {
      // 0 to 2 along the ray: the first half mixes the first two reads, the second half the last two.
      const along = saturate(distanceKilometers.sub(start).mul(inverseLength)).mul(2).toConst()

      return select(along.lessThan(1), mix(first, middle, along), mix(middle, last, along.sub(1))) as unknown as Node<'float'>
    }
  }

  /**
   * How heaped the clouds are over a drifted point, 0 (stratus) to 1 (cumulus), stratocumulus at a half: the set
   * `cloudType`, or with `'varied'` two octaves of noise over regions about half `weatherSizeMeters` across, leaning heaped.
   */
  heaping(drifted: Node<'vec3'>, footprintKilometers: Node<'float'>): Node<'float'> {
    const heaping = float(0).toVar()

    heaping.assign(this.fixedHeaping)
    // Free with a set type: the noise is read only when the type varies.
    If(this.heapingVaries.greaterThan(0.5), () => {
      const sizeKilometers = this.weatherSizeKilometers.mul(HEAPING_REGION_SHARE).toConst()
      const noise = this.fractalNoise(drifted.div(sizeKilometers).add(this.seedOffset.zyx), sizeKilometers, footprintKilometers, {
        octaves: 2,
        offset: 300,
        evolution: 0,
        persistence: 0.5,
      })

      heaping.assign(saturate(noise.value.sub(0.5).mul(HEAPING_CONTRAST).add(HEAPING_MEAN)))
    })

    return heaping as unknown as Node<'float'>
  }

  /**
   * Where a pixel's ray runs through the layer, from its base to its top, kilometres from the camera: `enter` (0 inside
   * it) and `leave` (where it leaves through the top, or through the base looking down onto it), when it `hits` the top
   * at all. The scene is not counted.
   */
  slabSegment(view: CloudViewNodes, direction: Node<'vec3'>): { hits: Node<'bool'>; enter: Node<'float'>; leave: Node<'float'> } {
    const { scaledCameraBase, scaledOffsetBase, scaledCameraTop, scaledOffsetTop } = view
    const base = shellCrossing(scaledCameraBase, scaledOffsetBase, direction.mul(this.inverseBaseRadii))
    const top = shellCrossing(scaledCameraTop, scaledOffsetTop, direction.mul(this.inverseTopRadii))
    const aboveTop = scaledOffsetTop.greaterThan(0)
    const belowBase = scaledOffsetBase.lessThan(0)
    // Looking down onto the base from above it, the ray leaves the layer there; otherwise through the top.
    const meetsBase = base.hits.and(base.near.greaterThan(0)).and(belowBase.not())

    return {
      hits: top.hits,
      enter: select(aboveTop, top.near, select(belowBase, base.far, float(0))).toConst() as unknown as Node<'float'>,
      leave: select(meetsBase, base.near, top.far).toConst() as unknown as Node<'float'>,
    }
  }

  /** The part of a ray, kilometres, that may meet clouds: all of it here; a field of a few clouds narrows it to theirs, for finer steps. */
  cloudySpan(_cameraKilometers: Node<'vec3'>, _direction: Node<'vec3'>, span: CloudSpan): CloudSpan {
    return span
  }

  /**
   * How much cloud the light crosses past the light march's steps, kilometres: the column above, on the light's slant. A field that
   * knows its clouds' shapes looks towards the light instead.
   */
  lightPath(_column: { noisePoint: Node<'vec3'> }, _direction: Node<'vec3'>, aboveKilometers: Node<'float'>, cosine: Node<'float'>): Node<'float'> {
    return min(aboveKilometers.div(cosine), VOLUME_LONGEST_LIGHT_PATH_KILOMETERS) as unknown as Node<'float'>
  }

  /** The share of a point lit as a single heaped cloud, whose shade the light's steps see whole: 0 in a sheet, and in a field with a `lightPath` of its own. */
  heapedShare(envelope: CloudEnvelope): Node<'float'> {
    return envelope.lumpiness
  }

  /** The clouds' mean density below their top, gaps included, against their densest. */
  meanDensity({ coverage, heaping, lumpiness }: CloudEnvelope): Node<'float'> {
    const stratocumulus = coverage.mul(STRATOCUMULUS_MEAN_DENSITY)
    const cumulus = pow(coverage, CUMULUS_MEAN_DENSITY_POWER).mul(CUMULUS_MEAN_DENSITY)
    const heaped = mix(stratocumulus, cumulus, saturate(heaping.mul(2).sub(1)))

    return mix(coverage.mul(coverage).mul(VOLUME_MEAN_DENSITY), heaped, lumpiness) as unknown as Node<'float'>
  }

  /** How much cloud dims the skylight at a point of a sheet, kilometres: the column above. */
  skyPath(_envelope: CloudEnvelope, aboveKilometers: Node<'float'>): Node<'float'> {
    return aboveKilometers
  }

  /** As `cloudySpan`, for the rain under the clouds. */
  rainySpan(_cameraKilometers: Node<'vec3'>, _direction: Node<'vec3'>, span: CloudSpan): CloudSpan {
    return span
  }

  /** The cloud a point's rain falls from (`cloudField`, coarse) and how hard it falls, 0 to 1: under the thickest cells. */
  rainAt(drifted: Node<'vec3'>, localCoverage: Node<'float'>, footprintKilometers: Node<'float'>, octaves: number): CloudRain {
    const core = this.cloudField(drifted, localCoverage, footprintKilometers, octaves).toConst() as unknown as Node<'float'>

    return { core, rain: smoothstep(RAIN_DENSITY_START, RAIN_DENSITY_FULL, core) as unknown as Node<'float'> }
  }

  /**
   * How much the far layer counts at `distanceKilometers` from the camera: 0 within the volume,
   * rising to 1 over its last `CLOUD_VOLUME_FADE_SHARE`; the volume counts the rest.
   */
  farWeight(distanceKilometers: Node<'float'>): Node<'float'> {
    const range = this.volumeRangeKilometers
    const share = saturate(distanceKilometers.sub(range.mul(1 - CLOUD_VOLUME_FADE_SHARE)).div(range.mul(CLOUD_VOLUME_FADE_SHARE).add(1e-3)))

    return share.mul(share).mul(float(3).sub(share.mul(2))) as unknown as Node<'float'>
  }

  /**
   * How far a pixel's volume reaches, kilometres: where `farWeight` comes to its `jitter`, past
   * which the far layer draws in that pixel. Thinning the volume with `farWeight` instead kept thick clouds opaque almost
   * to the end of the range, a sharp line around the camera.
   */
  volumeEndKilometers(jitter: Node<'float'>): Node<'float'> {
    // The inverse of the smoothstep in `farWeight`.
    const share = float(0.5).sub(sin(asin(float(1).sub(jitter.mul(2))).div(3)))

    return this.volumeRangeKilometers.mul(share.mul(CLOUD_VOLUME_FADE_SHARE).add(1 - CLOUD_VOLUME_FADE_SHARE)) as unknown as Node<'float'>
  }

  /**
   * The cloud's density at a point of the shell, 0 to 1, from two fractal noises over the globe: the weather spreads the
   * coverage (cloudy here, clear there, around `coverage` on average), and the clouds' own noise, thresholded by that
   * local coverage, shapes single clouds with cores thicker than their edges. Octaves finer than
   * `SMALLEST_OCTAVE_PIXELS` pixels are left out, so it does not shimmer and from far away costs few noise
   * reads. Cirrus has its own field (`cirrusField`), left out where the caller draws it itself (`mayBeCirrus` false).
   */
  density(point: Node<'vec3'>, footprintKilometers: Node<'float'>, mayBeCirrus = true): Node<'float'> {
    const drifted = this.driftedPoint(point)
    const { cloudOctaves } = CLOUD_QUALITY_LEVELS[this.quality()]
    const localCoverage = this.localCoverage(point, drifted, footprintKilometers).toConst() as unknown as Node<'float'>

    // Two fields in the shader only where either may be read: each inlines several fractal noises.
    if (!mayBeCirrus) return this.cloudField(drifted, localCoverage, footprintKilometers, cloudOctaves)

    const density = float(0).toVar()

    If(this.streaks.greaterThan(0.5), () => {
      density.assign(cirrusField(this, { drifted, localCoverage, footprintKilometers }).density)
    }).Else(() => {
      density.assign(this.cloudField(drifted, localCoverage, footprintKilometers, cloudOctaves))
    })

    return density as unknown as Node<'float'>
  }

  /** How many octaves of the clouds' noise the quality draws, read when a shader is built. */
  get cloudOctaves(): number {
    return CLOUD_QUALITY_LEVELS[this.quality()].cloudOctaves
  }

  /** Where the noise is read for a point: turned back by the wind's drift, so the clouds move downwind. */
  driftedPoint(point: Node<'vec3'>): Node<'vec3'> {
    return this.windTurn.mul(point).toConst() as unknown as Node<'vec3'>
  }

  /** The share of the sky under cloud around a point: a band's, or the layer's own. Less than 0 where there is to be none. */
  localCoverage(point: Node<'vec3'>, drifted: Node<'vec3'>, footprintKilometers: Node<'float'>): Node<'float'> {
    return this.bandedCoverage(point, this.layerCoverage(point, drifted, footprintKilometers))
  }

  /** The cover at a point (kilometres) where the layer's own is `coverage`: its bands' where one lies. */
  bandedCoverage(point: Node<'vec3'>, coverage: Node<'float'>): Node<'float'> {
    return this.bands.over(point, coverage)
  }

  /** The layer's own share of the sky under cloud around a point, 0 to 1: from the coverage map once loaded, else from the weather noise. */
  layerCoverage(point: Node<'vec3'>, drifted: Node<'vec3'>, footprintKilometers: Node<'float'>): Node<'float'> {
    const { weatherOctaves } = CLOUD_QUALITY_LEVELS[this.quality()]
    const localCoverage = float(0).toVar()

    If(this.mapWeight.greaterThan(0.5), () => {
      // The map in plate carrée, drifted by the wind since it loaded, at the point's longitude and (geocentric, within 0.2° of geodetic) latitude.
      const mapPoint = this.mapWindTurn.mul(point).toConst() as unknown as Node<'vec3'>
      const longitude = atan(mapPoint.y, mapPoint.x)
      const latitude = asin(mapPoint.z.div(mapPoint.length()))
      // At level 0, as every lookup here: the cloud textures have no mipmaps, so it reads the same, and a lookup with
      // implicit derivatives inside the marches' loops makes shader compilers unroll them (seconds per pipeline).
      const mapped = this.coverageTexture.sample(vec2(longitude.div(2 * Math.PI).add(0.5), float(0.5).sub(latitude.div(Math.PI)))).level(float(0)).r

      localCoverage.assign(saturate(mapped.add(this.coverage.sub(0.5).mul(2))))
    }).Else(() => {
      const weather = this.fractalNoise(drifted.div(this.weatherSizeKilometers).add(this.seedOffset), this.weatherSizeKilometers, footprintKilometers, {
        octaves: weatherOctaves,
        offset: 0,
        evolution: 0,
        persistence: 0.5,
      })

      localCoverage.assign(saturate(this.weatherCoverage.add(weather.value.sub(0.5).mul(WEATHER_CONTRAST))))
    })

    return localCoverage as unknown as Node<'float'>
  }

  /**
   * The clouds' density at a drifted point under `localCoverage`, 0 to 1, from `octaves` octaves of the clouds' noise
   * thresholded by it: cores thicker than edges.
   */
  cloudField(drifted: Node<'vec3'>, localCoverage: Node<'float'>, footprintKilometers: Node<'float'>, octaves: number): Node<'float'> {
    return this.cloudFieldWithTop(drifted, localCoverage, footprintKilometers, octaves).density
  }

  /**
   * `cloudField`'s density, and how high the cloud's dome stands there as a share of its tallest (low at its soft edge, rounding
   * up to 1 in its core), for the steps through the layer's thickness and their slope lighting.
   */
  cloudFieldWithTop(
    drifted: Node<'vec3'>,
    localCoverage: Node<'float'>,
    footprintKilometers: Node<'float'>,
    octaves: number,
  ): { density: Node<'float'>; top: Node<'float'> } {
    const { value, shown } = this.cloudNoiseValue(drifted, footprintKilometers, octaves)
    const threshold = this.coverageThreshold(localCoverage)
    // Where the clouds' octaves are too fine to draw, the noise is its mean, 0.5, and the threshold alone would cut the
    // weather's coverage into hard blobs: the edge widens instead, so far clouds thin out over the weather's partly cloudy areas.
    const edgeWidth = mix(float(UNRESOLVED_EDGE_WIDTH), float(RESOLVED_EDGE_WIDTH), shown).toConst()
    const edge = smoothstep(threshold.sub(edgeWidth), threshold.add(edgeWidth), value).toConst()
    const margin = value.sub(threshold).div(COVERAGE_NOISE_SPREAD).toConst()
    const core = saturate(margin).mul(0.6).add(0.4)
    const rise = saturate(margin.mul(DOME_RISE_GAIN)).toConst()
    const shownLayer = saturate(this.coverage.mul(50))

    return {
      density: edge.mul(core).mul(shownLayer) as unknown as Node<'float'>,
      // A dome, x (2 - x): steep at the edge, flat on top, so its flanks catch or turn from the light. Its soft edge keeps a
      // share of the density's height, so a thin cloud still stands clear of the base for the steps to find.
      top: max(rise.mul(float(2).sub(rise)), core.mul(DOME_EDGE_HEIGHT_SHARE))
        .mul(edge)
        .mul(shownLayer) as unknown as Node<'float'>,
    }
  }

  /**
   * The clouds' noise at a drifted point and the share of its octaves shown there: the clouds are where the value is over
   * `coverageThreshold`, thicker the further over.
   */
  cloudNoiseValue(drifted: Node<'vec3'>, footprintKilometers: Node<'float'>, octaves: number): { value: Node<'float'>; shown: Node<'float'> } {
    return this.fractalNoise(drifted.div(this.cloudSizeKilometers).add(this.seedOffset.yzx), this.cloudSizeKilometers, footprintKilometers, {
      octaves,
      offset: 100,
      evolution: 1,
      persistence: CLOUD_PERSISTENCE,
      normalizingOctaves: CLOUD_QUALITY_LEVELS[this.quality()].cloudOctaves,
    })
  }

  /** The value over which the clouds' noise is a cloud, for the share of the sky covered around a point. */
  coverageThreshold(localCoverage: Node<'float'>): Node<'float'> {
    return float(0.5)
      .add(
        float(0.5)
          .sub(localCoverage)
          .mul(2 * COVERAGE_NOISE_SPREAD),
      )
      .toConst() as unknown as Node<'float'>
  }

  /**
   * The layer's clouds over a drifted point, for the volume (`CloudEnvelope`): its share of cover rises from none a little
   * outside the layer's cloud edge to all of it inside, so single clouds stray past the edge and thin out towards it, and
   * the cover averages the layer's; the tops rise from `VOLUME_LOWEST_TOP` outside the edge (two thirds of the thickness at it) to the full thickness in the cores.
   * `noise` is `cloudNoiseValue` there over `VOLUME_CLOUD_OCTAVES`.
   */
  volumeEnvelope(drifted: Node<'vec3'>, noise: Node<'float'>, localCoverage: Node<'float'>, heaping: Node<'float'>): CloudEnvelope {
    const margin = noise.sub(this.coverageThreshold(localCoverage)).div(COVERAGE_NOISE_SPREAD).toConst()
    // Stratus covers its area in full, with a sharper edge about the same place; from stratocumulus up, the clouds are lumps.
    const lumpiness = smoothstep(0, 0.5, heaping).toConst() as unknown as Node<'float'>
    const coverageGain = mix(float(STRATUS_COVERAGE_GAIN), float(VOLUME_COVERAGE_GAIN), lumpiness)
    const mostCumulus = mix(float(VOLUME_HEAPED_MOST_COVERAGE), float(VOLUME_OVERCAST_MOST_COVERAGE), smoothstep(0.6, 1, localCoverage))
    const edgeCoverage = mix(float(0.5), float(VOLUME_EDGE_COVERAGE), lumpiness)

    return {
      // Cumulus stand apart with clear sky between them even in their field's core; stratocumulus may close into a deck.
      coverage: min(saturate(margin.mul(coverageGain).add(edgeCoverage)), mix(float(1), mostCumulus, smoothstep(0.5, 1, heaping)))
        .mul(saturate(this.coverage.mul(50)))
        .toConst() as unknown as Node<'float'>,
      top: mix(float(VOLUME_LOWEST_TOP), float(1), saturate(margin.mul(VOLUME_TOP_GAIN).add(0.5)))
        .mul(heapedTop(heaping))
        .toConst() as unknown as Node<'float'>,
      heaping,
      lumpiness,
      // A flat sheet is smooth: it is carved less, and so its creases are shallower.
      carving: mix(float(STRATUS_EROSION_SHARE), float(1), lumpiness).toConst() as unknown as Node<'float'>,
      // Geocentric rather than geodetic up: a fifth of a degree apart at most, which a column of the layer's thickness never shows.
      upNoise: drifted.normalize().toConst() as unknown as Node<'vec3'>,
    }
  }

  /**
   * Fractal noise at `position`, normalised to about 0.5 ± `COVERAGE_NOISE_SPREAD`: `octaves` octaves of Perlin noise
   * from `sizeKilometers` down by halves, each `persistence` times the amplitude of the one before, each faded out as it nears `SMALLEST_OCTAVE_PIXELS` pixels (and not read at
   * all below). `shown` is the share of the noise's amplitude that was drawn.
   */
  fractalNoise(
    position: Node<'vec3'>,
    sizeKilometers: Node<'float'>,
    footprintKilometers: Node<'float'>,
    { octaves, offset, evolution, persistence, normalizingOctaves = octaves }: CloudFractalOctaves,
  ): { value: Node<'float'>; shown: Node<'float'> } {
    const sum = float(0).toVar()
    const shown = float(0).toVar()
    // Normalised over `normalizingOctaves`: fewer octaves read are the full noise without its finest detail.
    let amplitudes = 0

    for (let octave = 0; octave < normalizingOctaves; octave++) amplitudes += persistence ** octave

    // A loop in the shader, not one unrolled here: shader compilers inline every noise call, and unrolled, the octaves
    // of every fractal in both marches made the clouds' pass take seconds to compile (over a minute on WebGL 2). The
    // octaves only get finer, so the first one too fine to show ends it, as skipping every later one did.
    const frequency = float(1).toVar()
    const amplitude = float(1).toVar()

    // Its counter shadows the `i` of a march that calls this, which WGSL and GLSL allow: nothing passed in reads it.
    Loop(loopBound(octaves), ({ i }) => {
      const octave = float(i).toConst()
      const weight = saturate(sizeKilometers.div(frequency).div(footprintKilometers.mul(SMALLEST_OCTAVE_PIXELS)).sub(1)).toConst()

      If(weight.lessThanEqual(0), () => {
        Break()
      })
      // Each octave from its own corner of the noise; the clouds' octaves drift through it as they reshape.
      const corner = vec3(octave.mul(17.13), octave.mul(31.71), octave.mul(7.37))
        .add(offset)
        .add(vec3(0, 0, this.evolution.mul(float(evolution).div(octave.add(1)))))

      sum.addAssign(mx_noise_float(position.mul(frequency).add(corner)).mul(weight.mul(amplitude)))
      shown.addAssign(weight.mul(amplitude))
      frequency.mulAssign(2)
      amplitude.mulAssign(persistence)
    })

    return { value: sum.div(amplitudes).mul(NOISE_GAIN).add(0.5), shown: shown.div(amplitudes) }
  }

  /**
   * The clouds' density at a point of the noise, at a height in the layer, before the detail noise: 0 outside, and rising
   * past 1 (the densest, which callers saturate to) with the depth inside. docs/spike/SPIKE.md, "Clouds: the volume's shape".
   */
  cloudAt(textures: CloudNoiseTextures, { noisePoint, height, footprintKilometers }: CloudPoint, envelope: CloudEnvelope): Node<'float'> {
    const { lumpiness } = envelope
    const evolving = vec3(0, 0, this.evolution.mul(VOLUME_EVOLUTION_SHARE))
    const density = float(0).toVar()

    // Each shape only where some of it shows: the types vary over hundreds of kilometres, so a pixel's neighbours branch
    // alike, and heaped clouds skip the stratus' formula (and the reverse) in the view's steps and the light's.
    If(lumpiness.lessThan(1), () => {
      const lumps = texture3D(textures.shape, noisePoint.div(VOLUME_SHAPE_TILE_KILOMETERS).add(evolving)).level(float(0)).r

      density.assign(stratusDensity(lumps, height, envelope))
    })
    If(lumpiness.greaterThan(0), () => {
      density.assign(
        mix(
          density,
          heapedDensity({ textures, noisePoint, height, evolving, thicknessKilometers: this.thicknessKilometers, footprintKilometers }, envelope),
          lumpiness,
        ),
      )
    })

    return density as unknown as Node<'float'>
  }
}
