import type { Node } from 'three/webgpu'
import { Break, If, Loop, abs, ceil, clamp, cross, dot, exp, float, floor, int, max, min, mix, normalize, saturate, select, sqrt, vec3 } from 'three/tsl'
import {
  type CloudEnvelope,
  type CloudHit,
  type CloudViewNodes,
  type CloudVolume,
  DOME_TOP_LIGHT_GAIN,
  HEAPED_CREASE_SHARE,
  MARCH_SEARCH_DENSITY_FLOOR,
  MARCH_SEARCH_OCTAVES,
  MARCH_SMALLEST_DENSITY,
  SMALLEST_OCTAVE_PIXELS,
  VOLUME_CLEAR_STEPS_BEFORE_STRIDE,
  VOLUME_CLEAR_STRIDE,
  VOLUME_CLOUD_STEP_PARTS,
  VOLUME_DETAIL_TILE_KILOMETERS,
  VOLUME_EDGE_DENSITY,
  VOLUME_FEWEST_STEPS,
  VOLUME_LONGEST_CLOUD_STEP_KILOMETERS,
  VOLUME_MOST_CLOUD_STEP_PARTS,
  VOLUME_NEAR_STEP_KILOMETERS,
  VOLUME_NEAR_STEP_SHARE,
  VOLUME_OPAQUE_TRANSMITTANCE,
  VOLUME_SHAPE_TILE_KILOMETERS,
  VOLUME_SHORTEST_STEP_KILOMETERS,
  VOLUME_SMALLEST_COVERAGE,
  VOLUME_STEP_BACK_BUDGET,
  heapedTop,
  HEIGHT_FIELD_NORMAL_LONGEST_KILOMETERS,
  HEIGHT_FIELD_NORMAL_PIXELS,
  HEIGHT_FIELD_NORMAL_SHORTEST_KILOMETERS,
} from './cloudNodes.js'
import { cloudNoiseAlongRay } from './cloudNoiseAlongRay.js'
import type { CloudShading } from './cloudShading.js'
import type { CloudRaySpan } from './cloudShadingTypes.js'
import { cloudDetail } from './cloudVolumeShape.js'
import { cloudNoiseTextures } from './noise.js'
import {
  type CloudThicknessFind,
  type CloudThicknessRay,
  type CloudVolumeRay,
  type ErodedDensity,
  type LitVolumeColumn,
  type VolumeColumn,
  type VolumeMarch,
  type VolumeSample,
  type VolumeSampling,
} from './cloudMarchTypes.js'
import { CloudVolumeLighting } from './cloudVolumeLighting.js'

/**
 * The marches through the clouds: through the layer's thickness (a height field) and through
 * the volume near the camera, over `CloudShading`'s cloud field.
 *
 * @internal
 */
export class CloudMarch {
  protected readonly shading: CloudShading
  /** The sun, the Moon and the sky in the volume (`volumeLights`, `sunDepth`, `inScatteredLight`). */
  readonly volumeLighting: CloudVolumeLighting

  constructor(shading: CloudShading) {
    this.shading = shading
    this.volumeLighting = new CloudVolumeLighting(shading)
  }

  /**
   * The clouds through the layer's thickness, for a pixel that sees it at a slant: up to `maximumSteps` steps from where
   * the ray enters the layer to where it leaves it (or meets the scene). The clouds are a height field over the base
   * (dense clouds stand taller), and the first one the ray meets is drawn as the sheet draws its clouds: its top from
   * above, its base from below, or its dome's flank between. Writes it to `hit`. Steps far apart (long chords towards
   * the horizon) read coarser noise, so far clouds soften rather than alias.
   */
  marchThickness(view: CloudViewNodes, ray: CloudThicknessRay, hit: CloudHit): void {
    const { direction, startKilometers, farJitter, sceneKilometers, pixelPerKilometer, thicknessPixels, maximumSteps } = ray
    const { cameraKilometers } = view
    const belowBase = view.scaledOffsetBase.lessThan(0)
    const slab = this.shading.slabSegment(view, direction)
    const enter = max(slab.enter, startKilometers).toConst()
    const leave = min(slab.leave, sceneKilometers).toConst()

    If(slab.hits.and(leave.greaterThan(enter)).and(leave.greaterThan(0)), () => {
      const steps = clamp(ceil(thicknessPixels.div(3)), 3, maximumSteps).toConst()
      const stepKilometers = leave.sub(enter).div(steps).toConst()
      const heapingAlong = this.shading.heapingAlongRay({ cameraKilometers, direction, start: max(enter, 0), end: max(leave, 0), pixelPerKilometer })
      const hitDistance = float(-1).toVar()
      const hitDensity = float(0).toVar()
      const previousGap = float(0).toVar()
      const previousDistance = float(0).toVar()
      const previousDensity = float(0).toVar()

      // Parallax occlusion mapping through the height field: each step's cloud rises from the base to the thickness
      // times its density; the first step inside one ends the search, and the crossing is found between it and the step
      // before (the secant), so the clouds' outlines are smooth without more steps.
      Loop(maximumSteps + 1, ({ i }) => {
        If(float(i).greaterThan(steps), () => {
          Break()
        })
        const distanceKilometers = enter.add(float(i).mul(stepKilometers)).toConst()
        const point = cameraKilometers.add(direction.mul(distanceKilometers)).toConst()
        // Height above the base: the point's distance from the centre less the base's radius in its direction.
        const radius = point.length()
        const heightKilometers = radius.sub(radius.div(point.mul(this.shading.inverseBaseRadii).length())).toConst()
        // The search reads only the clouds' coarse octaves (the fine ones, a fifth of their amplitude, are read once at the
        // hit), under the weather read at the step. Detail finer than a step would only alias between neighbouring pixels: it
        // is left out (the clouds' edges widen instead), so long steps towards the horizon draw smooth, softer clouds.
        const footprintKilometers = max(distanceKilometers.mul(pixelPerKilometer), stepKilometers.div(SMALLEST_OCTAVE_PIXELS))
        const drifted = this.shading.driftedPoint(point)
        const field = this.shading.cloudFieldWithTop(
          drifted,
          this.shading.localCoverage(point, drifted, footprintKilometers),
          footprintKilometers,
          MARCH_SEARCH_OCTAVES,
        )
        const density = field.density.toConst()
        // How far above the cloud's dome the step is: inside it when not positive.
        const gap = heightKilometers.sub(field.top.mul(this.shading.thicknessKilometers).mul(heapedTop(heapingAlong(distanceKilometers)))).toConst()
        // In the fade band, only the pixels where the far layer has taken over from the volume see it.
        const counts = density.greaterThan(MARCH_SMALLEST_DENSITY).and(this.shading.farWeight(distanceKilometers).greaterThan(farJitter))

        If(gap.lessThanEqual(0).and(counts), () => {
          If(i.equal(0).or(previousGap.lessThanEqual(0)), () => {
            // Already inside a cloud where the ray enters the layer (its base, seen from below), or after a step in air
            // too thin to count: this step is the hit.
            hitDistance.assign(distanceKilometers)
            hitDensity.assign(density)
          }).Else(() => {
            const share = saturate(previousGap.div(previousGap.sub(gap)))

            hitDistance.assign(previousDistance.add(stepKilometers.mul(share)))
            hitDensity.assign(mix(previousDensity, density, share))
          })
          Break()
        })
        previousGap.assign(gap)
        previousDistance.assign(distanceKilometers)
        previousDensity.assign(density)
      })
      If(hitDistance.greaterThanEqual(0), () => {
        const heaping = heapingAlong(hitDistance)

        this.writeThicknessHit({ cameraKilometers, direction, pixelPerKilometer, belowBase, hitDistance, hitDensity, stepKilometers, heaping }, hit)
      })
    })
  }

  /**
   * Writes the cloud the thickness march found at `hitDistance` to `hit`, with all its octaves, and the normal of its dome:
   * two more reads of the dome's height across the tangent plane, from above only, for the slopes' light and shade.
   */
  protected writeThicknessHit(found: CloudThicknessFind, hit: CloudHit): void {
    const { cameraKilometers, direction, pixelPerKilometer, belowBase, hitDistance, hitDensity, stepKilometers, heaping } = found
    const point = cameraKilometers.add(direction.mul(hitDistance)).toConst()
    const up = point.mul(this.shading.inverseSquaredRadii).normalize().toConst()
    const incidence = max(abs(dot(direction, up)), 0.02).toConst()
    const pixelKilometers = hitDistance.mul(pixelPerKilometer).toConst()
    // All the octaves, filtered close to the sheet's filtering where it hands over, so the two meet without a seam; the normal's reads use the same.
    const footprintKilometers = max(pixelKilometers, stepKilometers.div(SMALLEST_OCTAVE_PIXELS)).toConst()
    const coverage = this.shading.localCoverage(point, this.shading.driftedPoint(point), footprintKilometers).toConst()
    const spacing = clamp(
      pixelKilometers.mul(HEIGHT_FIELD_NORMAL_PIXELS),
      HEIGHT_FIELD_NORMAL_SHORTEST_KILOMETERS,
      HEIGHT_FIELD_NORMAL_LONGEST_KILOMETERS,
    ).toConst()
    // Any two directions across the tangent plane will do; the polar axis fails only at the poles.
    const across = normalize(cross(select(abs(up.z).lessThan(0.99), vec3(0, 0, 1), vec3(1, 0, 0)), up)).toConst()
    const along = cross(up, across).toConst()
    const centreDensity = float(0).toVar()
    const centreTop = float(0).toVar()
    const acrossTop = float(0).toVar()
    const alongTop = float(0).toVar()

    // The reads in a loop rather than three inlined copies of the noise, which made this pass slow to compile.
    Loop({ start: int(0), end: select(belowBase, int(1), int(3)), type: 'int', condition: '<' }, ({ i }) => {
      const offset = select(i.equal(0), vec3(0), select(i.equal(1), across, along))
        .mul(spacing)
        .toConst()
      const field = this.shading.cloudFieldWithTop(this.shading.driftedPoint(point.add(offset)), coverage, footprintKilometers, this.shading.cloudOctaves)
      const top = field.top.toConst()

      If(i.equal(0), () => {
        centreDensity.assign(field.density)
        centreTop.assign(top)
      })
        .ElseIf(i.equal(1), () => {
          acrossTop.assign(top)
        })
        .Else(() => {
          alongTop.assign(top)
        })
    })
    const density = max(centreDensity, hitDensity.mul(MARCH_SEARCH_DENSITY_FLOOR)).toConst()

    hit.distanceKilometers.assign(hitDistance)
    hit.point.assign(point)
    hit.opticalDepth.assign(density.mul(this.shading.maximumOpticalDepth))
    hit.viewOpticalDepth.assign(hit.opticalDepth.div(incidence))
    hit.fromAbove.assign(select(belowBase, float(0), saturate(density.mul(DOME_TOP_LIGHT_GAIN))))

    const slopeScale = this.shading.thicknessKilometers.mul(heapedTop(heaping)).div(spacing).toConst()
    const tilted = up.sub(across.mul(acrossTop.sub(centreTop).mul(slopeScale))).sub(along.mul(alongTop.sub(centreTop).mul(slopeScale)))
    // The sheet lights its tops as flat where the layer spans under two pixels: the slopes fade in from there to four.
    const thicknessPixels = this.shading.thicknessKilometers.mul(sqrt(float(1).sub(incidence.mul(incidence)))).div(pixelKilometers)
    const slopeShare = saturate(thicknessPixels.mul(0.5).sub(1))

    // Only a top seen from above shows its slopes.
    hit.normal.assign(select(belowBase, up, normalize(mix(up, tilted, slopeShare))))
  }

  /**
   * The volumetric clouds along a pixel's ray from `enter` to `leave` (kilometres, within the volume's range):
   * steps that lengthen with the distance, each reading the clouds' density in 3D, the layer's own
   * clouds (the same weather and the same coarse noise, so the volume and the far layer draw the same clouds) setting the
   * cover and height of single clouds that the 3D noise forms. Each step is lit by the sun and the Moon through the cloud
   * above it, with the light scattered many times approximated in octaves, by the sky and by the ground; it writes the light gathered,
   * the share let through and its mean distance to `volume`.
   */
  marchVolume(view: CloudViewNodes, ray: CloudVolumeRay, volume: CloudVolume): void {
    const { cameraKilometers } = view
    const { direction, enter, leave, pixelPerKilometer, maximumSteps, jitter } = ray
    // A ray going away from the layer still meets its shells behind the camera: only ahead counts.
    const span = this.shading.cloudySpan(cameraKilometers, direction, {
      start: max(enter, 0).toConst() as unknown as Node<'float'>,
      end: min(leave, this.shading.volumeEndKilometers(jitter)).toConst() as unknown as Node<'float'>,
    })
    const start = span.start.toConst()
    const end = span.end.toConst()

    If(end.greaterThan(start), () => {
      const march = this.beginVolumeMarch(view, ray, { cameraKilometers, direction, start, end, pixelPerKilometer })
      const { radiance, transmittance, weightedDistance, seenKilometers, weights } = march

      Loop(maximumSteps + VOLUME_STEP_BACK_BUDGET + VOLUME_MOST_CLOUD_STEP_PARTS, () => {
        this.volumeStep(march)
      })
      volume.radiance.assign(radiance)
      volume.transmittance.assign(transmittance)
      volume.distanceKilometers.assign(weightedDistance.div(max(weights, 1e-6)))
      volume.seenKilometers.assign(seenKilometers)
    })
  }

  /** The volumetric march's constants along the ray, its lights and its variables, in the order the shader declares them. */
  protected beginVolumeMarch(view: CloudViewNodes, ray: CloudVolumeRay, span: CloudRaySpan): VolumeMarch {
    const { cameraKilometers, direction, start, end, pixelPerKilometer } = span
    const { atmosphere, maximumSteps, jitter } = ray
    const textures = cloudNoiseTextures()
    const coverageAlong = this.shading.weatherAlongRay(span)
    const heapingAlong = this.shading.heapingAlongRay(span)
    const noiseAlong = cloudNoiseAlongRay(this.shading, span)
    // The light at the ray's middle, the same over the volume. Moved to mid-height: from inside a cloud, the middle of the rays
    // that climb is high and of those that go down low, and in haze the light changed along the horizon.
    const alongRay = cameraKilometers.add(direction.mul(start.add(end).mul(0.5))).toConst()
    const middle = alongRay.div(alongRay.mul(this.shading.inverseRadii).length()).toConst()
    const up = middle.mul(this.shading.inverseSquaredRadii).normalize().toConst()
    const lights = this.volumeLighting.volumeLights(atmosphere, middle, up, direction)
    // The steps spread over the ray, shorter near the camera, each pixel offset by its own share of a step (a fine
    // grain). How: docs/spike/SPIKE.md, "Clouds: the volume's steps".
    const length = end.sub(start).toConst()
    const steps = clamp(ceil(length.div(VOLUME_SHORTEST_STEP_KILOMETERS)), Math.min(VOLUME_FEWEST_STEPS, maximumSteps), maximumSteps).toConst()
    const shareStep = float(1).div(steps).toConst()
    // The light's direction in the drifted noise, and how fast a path towards it climbs through the layer, per kilometre.
    const sunDrifted = this.shading.driftedPoint(lights.sunDirection).toConst()
    const sunRise = dot(up, lights.sunDirection).div(this.shading.thicknessKilometers).toConst()
    const transmittance = float(1).toVar()
    const radiance = vec3(0).toVar()
    const weightedDistance = float(0).toVar()
    // Through clear air the march strides `VOLUME_CLEAR_STRIDE` steps at a time and steps back into a cloud it lands in, never
    // past the ray's last step. Why: docs/spike/SPIKE.md, "Clouds: striding through clear air".
    const index = float(0).toVar()
    const share = jitter.mul(shareStep).toVar()
    const stride = float(1).toVar()
    // The steps the march took to reach this sample: a sample reached by a stride is only a probe.
    const advance = float(1).toVar()
    const clearSteps = float(0).toVar()
    // The share of a step the march moves by: less than one inside a cloud (`VOLUME_CLOUD_STEP_PARTS`), until as many parts were empty.
    const part = float(1).toVar()
    // 0 right after a sample that was lit, so that a step cut into parts is not counted twice.
    const emptyParts = float(1).toVar()
    const partsLeft = float(VOLUME_MOST_CLOUD_STEP_PARTS).toVar()

    return {
      cameraKilometers,
      direction,
      pixelPerKilometer,
      jitter,
      textures,
      coverageAlong,
      heapingAlong,
      noiseAlong,
      up,
      lights,
      start,
      length,
      steps,
      shareStep,
      // They start short level with the layer too: longer, the mist around the camera changed shade along a line.
      nearShare: min(steps.mul(VOLUME_NEAR_STEP_KILOMETERS).div(length), VOLUME_NEAR_STEP_SHARE).toConst(),
      sunDrifted,
      sunRise,
      transmittance,
      radiance,
      weightedDistance,
      seenKilometers: float(0).toVar(),
      weights: float(0).toVar(),
      index,
      share,
      stride,
      advance,
      clearSteps,
      part,
      emptyParts,
      partsLeft,
    } as unknown as VolumeMarch
  }

  /** One step of the volumetric march: through clear air in strides, through a cloud's column step by step, inside the cloud in parts of one. */
  protected volumeStep(march: VolumeMarch): void {
    const { transmittance, index, steps, share, jitter, shareStep, advance, stride, clearSteps, part, emptyParts, partsLeft } = march

    If(transmittance.lessThan(VOLUME_OPAQUE_TRANSMITTANCE).or(share.greaterThanEqual(1)), () => {
      Break()
    })
    const sample = this.volumeSample(march)
    const { inColumn } = sample

    If(inColumn.greaterThan(0).and(advance.greaterThan(1)), () => {
      // A stride landed in a cloud: back to the step after the last clear one (never sampled yet), and on step by step
      // from there, so this sample is read again, and counted, one step at a time.
      index.subAssign(advance.sub(1))
      share.assign(index.add(jitter).mul(shareStep))
      advance.assign(1)
      stride.assign(1)
      clearSteps.assign(0)
    }).Else(() => {
      If(inColumn.greaterThan(0), () => {
        clearSteps.assign(0)
      })
        .ElseIf(part.lessThan(1), () => {
          emptyParts.addAssign(1)
        })
        .Else(() => {
          clearSteps.addAssign(1)
          emptyParts.assign(1)
          If(clearSteps.greaterThanEqual(VOLUME_CLEAR_STEPS_BEFORE_STRIDE), () => {
            stride.assign(VOLUME_CLEAR_STRIDE)
          })
        })
      advance.assign(max(min(stride, steps.sub(1).sub(index)), 1))
      If(part.lessThan(1), () => {
        advance.assign(part)
        partsLeft.subAssign(1)
      })
      If(inColumn.greaterThan(0), () => {
        this.sampleColumn(march, sample)
      })
      part.assign(select(emptyParts.lessThan(VOLUME_CLOUD_STEP_PARTS).and(partsLeft.greaterThan(0)), part, 1))
      index.addAssign(advance)
      share.assign(index.add(jitter).mul(shareStep))
    })
  }

  /** Where a step of the volumetric march lies, and the layer's clouds there (`volumeEnvelope`). */
  volumeSample(march: VolumeSampling): VolumeSample {
    const { start, length, share, nearShare, shareStep, cameraKilometers, direction, pixelPerKilometer, coverageAlong, heapingAlong, noiseAlong, part } = march
    const distance = start.add(length.mul(share.mul(nearShare).add(share.mul(share).mul(float(1).sub(nearShare))))).toConst()
    const wholeStep = length
      .mul(share.mul(float(2).sub(nearShare.mul(2))).add(nearShare))
      .mul(shareStep)
      .toConst()
    const step = wholeStep.mul(part).toConst()
    // The same detail whether a step is whole or a part: else a whole one could meet a cloud its parts do not find, again and again.
    const cloudStep = select(wholeStep.greaterThan(VOLUME_LONGEST_CLOUD_STEP_KILOMETERS), wholeStep.div(VOLUME_CLOUD_STEP_PARTS), wholeStep)
    const point = cameraKilometers.add(direction.mul(distance)).toConst()
    const radius = point.length()
    const height = radius
      .sub(radius.div(point.mul(this.shading.inverseBaseRadii).length()))
      .div(this.shading.thicknessKilometers)
      .toConst()
    const drifted = this.shading.driftedPoint(point).toConst()
    const footprintKilometers = max(distance.mul(pixelPerKilometer), cloudStep.div(SMALLEST_OCTAVE_PIXELS)).toConst()
    // The layer's clouds here (`volumeEnvelope`), only read in the layer.
    const envelope: CloudEnvelope = {
      coverage: float(0).toVar(),
      top: float(0).toVar(),
      heaping: float(0).toVar(),
      lumpiness: float(0).toVar(),
      carving: float(0).toVar(),
      upNoise: vec3(0, 0, 1).toVar(),
    } as unknown as CloudEnvelope
    const insideKilometers = float(0).toVar()
    const inColumn = float(0).toVar()

    If(height.greaterThan(0).and(height.lessThan(1)), () => {
      const coverage = coverageAlong(distance)
      // The layer's clouds here: how much of the sky the 3D noise covers, and how high it may rise.
      const here = this.shading.volumeEnvelope(
        drifted,
        noiseAlong(distance, footprintKilometers as unknown as Node<'float'>),
        coverage,
        heapingAlong(distance).toConst() as unknown as Node<'float'>,
      )

      envelope.coverage.assign(here.coverage)
      envelope.top.assign(here.top)
      envelope.heaping.assign(here.heaping)
      envelope.lumpiness.assign(here.lumpiness)
      envelope.carving.assign(here.carving)
      envelope.upNoise.assign(here.upNoise)
      if (here.insideKilometers) insideKilometers.assign(here.insideKilometers)

      inColumn.assign(select(here.coverage.greaterThan(VOLUME_SMALLEST_COVERAGE).and(here.top.greaterThan(height)), float(1), float(0)))
    })

    return { distance, step, height, drifted, footprintKilometers, envelope: { ...envelope, insideKilometers }, inColumn } as unknown as VolumeSample
  }

  /** A sample's densest extinction, and where it reads the noise. */
  columnAt(sample: VolumeSample): VolumeColumn {
    const columnExtinction = this.shading.volumeExtinction.div(heapedTop(sample.envelope.heaping)).toConst()
    const noisePoint = sample.drifted.add(this.shading.seedOffset.zxy.mul(VOLUME_SHAPE_TILE_KILOMETERS)).toConst()

    return { ...sample, columnExtinction, noisePoint } as unknown as VolumeColumn
  }

  /** A step in a cloud's column: its lumps from the shape noise, then eroded and lit where there are any, and how far to move on. */
  protected sampleColumn(march: VolumeMarch, sample: VolumeSample): void {
    const { textures, index, jitter, advance, part, emptyParts, partsLeft } = march
    const { step, envelope } = sample
    const column = this.columnAt(sample)
    const lumps = this.shading.cloudAt(textures, column, envelope).toConst()

    If(lumps.greaterThan(0).and(part.equal(1)).and(partsLeft.greaterThan(0)).and(step.greaterThan(VOLUME_LONGEST_CLOUD_STEP_KILOMETERS)), () => {
      // A whole step landed in the cloud: back to just after the one before (no further than the ray's start), and on in
      // parts, this one left out. Not back over a step that was lit whole.
      const back = min(floor(index.add(jitter).mul(VOLUME_CLOUD_STEP_PARTS)), VOLUME_CLOUD_STEP_PARTS - 1)

      part.assign(1 / VOLUME_CLOUD_STEP_PARTS)
      advance.assign(select(emptyParts.equal(0), 0, back.div(-VOLUME_CLOUD_STEP_PARTS)))
      emptyParts.assign(0)
      partsLeft.subAssign(1)
    }).Else(() => {
      If(lumps.greaterThan(0), () => {
        emptyParts.assign(0)
        this.erodeLumps(march, column, lumps)
      }).Else(() => {
        emptyParts.addAssign(1)
      })
    })
  }

  /** The lumps eroded by the detail noise: the cloud's density there, and how its creases are lit. */
  erodedDensity({ textures }: Pick<VolumeMarch, 'textures'>, column: VolumeColumn, lumps: Node<'float'>): ErodedDensity {
    const { noisePoint, height, envelope, footprintKilometers } = column
    const evolved = noisePoint.add(vec3(0, this.shading.evolution.mul(VOLUME_DETAIL_TILE_KILOMETERS), 0)).toConst()
    const { erosion, creases } = cloudDetail({ textures, noisePoint: evolved, height, footprintKilometers }, envelope, lumps)
    // The noise's bumps add at most what is there: the density still starts from 0 at the outline.
    const eroded = saturate(lumps.sub(max(erosion, lumps.negate()))).toConst()
    // Thin where it starts, so that the torn edges fade out as wisps.
    const density = eroded.mul(mix(float(VOLUME_EDGE_DENSITY), float(1), eroded)).toConst() as unknown as Node<'float'>

    // Heaped clouds' billows shade themselves.
    const shaded = mix(creases, float(1), this.shading.heapedShare(envelope).mul(1 - HEAPED_CREASE_SHARE)).toConst() as unknown as Node<'float'>

    return { density, creases: shaded }
  }

  /** The step's density and extinction, then its light where it shows. */
  protected erodeLumps(march: VolumeMarch, column: VolumeColumn, lumps: Node<'float'>): void {
    const { density, creases } = this.erodedDensity(march, column, lumps)
    const extinction = density.mul(column.columnExtinction).toConst()

    If(extinction.greaterThan(0), () => {
      this.scatterStep(march, { ...column, creases, depth: lumps }, density, extinction)
    })
  }

  /** The light a step scatters towards the camera and the share of the light behind it that it lets through. */
  protected scatterStep(march: VolumeMarch, column: LitVolumeColumn, density: Node<'float'>, extinction: Node<'float'>): void {
    const { transmittance, radiance, weightedDistance, seenKilometers, weights } = march
    const { step, distance } = column
    const stepTransmittance = exp(extinction.mul(step).negate()).toConst()
    // Each step's share of the light, integrated over the step: exact for a constant density.
    const absorbed = transmittance.mul(float(1).sub(stepTransmittance)).toConst()
    // The cloud between the point and the sun: a few steps towards it through the lumps (under the same envelope:
    // its coarse noise barely changes over them), then the rest of the way to the top, at the clouds' mean density.
    // Skipped by night and for steps too faint to show; each step stops once the cloud in between is opaque.
    const sunDepth = this.volumeLighting.sunDepth(march, column, absorbed)
    const inScattered = this.volumeLighting.inScatteredLight(march, column, density, sunDepth)
    const { flashes } = this.volumeLighting

    if (flashes !== null) {
      const point = march.cameraKilometers.add(march.direction.mul(distance)) as unknown as Node<'vec3'>

      inScattered.addAssign(flashes.light(point, column.columnExtinction))
    }

    radiance.addAssign(inScattered.mul(absorbed))
    weightedDistance.addAssign(distance.mul(absorbed))
    weights.addAssign(absorbed)
    // Not the mean, which thin cloud around the camera pulls away from what shows through it.
    seenKilometers.assign(select(transmittance.greaterThan(0.5), distance, seenKilometers))
    transmittance.mulAssign(stepTransmittance)
  }
}
