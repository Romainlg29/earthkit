import type { CloudStorm, StormClouds } from '@earthkit/clouds'
import { geodeticToEarthCentered } from '@earthkit/globe/geodesy'
import { getEastNorthUpAxes } from '@earthkit/globe/nodes'
import { PLUGIN_API_VERSION, type EarthPlugin, type PluginContext, type PluginFrame } from '@earthkit/globe/plugin'
import { EventDispatcher, MathUtils, Vector3 } from 'three'

import type { LightningEventMap, LightningListener } from '../thunder.js'
import { StormLightning, type StormLightningFrame } from './StormLightning.js'
import { StormClock, StormJourney } from './stormJourney.js'
import { createStormAtAge, stormAtAge, stormPeakMeters, type StormAtAge } from './stormLife.js'
import { resolveStormSettings, type ResolvedStormSettings, type StormSettings } from './stormSettings.js'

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
  /** How many times it has flashed since it was added, or given another `seed`. */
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
  protected settingsValue: Readonly<StormSettings>
  protected stateValue: ResolvedStormSettings
  /** The settings its age and its place follow, as of the last frame: new ones count from the next, once it has read the date. */
  protected followed: ResolvedStormSettings
  protected isReplayed = false
  protected context: PluginContext | null = null
  protected cloud: CloudStorm | null = null
  protected lightning: StormLightning | null = null
  protected readonly events = new EventDispatcher<LightningEventMap>()
  protected readonly current = createStormAtAge()
  /** The height it last warned about, metres. */
  protected warnedMeters = 0
  /** The seconds lived since `ageSeconds` was set, and the way gone since `position` was: each starts over on its own. */
  protected readonly lived = new StormClock()
  protected readonly journey = new StormJourney()
  protected lastDateMilliseconds = Number.NaN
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
    this.settingsValue = settings
    this.stateValue = resolveStormSettings(settings)
    this.followed = this.stateValue
    this.journey.startAt(this.stateValue.position)
  }

  /** The settings as given, to the constructor or `setSettings`. */
  get settings(): Readonly<StormSettings> {
    return this.settingsValue
  }

  /** The settings with defaults filled in. */
  get state(): ResolvedStormSettings {
    return this.stateValue
  }

  /** How old the storm is, seconds: negative before it forms. */
  get ageSeconds(): number {
    return this.followed.ageSeconds + this.lived.seconds
  }

  /**
   * Replaces the settings: those left out take their defaults. A new `ageSeconds` sets its age and a new `position` puts it
   * there, at the earth's date in the next frame; otherwise it lives on where it is, and a new wind takes over from there.
   * Throws, stating the fix, on a value out of range (nothing changes then).
   */
  setSettings(settings: StormSettings): void {
    const next = resolveStormSettings(settings)
    const before = this.stateValue

    this.settingsValue = settings
    this.stateValue = next
    if (this.context === null) this.follow(next)

    if (next.lightning > 0 !== before.lightning > 0 || next.seed !== before.seed) this.startLightning()

    this.context?.earth.requestFrame()
  }

  /** Starts it over in the next frame, at its `position` and its `ageSeconds`: to play it again. */
  restart(): void {
    this.isReplayed = true
    if (this.context === null) this.follow(this.stateValue)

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
      this.lived.keep()
      this.journey.clock.keep()
    })
  }

  /** The storm as it is now: its stage, its shape, its rain, and where the wind has carried it. */
  inspect(): StormInspection {
    return {
      ...this.current,
      ageSeconds: this.ageSeconds,
      longitudeDegrees: MathUtils.radToDeg(this.journey.longitude),
      latitudeDegrees: MathUtils.radToDeg(this.journey.latitude),
      flashes: this.lightning?.count ?? 0,
    }
  }

  /** Starts its flashes over, or puts them out with `lightning` at 0. */
  protected startLightning(): void {
    const { lightning, seed } = this.stateValue

    this.lightning?.dispose()
    this.lightning = this.context === null || lightning === 0 ? null : new StormLightning(this.stormClouds, this.events, seed)
  }

  /** One frame of its life; asks for the next while there is anything of it to see: until it forms, the date or other frames bring it. @hot */
  protected update({ earth, deltaSeconds, morph, camera, renderer }: PluginFrame): boolean {
    this.live(earth.date.getTime(), deltaSeconds)
    const { cloud, current, frame, journey, lightning } = this

    if (cloud === null) return false

    const { altitudeMeters, thicknessMeters } = this.stormClouds.state
    const { ground } = frame

    stormAtAge(this.stateValue, altitudeMeters, this.ageSeconds, current)
    if (current.anvilTopMeters > altitudeMeters + thicknessMeters && current.anvilTopMeters !== this.warnedMeters) this.warnOfCeiling(altitudeMeters)

    geodeticToEarthCentered(journey.longitude, journey.latitude, 0, this.place)
    ground.position.fromArray(this.place)
    this.shape(cloud, current, altitudeMeters + thicknessMeters)
    const isShown = morph < 1 && (current.strength > 0 || current.anvilThicknessMeters > 0)

    if (!isShown) lightning?.clear()
    else if (lightning !== null) {
      getEastNorthUpAxes(ground.position, ground.east, ground.north, ground.up)
      camera.updateMatrixWorld()
      frame.baseMeters = altitudeMeters
      frame.listener.setFromMatrixPosition(camera.matrixWorld)
      frame.exposure = renderer.toneMappingExposure
      lightning.update(deltaSeconds, current, frame)
    }

    return morph < 1 && this.ageSeconds >= 0 && current.stage !== 'over'
  }

  /** Ages it to the date, or by the frame, and lets the wind carry it that long. @hot */
  protected live(dateMilliseconds: number, deltaSeconds: number): void {
    const { stateValue, journey, lastDateMilliseconds } = this
    const dateChanged = Number.isFinite(lastDateMilliseconds) && Number.isFinite(dateMilliseconds) && dateMilliseconds !== lastDateMilliseconds
    const dateChangeSeconds = dateChanged ? (dateMilliseconds - lastDateMilliseconds) / 1000 : null

    this.lastDateMilliseconds = dateMilliseconds
    this.lived.advance(deltaSeconds, dateChangeSeconds)
    journey.clock.advance(deltaSeconds, dateChangeSeconds)
    if (stateValue !== this.followed || this.isReplayed) this.follow(stateValue)

    journey.locate(stateValue.windMetersPerSecond, stateValue.windDirectionDegrees)
  }

  /** Takes over the age, the place and the wind of new settings, where they are new. */
  protected follow(next: ResolvedStormSettings): void {
    const { followed, isReplayed, journey, lived } = this

    this.followed = next
    this.isReplayed = false
    if (isReplayed || next.ageSeconds !== followed.ageSeconds) lived.restart()

    if (isReplayed || next.position[0] !== followed.position[0] || next.position[1] !== followed.position[1]) journey.startAt(next.position)
    else if (next.windMetersPerSecond !== followed.windMetersPerSecond || next.windDirectionDegrees !== followed.windDirectionDegrees) {
      journey.locate(followed.windMetersPerSecond, followed.windDirectionDegrees)
      journey.startAgainHere()
    }
  }

  protected warnOfCeiling(baseMeters: number): void {
    const { anvilTopMeters } = this.current

    this.warnedMeters = anvilTopMeters
    console.warn(
      `Storm: ${this.name} is ${anvilTopMeters} m high and its <StormClouds> cuts it lower: give the layer thicknessMeters={${Math.ceil(stormPeakMeters(this.stateValue, baseMeters) - baseMeters)}} or more.`,
    )
  }

  /** Gives the clouds the storm as it is now. @hot */
  protected shape(cloud: CloudStorm, storm: StormAtAge, ceilingMeters: number): void {
    cloud.position.copy(this.frame.ground.position)
    cloud.radiusMeters = storm.radiusMeters
    // Its overshoot rounded off under the layer's ceiling, which would cut it flat.
    cloud.topMeters = Math.min(storm.topMeters, ceilingMeters)
    cloud.strength = storm.strength
    cloud.anvilRadiusMeters = storm.anvilRadiusMeters
    cloud.anvilTopMeters = storm.anvilTopMeters
    cloud.anvilThicknessMeters = storm.anvilThicknessMeters
    cloud.anvilDriftMeters = storm.anvilDriftMeters
    cloud.rain = storm.rain
    cloud.rainDriftMeters = storm.rainDriftMeters
    cloud.windDirectionDegrees = this.journey.windDirectionDegrees
    cloud.billowRiseMeters = storm.billowRiseMeters
  }
}
