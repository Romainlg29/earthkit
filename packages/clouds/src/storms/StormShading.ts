import type { Node } from 'three/webgpu'
import { If, Loop, clamp, dot, exp, float, max, min, mix, mx_noise_float, saturate, select, sqrt, texture3D, vec3, vec4 } from 'three/tsl'

import type { CloudNoiseTextures } from '../cloudMarchTypes.js'
import { EARTH_RADIUS_KILOMETERS, NOISE_FADE_TILE_SHARE, SHAPE_NOISE_MEAN, VOLUME_SHAPE_TILE_KILOMETERS, type CloudEnvelope } from '../cloudNodes.js'
import { CloudShading, type CloudRain, type CloudSpan } from '../cloudShading.js'
import type { CloudPoint } from '../cloudVolumeShape.js'
import { CloudStorms, VALUES_PER_STORM } from './CloudStorms.js'

type Float = Node<'float'>
type Vec3 = Node<'vec3'>

/** The billows' two sizes, as the shape noise's tile, kilometres, and the share of the larger. */
const LARGE_BILLOW_TILE_KILOMETERS = 9
const SMALL_BILLOW_TILE_KILOMETERS = 2.6
const LARGE_BILLOW_SHARE = 0.6
/** How much of a storm's rounded shape the billows eat, and how fast the cloud thickens inwards from there: an anvil is thin ice. */
const TOWER_EROSION = 0.75
const ANVIL_EROSION = 0.5
const TOWER_CONTRAST = 6
const ANVIL_CONTRAST = 1.2
/** An anvil's lumps are drawn out along the wind this many times, and its small ones cut this much less than a tower's. */
const ANVIL_STRETCH = 4
const ANVIL_LUMPINESS = 0.15
/** An anvil's top is flat under the tropopause: this share of its thickness lies above its widest level. */
const ANVIL_UPPER_SHARE = 0.3
/** The flank the rain falls from stands this share of the tower's height. */
const FLANK_HEIGHT_SHARE = 0.5
/** The base firms up over this height, kilometres. */
const BASE_SOFTNESS_KILOMETERS = 0.15
/** An anvil's density in the far layer against a tower's. */
const FAR_ANVIL_DENSITY = 0.5
/** The rain's cloud is this dense, of the layer's densest: dark, not black. */
const RAIN_CORE_DENSITY = 0.7
/** How much narrower than at its foot a tower is at its top. */
const DOME_TAPER = 0.6
/** How far from the camera the storms' rain is drawn, kilometres: a storm shows from much farther than a cell of a layer. */
const STORM_RAIN_RANGE_KILOMETERS = 150

/** A storm as the shader reads it (`CloudStorms.pack`), kilometres. */
interface StormNodes {
  up: Vec3
  radius: Float
  foot: Vec3
  top: Float
  downwind: Vec3
  anvilDrift: Float
  anvilRadius: Float
  anvilTop: Float
  anvilThickness: Float
  rainDrift: Float
  strength: Float
  rain: Float
  billowRise: Float
  reach: Float
}

/** A point against a storm: across from its foot, how high over the layer's base, and the squared distances over the radii of its parts. */
interface StormPoint {
  storm: StormNodes
  across: Vec3
  height: Float
  tower: Float
  flank: Float
  anvil: Float
}

/**
 * The cloud field of a layer of storms: each a tower, a lower flank over its rain and an anvil, rounded shapes that billows
 * eat into, in place of the layer's fractal noise. How: docs/spike/SPIKE.md, "Clouds: placed storms".
 *
 * @internal
 */
export class StormShading extends CloudShading {
  readonly storms = new CloudStorms()
  override readonly rainRangeKilometers = STORM_RAIN_RANGE_KILOMETERS

  override weatherAlongRay(): (distanceKilometers: Float) => Float {
    return () => float(1) as unknown as Float
  }

  override heapingAlongRay(): (distanceKilometers: Float) => Float {
    return () => float(1) as unknown as Float
  }

  override heaping(): Float {
    return float(1) as unknown as Float
  }

  override layerCoverage(): Float {
    return float(1) as unknown as Float
  }

  /** Without the bands: a layer of storms has none. */
  override bandedCoverage(): Float {
    return float(1) as unknown as Float
  }

  override cloudNoiseValue(): { value: Float; shown: Float } {
    return { value: float(1), shown: float(1) } as unknown as { value: Float; shown: Float }
  }

  /** Never cirrus: the storms' column at the point, whatever the settings say. */
  override density(point: Vec3): Float {
    return this.cloudFieldWithTop(this.driftedPoint(point)).density
  }

  /** The storms' column over a point, for the sun shadow, the reflections and past the volume's reach. */
  override cloudFieldWithTop(drifted: Vec3): { density: Float; top: Float } {
    const density = float(0).toVar()
    const top = float(0).toVar()
    // The far layer has no billows: an uneven rim stands in for them.
    const rim = mx_noise_float(drifted.mul(1 / 4)).mul(0.25)

    this.eachStorm(drifted, point => {
      const { storm } = point
      const tower = saturate(storm.strength.sub(point.tower).add(rim).mul(4))
      const flank = saturate(storm.rain.sub(point.flank).add(rim).mul(4))
      const anvil = saturate(float(1).sub(point.anvil).add(rim).mul(2)).mul(saturate(storm.anvilThickness)).mul(FAR_ANVIL_DENSITY)

      density.assign(max(density, max(anvil, max(tower, flank))))
      top.assign(max(top, columnTop(point)))
    })

    return { density: density as unknown as Float, top: saturate(top.div(this.thicknessKilometers)).toConst() as unknown as Float }
  }

  override volumeEnvelope(drifted: Vec3): CloudEnvelope {
    const inside = float(0).toVar()
    const heaped = float(0).toVar()
    const top = float(0).toVar()

    this.eachStorm(drifted, point => {
      heaped.assign(max(heaped, max(towerShape(point), flankShape(point))))
      inside.assign(max(inside, max(heaped, anvilShape(point))))
      top.assign(max(top, columnTop(point)))
    })

    return {
      coverage: select(inside.greaterThan(0), float(1), float(0)).toConst(),
      top: clamp(top.div(this.thicknessKilometers), 1e-3, 1).toConst(),
      heaping: float(1),
      // From smooth ice to billows over the tower's edge.
      lumpiness: mix(float(ANVIL_LUMPINESS), float(1), saturate(heaped.mul(4))).toConst(),
      size: float(1),
      upNoise: drifted.normalize().toConst(),
    } as unknown as CloudEnvelope
  }

  override cloudAt(textures: CloudNoiseTextures, { noisePoint, footprintKilometers }: CloudPoint): Float {
    const drifted = noisePoint.sub(this.seedOffset.zxy.mul(VOLUME_SHAPE_TILE_KILOMETERS)).toConst() as unknown as Vec3
    const shape = float(0).toVar()
    const contrast = float(TOWER_CONTRAST).toVar()
    const erosion = float(TOWER_EROSION).toVar()
    // In the storm's own axes, so that its billows travel with it.
    const billowPoint = vec3(0).toVar()
    const density = float(0).toVar()

    this.eachStorm(drifted, point => {
      const { storm, across, height } = point
      const heaped = max(towerShape(point), flankShape(point)).toConst()
      const anvil = anvilShape(point).toConst()
      const best = max(heaped, anvil)

      If(best.greaterThan(shape), () => {
        shape.assign(best)
        const isAnvil = heaped.lessThanEqual(0).toConst()
        const drawnOut = storm.downwind.mul(dot(across, storm.downwind).mul(1 / ANVIL_STRETCH - 1))

        contrast.assign(select(isAnvil, float(ANVIL_CONTRAST), float(TOWER_CONTRAST)))
        erosion.assign(select(isAnvil, float(ANVIL_EROSION), float(TOWER_EROSION)))
        billowPoint.assign(across.add(select(isAnvil, drawnOut, vec3(0))).add(storm.up.mul(height.sub(storm.billowRise))))
      })
    })
    If(shape.greaterThan(0), () => {
      const billows = (tileKilometers: number): Float => {
        const lumps = texture3D(textures.shape, billowPoint.div(tileKilometers).add(this.evolution.mul(0.5))).level(float(0)).r
        const shown = saturate(
          float(tileKilometers * NOISE_FADE_TILE_SHARE)
            .div(footprintKilometers)
            .sub(1),
        )

        return mix(float(SHAPE_NOISE_MEAN), lumps, shown) as unknown as Float
      }
      const lumps = mix(billows(SMALL_BILLOW_TILE_KILOMETERS), billows(LARGE_BILLOW_TILE_KILOMETERS), LARGE_BILLOW_SHARE)

      density.assign(max(shape.sub(float(1).sub(lumps).mul(erosion)).mul(contrast), 0))
    })

    return density as unknown as Float
  }

  override rainAt(drifted: Vec3): CloudRain {
    const rain = float(0).toVar()

    this.eachStorm(drifted, ({ storm, flank }) => {
      rain.assign(max(rain, storm.rain.mul(exp(flank.mul(-1.5)))))
    })
    // Thinned to none two radii out.
    const falling = saturate(rain.sub(0.02)).toConst()

    return { core: falling.mul(RAIN_CORE_DENSITY), rain: falling } as unknown as CloudRain
  }

  override cloudySpan(cameraKilometers: Vec3, direction: Vec3, span: CloudSpan): CloudSpan {
    return this.narrow(cameraKilometers, direction, span, ({ reach }) => reach)
  }

  override rainySpan(cameraKilometers: Vec3, direction: Vec3, span: CloudSpan): CloudSpan {
    return this.narrow(cameraKilometers, direction, span, ({ radius, rainDrift }) => radius.mul(2).add(rainDrift.abs()) as unknown as Float)
  }

  /** The part of `span` from the first storm's upright cylinder of radius `radiusOf` to the last's; empty where the ray misses them. */
  protected narrow(cameraKilometers: Vec3, direction: Vec3, { start, end }: CloudSpan, radiusOf: (storm: StormNodes) => Float): CloudSpan {
    // Where no storm is met, from `start` to `start`: nothing to march.
    const first = float(1e9).toVar()
    const last = float(start).toVar()

    Loop(this.storms.count, ({ i }) => {
      const storm = this.stormAt(i as unknown as Node<'int'>)
      const radius = radiusOf(storm)
      const offset = cameraKilometers.sub(storm.foot).toConst()
      const from = offset.sub(storm.up.mul(dot(offset, storm.up))).toConst()
      const along = direction.sub(storm.up.mul(dot(direction, storm.up))).toConst()
      // Straight up or down, the ray stays on one side.
      const squared = max(dot(along, along), 1e-9).toConst()
      const half = dot(from, along).toConst()
      const discriminant = half
        .mul(half)
        .sub(squared.mul(dot(from, from).sub(radius.mul(radius))))
        .toConst()

      If(discriminant.greaterThan(0), () => {
        const root = sqrt(discriminant).toConst()
        const enter = max(half.negate().sub(root).div(squared), start).toConst()
        const leave = min(root.sub(half).div(squared), end).toConst()

        If(leave.greaterThan(enter), () => {
          first.assign(min(first, enter))
          last.assign(max(last, leave))
        })
      })
    })

    return { start: min(first, last), end: last } as unknown as CloudSpan
  }

  protected stormAt(index: Node<'int'>): StormNodes {
    const first = index.mul(VALUES_PER_STORM).toConst()
    const read = (offset: number): Node<'vec4'> =>
      vec4(this.storms.nodes.element(first.add(offset)) as unknown as Node<'vec4'>).toConst() as unknown as Node<'vec4'>
    const axis = read(0)
    const foot = read(1)
    const downwind = read(2)
    const anvil = read(3)
    const state = read(4)

    return {
      up: axis.xyz,
      radius: axis.w,
      foot: foot.xyz,
      top: foot.w,
      downwind: downwind.xyz,
      anvilDrift: downwind.w,
      anvilRadius: anvil.x,
      anvilTop: anvil.y,
      anvilThickness: anvil.z,
      rainDrift: anvil.w,
      strength: state.x,
      rain: state.y,
      billowRise: state.z,
      reach: state.w,
    } as unknown as StormNodes
  }

  /** Reads a point against each storm in turn. */
  protected eachStorm(point: Vec3, visit: (stormPoint: StormPoint) => void): void {
    Loop(this.storms.count, ({ i }) => {
      const storm = this.stormAt(i as unknown as Node<'int'>)
      const local = point.sub(storm.foot).toConst()
      const rise = dot(local, storm.up).toConst()
      const across = local.sub(storm.up.mul(rise)).toConst() as unknown as Vec3
      const beside = (driftKilometers: Float, radiusKilometers: Float): Float => {
        const offset = across.sub(storm.downwind.mul(driftKilometers)).toConst()

        return dot(offset, offset)
          .div(max(radiusKilometers.mul(radiusKilometers), 1e-6))
          .toConst() as unknown as Float
      }

      visit({
        storm,
        across,
        // The Earth curves down from the plane at the foot.
        height: rise.add(dot(across, across).div(2 * EARTH_RADIUS_KILOMETERS)).toConst() as unknown as Float,
        tower: beside(float(0) as unknown as Float, storm.radius),
        flank: beside(storm.rainDrift, storm.radius),
        anvil: beside(storm.anvilDrift, storm.anvilRadius),
      })
    })
  }
}

/** How deep in a dome `heightKilometers` tall a point is, 1 at its middle and 0 at its edge: steep sides under a rounded, flat top. */
const domeShape = (left: Float, squaredShare: Float, height: Float, heightKilometers: Float): Float => {
  const rise = height.div(heightKilometers).toConst()
  const squaredRise = rise.mul(rise).toConst()

  return left
    .sub(squaredShare.mul(rise.mul(DOME_TAPER).add(1)))
    .sub(squaredRise.mul(squaredRise))
    .mul(saturate(height.div(BASE_SOFTNESS_KILOMETERS))) as unknown as Float
}

const towerShape = ({ storm, tower, height }: StormPoint): Float => domeShape(storm.strength, tower, height, storm.top)

const flankShape = ({ storm, flank, height }: StormPoint): Float => domeShape(storm.rain, flank, height, storm.top.mul(FLANK_HEIGHT_SHARE) as unknown as Float)

/** The same in the anvil: a lens, flatter above its widest level than below. */
const anvilShape = ({ storm, anvil, height }: StormPoint): Float => {
  const above = height.sub(storm.anvilTop.sub(storm.anvilThickness.mul(ANVIL_UPPER_SHARE))).toConst()
  const reach = max(storm.anvilThickness.mul(select(above.greaterThan(0), float(ANVIL_UPPER_SHARE), float(1 - ANVIL_UPPER_SHARE))), 1e-3)
  const share = above.div(reach).toConst()

  return float(1).sub(anvil).sub(share.mul(share)) as unknown as Float
}

/** How high the storm's cloud stands over the layer's base at a point's column, kilometres. */
const columnTop = ({ storm, tower, flank, anvil }: StormPoint): Float => {
  const dome = (left: Float, share: Float, heightKilometers: Float): Float => sqrt(sqrt(saturate(left.sub(share)))).mul(heightKilometers) as unknown as Float
  const spread = select(
    anvil.lessThan(1).and(storm.anvilThickness.greaterThan(0)),
    storm.anvilTop.sub(storm.anvilThickness.mul(ANVIL_UPPER_SHARE).mul(float(1).sub(sqrt(saturate(float(1).sub(anvil)))))),
    float(0),
  )

  return max(
    spread,
    max(dome(storm.strength, tower, storm.top), dome(storm.rain, flank, storm.top.mul(FLANK_HEIGHT_SHARE) as unknown as Float)),
  ) as unknown as Float
}
