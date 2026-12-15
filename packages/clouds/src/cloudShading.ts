import type { Node } from 'three/webgpu'
import {
  Break,
  If,
  Loop,
  abs,
  asin,
  atan,
  float,
  inverseSqrt,
  max,
  min,
  mix,
  mx_noise_float,
  pow,
  saturate,
  select,
  smoothstep,
  texture,
  uniform,
  vec2,
  vec3,
} from 'three/tsl'
import {
  CIRRUS_STRETCH,
  CLOUD_MAXIMUM_OPTICAL_DEPTH,
  CLOUD_QUALITY_LEVELS,
  CLOUD_VOLUME_FADE_SHARE,
  type CloudQuality,
  DEFAULTS,
  RIDGE_EVENING_POWER,
} from './cloudSettings.js'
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
  UNRESOLVED_EDGE_WIDTH,
  VOLUME_CLOUD_OCTAVES,
  VOLUME_COVERAGE_GAIN,
  VOLUME_EDGE_COVERAGE,
  VOLUME_LOWEST_TOP,
  VOLUME_TOP_GAIN,
  WEATHER_CONTRAST,
  cloudPowderMean,
  heapedTop,
  loopBound,
  shellCrossing,
} from './cloudNodes.js'
import { COVERAGE_NOISE_SPREAD, weatherCoverageMean } from './shell.js'
import { DataTexture, LinearFilter, Vector3 } from 'three'
import { CLOUD_TYPE_HEAPING, type CloudState, typeDensityScale } from './cloudSettings.js'
import { DOME_EDGE_HEIGHT_SHARE, DOME_RISE_GAIN, VOLUME_SMALLEST_THICKNESS_KILOMETERS, fractional, setInverseRadii } from './cloudNodes.js'
import { type CloudNoiseTextures } from './cloudMarchTypes.js'
import {
  STRATUS_SHAPE_FLOOR,
  STRATUS_TOP_NARROWING,
  VOLUME_BASE_LIFT,
  STRATUS_BASE_SOFTNESS,
  VOLUME_CELL_EDGE_SOFTNESS,
  VOLUME_CELL_EROSION,
  VOLUME_CELL_VERTICALITY,
  VOLUME_CELL_LOWEST_TOP,
  VOLUME_CELL_THRESHOLD_FLOOR,
  VOLUME_CELL_THRESHOLD_RANGE,
  VOLUME_HEAPED_MOST_COVERAGE,
  VOLUME_BASE_ROUNDING,
  VOLUME_LARGE_SHAPE_SCALE,
  VOLUME_LARGE_SHAPE_SHARE,
  VOLUME_SIZE_GAIN,
  SHAPE_NOISE_MEAN,
  VOLUME_DENSITY_CONTRAST,
  VOLUME_SHAPE_TILE_KILOMETERS,
  VOLUME_TOP_NARROWING,
} from './cloudNodes.js'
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

/**
 * The cloud layer's uniforms, which `Clouds` sets from its settings and each frame, and the node graphs of its cloud
 * field over them: the weather, the clouds' noise and density, and where a ray crosses the layer.
 *
 * @internal
 */
export class CloudShading {
  readonly mapWindCosine = uniform(1)

  readonly mapWindSine = uniform(0)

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

  /** 1 while `shadows` is on: the sun shadow is read only then. */
  readonly shadowsOn = uniform(1)

  readonly coverage = uniform(DEFAULTS.coverage)

  /** The procedural weather's mean local coverage that covers `coverage` of the sky (`weatherCoverageMean`). */
  readonly weatherCoverage = uniform(weatherCoverageMean(DEFAULTS.coverage))

  readonly maximumOpticalDepth = uniform(CLOUD_MAXIMUM_OPTICAL_DEPTH)

  readonly weatherSizeKilometers = uniform(DEFAULTS.weatherSizeMeters / 1000)

  readonly cloudSizeKilometers = uniform(DEFAULTS.cloudSizeMeters / 1000)

  /** The clouds' heaping, 0 (stratus) to 1 (cumulus), when one type is set, and whether it varies over the globe instead (1). */
  readonly fixedHeaping = uniform(1)

  readonly heapingVaries = uniform(1)

  /** 1 for cirrus' streaks, 0 for the other types. */
  readonly streaks = uniform(0)

  readonly seedOffset = uniform(new Vector3())

  /** The wind's drift, as the cosine and sine of a turn about the polar axis. */
  readonly windCosine = uniform(1)

  readonly windSine = uniform(0)

  /** Moves the finer octaves through the noise, so small clouds form and fade as they drift. */
  readonly evolution = uniform(0)

  readonly sunDirection = uniform(new Vector3(0, 0, 1))

  /** How far from the camera the clouds are volumetric, kilometres: 0 until the noise is ready, and for a flat sheet. */
  readonly volumeRangeKilometers = uniform(0)

  /** The extinction of the densest cloud in the volume, per kilometre: its optical depth through the layer's thickness. */
  readonly volumeExtinction = uniform(1)

  /** `cloudPowderMean` for the density scale. */
  readonly powderMean = uniform(cloudPowderMean(1))

  /** The quality level the clouds draw at, read when a shader is built. */
  protected readonly quality: () => CloudQuality

  constructor(quality: () => CloudQuality) {
    this.quality = quality
  }

  /** Sets the uniforms from resolved settings: the layer's shells, its cover and density, the clouds' sizes, type and seed. */
  applyState(state: CloudState): void {
    const baseKilometers = state.altitudeMeters / 1000
    const thicknessKilometers = state.thicknessMeters / 1000

    setInverseRadii(this.inverseRadii.value, baseKilometers + thicknessKilometers / 2, 1)
    setInverseRadii(this.inverseSquaredRadii.value, baseKilometers + thicknessKilometers / 2, 2)
    setInverseRadii(this.inverseBaseRadii.value, baseKilometers, 1)
    setInverseRadii(this.inverseTopRadii.value, baseKilometers + thicknessKilometers, 1)
    this.thicknessKilometers.value = thicknessKilometers
    this.coverage.value = state.coverage
    this.weatherCoverage.value = weatherCoverageMean(state.coverage)
    this.maximumOpticalDepth.value = CLOUD_MAXIMUM_OPTICAL_DEPTH * typeDensityScale(state.densityScale, state.cloudType)
    this.volumeExtinction.value = this.maximumOpticalDepth.value / Math.max(thicknessKilometers, VOLUME_SMALLEST_THICKNESS_KILOMETERS)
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
   * and reading it at every step would cost five octaves of noise each.
   */
  weatherAlongRay(span: CloudRaySpan): (distanceKilometers: Node<'float'>) => Node<'float'> {
    return this.alongRay(span, (point, drifted, footprintKilometers) => this.localCoverage(point, drifted, footprintKilometers))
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
    { cameraKilometers, direction, start, end, pixelPerKilometer }: CloudRaySpan,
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

    Loop(loopBound(3), ({ i }) => {
      // A constant before the reads: their own noise loops count with an `i` of their own, which would shadow this one.
      const distanceKilometers = select(i.equal(0), start, select(i.equal(1), halfway, end)).toConst() as unknown as Node<'float'>
      const value = sampleAt(distanceKilometers).toConst()

      If(i.equal(0), () => {
        first.assign(value)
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

  /**
   * At the `'ultra'` quality, how much the far layer counts at `distanceKilometers` from the camera: 0 within the volume,
   * rising to 1 over its last `CLOUD_VOLUME_FADE_SHARE`; the volume counts the rest.
   */
  farWeight(distanceKilometers: Node<'float'>): Node<'float'> {
    const range = this.volumeRangeKilometers
    const share = saturate(distanceKilometers.sub(range.mul(1 - CLOUD_VOLUME_FADE_SHARE)).div(range.mul(CLOUD_VOLUME_FADE_SHARE).add(1e-3)))

    return share.mul(share).mul(float(3).sub(share.mul(2))) as unknown as Node<'float'>
  }

  /**
   * The cloud's density at a point of the shell, 0 to 1, from two fractal noises over the globe: the weather spreads the
   * coverage (cloudy here, clear there, around `coverage` on average), and the clouds' own noise, thresholded by that
   * local coverage, shapes single clouds with cores thicker than their edges. Octaves finer than
   * `SMALLEST_OCTAVE_PIXELS` pixels are left out, so it does not shimmer and from far away costs few noise reads.
   */
  density(point: Node<'vec3'>, footprintKilometers: Node<'float'>): Node<'float'> {
    const drifted = this.driftedPoint(point)
    const { cloudOctaves } = CLOUD_QUALITY_LEVELS[this.quality()]

    return this.cloudField(drifted, this.localCoverage(point, drifted, footprintKilometers), footprintKilometers, cloudOctaves)
  }

  /** How many octaves of the clouds' noise the quality draws, read when a shader is built. */
  get cloudOctaves(): number {
    return CLOUD_QUALITY_LEVELS[this.quality()].cloudOctaves
  }

  /** `noisePointForWind`: the point turned back by the wind's angle, so the clouds move east. */
  driftedPoint(point: Node<'vec3'>): Node<'vec3'> {
    return vec3(
      point.x.mul(this.windCosine).add(point.y.mul(this.windSine)),
      point.y.mul(this.windCosine).sub(point.x.mul(this.windSine)),
      point.z,
    ).toConst() as unknown as Node<'vec3'>
  }

  /** The share of the sky under cloud around a point, 0 to 1: from the coverage map once loaded, else from the weather noise. */
  localCoverage(point: Node<'vec3'>, drifted: Node<'vec3'>, footprintKilometers: Node<'float'>): Node<'float'> {
    const { weatherOctaves } = CLOUD_QUALITY_LEVELS[this.quality()]
    const localCoverage = float(0).toVar()

    If(this.mapWeight.greaterThan(0.5), () => {
      // The map in plate carrée, drifted by the wind since it loaded, at the point's longitude and (geocentric, within 0.2° of geodetic) latitude.
      const mapPoint = vec3(
        point.x.mul(this.mapWindCosine).add(point.y.mul(this.mapWindSine)),
        point.y.mul(this.mapWindCosine).sub(point.x.mul(this.mapWindSine)),
        point.z,
      )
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
    const { value, threshold, shown } = this.cloudNoise(drifted, localCoverage, footprintKilometers, octaves)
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
   * The clouds' noise at a drifted point and its threshold for `localCoverage` (`coverageThreshold`, per pixel): the
   * clouds are where the value is over the threshold, thicker the further over.
   */
  cloudNoise(
    drifted: Node<'vec3'>,
    localCoverage: Node<'float'>,
    footprintKilometers: Node<'float'>,
    octaves: number,
  ): { value: Node<'float'>; threshold: Node<'float'>; shown: Node<'float'> } {
    // Cirrus' noise squeezed north to south (along the polar axis), so its streaks run east to west away from the poles.
    const streaked = vec3(drifted.x, drifted.y, drifted.z.mul(this.streaks.mul(CIRRUS_STRETCH - 1).add(1)))
    // Octaves are culled between their widths east to west and north to south: fine fibres, with the shimmer of the
    // narrowest left to the octaves' fade.
    const streakedFootprint = footprintKilometers.mul(this.streaks.mul(Math.sqrt(CIRRUS_STRETCH) - 1).add(1))
    const cloud = this.fractalNoise(streaked.div(this.cloudSizeKilometers).add(this.seedOffset.yzx), this.cloudSizeKilometers, streakedFootprint, {
      octaves,
      offset: 100,
      evolution: 1,
      persistence: CLOUD_PERSISTENCE,
      normalizingOctaves: CLOUD_QUALITY_LEVELS[this.quality()].cloudOctaves,
    })
    const threshold = float(0.5)
      .add(
        float(0.5)
          .sub(localCoverage)
          .mul(2 * COVERAGE_NOISE_SPREAD),
      )
      .toConst() as unknown as Node<'float'>
    // Cirrus' fibres: the noise folded about its mean (ridged), so the clouds are thin strands along its crossings. Spread
    // back over the same range so the coverage holds: the folded noise crowds near 0 (about half of it within a third of
    // the spread, for noise within the spread two thirds of the time), which the power evens out.
    const folded = saturate(abs(cloud.value.sub(0.5)).div(COVERAGE_NOISE_SPREAD))
    const ridged = float(0.5 + COVERAGE_NOISE_SPREAD).sub(pow(folded, RIDGE_EVENING_POWER).mul(2 * COVERAGE_NOISE_SPREAD))
    const value = mix(cloud.value, ridged, this.streaks) as unknown as Node<'float'>

    return { value, threshold, shown: cloud.shown }
  }

  /**
   * The layer's clouds over a drifted point, for the volume (`CloudEnvelope`): its share of cover rises from none a little
   * outside the layer's cloud edge to all of it inside, so single clouds stray past the edge and thin out towards it, and
   * the cover averages the layer's; the tops rise from `VOLUME_LOWEST_TOP` outside the edge (two thirds of the thickness at it) to the full thickness in the cores.
   */
  volumeEnvelope(drifted: Node<'vec3'>, localCoverage: Node<'float'>, heaping: Node<'float'>, footprintKilometers: Node<'float'>): CloudEnvelope {
    const { value, threshold } = this.cloudNoise(drifted, localCoverage, footprintKilometers, VOLUME_CLOUD_OCTAVES)
    const margin = value.sub(threshold).div(COVERAGE_NOISE_SPREAD).toConst()
    // Stratus covers its area in full, with a sharper edge about the same place; from stratocumulus up, the clouds are lumps.
    const lumpiness = smoothstep(0, 0.5, heaping).toConst() as unknown as Node<'float'>
    const coverageGain = mix(float(STRATUS_COVERAGE_GAIN), float(VOLUME_COVERAGE_GAIN), lumpiness)
    const edgeCoverage = mix(float(0.5), float(VOLUME_EDGE_COVERAGE), lumpiness)

    return {
      // Cumulus stand apart with clear sky between them even in their field's core; stratocumulus may close into a deck.
      coverage: min(saturate(margin.mul(coverageGain).add(edgeCoverage)), mix(float(1), float(VOLUME_HEAPED_MOST_COVERAGE), smoothstep(0.5, 1, heaping)))
        .mul(saturate(this.coverage.mul(50)))
        .toConst() as unknown as Node<'float'>,
      top: mix(float(VOLUME_LOWEST_TOP), float(1), saturate(margin.mul(VOLUME_TOP_GAIN).add(0.5)))
        .mul(heapedTop(heaping))
        .toConst() as unknown as Node<'float'>,
      heaping,
      lumpiness,
      size: saturate(margin.mul(VOLUME_SIZE_GAIN)).toConst() as unknown as Node<'float'>,
      // Geocentric rather than geodetic up: a fifth of a degree apart at most, which a column 2 km tall never shows.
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

  /** The clouds' density at a point of the noise, at a height in the layer, before erosion: docs/spike/SPIKE.md, "Clouds: the volume's shape". */
  cloudAt(textures: CloudNoiseTextures, noisePoint: Node<'vec3'>, height: Node<'float'>, envelope: CloudEnvelope): Node<'float'> {
    const { coverage, top, lumpiness, size, upNoise } = envelope
    const evolving = vec3(0, 0, this.evolution.mul(0.5))
    const lumps = texture3D(textures.shape, noisePoint.div(VOLUME_SHAPE_TILE_KILOMETERS).add(evolving)).level(float(0)).r.toConst()
    // Stratus: one sheet, its lumps pressed flat, from a soft base to a narrowing top.
    const stratusProfile = saturate(height.div(STRATUS_BASE_SOFTNESS)).mul(float(1).sub(smoothstep(top.mul(STRATUS_TOP_NARROWING), top, height)))
    const stratus = saturate(
      lumps
        .mul(1 - STRATUS_SHAPE_FLOOR)
        .add(STRATUS_SHAPE_FLOOR)
        .mul(stratusProfile)
        .sub(float(1).sub(coverage))
        .mul(VOLUME_DENSITY_CONTRAST),
    )
    // Heaped clouds: single cells from the noise read where the column meets the base (small and large cells mixed),
    // each tall and low-based in its core, short and lifted at its edge, its outline carved by the lumps.
    const columnPoint = noisePoint.sub(upNoise.mul(height.mul(this.thicknessKilometers).mul(VOLUME_CELL_VERTICALITY))).toConst()
    const small = texture3D(textures.shape, columnPoint.div(VOLUME_SHAPE_TILE_KILOMETERS).add(evolving).add(0.61)).level(float(0)).r
    const large = texture3D(
      textures.shape,
      columnPoint
        .div(VOLUME_SHAPE_TILE_KILOMETERS * VOLUME_LARGE_SHAPE_SCALE)
        .add(evolving)
        .add(0.37),
    ).level(float(0)).r
    const share = size.mul(VOLUME_LARGE_SHAPE_SHARE).toConst()
    const spread = inverseSqrt(float(1).sub(share).pow(2).add(share.mul(share)))
    const cell = mix(small, large, share).sub(SHAPE_NOISE_MEAN).mul(spread).add(SHAPE_NOISE_MEAN)
    // The cover as the share of columns in a cell: the noise's quantiles, close enough.
    const threshold = float(1).sub(coverage).mul(VOLUME_CELL_THRESHOLD_RANGE).add(VOLUME_CELL_THRESHOLD_FLOOR)
    const strength = saturate(cell.sub(threshold).div(VOLUME_CELL_EDGE_SOFTNESS)).toConst()
    const cellTop = top.mul(mix(float(VOLUME_CELL_LOWEST_TOP), float(1), strength)).toConst()
    const cellBase = top.mul(VOLUME_BASE_LIFT).mul(float(1).sub(strength))
    const profile = saturate(height.sub(cellBase).div(top.mul(VOLUME_BASE_ROUNDING))).mul(
      float(1).sub(smoothstep(cellTop.mul(VOLUME_TOP_NARROWING), cellTop, height)),
    )
    const heaped = saturate(profile.mul(strength).sub(float(1).sub(lumps).mul(VOLUME_CELL_EROSION)).mul(VOLUME_DENSITY_CONTRAST))

    return mix(stratus, heaped, lumpiness) as unknown as Node<'float'>
  }
}
