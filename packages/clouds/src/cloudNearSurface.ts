import type { Node } from 'three/webgpu'
import { If, dot, float, max, min, mix, normalize, pow, saturate, select, sqrt } from 'three/tsl'
import { type CloudEnvelope, type CloudHit, DOME_TOP_LIGHT_GAIN, HEAPED_FLANK_DENSITY, VOLUME_BASE_LIFT, heapedTop } from './cloudNodes.js'
import { type NearRead, type NearTrace, cellTopAt, heightAt, readAt, requiredStrength } from './cloudNearReads.js'
import type { CloudShading } from './cloudShading.js'
import { strengthAt } from './cloudShadowTransmittance.js'
import { CLOUD_ASYMMETRY } from './shell.js'

/** How far a side's surface turns from the camera towards the sun. */
const SIDE_SUN_SHARE = 0.5
/** How far towards the sun a surface reads its own cloud, kilometres, and how deep that way is in the sun's light per kilometre inside. */
const SELF_SHADOW_KILOMETERS: readonly [number, number] = [0.3, 0.9]
const SELF_SHADOW_PER_KILOMETER = 4

/**
 * How opaque a cloud the near layer meets must be to hide the far layer behind it, and the view's optical depth it writes for that
 * (`writeNearHit`): a fainter rim lets the far layer draw where it finds a cloud.
 *
 * @internal
 */
export const NEAR_FAINT_VIEW_OPTICAL_DEPTH = (1 / Math.cbrt(1 - 0.5) - 1) / (0.75 * (1 - CLOUD_ASYMMETRY))

/** The most opaque a cloud the near layer meets is: under 1, so its optical depth stays finite. */
const MOST_OPACITY = 0.999

/** What the near layer writes to `hit`: a cloud lit through `depth` of its column (against the clouds' top), as opaque as its `weight`. */
interface NearHit {
  distanceKilometers: Node<'float'>
  point: Node<'vec3'>
  depth: Node<'float'>
  weight: Node<'float'>
  fromAbove: Node<'float'>
  normal: Node<'vec3'>
}

const writeNearHit = (shading: CloudShading, { distanceKilometers, point, depth, weight, fromAbove, normal }: NearHit, hit: CloudHit): void => {
  // `cloudOpacity` inverted: the pixel is as opaque as the cloud covers it, however deep the light goes into it.
  const transmitted = pow(float(1).sub(min(weight, MOST_OPACITY)), 1 / 3)

  hit.distanceKilometers.assign(distanceKilometers)
  hit.point.assign(point)
  hit.opticalDepth.assign(depth.mul(shading.maximumOpticalDepth))
  hit.viewOpticalDepth.assign(
    float(1)
      .div(transmitted)
      .sub(1)
      .div(0.75 * (1 - CLOUD_ASYMMETRY)),
  )
  hit.fromAbove.assign(fromAbove)
  hit.normal.assign(normal)
  hit.volumeLook?.assign(1)
}

/**
 * A read that met a cloud, and the read before it on the ray (at a negative distance when there was none).
 *
 * @internal
 */
export interface NearFound {
  read: NearRead
  distanceKilometers: Node<'float'>
  strength: Node<'float'>
  margin: Node<'float'>
  /** How opaque the cloud is: its cell's edge across the ground, so its inside is solid however near its surface the read is. */
  opacity: Node<'float'>
  previous: { distanceKilometers: Node<'float'>; strength: Node<'float'>; margin: Node<'float'> }
}

/**
 * The cloud's surface where the ray meets it, from how high up its column that is (`rise`, 0 at its base, 1 at its head): a base faces
 * down, a side towards the camera and partly the sun (light spreads through a cell's flank), a head up. Read off the column alone, not a
 * slope between reads, so neighbouring pixels agree.
 */
const surfaceNormal = (
  shading: CloudShading,
  { up, along }: NearRead,
  direction: Node<'vec3'>,
  { rise, lumpiness }: { rise: Node<'float'>; lumpiness: Node<'float'> },
): Node<'vec3'> => {
  const flat = direction.sub(up.mul(along)).negate()
  const towardsSun = shading.sunDirection.sub(up.mul(dot(shading.sunDirection, up)))
  const across = flat
    .div(max(flat.length(), 1e-3))
    .add(towardsSun.div(max(towardsSun.length(), 1e-3)).mul(SIDE_SUN_SHARE))
    .toConst()
  const towardsCamera = across.div(max(across.length(), 1e-3))
  const upwards = rise.mul(2).sub(1).toConst()
  const side = towardsCamera.mul(sqrt(max(float(1).sub(upwards.mul(upwards)), 0))).add(up.mul(upwards))

  return normalize(mix(up, side, lumpiness).add(up.mul(1e-3))) as unknown as Node<'vec3'>
}

/** A read's distance along the ray, its cell's strength and how far over the strength its height needs that is. */
interface NearSample {
  distanceKilometers: Node<'float'>
  strength: Node<'float'>
  margin: Node<'float'>
}

/** How far inside a cloud a read is: its cell's edge at the strength it has over what its height needs, blurred by `blur`. */
const insideAt = (shading: CloudShading, read: Pick<NearRead, 'drifted' | 'height'>, envelope: CloudEnvelope, blur: Node<'float'>): Node<'float'> => {
  const margin = strengthAt(shading, read, envelope).sub(requiredStrength(read.height, envelope).strength)

  return saturate(margin.add(blur).div(blur.mul(2).add(1 / HEAPED_FLANK_DENSITY))) as unknown as Node<'float'>
}

/**
 * Where the ray crossed into the cloud between the read before (`outside`) and the read that met it: one more read where the margins
 * cross, then the crossing on the side of it that holds the edge, so neighbouring pixels meet the same surface whichever read met it.
 */
const crossInto = (shading: CloudShading, trace: NearTrace, { outside, met }: { outside: NearSample; met: NearSample }): NearSample => {
  const crossingOf = (from: NearSample, to: NearSample): Node<'float'> =>
    saturate(from.margin.div(min(from.margin.sub(to.margin), -1e-4))) as unknown as Node<'float'>
  const guess = mix(outside.distanceKilometers, met.distanceKilometers, crossingOf(outside, met)).toConst() as unknown as Node<'float'>
  const read = readAt(shading, trace.ray, guess)
  const strength = strengthAt(shading, read, trace.envelope).toConst() as unknown as Node<'float'>
  const between = { distanceKilometers: guess, strength, margin: strength.sub(requiredStrength(read.height, trace.envelope).strength) } as NearSample
  const beyond = between.margin.greaterThanEqual(0)
  const from = { distanceKilometers: select(beyond, outside.distanceKilometers, guess), strength: select(beyond, outside.strength, strength) }
  const to = { distanceKilometers: select(beyond, guess, met.distanceKilometers), strength: select(beyond, strength, met.strength) }
  const crossing = crossingOf(
    { ...from, margin: select(beyond, outside.margin, between.margin) } as unknown as NearSample,
    { ...to, margin: select(beyond, between.margin, met.margin) } as unknown as NearSample,
  )

  return {
    distanceKilometers: mix(from.distanceKilometers, to.distanceKilometers, crossing),
    strength: mix(from.strength, to.strength, crossing),
    margin: float(0),
  } as unknown as NearSample
}

/**
 * The share of the sun's light that reaches a point of a cloud's surface through the cloud: two reads of the cells towards the sun, as the
 * shadow reads them, darker the deeper that way runs inside the cloud, so a head's far side and the shaded flanks take the sky's light.
 */
const sunShadeAt = (shading: CloudShading, point: Node<'vec3'>, envelope: CloudEnvelope, blur: Node<'float'>): Node<'float'> => {
  const insideTowardsSun = (kilometers: number): Node<'float'> => {
    const towards = point.add(shading.sunDirection.mul(kilometers)).toConst() as unknown as Node<'vec3'>

    return insideAt(shading, { drifted: shading.driftedPoint(towards), height: heightAt(shading, towards) }, envelope, blur)
  }
  const [near, far] = SELF_SHADOW_KILOMETERS
  const opticalDepth = insideTowardsSun(near)
    .add(insideTowardsSun(far))
    .mul(((near + far) / 2) * SELF_SHADOW_PER_KILOMETER)

  return mix(float(1), opticalDepth.negate().exp(), envelope.lumpiness) as unknown as Node<'float'>
}

/**
 * Writes the cloud a read met to `hit`: where the ray crossed into it between the reads, lit by its surface and the column above.
 *
 * @internal
 */
export const writeCloud = (shading: CloudShading, found: NearFound, trace: NearTrace, hit: CloudHit): void => {
  const { read, previous } = found
  const { top, lumpiness, heaping } = trace.envelope
  const { along, height } = read
  // The cell where the ray crossed into it, so its light does not jump where the read that met it changes; the first read has no read before.
  const metKilometers = float(found.distanceKilometers).toVar()
  const metStrength = float(found.strength).toVar()

  If(previous.distanceKilometers.greaterThanEqual(0), () => {
    const met = { distanceKilometers: found.distanceKilometers, strength: found.strength, margin: found.margin } as NearSample
    const crossed = crossInto(shading, trace, { outside: previous as unknown as NearSample, met })

    metKilometers.assign(crossed.distanceKilometers)
    metStrength.assign(crossed.strength)
  })
  const cellTop = cellTopAt(metStrength as unknown as Node<'float'>, trace.envelope)
  const cellBase = top
    .mul(VOLUME_BASE_LIFT)
    .mul(float(1).sub(saturate(metStrength)))
    .toConst()
  const descending = along.lessThan(0)
  const point = trace.ray.cameraKilometers.add(trace.ray.direction.mul(metKilometers)).toConst() as unknown as Node<'vec3'>
  const rise = saturate(
    heightAt(shading, point)
      .sub(cellBase)
      .div(max(cellTop.sub(cellBase), 1e-3)),
  ).toConst() as unknown as Node<'float'>
  // A head seen from above is lit through its whole column; a base or a side, through the part above it.
  const column = select(descending, mix(top, cellTop.sub(cellBase), lumpiness), mix(top, cellTop, lumpiness).sub(height))
  const depth = saturate(max(column, 0).div(heapedTop(heaping))).toConst()
  // A head seen from above is a top, however thin, barely turned to the camera; from below, a side is lit more the higher up it is, a base
  // not at all.
  const normal = surfaceNormal(shading, read, trace.ray.direction, {
    rise: select(descending, mix(float(1), rise, 0.3), rise) as unknown as Node<'float'>,
    lumpiness,
  })
  const sideLit = sqrt(rise).mul(lumpiness)

  writeNearHit(
    shading,
    {
      distanceKilometers: metKilometers as unknown as Node<'float'>,
      point,
      depth: depth as unknown as Node<'float'>,
      weight: found.opacity,
      fromAbove: select(descending, mix(saturate(depth.mul(DOME_TOP_LIGHT_GAIN)), saturate(rise.add(0.5)), lumpiness), sideLit) as unknown as Node<'float'>,
      normal,
    },
    hit,
  )
  hit.sunShade?.assign(sunShadeAt(shading, point, trace.envelope, read.blur))
}
