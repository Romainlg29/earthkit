import {
  createScreenCameraNodes,
  getEastNorthUpAxes,
  getHeightAboveEllipsoidMeters,
  henyeyGreenstein,
  screenViewDirection,
  viewToWorldDirection,
  viewZFromDepth,
} from '@earthkit/globe/nodes'
import { type Earth } from '@earthkit/globe'
import { type PluginContext, type PluginFrame, type RenderPassInputs } from '@earthkit/globe/plugin'
import { ScreenEffect, type ScreenEffectInspection, type ScreenEffectOptions } from '@earthkit/postprocessing'
import { Matrix3, Vector3, type Camera, type PerspectiveCamera } from 'three'
import {
  clamp,
  cos,
  dot,
  float,
  floor,
  Fn,
  hash,
  If,
  isBackgroundDepth,
  max,
  min,
  mix,
  select,
  screenSize,
  screenUV,
  sin,
  smoothstep,
  time,
  uint,
  uniform,
  varying,
  vec2,
  vec3,
  vec4,
} from 'three/tsl'
import type { Node } from 'three/webgpu'

import { CEILING_FADE_METERS, effectiveCeilingMeters, PRECIPITATION_MAXIMUM_HEIGHT_METERS, shareBelowCeiling } from './ceiling.js'
import {
  PRECIPITATION_APPEARANCES,
  precipitationDensity,
  resolvePrecipitationSettings,
  withoutUndefined,
  type PrecipitationSettings,
} from '../precipitation.js'

/** What `new Precipitation(...)` takes: the settings (`PrecipitationSettings`) and the pass's `name`, `order` and `active`. */
export interface PrecipitationOptions extends ScreenEffectOptions, PrecipitationSettings {}

/** What `Precipitation.inspect()` reports, read in `earth.inspect().plugins`. */
export interface PrecipitationInspection extends ScreenEffectInspection {
  /**
   * How visible the drops are this frame, 0 to 1: 0 on the flat map, above the ceiling or when nothing falls. While the
   * pass is off (nothing falls, an intensity of 0, disabled), computed for the last frame's camera when inspected.
   */
  visibility: number
  /** The camera's height above the ellipsoid at the last frame, metres (computed when inspected while the pass is off). */
  cameraHeightMeters: number
}

/**
 * Distances from the camera of the shells the drops are drawn on, metres: near enough that each drop is seen, more of them
 * further out. Each shell holds a grid of places a drop can be, sized with its distance so the drops look as dense on
 * screen at every distance.
 */
const SHELL_DISTANCES_METERS = [1.2, 1.7, 2.5, 3.6, 5.2, 7.5, 11, 16]
/** A shell's grid cell, across, as a share of its distance: about 3 degrees on screen. */
const CELL_SHARE = 1 / 20
/** A cell's height over its width: tall enough for a streak to fit inside. */
const CELL_ASPECT = 4
/**
 * The drops' pattern repeats every this many metres, a whole number of cells on every shell, so that the offset the wind
 * and the camera's motion add can wrap around without a seam (and stays precise in 32-bit floats).
 */
const PATTERN_PERIOD_METERS = 512

/** The render pass's order in the `radiance` stage: after the clouds (-100), before bloom. */
export const PRECIPITATION_PASS_ORDER = -50
/** Light without an atmosphere, as on a map: white from above. */
const UNLIT_SUN = 4
const UNLIT_SKY = 2

/** The per-pixel ray a drop's coverage is tested against: its direction in the local frame and the depth of the scene along it. */
export interface DropRay {
  direction: Node<'vec3'>
  horizontal: Node<'float'>
  sceneDistance: Node<'float'>
  pixelPerMeter: Node<'float'>
}

const scratchPosition = new Vector3()
const scratchUp = new Vector3()
const scratchEast = new Vector3()
const scratchNorth = new Vector3()
const scratchDisplacement = new Vector3()

/** A hash seed for one grid cell of a shell: the same cell always gives the same drop. */
const cellSeed = (wrapped: Node<'vec3'>, shell: number) =>
  wrapped.x
    .toUint()
    .mul(uint(73856093))
    .bitXor(wrapped.y.toUint().mul(uint(19349663)))
    .bitXor(wrapped.z.toUint().mul(uint(83492791)))
    .bitXor(uint((shell + 1) * 7919))
    .toConst()

/**
 * Rain or snow falling around the camera, as a screen effect in the `radiance` stage: streaks or flakes on a few shells
 * around the camera, carried by the wind, hidden behind the scene, lit by the atmosphere's sun and sky (white light without
 * one), fading on the flat map and above the clouds' base. Its settings are uniforms: changing them, rain to snow included,
 * rebuilds nothing; at a rate or an intensity of 0 the pass stands by (built in: skipped by a
 * uniform branch, so rain starts without a shader compile), and every per-frame cost stops.
 *
 * @example
 * import { Weather } from '@earthkit/weather'
 * import { Precipitation } from '@earthkit/weather/effects'
 *
 * const rain = new Precipitation({ millimetersPerHour: 6, windSpeedMetersPerSecond: 8 })
 * earth.addPlugin(rain)
 * new Weather({ preset: 'rain' }).drivePrecipitation(rain) // or follow a weather
 */
export class Precipitation extends ScreenEffect {
  protected settingsValue: Required<PrecipitationSettings>
  /** World (ECEF) directions to the camera's east, north and up axes. */
  protected readonly toLocal = uniform(new Matrix3())
  /** Where the pattern of drops is, relative to the camera, in its east-north-up axes, metres, wrapped by the pattern's period. */
  protected readonly patternOffset = uniform(new Vector3())
  protected readonly cameraKilometers = uniform(new Vector3())
  protected readonly cameraHeightMeters = uniform(0)
  protected readonly ceilingMeters = uniform(PRECIPITATION_MAXIMUM_HEIGHT_METERS)
  protected readonly sunDirection = uniform(new Vector3(0, 0, 1))
  /** 0 hides everything: on the flat map, above the ceiling, at a rate of 0. */
  protected readonly visibility = uniform(1)
  protected readonly density = uniform(0)
  protected readonly opacity = uniform(0)
  protected readonly radiusMeters = uniform(0)
  /** Half of a streak, from its middle to its end, east-north-up, metres. */
  protected readonly halfStreak = uniform(new Vector3())
  protected readonly swayMeters = uniform(0)
  protected readonly albedo = uniform(0)
  /** 0 for rain, 1 for snow: blends the two phase functions. */
  protected readonly snowShare = uniform(0)
  protected readonly lastCameraPosition = new Vector3()
  protected hasLastCameraPosition = false
  /** The wind's east and north parts, m/s, refreshed with the settings. */
  protected windEastMetersPerSecond = 0
  protected windNorthMetersPerSecond = 0
  /**
   * The camera of the last frame. While the pass is off, `update` keeps only this and does no other work; the uniforms
   * catch up from it when the pass comes back (`syncPass`) and when inspected.
   */
  protected lastFrameCamera: Camera | null = null

  constructor({ name, order = PRECIPITATION_PASS_ORDER, active, ...settings }: PrecipitationOptions = {}) {
    super({ name: 'precipitation', stage: 'radiance', order: PRECIPITATION_PASS_ORDER, standby: true }, { name, order, active })
    this.settingsValue = resolvePrecipitationSettings(settings)
    this.applySettings()
  }

  /** The settings, resolved against `PRECIPITATION_DEFAULTS`. */
  get settings(): Readonly<Required<PrecipitationSettings>> {
    return this.settingsValue
  }

  /**
   * Changes the settings given, leaving the others (uniforms only). Throws, stating the fix, on a value out of range
   * (nothing changes then). A rate or an intensity of 0 stands the pass by, and one over 0 draws again.
   */
  setSettings(settings: PrecipitationSettings): void {
    this.settingsValue = resolvePrecipitationSettings({ ...this.settingsValue, ...withoutUndefined(settings) })
    this.applySettings()
    this.changed()
  }

  override install(context: PluginContext): void {
    this.lastFrameCamera = null
    super.install(context)
    this.hasLastCameraPosition = false
    context.onUpdate(frame => this.update(frame))
  }

  override uninstall(): void {
    super.uninstall()
    this.lastFrameCamera = null
  }

  /**
   * What `ScreenEffect` reports, with how visible the drops are now (0 on the flat map, above the ceiling, dry) and the
   * camera's height: as of the last frame while the pass is on, computed now for the last frame's camera while it is off.
   */
  override inspect(): PrecipitationInspection {
    if (!this.isDrawing) this.catchUp()

    return { ...super.inspect(), visibility: this.visibility.value, cameraHeightMeters: this.cameraHeightMeters.value }
  }

  /** Off at an intensity of 0 too: every drop's opacity is 0 there, so the pass would leave the stage as it is. */
  protected override wantsPass(): boolean {
    return super.wantsPass() && this.settingsValue.millimetersPerHour > 0 && this.settingsValue.intensity > 0
  }

  /**
   * Also catches up when the pass comes back: the uniforms `update` skipped while it was off follow the last frame's
   * camera, so a frame drawn before the next `update` (a setting changed after the earth's update) is right too.
   */
  protected override syncPass(): void {
    const wasDrawing = this.isDrawing

    super.syncPass()
    if (wasDrawing || !this.isDrawing) return

    // The drops' pattern starts over where the camera is: it did not follow the camera while the pass was off.
    this.hasLastCameraPosition = false
    this.catchUp()
  }

  /** Follows the last frame's camera, if there was a frame on this earth. */
  protected catchUp(): void {
    if (this.lastFrameCamera === null || this.context === null) return

    const earth = this.context.earth

    this.followCamera(this.lastFrameCamera, earth.view.morph, earth.atmosphere)
  }

  protected applySettings(): void {
    const { kind, millimetersPerHour, ceilingMeters, intensity } = this.settingsValue
    const appearance = PRECIPITATION_APPEARANCES[kind]

    this.density.value = precipitationDensity(kind, millimetersPerHour)
    // Heavier falls look a little denser in each drop's streak as well as in their number.
    this.opacity.value = appearance.opacity * intensity * (0.6 + 0.4 * this.density.value)
    this.radiusMeters.value = appearance.radiusMeters
    this.swayMeters.value = appearance.swayMeters
    this.albedo.value = appearance.albedo
    this.snowShare.value = kind === 'snow' ? 1 : 0
    this.ceilingMeters.value = effectiveCeilingMeters(ceilingMeters)
    ;[this.windEastMetersPerSecond, this.windNorthMetersPerSecond] = this.windVelocity()
    this.halfStreak.value
      .set(this.windEastMetersPerSecond, this.windNorthMetersPerSecond, -appearance.fallSpeedMetersPerSecond)
      .multiplyScalar(appearance.streakSeconds / 2)
  }

  /** The wind's east and north parts, m/s: it blows from `windDirectionDegrees`. */
  protected windVelocity(): [number, number] {
    const { windSpeedMetersPerSecond, windDirectionDegrees } = this.settingsValue
    const radians = (windDirectionDegrees * Math.PI) / 180

    return [-Math.sin(radians) * windSpeedMetersPerSecond, -Math.cos(radians) * windSpeedMetersPerSecond]
  }

  /**
   * Follows the camera and moves the drops; asks for another frame while they show. While the pass is off it only keeps
   * the camera, for `catchUp`.
   */
  protected update({ deltaSeconds, morph, camera, earth }: PluginFrame): boolean {
    this.lastFrameCamera = camera
    if (!this.isDrawing) return false

    const position = this.followCamera(camera, morph, earth.atmosphere)

    // A drop keeps its place in the world while the camera moves, and moves with the air.
    // A slow frame moves the drops a quarter of a second at most: a stall does not make them jump.
    const seconds = Math.min(Math.max(deltaSeconds, 0), 0.25)
    const offset = this.patternOffset.value

    if (this.hasLastCameraPosition) {
      scratchDisplacement.subVectors(position, this.lastCameraPosition)
      offset.x += scratchDisplacement.dot(scratchEast)
      offset.y += scratchDisplacement.dot(scratchNorth)
      offset.z += scratchDisplacement.dot(scratchUp)
    }

    this.lastCameraPosition.copy(position)
    this.hasLastCameraPosition = true
    const fall = PRECIPITATION_APPEARANCES[this.settingsValue.kind].fallSpeedMetersPerSecond

    offset.x = wrap(offset.x - this.windEastMetersPerSecond * seconds)
    offset.y = wrap(offset.y - this.windNorthMetersPerSecond * seconds)
    offset.z = wrap(offset.z + fall * seconds)

    return this.visibility.value > 0 && this.opacity.value > 0
  }

  /**
   * Sets the uniforms that follow the camera, all but the pattern's offset: the camera's axes, position and height, the
   * visibility and the sun. Leaves the camera's axes in `scratchEast`, `scratchNorth` and `scratchUp` and returns its
   * position (`scratchPosition`).
   */
  protected followCamera(camera: Camera, morph: number, atmosphere: Earth['atmosphere']): Vector3 {
    camera.updateMatrixWorld()
    const position = scratchPosition.setFromMatrixPosition(camera.matrixWorld)

    // Near a pole east turns quickly as the camera moves, so the pattern of drops turns with it there: unseen in rain.
    getEastNorthUpAxes(position, scratchEast, scratchNorth, scratchUp)
    // Matrix3.set takes rows: each row is an axis, so the matrix takes world directions to the camera's axes.
    this.toLocal.value.set(scratchEast.x, scratchEast.y, scratchEast.z, scratchNorth.x, scratchNorth.y, scratchNorth.z, scratchUp.x, scratchUp.y, scratchUp.z)
    this.cameraKilometers.value.copy(position).divideScalar(1000)
    const heightMeters = getHeightAboveEllipsoidMeters(position)

    this.cameraHeightMeters.value = heightMeters
    const belowCeiling = shareBelowCeiling(heightMeters, this.settingsValue.ceilingMeters)

    this.visibility.value = (1 - morph) * belowCeiling * (this.density.value > 0 ? 1 : 0)
    if (atmosphere !== null) this.sunDirection.value.copy(atmosphere.sunDirectionECEF).normalize()

    return position
  }

  protected build({ color, depth, camera, atmosphere }: RenderPassInputs): Node {
    const perspective = camera as PerspectiveCamera

    if (!perspective.isPerspectiveCamera) {
      throw new Error('Precipitation: only perspective cameras are supported; render the earth with a PerspectiveCamera, or remove the effect.')
    }

    const { projectionMatrixInverse, worldMatrix, near, far } = createScreenCameraNodes(camera)
    // The projection's vertical scale: one over the tangent of half the field of view.
    const focal = uniform(1).onRenderUpdate(() => camera.projectionMatrix.elements[5])
    // The same for every pixel: looked up per vertex of the full-screen triangle.
    const atCamera = atmosphere?.getSunAndSkyIlluminanceNode(this.cameraKilometers) ?? null
    const lighting = atCamera === null ? null : { sun: varying(atCamera.sun), sky: varying(atCamera.sky), moon: varying(atCamera.moon) }

    return Fn(() => {
      const result = vec4(color).toVar()

      If(this.visibility.greaterThan(0), () => {
        const viewDirection = screenViewDirection(screenUV, projectionMatrixInverse).toConst()
        const worldDirection = viewToWorldDirection(viewDirection, worldMatrix).toConst()
        const direction = this.toLocal.mul(worldDirection).toConst() as unknown as Node<'vec3'>
        // The sky's depth (cleared, or at the far plane) reads as no scene at all in every depth mode.
        const sceneDistance = select(isBackgroundDepth(depth), float(1e9), viewZFromDepth(depth, near, far).div(viewDirection.z)).toConst()
        const horizontal = vec2(direction.x, direction.y).length().toConst()
        // A pixel's width at one metre, metres.
        const pixelPerMeter = float(2).div(focal.mul(screenSize.y)).toConst()
        // Straight up or down, the shells are met far away and the grid is stretched: fade there.
        const sideways = smoothstep(0.08, 0.3, horizontal).toConst()
        const transmittance = float(1).toVar()

        const ray: DropRay = { direction, horizontal, sceneDistance, pixelPerMeter }

        SHELL_DISTANCES_METERS.forEach((distanceMeters, shell) => {
          const coverage = this.dropCoverage(shell, distanceMeters, ray)

          transmittance.mulAssign(coverage.mul(sideways).oneMinus())
        })
        // The light a drop or flake sends to the camera: the sky's from all round, the sun's by its phase function.
        const phase = (lightDirection: Node<'vec3'>): Node<'float'> => {
          const cosine = dot(worldDirection, lightDirection)

          return mix(
            henyeyGreenstein(cosine, PRECIPITATION_APPEARANCES.rain.asymmetry),
            henyeyGreenstein(cosine, PRECIPITATION_APPEARANCES.snow.asymmetry),
            this.snowShare,
          ) as unknown as Node<'float'>
        }
        let radiance: Node<'vec3'>

        if (lighting !== null && atmosphere !== null) {
          // The direct sun only through the share of the sky the clouds leave (the clouds shadow the scene, not the drops);
          // the moonlight is already dimmed so.
          const sun = lighting.sun.mul(atmosphere.context.uncovered).mul(phase(this.sunDirection))
          const moon = lighting.moon.mul(phase(atmosphere.context.nightSky.moonDirection))

          radiance = lighting.sky.div(Math.PI).add(sun).add(moon) as unknown as Node<'vec3'>
        } else {
          radiance = vec3(UNLIT_SKY / Math.PI).add(vec3(UNLIT_SUN).mul(phase(this.sunDirection))) as unknown as Node<'vec3'>
        }

        radiance = radiance.mul(this.albedo) as unknown as Node<'vec3'>
        // Over a transparent background (no atmosphere, a canvas over the page) the drops are opaque where they cover it.
        result.assign(vec4(mix(radiance, color.rgb, transmittance), transmittance.oneMinus().add(color.a.mul(transmittance))))
      })

      return result
    })() as unknown as Node
  }

  /**
   * How much of the pixel the drop of one shell covers, 0 to 1: the ray meets the shell, and the drop in the grid cell
   * there is tested against the ray, as the streak it draws over the exposure.
   */
  protected dropCoverage(shell: number, distanceMeters: number, ray: DropRay): Node<'float'> {
    const { direction, horizontal, sceneDistance, pixelPerMeter } = ray
    // A whole number of cells per pattern period, a multiple of the aspect so the cells' height divides it too.
    const cellsAcross = Math.max(CELL_ASPECT, CELL_ASPECT * Math.round(PATTERN_PERIOD_METERS / (distanceMeters * CELL_SHARE * CELL_ASPECT)))
    const width = PATTERN_PERIOD_METERS / cellsAcross
    const cellSize = vec3(width, width, width * CELL_ASPECT)
    const cellCount = vec3(cellsAcross, cellsAcross, cellsAcross / CELL_ASPECT)

    const alongRay = float(distanceMeters).div(max(horizontal, 1e-3))
    const patternPoint = direction.mul(alongRay).add(this.patternOffset)
    const cell = floor(patternPoint.div(cellSize)).toConst()
    // Wrapped by the period, so the cells either side of the wrap are the same cells.
    // Half a cell over, so a float division just under a whole number cannot land on the wrong side.
    const wrapped = cell.sub(cellCount.mul(floor(cell.add(0.5).div(cellCount))))
    const seed = cellSeed(wrapped, shell)
    const jitter = vec3(hash(seed.add(uint(1))), hash(seed.add(uint(2))), hash(seed.add(uint(3))))
    const swayPhase = hash(seed.add(uint(4))).mul(2 * Math.PI)

    // On the nearest shells a gale's streak is longer than a cell: shortened to fit (the drop is that close, the streak is
    // still many pixels long).
    const streakFit = min(
      float(width * 0.35).div(max(this.halfStreak.xy.length(), 1e-6)),
      float(width * CELL_ASPECT * 0.35).div(max(this.halfStreak.z.abs(), 1e-6)),
    )
    const halfStreak = this.halfStreak.mul(min(streakFit, 1)).toConst()
    // The drop sits far enough inside its cell that its streak and its sway stay in it.
    const sideways = halfStreak.xy.length().add(this.swayMeters)
    const margin = clamp(vec3(sideways, sideways, halfStreak.z.abs()).add(this.radiusMeters).div(cellSize), 0.05, 0.45)
    const swaying = vec3(sin(time.mul(1.7).add(swayPhase)), cos(time.mul(1.3).add(swayPhase)), 0).mul(this.swayMeters)
    const jittered = cell
      .add(margin)
      .add(jitter.mul(margin.mul(-2).add(1)))
      .mul(cellSize)
      .sub(this.patternOffset)
      .add(swaying)
      .toConst()
    // On the shell, where the rays that test it meet it; dropped when that moves it out of its cell, where those rays
    // would cut it off.
    const middle = vec3(vec2(jittered.x, jittered.y).normalize().mul(distanceMeters), jittered.z).toConst()
    const middleCell = floor(middle.add(this.patternOffset).div(cellSize))
    const inCell = middleCell.x.equal(cell.x).and(middleCell.y.equal(cell.y)).and(middleCell.z.equal(cell.z))
    const present = hash(seed).lessThan(this.density).and(inCell)

    // The streak, seen across the ray: its nearest point to the ray, and how far from it the ray passes.
    const across = middle.sub(direction.mul(dot(middle, direction))).toConst()
    const halfAcross = halfStreak.sub(direction.mul(dot(halfStreak, direction))).toConst()
    const along = clamp(
      dot(across, halfAcross)
        .negate()
        .div(max(dot(halfAcross, halfAcross), 1e-12)),
      -1,
      1,
    ).toConst()
    const missMeters = across.add(halfAcross.mul(along)).length()
    const dropDistance = dot(middle.add(halfStreak.mul(along)), direction).toConst()

    // Thinner than a pixel, a drop spreads over it and fades, so it never flickers.
    const radius = max(this.radiusMeters, dropDistance.mul(pixelPerMeter).mul(0.75)).toConst()
    const shape = smoothstep(0, radius, missMeters).oneMinus().mul(this.radiusMeters.div(radius))
    const inFront = dropDistance.lessThan(sceneDistance).and(dropDistance.greaterThan(0))
    const height = this.cameraHeightMeters.add(middle.z)
    const underCeiling = clamp(this.ceilingMeters.sub(height).div(CEILING_FADE_METERS), 0, 1)

    return shape.mul(this.opacity).mul(underCeiling).mul(this.visibility).mul(present.and(inFront).select(1, 0)) as unknown as Node<'float'>
  }
}

const wrap = (value: number): number => {
  return ((value % PATTERN_PERIOD_METERS) + PATTERN_PERIOD_METERS) % PATTERN_PERIOD_METERS
}
