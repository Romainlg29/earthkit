import type { Node } from 'three/webgpu'
import { If, Loop, clamp, cross, dot, exp, float, max, min, mix, mx_noise_float, saturate, select, texture3D, vec2, vec3, vec4 } from 'three/tsl'

import type { CloudNoiseTextures } from '../cloudMarchTypes.js'
import {
  DETAIL_NOISE_MEAN,
  EARTH_RADIUS_KILOMETERS,
  NOISE_FADE_TILE_SHARE,
  SHAPE_NOISE_MEAN,
  VOLUME_SHAPE_TILE_KILOMETERS,
  type CloudEnvelope,
} from '../cloudNodes.js'
import { CloudShading } from '../cloudShading.js'
import type { CloudRain, CloudSpan } from '../cloudShadingTypes.js'
import type { CloudPoint } from '../cloudVolumeShape.js'
import { CloudStorms, VALUES_PER_STORM } from './CloudStorms.js'
import {
  MOST_BILLOW_KILOMETERS,
  type StormNodes,
  anvilBottom,
  anvilDepth,
  anvilThickness,
  anvilTopAt,
  heapedDepth,
  highestBillow,
  mostFibres,
  rayAgainst,
  towersReach,
  towersTopAt,
} from './stormShapes.js'

type Float = Node<'float'>
type Vec3 = Node<'vec3'>

/** The billows' three sizes, as the noises' tiles, kilometres, and how far each pushes the cloud's surface out and in, of a tower 3 km wide and more. */
const LARGE_BILLOW_TILE_KILOMETERS = 11
const MIDDLE_BILLOW_TILE_KILOMETERS = 5
const LARGE_BILLOW_KILOMETERS = 3.2
const MIDDLE_BILLOW_KILOMETERS = 1.3
/** Under the layer's top the billows lie down over this height, kilometres, or it would cut them flat. */
const CEILING_KILOMETERS = 1.5
/** How deep inside its surface the cloud is as dense as it gets, kilometres: sharp water billows, soft ice. */
const TOWER_EDGE_KILOMETERS = 0.15
const ANVIL_EDGE_KILOMETERS = 0.6
/** An anvil's fibres are drawn out along the wind this many times, and its small lumps cut this much less than a tower's. */
const ANVIL_STRETCH = 4
/** The fibres change this much less with height, so that an anvil has no shelves in its edge. */
const ANVIL_FLATTENING = 0.3
const ANVIL_LUMP_KILOMETERS = 1
const ANVIL_LUMPINESS = 0.15
/** The mean density of the ice and of the towers, against their densest, for the light past the steps. */
const ANVIL_MEAN_DENSITY = 0.75
const TOWERS_MEAN_DENSITY = 0.55
/** The base firms up over this height, kilometres. */
const BASE_SOFTNESS_KILOMETERS = 0.12
/** An anvil's density in the far layer against a tower's. */
const FAR_ANVIL_DENSITY = 0.5
/** The rain's cloud is this dense, of the layer's densest: dark, not black. */
const RAIN_CORE_DENSITY = 0.7
/** How far from the camera the storms' rain is drawn, kilometres: a storm shows from much farther than a cell of a layer. */
const STORM_RAIN_RANGE_KILOMETERS = 150
/** Where on the way to the light the storms are read past the light march's own steps, and how much of the way each stands for, kilometres. */
const LIGHT_PATH_SAMPLES = [
  [1.5, 2.5],
  [6, 6],
] as const
/** Past this much cloud no more light is lost, kilometres: what is scattered many times still greys the shaded side. */
const LONGEST_LIGHT_PATH_KILOMETERS = 2

/** A point against a storm: across from its foot, and how high over the layer's base, kilometres. */
interface StormPoint {
  across: Vec3
  height: Float
  /** The squared distance across from the foot, square kilometres. */
  squared: Float
  /** The squared distance to the rain's middle, over the tower's radius. */
  flank: Float
}

/**
 * The cloud field of a layer of storms: each a line of towers, a shoulder over its rain and an anvil, plain shapes whose
 * surface billows push out and in, in place of the layer's fractal noise. How: docs/spike/SPIKE.md, "Clouds: placed storms".
 *
 * @internal
 */
export class StormShading extends CloudShading {
  readonly storms = new CloudStorms()
  override readonly rainRangeKilometers = STORM_RAIN_RANGE_KILOMETERS
  /** A ray is narrowed to the storms it meets (`cloudySpan`): the quality's steps are enough for all of it. */
  override readonly nearStretchKilometers = 1e6
  /** Without the volume, the storms' own far layer draws right up to the camera. */
  override readonly drawsNearLayer = false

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
    const rim = mx_noise_float(drifted.mul(1 / 4))
      .mul(0.25)
      .toConst()

    this.eachStorm(drifted, (_point, storm, offset) => {
      const tower = saturate(
        heapedDepth(storm, offset, float(0) as unknown as Float)
          .div(storm.radius)
          .mul(3)
          .add(rim),
      ).mul(saturate(max(storm.strength, storm.rain).mul(4)))
      const anvil = saturate(anvilThickness(storm, offset).add(rim.mul(saturate(storm.anvilThickness)))).mul(FAR_ANVIL_DENSITY)

      density.assign(max(density, max(anvil, tower)))
      top.assign(max(top, max(towersTopAt(storm, offset, 0), anvilTopAt(storm, offset, 0))))
    })

    return { density: density as unknown as Float, top: saturate(top.div(this.thicknessKilometers)).toConst() as unknown as Float }
  }

  override volumeEnvelope(drifted: Vec3): CloudEnvelope {
    const heaped = float(-1e3).toVar()
    const anvil = float(-1e3).toVar()
    const top = float(0).toVar()
    const fibrous = float(-1e3).toVar()

    this.eachStorm(drifted, (point, storm, offset) => {
      const deep = this.depthsIn(point, storm, offset)

      heaped.assign(max(heaped, deep.heaped))
      anvil.assign(max(anvil, deep.anvil))
      top.assign(max(top, anvilTopAt(storm, offset, 1)))
      If(deep.anvil.greaterThan(-1), () => {
        fibrous.assign(max(fibrous, deep.anvil.add(mostFibres(storm, offset))))
      })
      If(deep.heaped.greaterThan(-MOST_BILLOW_KILOMETERS), () => {
        top.assign(max(top, towersTopAt(storm, offset, 1)))
      })
    })
    const isInside = heaped.greaterThan(-MOST_BILLOW_KILOMETERS).or(fibrous.greaterThan(0))

    return {
      coverage: select(isInside, float(1), float(0)).toConst(),
      top: clamp(top.div(this.thicknessKilometers), 1e-3, 1).toConst(),
      heaping: float(1),
      // From smooth ice to billows over the tower's edge.
      lumpiness: mix(float(ANVIL_LUMPINESS), float(1), saturate(heaped.add(MOST_BILLOW_KILOMETERS))).toConst(),
      // Down to none past the towers' outermost billows, on the ice: the detail noise left only its peaks of a thin anvil, white dots in the sky.
      carving: saturate(heaped.add(MOST_BILLOW_KILOMETERS)).toConst(),
      upNoise: drifted.normalize().toConst(),
      insideKilometers: max(heaped, anvil).toConst(),
    } as unknown as CloudEnvelope
  }

  override cloudAt(textures: CloudNoiseTextures, { noisePoint, height: layerHeight, footprintKilometers }: CloudPoint): Float {
    const drifted = this.stormPoint(noisePoint)
    const heaped = float(-1e3).toVar()
    const anvil = float(-1e3).toVar()
    const billowSize = float(0).toVar()
    // In the storm's own axes, so that its billows travel with it.
    const billowPoint = vec3(0).toVar()
    const anvilPoint = vec3(0).toVar()
    const base = float(0).toVar()

    const fibres = float(0).toVar()

    this.eachStorm(drifted, (point, storm, offset) => {
      const { heaped: deepInTowers, anvil: deepInAnvil } = this.depthsIn(point, storm, offset)
      const own = point.across.add(storm.up.mul(point.height.sub(storm.billowRise))).toConst()

      If(deepInTowers.greaterThan(heaped), () => {
        heaped.assign(deepInTowers)
        billowPoint.assign(own)
        billowSize.assign(saturate(storm.radius.div(3)))
      })
      If(deepInAnvil.greaterThan(anvil), () => {
        anvil.assign(deepInAnvil)
        fibres.assign(mostFibres(storm, offset))
        anvilPoint.assign(
          own.add(storm.downwind.mul(dot(point.across, storm.downwind).mul(1 / ANVIL_STRETCH - 1))).sub(storm.up.mul(point.height.mul(1 - ANVIL_FLATTENING))),
        )
      })
      base.assign(max(base, saturate(point.height.div(BASE_SOFTNESS_KILOMETERS))))
    })
    const density = float(0).toVar()
    const read = (noise: CloudNoiseTextures['shape'], point: Vec3, tileKilometers: number, mean: number): Float => {
      const shown = saturate(
        float(tileKilometers * NOISE_FADE_TILE_SHARE)
          .div(footprintKilometers)
          .sub(1),
      )

      return texture3D(noise, point.div(tileKilometers)).level(float(0)).r.sub(mean).mul(shown) as unknown as Float
    }

    If(heaped.greaterThan(-MOST_BILLOW_KILOMETERS), () => {
      const large = read(textures.shape, billowPoint as unknown as Vec3, LARGE_BILLOW_TILE_KILOMETERS, SHAPE_NOISE_MEAN).toConst()
      const middle = read(textures.detail, billowPoint as unknown as Vec3, MIDDLE_BILLOW_TILE_KILOMETERS, DETAIL_NOISE_MEAN)
      const pushed = large.mul(LARGE_BILLOW_KILOMETERS).add(middle.mul(MIDDLE_BILLOW_KILOMETERS)).mul(billowSize)
      const underCeiling = saturate(float(1).sub(layerHeight).mul(this.thicknessKilometers).div(CEILING_KILOMETERS))

      density.assign(max(heaped.add(min(pushed, underCeiling.mul(MOST_BILLOW_KILOMETERS))).div(TOWER_EDGE_KILOMETERS), 0))
    })
    If(anvil.add(fibres).greaterThan(0).and(density.lessThan(1)), () => {
      const pushed = read(textures.shape, anvilPoint as unknown as Vec3, LARGE_BILLOW_TILE_KILOMETERS, SHAPE_NOISE_MEAN)

      const depth = max(anvil.add(min(pushed.mul(ANVIL_LUMP_KILOMETERS), fibres)).div(ANVIL_EDGE_KILOMETERS), 0).toConst()

      // Squared, for a rim that fades out: some of the march's rays miss the thinnest ice, and denser it drew fur along the edge.
      density.assign(max(density, depth.mul(depth)))
    })

    return density.mul(base) as unknown as Float
  }

  /** The point of the storms' axes a noise point of the march was made from. */
  protected stormPoint(noisePoint: Vec3): Vec3 {
    return noisePoint.sub(this.seedOffset.zxy.mul(VOLUME_SHAPE_TILE_KILOMETERS)).toConst() as unknown as Vec3
  }

  /**
   * How deep in a storm's towers and in its anvil a point is, kilometres. Neither is worked out away from it: under a line of storms most
   * points are in the anvils' reach of all of them, and near the towers of one or two.
   */
  protected depthsIn({ height, squared }: StormPoint, storm: StormNodes, offset: Node<'vec2'>): { heaped: Float; anvil: Float } {
    const heaped = float(-1e3).toVar()
    const anvil = float(-1e3).toVar()
    const reach = towersReach(storm).toConst()

    If(squared.lessThan(reach.mul(reach)).and(height.lessThan(highestBillow(storm))), () => {
      heaped.assign(heapedDepth(storm, offset, height))
    })
    If(storm.anvilThickness.greaterThan(0).and(height.greaterThan(anvilBottom(storm))), () => {
      anvil.assign(anvilDepth(storm, offset, height))
    })

    return { heaped, anvil } as unknown as { heaped: Float; anvil: Float }
  }

  /** How deep in the storms' plain shapes a point is, kilometres. */
  protected depthAt(point: Vec3): Float {
    const depth = float(-1e3).toVar()

    this.eachStorm(point, (inStorm, storm, offset) => {
      const { heaped, anvil } = this.depthsIn(inStorm, storm, offset)

      depth.assign(max(depth, max(heaped, anvil)))
    })

    return depth as unknown as Float
  }

  /** Through the plain shapes on the way to the light, which comes in by a tower's side as well as by its top. */
  override lightPath({ noisePoint }: { noisePoint: Vec3 }, direction: Vec3): Float {
    const from = this.stormPoint(noisePoint)
    const path = float(0).toVar()

    for (const [at, length] of LIGHT_PATH_SAMPLES) {
      If(path.lessThan(LONGEST_LIGHT_PATH_KILOMETERS), () => {
        path.addAssign(saturate(this.depthAt(from.add(direction.mul(at)).toConst() as unknown as Vec3).add(0.3)).mul(length))
      })
    }

    return min(path, LONGEST_LIGHT_PATH_KILOMETERS) as unknown as Float
  }

  /** The storms' own `lightPath` shades them. */
  override heapedShare(): Float {
    return float(0) as unknown as Float
  }

  /** From smooth ice to the towers. */
  override meanDensity({ lumpiness }: CloudEnvelope): Float {
    return mix(float(ANVIL_MEAN_DENSITY), float(TOWERS_MEAN_DENSITY), lumpiness) as unknown as Float
  }

  /** The sky lights a tower's sides too: what dims it is how far inside the cloud the point is. */
  override skyPath({ insideKilometers }: CloudEnvelope): Float {
    return max((insideKilometers ?? float(0)).add(0.2), 0) as unknown as Float
  }

  override rainAt(drifted: Vec3): CloudRain {
    const rain = float(0).toVar()

    this.eachStorm(drifted, ({ flank }, storm) => {
      rain.assign(max(rain, storm.rain.mul(exp(flank.mul(-1.5)))))
    })
    // Thinned to none two radii out.
    const falling = saturate(rain.sub(0.02)).toConst()

    return { core: falling.mul(RAIN_CORE_DENSITY), rain: falling } as unknown as CloudRain
  }

  override cloudySpan(cameraKilometers: Vec3, direction: Vec3, span: CloudSpan): CloudSpan {
    const first = float(1e9).toVar()
    const last = float(span.start).toVar()

    Loop(this.storms.count, ({ i }) => {
      const storm = this.stormAt(i as unknown as Node<'int'>)
      const ray = rayAgainst(cameraKilometers, direction, storm)
      const meet = (radius: Float, from: Float, to: Float): void => {
        const { enter, leave } = ray(radius, from, to)
        const near = max(enter, span.start).toConst()
        const far = min(leave, span.end).toConst()

        If(far.greaterThan(near), () => {
          first.assign(min(first, near))
          last.assign(max(last, far))
        })
      }

      // The towers, then the anvil in the part of the sky it takes up: a ray to a tower's side does not cross 50 km of clear air under the anvil.
      meet(towersReach(storm), float(-1) as unknown as Float, highestBillow(storm))
      If(storm.anvilThickness.greaterThan(0), () => {
        meet(storm.reach, anvilBottom(storm), storm.anvilTop.add(1) as unknown as Float)
      })
    })

    return { start: min(first, last), end: last } as unknown as CloudSpan
  }

  override rainySpan(cameraKilometers: Vec3, direction: Vec3, { start, end }: CloudSpan): CloudSpan {
    const first = float(1e9).toVar()
    const last = float(start).toVar()

    Loop(this.storms.count, ({ i }) => {
      const storm = this.stormAt(i as unknown as Node<'int'>)
      const { enter, leave } = rayAgainst(cameraKilometers, direction, storm)(
        storm.radius.mul(2).add(storm.rainDrift.abs()) as unknown as Float,
        float(-1e3) as unknown as Float,
        float(1e3) as unknown as Float,
      )
      const near = max(enter, start).toConst()
      const far = min(leave, end).toConst()

      If(far.greaterThan(near), () => {
        first.assign(min(first, near))
        last.assign(max(last, far))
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
      crosswind: cross(axis.xyz, downwind.xyz).toConst(),
    } as unknown as StormNodes
  }

  /** Reads a point against each storm within reach in turn: the point in it, the storm, and where it stands from its foot, downwind and across, kilometres. */
  protected eachStorm(point: Vec3, visit: (stormPoint: StormPoint, storm: StormNodes, offset: Node<'vec2'>) => void): void {
    Loop(this.storms.count, ({ i }) => {
      const storm = this.stormAt(i as unknown as Node<'int'>)
      const local = point.sub(storm.foot).toConst()
      const rise = dot(local, storm.up).toConst()
      const across = local.sub(storm.up.mul(rise)).toConst() as unknown as Vec3
      const squared = dot(across, across).toConst()

      If(squared.lessThan(storm.reach.mul(storm.reach)), () => {
        // The Earth curves down from the plane at the foot.
        const height = rise.add(squared.div(2 * EARTH_RADIUS_KILOMETERS)).toConst() as unknown as Float
        const offset = vec2(dot(across, storm.downwind), dot(across, storm.crosswind)).toConst() as unknown as Node<'vec2'>
        const fromRain = offset.sub(vec2(storm.rainDrift, 0)).toConst()

        visit(
          {
            across,
            height,
            squared: squared as unknown as Float,
            flank: dot(fromRain, fromRain).div(storm.radius.mul(storm.radius)).toConst() as unknown as Float,
          },
          storm,
          offset,
        )
      })
    })
  }
}
