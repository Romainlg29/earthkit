import type { Earth } from '@earthkit/globe'
import { earthCenteredToGeodetic, type GeodeticRadians } from '@earthkit/globe/geodesy'
import { terrainElevationMeters } from '@earthkit/globe/nodes'
import { PLUGIN_API_VERSION, type EarthPlugin, type PluginContext, type PluginFrame, type TerrainShadingInputs } from '@earthkit/globe/plugin'
import { Color, Vector3, type Camera, type ColorRepresentation, type PerspectiveCamera } from 'three'
import { abs, clamp, float, fract, fwidth, max, mix, round, smoothstep, uniform, vec4 } from 'three/tsl'
import type { Node } from 'three/webgpu'

/** The settings of `Contours`, all of which can change while it runs. */
export interface ContoursSettings {
  /** Metres between two lines. Null: picked by how high the camera is, among round numbers. Default: null. */
  intervalMeters?: number | null
  /** Every how many lines one is drawn wider. Default: 5. */
  majorEvery?: number
  /** Default: `'#5c3d1e'`. */
  color?: ColorRepresentation
  /** Default: 0.7. */
  opacity?: number
  /** Default: 1. */
  widthPixels?: number
  /** Default: 2. */
  majorWidthPixels?: number
}

/** @internal */
export const CONTOURS_DEFAULTS: Required<ContoursSettings> = { intervalMeters: null, majorEvery: 5, color: '#5c3d1e', opacity: 0.7, widthPixels: 1, majorWidthPixels: 2 }

const INTERVALS_METERS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000]
/** The interval picked is at least this many pixels of the ground seen from above: steep slopes still show lines apart. */
const INTERVAL_PIXELS = 1.5

const cameraPosition = new Vector3()
const geodetic: GeodeticRadians = { longitude: 0, latitude: 0, heightMeters: 0 }

/**
 * Contour lines drawn on the terrain itself, sharp at every zoom and on every slope, closer as the camera comes down. They
 * cost no geometry and no texture. A plugin: install it with `earth.addPlugin`. For lines to export or label, see
 * `computeContourLines`.
 *
 * @example
 * ```ts
 * import type { Earth } from '@earthkit/globe'
 * import { Contours } from '@earthkit/analysis'
 *
 * declare const earth: Earth
 *
 * const contours = new Contours({ intervalMeters: 50, color: 'white', opacity: 0.5 })
 *
 * earth.addPlugin(contours)
 * contours.setSettings({ intervalMeters: 100 })
 * ```
 */
export class Contours implements EarthPlugin {
  readonly name: string
  readonly apiVersion = PLUGIN_API_VERSION
  readonly settings: Required<ContoursSettings> = { ...CONTOURS_DEFAULTS }
  protected readonly uniforms = {
    interval: uniform(100),
    majorEvery: uniform(5),
    color: uniform(new Color()),
    opacity: uniform(1),
    width: uniform(1),
    majorWidth: uniform(2),
  }
  protected earth: Earth | null = null

  constructor({ name = 'contours', ...settings }: ContoursSettings & { name?: string } = {}) {
    this.name = name
    this.setSettings(settings)
  }

  /** Metres between two lines now. */
  get intervalMeters(): number {
    return this.uniforms.interval.value
  }

  install(context: PluginContext): void {
    this.earth = context.earth
    // After the ground's own colours: a style, a sea.
    context.registerTerrainShading({ name: this.name, order: 100, shade: inputs => ({ color: this.shade(inputs) }) })
    context.onUpdate(frame => this.update(frame))
    context.onDispose(() => {
      this.earth = null
    })
  }

  /** Changes some settings; the others stay. Uniforms only: nothing is built again. */
  setSettings(settings: ContoursSettings): void {
    const { intervalMeters = null, majorEvery = 1 } = settings

    if (intervalMeters !== null && !(intervalMeters > 0)) throw new Error(`Contours: intervalMeters must be more than 0, or null, got ${intervalMeters}.`)

    if (!Number.isInteger(majorEvery) || majorEvery < 1) throw new Error(`Contours: majorEvery must be a whole number of 1 or more, got ${majorEvery}.`)

    Object.assign(this.settings, Object.fromEntries(Object.entries(settings).filter(([, value]) => value !== undefined)))
    const { uniforms, settings: current } = this

    if (current.intervalMeters !== null) uniforms.interval.value = current.intervalMeters

    uniforms.majorEvery.value = current.majorEvery
    uniforms.color.value.set(current.color)
    uniforms.opacity.value = current.opacity
    uniforms.width.value = current.widthPixels
    uniforms.majorWidth.value = current.majorWidthPixels
    this.earth?.requestFrame()
  }

  /** @hot */
  protected update({ earth, camera }: PluginFrame): void {
    if (this.settings.intervalMeters !== null) return

    const wanted = this.readHeight(earth, camera) * this.pixelAngle(earth, camera) * INTERVAL_PIXELS * 10
    let interval = INTERVALS_METERS[0]!

    for (let index = 0; index < INTERVALS_METERS.length && interval < wanted; index++) interval = INTERVALS_METERS[index]!

    this.uniforms.interval.value = interval
  }

  /** How high the camera is above the ground under it. @hot */
  protected readHeight(earth: Earth, camera: Camera): number {
    cameraPosition.setFromMatrixPosition(camera.matrixWorld)
    if (earth.view.morph > 0.5) return Math.abs(cameraPosition.applyMatrix4(earth.view.earthToFlat).z)

    earthCenteredToGeodetic(cameraPosition.x, cameraPosition.y, cameraPosition.z, geodetic)

    return Math.max(geodetic.heightMeters - (earth.terrain?.sampleElevation(geodetic.longitude, geodetic.latitude) ?? 0), 1)
  }

  /** What a pixel covers a metre away. @hot */
  protected pixelAngle(earth: Earth, camera: Camera): number {
    return 2 / ((camera as PerspectiveCamera).projectionMatrix.elements[5]! * Math.max(earth.camera.viewportHeightPixels, 1))
  }

  protected shade({ color, mask }: TerrainShadingInputs): Node<'vec4'> {
    const { interval, majorEvery, color: lineColor, opacity, width, majorWidth } = this.uniforms
    const lines = terrainElevationMeters.div(interval).toConst()
    const slope = fwidth(lines).toConst()
    // Lines away from the nearest one, then pixels.
    const distance = abs(fract(lines.add(0.5)).sub(0.5)).div(max(slope, 1e-6))
    const major = float(abs(fract(round(lines).div(majorEvery).add(0.5)).sub(0.5)).lessThan(0.01))
    const halfWidth = mix(width, majorWidth, major).mul(0.5)
    const coverage = clamp(halfWidth.sub(distance).add(0.5), 0, 1)
    // None on level ground, where a line would fill it, nor where they run into each other.
    const shown = smoothstep(1e-5, 1e-4, slope).mul(float(1).sub(smoothstep(0.2, 0.5, slope)))
    const strength = coverage.mul(shown).mul(opacity).mul(float(mask))

    return vec4(mix(color.rgb, lineColor, strength), color.a) as unknown as Node<'vec4'>
  }
}
