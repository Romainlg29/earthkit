import { StormClouds, type CloudBand, type Clouds } from '@earthkit/clouds'
import { geodeticToEarthCentered } from '@earthkit/globe/geodesy'
import { PLUGIN_API_VERSION, type EarthPlugin, type PluginContext, type PluginFrame } from '@earthkit/globe/plugin'
import { MathUtils } from 'three'

import { StormTravel, type TravelSettings } from '../storms/stormJourney.js'
import { frontBandsAt, frontDeckAt, type FrontDeck } from './frontBands.js'
import { resolveFrontSettings, type FrontKind, type FrontSettings, type ResolvedFrontSettings } from './frontSettings.js'

/** The most bands a front has in one layer. */
const MOST_FRONT_BANDS = 2

let created = 0

/** What `new FrontClouds(...)` takes besides its layer: the front and the plugin's name. */
export interface FrontCloudsOptions extends FrontSettings {
  /** Unique on an earth, as every plugin's. Default: `'front-1'`, `'front-2'`… */
  name?: string
}

/** What `FrontClouds.inspect()` reports, read in `earth.inspect().plugins`. */
export interface FrontInspection {
  kind: ResolvedFrontSettings['kind']
  /** Which clouds of the front its layer has, by its height. */
  deck: FrontDeck
  /** Where the middle of the front has got to. */
  longitudeDegrees: number
  latitudeDegrees: number
  /** The way it moves there. */
  headingDegrees: number
}

/**
 * The clouds of a cold or a warm front in one `Clouds` layer: bands of cloud and of clear sky along it (`CloudBand`), chosen by
 * the layer's height, that move over the ground as the earth's date does. Give each layer its own, with the same settings, and a
 * cold front a line of storms (`squallLine`). In React, `<FrontClouds>` inside `<Clouds>`.
 *
 * @example
 * import { Clouds } from '@earthkit/clouds'
 * import { FrontClouds } from '@earthkit/weather'
 *
 * const low = new Clouds({ altitudeMeters: 900, cloudType: 'stratus', coverage: 0.2 })
 * const high = new Clouds({ name: 'cirrus', altitudeMeters: 9000, cloudType: 'cirrus', coverage: 0.1 })
 *
 * const date = new Date('2026-10-18T06:00:00Z')
 *
 * earth.date = date // it moves on as this does
 *
 * for (const layer of [low, high]) {
 *   earth.addPlugin(layer)
 *   earth.addPlugin(new FrontClouds(layer, { kind: 'warm', position: [-5, 48], date, headingDegrees: 70 }))
 * }
 */
export class FrontClouds implements EarthPlugin {
  readonly name: string
  readonly apiVersion = PLUGIN_API_VERSION
  protected readonly clouds: Clouds
  protected settingsValue: Readonly<FrontSettings>
  protected stateValue: ResolvedFrontSettings
  protected travelled: TravelSettings
  protected readonly travel: StormTravel
  protected context: PluginContext | null = null
  protected bands: CloudBand[] = []
  /** Its bands are other than its layer last drew, which reads them before or after it: it asks for a frame more. */
  protected isNew = true
  /** What the bands were made for: another kind or deck has others. */
  protected madeKind: FrontKind = 'cold'
  protected madeDeck: FrontDeck = 'low'
  protected readonly place = [0, 0, 0]

  constructor(clouds: Clouds, { name = `front-${++created}`, ...settings }: FrontCloudsOptions) {
    if (clouds instanceof StormClouds) {
      throw new Error('<FrontClouds> must sit inside <Clouds>: a <StormClouds> has no cover to change. Put a <SquallLine> in it.')
    }

    this.clouds = clouds
    this.name = name
    this.settingsValue = settings
    this.stateValue = resolveFrontSettings(settings)
    this.travelled = travelOf(this.stateValue)
    this.travel = new StormTravel(this.travelled)
  }

  /** The settings as given, to the constructor or `setSettings`. */
  get settings(): Readonly<FrontSettings> {
    return this.settingsValue
  }

  /** The settings with defaults filled in. */
  get state(): ResolvedFrontSettings {
    return this.stateValue
  }

  /**
   * Replaces the settings: those left out take their defaults. With a `date` it goes where
   * they have it by then; without, a new `position` puts it there and it otherwise goes on from where it is. Throws, stating the fix, on a value out of range (nothing changes then).
   */
  setSettings(settings: FrontSettings): void {
    this.stateValue = resolveFrontSettings(settings)
    this.settingsValue = settings
    this.travelled = travelOf(this.stateValue)
    this.isNew = true
    if (this.context === null) this.travel.follow(this.travelled)

    this.context?.earth.requestFrame()
  }

  /** Puts it back at its `position` in the next frame; with a `date`, set the earth's back instead. */
  restart(): void {
    this.isNew = true
    this.travel.isReplayed = true
    if (this.context === null) this.travel.follow(this.travelled)

    this.context?.earth.requestFrame()
  }

  install(context: PluginContext): void {
    this.context = context
    this.isNew = true
    context.onUpdate(frame => this.update(frame))
    context.onDispose(() => {
      this.dropBands()
      this.context = null
      this.travel.keep()
    })
  }

  /** Where the front has got to, and which of its clouds this layer has. */
  inspect(): FrontInspection {
    const { journey } = this.travel

    return {
      kind: this.stateValue.kind,
      deck: frontDeckAt(this.clouds.state.altitudeMeters),
      longitudeDegrees: MathUtils.radToDeg(journey.longitude),
      latitudeDegrees: MathUtils.radToDeg(journey.latitude),
      headingDegrees: MathUtils.euclideanModulo(journey.windDirectionDegrees - 180, 360),
    }
  }

  /** One frame: moves the bands with the front; asks for the next when they changed, which its layer may have missed. @hot */
  protected update({ earth, deltaSeconds, morph }: PluginFrame): boolean {
    const { place, travel, stateValue } = this
    const { journey } = travel

    travel.live(this.travelled, earth.date.getTime(), deltaSeconds)
    this.followDeck()
    geodeticToEarthCentered(journey.longitude, journey.latitude, 0, place)
    const first = this.bands[0]
    const isMoved = first !== undefined && (first.position.x !== place[0] || first.position.y !== place[1] || first.position.z !== place[2])

    for (const band of this.bands) {
      band.position.fromArray(place)
      band.headingDegrees = journey.windDirectionDegrees - 180
      band.halfLengthMeters = stateValue.lengthMeters / 2
    }

    // By the frames, which move it unless one took too long.
    const isMoving = stateValue.date === undefined && stateValue.speedMetersPerSecond > 0
    const isChanged = this.isNew || isMoved || isMoving

    this.isNew = false

    return morph < 1 && isChanged
  }

  /** Makes the bands of its kind in this layer, again when either is another. */
  protected followDeck(): void {
    const { kind } = this.stateValue
    const { altitudeMeters } = this.clouds.state
    const deck = frontDeckAt(altitudeMeters)

    if (this.bands.length > 0 && this.madeKind === kind && this.madeDeck === deck) return

    const shapes = frontBandsAt(kind, altitudeMeters)

    this.isNew = true
    this.madeKind = kind
    this.madeDeck = deck
    // As many whatever its kind, the spare ones not drawn: made later, they would lie over the bands of other fronts.
    for (let index = 0; index < MOST_FRONT_BANDS; index++) {
      Object.assign((this.bands[index] ??= this.clouds.createBand()), { strength: 0 }, shapes[index] && { ...shapes[index], strength: 1 })
    }
  }

  protected dropBands(): void {
    for (const band of this.bands) band.dispose()

    this.bands = []
  }
}

/** A front travels as a storm in a wind from behind it does. */
const travelOf = ({ position, date, headingDegrees, speedMetersPerSecond }: ResolvedFrontSettings): TravelSettings => ({
  position,
  date,
  ageSeconds: 0,
  windMetersPerSecond: speedMetersPerSecond,
  windDirectionDegrees: headingDegrees + 180,
})
