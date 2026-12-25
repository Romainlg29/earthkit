import { cloudDriftMeters, type CloudStorm, type StormClouds } from '@earthkit/clouds'
import { geodeticToEarthCentered } from '@earthkit/globe/geodesy'
import { getEastNorthUpAxes } from '@earthkit/globe/nodes'
import { PLUGIN_API_VERSION, type EarthPlugin, type PluginContext, type PluginFrame } from '@earthkit/globe/plugin'
import { EventDispatcher, MathUtils, Vector3 } from 'three'

import type { LightningEventMap, LightningListener } from '../thunder.js'
import { StormLightning, type StormLightningFrame } from './StormLightning.js'
import { createStormAtAge, stormAtAge, type StormAtAge } from './stormLife.js'
import { resolveStormSettings, type ResolvedStormSettings, type StormSettings } from './stormSettings.js'

const EARTH_RADIUS_METERS = 6_371_000
/** Nearer a pole than this latitude's cosine, the wind carries a storm east no faster: at the pole it could not. */
const SMALLEST_LATITUDE_COSINE = 0.01

let created = 0

/** What `new Storm(...)` takes besides its layer: the settings and the plugin's name. */
export interface StormOptions extends StormSettings {
  /** Unique on an earth, as every plugin's. Default: `'storm-1'`, `'storm-2'`… */
  name?: string
}

/** What `Storm.inspect()` reports, read in `earth.inspect().plugins`. */
export interface StormInspection extends StormAtAge {
  ageSeconds: number
  /** Where the wind has carried it. */
  longitudeDegrees: number
  latitudeDegrees: number
  /** How many times it has flashed. */
  flashes: number
}

/**
 * A thunderstorm with a life of its own, in a `StormClouds` layer: it grows from a puff, rains and flashes at its height,
 * spreads an anvil downwind and dies, about two hours in all. It ages with the earth's `date` as it changes and by the frames in
 * between, so scrubbing the time replays it, and the wind carries it. In React, `<Storm>` inside `<StormClouds>`.
 *
 * @example
 * import { StormClouds } from '@earthkit/clouds'
 * import { Storm } from '@earthkit/weather'
 *
 * const stormClouds = new StormClouds()
 * const storm = new Storm(stormClouds, { position: [-97.5, 35.4], ageSeconds: 1800 })
 *
 * earth.addPlugin(stormClouds)
 * earth.addPlugin(storm)
 */
export class Storm implements EarthPlugin {
  readonly name: string
  readonly apiVersion = PLUGIN_API_VERSION
  protected readonly stormClouds: StormClouds
  protected settingsValue: ResolvedStormSettings
  protected context: PluginContext | null = null
  protected cloud: CloudStorm | null = null
  protected lightning: StormLightning | null = null
  protected readonly events = new EventDispatcher<LightningEventMap>()
  /** Its flashes a minute at its height. */
  protected fullRate = 0
  protected readonly current = createStormAtAge()
  protected readonly located = { longitude: 0, latitude: 0 }
  /** Seconds lived since `ageSeconds` was set. */
  protected livedSeconds = 0
  /** The earth's date at the last frame, and the seconds lived by frame time since it changed (`cloudDriftMeters`). */
  protected lastDateMilliseconds = Number.NaN
  protected freeSeconds = 0
  /** How far the wind has carried it from `position`, metres. */
  protected eastMeters = 0
  protected northMeters = 0
  protected readonly place = [0, 0, 0]
  protected readonly frame: StormLightningFrame = {
    ground: { position: new Vector3(), up: new Vector3(), east: new Vector3(), north: new Vector3() },
    baseMeters: 0,
    listener: new Vector3(),
    exposure: 1,
  }

  constructor(stormClouds: StormClouds, { name = `storm-${++created}`, ...settings }: StormOptions) {
    this.stormClouds = stormClouds
    this.name = name
    this.settingsValue = resolveStormSettings(settings)
  }

  /** The settings with defaults filled in. */
  get settings(): ResolvedStormSettings {
    return this.settingsValue
  }

  /** How old the storm is, seconds: negative before it forms. */
  get ageSeconds(): number {
    return this.settingsValue.ageSeconds + this.livedSeconds
  }

  /**
   * Replaces the settings: those left out take their defaults. A new `ageSeconds` sets its age, and a new `position` puts it
   * there; otherwise it lives on where it is. Throws, stating the fix, on a value out of range (nothing changes then).
   */
  setSettings(settings: StormSettings): void {
    const next = resolveStormSettings(settings)
    const { ageSeconds, position, lightning, seed, topMeters } = this.settingsValue

    this.settingsValue = next
    if (next.ageSeconds !== ageSeconds) this.livedSeconds = 0

    if (next.position[0] !== position[0] || next.position[1] !== position[1]) {
      this.eastMeters = 0
      this.northMeters = 0
    }

    if (next.lightning !== lightning || next.seed !== seed || next.topMeters !== topMeters) this.startLightning()

    this.context?.earth.requestFrame()
  }

  /** Listens to `flash` (it flashes) or `thunder` (the sound reaches the camera, seconds later), as `Lightning.addEventListener`. */
  addEventListener<Type extends keyof LightningEventMap>(type: Type, listener: LightningListener<Type>): void {
    this.events.addEventListener(type, listener)
  }

  /** Stops listening. */
  removeEventListener<Type extends keyof LightningEventMap>(type: Type, listener: LightningListener<Type>): void {
    this.events.removeEventListener(type, listener)
  }

  install(context: PluginContext): void {
    this.context = context
    this.cloud = this.stormClouds.createStorm()
    this.startLightning()
    context.onUpdate(frame => this.update(frame))
    context.onDispose(() => {
      this.cloud?.dispose()
      this.lightning?.dispose()
      this.cloud = null
      this.lightning = null
      this.context = null
      this.lastDateMilliseconds = Number.NaN
      this.freeSeconds = 0
    })
  }

  /** The storm as it is now: its stage, its shape, its rain, and where the wind has carried it. */
  inspect(): StormInspection {
    const { longitude, latitude } = this.locate()

    return {
      ...this.current,
      ageSeconds: this.ageSeconds,
      longitudeDegrees: MathUtils.radToDeg(longitude),
      latitudeDegrees: MathUtils.radToDeg(latitude),
      flashes: this.lightning?.count ?? 0,
    }
  }

  /** Starts the flashes over, at the rate of the storm's height. */
  protected startLightning(): void {
    // At its height, with all its rain: the flashes are thinned out from there.
    const { flashesPerMinute } = stormAtAge({ ...this.settingsValue, matureSeconds: Infinity }, 0, 1e6, createStormAtAge())

    this.fullRate = flashesPerMinute
    this.lightning ??= this.context === null || flashesPerMinute === 0 ? null : new StormLightning(this.stormClouds, this.events)
    this.lightning?.setRate(flashesPerMinute, this.settingsValue.seed)
  }

  /** One frame of its life; asks for the next until it is over, so that one still to come forms on a still map too. @hot */
  protected update({ earth, deltaSeconds, morph, camera, renderer }: PluginFrame): boolean {
    this.live(earth.date.getTime(), deltaSeconds)
    const { cloud, current, frame, lightning } = this

    if (cloud === null) return false

    const baseMeters = this.stormClouds.state.altitudeMeters
    const { longitude, latitude } = this.locate()
    const { ground } = frame

    stormAtAge(this.settingsValue, baseMeters, this.ageSeconds, current)
    geodeticToEarthCentered(longitude, latitude, 0, this.place)
    ground.position.fromArray(this.place)
    this.shape(cloud, current)
    const isShown = morph < 1 && (current.strength > 0 || current.anvilThicknessMeters > 0)

    if (!isShown) lightning?.clear()
    else if (lightning !== null) {
      getEastNorthUpAxes(ground.position, ground.east, ground.north, ground.up)
      camera.updateMatrixWorld()
      frame.baseMeters = baseMeters
      frame.listener.setFromMatrixPosition(camera.matrixWorld)
      frame.exposure = renderer.toneMappingExposure
      lightning.update(deltaSeconds, current, current.flashesPerMinute / Math.max(this.fullRate, 1e-6), frame)
    }

    return morph < 1 && current.stage !== 'over'
  }

  /** Ages it to the date, or by the frame, and lets the wind carry it that long. @hot */
  protected live(dateMilliseconds: number, deltaSeconds: number): void {
    const dateChanged = Number.isFinite(this.lastDateMilliseconds) && Number.isFinite(dateMilliseconds) && dateMilliseconds !== this.lastDateMilliseconds
    const dateChangeSeconds = dateChanged ? (dateMilliseconds - this.lastDateMilliseconds) / 1000 : null
    // The clouds' own clock, with seconds for metres: a wind of 1 m/s.
    const seconds = cloudDriftMeters(1, deltaSeconds, dateChangeSeconds, this.freeSeconds)
    const { windMetersPerSecond, windDirectionDegrees } = this.settingsValue
    const direction = (windDirectionDegrees * Math.PI) / 180

    this.freeSeconds = dateChanged ? 0 : this.freeSeconds + seconds
    this.lastDateMilliseconds = dateMilliseconds
    this.livedSeconds += seconds
    this.eastMeters -= Math.sin(direction) * windMetersPerSecond * seconds
    this.northMeters -= Math.cos(direction) * windMetersPerSecond * seconds
  }

  /** Where the wind has carried it, radians. @hot */
  protected locate(): { longitude: number; latitude: number } {
    const { position } = this.settingsValue
    const latitude = MathUtils.clamp(MathUtils.degToRad(position[1]) + this.northMeters / EARTH_RADIUS_METERS, -Math.PI / 2, Math.PI / 2)
    const cosine = Math.max(Math.cos(latitude), SMALLEST_LATITUDE_COSINE)

    this.located.latitude = latitude
    this.located.longitude = MathUtils.degToRad(position[0]) + this.eastMeters / (EARTH_RADIUS_METERS * cosine)

    return this.located
  }

  /** Gives the clouds the storm as it is now. @hot */
  protected shape(cloud: CloudStorm, storm: StormAtAge): void {
    cloud.position.copy(this.frame.ground.position)
    cloud.radiusMeters = storm.radiusMeters
    cloud.topMeters = storm.topMeters
    cloud.strength = storm.strength
    cloud.anvilRadiusMeters = storm.anvilRadiusMeters
    cloud.anvilTopMeters = this.settingsValue.topMeters
    cloud.anvilThicknessMeters = storm.anvilThicknessMeters
    cloud.anvilDriftMeters = storm.anvilDriftMeters
    cloud.rain = storm.rain
    cloud.rainDriftMeters = storm.rainDriftMeters
    cloud.windDirectionDegrees = this.settingsValue.windDirectionDegrees
    cloud.billowRiseMeters = storm.billowRiseMeters
  }
}
