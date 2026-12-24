import type { Earth } from '@earthkit/globe'
import { earthCenteredToGeodetic, type GeodeticRadians } from '@earthkit/globe/geodesy'
import { GroundPlane } from '@earthkit/globe/nodes'
import { PLUGIN_API_VERSION, type EarthPlugin, type PluginContext, type PluginFrame } from '@earthkit/globe/plugin'
import { Color, Matrix4, Vector2, Vector3 } from 'three'
import { uniform } from 'three/tsl'

import { computeWaterOptics } from '../optics.js'
import { FLOW_BANK_TEXELS, FLOW_MAP_SIZE, FLOW_MAXIMUM_SPEED } from './flowField.js'
import { FlowMapBuilder } from './FlowMapBuilder.js'
import { createFlowTexture, FlowMapLevel, waterOnMap, wrapLongitude, type ReadLine } from './FlowMapLevel.js'
import {
  featuresOf,
  riverWidthMeters,
  validateInlandWaterInput,
  type InlandWaterData,
  type InlandWaterFeature,
  type InlandWaterLineOptions,
  type InlandWaterSource,
} from './inlandWaterFeatures.js'
import { readInlandWaterSource } from './readInlandWaterSource.js'
import { resolveInlandWaterSettings, type InlandWaterSettings } from './inlandWaterSettings.js'
import { createInlandWaterShading, FLOW_PHASE_SECONDS, type InlandWaterNodes } from './inlandWaterShading.js'
import { createRippleTexture } from './rippleTexture.js'

/** Half the side of each flow map, metres: texels of 2 m, 12 m and 72 m. */
const LEVEL_HALF_SIZES = [512, 3072, 18_432] as const
/** A map is built again once the camera has come this share of its half side from its centre. */
const RECENTRE_SHARE = 0.4
/** A map is left alone while the camera is higher than this many of its half sides: a wider one shows. */
const HEIGHT_SHARE = 3
/** How far the camera may go from the plane's anchor before the plane is laid again, metres. */
const RELAY_METERS = 8000
/** And how far the ground may lie over or under it: maps are laid true at the plane's own height. */
const RELAY_HEIGHT_METERS = 300
/** How long after a reading that failed (a style still loading) it is tried again, milliseconds. */
const RETRY_MILLISECONDS = 3000
const BUILD_BUDGET_MILLISECONDS = 2
/** After the sea (order 0), whose water mask holds the lakes too. */
const SHADING_ORDER = 10
const DEFAULT_SPEED = 1.2
/** The wind's ripples travel at a share of its speed. */
const RIPPLE_DRIFT = 0.12

/** What an `InlandWater` is made with: its settings, its water and its name. */
export interface InlandWaterOptions extends Partial<InlandWaterSettings>, InlandWaterLineOptions {
  /** Unique on the earth. Default: `'inland-water'`. */
  name?: string
  /** The app's GeoJSON: polygons are rivers and lakes, lines the rivers' middles, downstream. Pass this or `source`. */
  data?: InlandWaterData | null
  /** A map style's source, read near the camera. Pass this or `data`. */
  source?: InlandWaterSource | null
}

/** The water at a place, for `InlandWater.flowAt`. */
export interface InlandWaterFlow {
  /** Metres per second towards the east and the north: both 0 where no river's line runs through the water. */
  eastMetersPerSecond: number
  northMetersPerSecond: number
  /** How far the nearest bank is, metres, as far as the map there knows (16 m near the camera). */
  bankDistanceMeters: number
}

const earthInverse = new Matrix4()
const cameraEarth = new Vector3()

/**
 * Rivers that flow and lakes, as a plugin: draws them on the terrain from map features, with the water's own colour
 * deepening from the banks, ripples carried downstream or blown by the wind, and white water where the bed drops. Polygons
 * are water, lines the rivers' middles, drawn downstream as OpenStreetMap does; a line with no polygon is as wide as its
 * river. It follows the camera, to about 18 km around it; past that the imagery shows. `<InlandWater>` in
 * `@earthkit/water/react` makes one.
 *
 * @example
 * ```ts
 * import type { Earth } from '@earthkit/globe'
 * import { InlandWater } from '@earthkit/water'
 *
 * declare const earth: Earth
 *
 * const river = new InlandWater({
 *   data: { type: 'LineString', coordinates: [[7.65, 46.02], [7.66, 46.03], [7.66, 46.05]] },
 *   lineWidthMeters: 18,
 *   speedMetersPerSecond: 2,
 * })
 * earth.addPlugin(river)
 * river.setSettings({ ...river.settings, silt: 0.6 })
 * ```
 */
export class InlandWater implements EarthPlugin {
  readonly name: string
  readonly apiVersion = PLUGIN_API_VERSION
  protected settingsValue: InlandWaterSettings
  protected earth: Earth | null = null
  protected features: readonly InlandWaterFeature[] | null = null
  protected source: InlandWaterSource | null = null
  protected lineOptions: InlandWaterLineOptions = {}
  protected readonly plane = new GroundPlane()
  protected readonly map = createFlowTexture(LEVEL_HALF_SIZES.length)
  protected readonly levels = LEVEL_HALF_SIZES.map((halfSize, layer) => new FlowMapLevel(halfSize, this.map, layer))
  protected readonly builder = new FlowMapBuilder()
  protected readonly nodes: InlandWaterNodes = {
    plane: this.plane,
    levels: this.levels,
    map: this.map,
    ripples: createRippleTexture(),
    deepColor: uniform(new Color()),
    bedColor: uniform(new Color()),
    attenuation: uniform(new Vector3()),
    bankSlope: uniform(0),
    maximumDepth: uniform(0),
    opacity: uniform(1),
    rippleStrength: uniform(1),
    rapids: uniform(1),
    flowSpeedFactor: uniform(1),
    windOffset: uniform(new Vector2()),
    windSpeed: uniform(0),
    time: uniform(0),
  }

  protected readonly windDirection = new Vector2()
  protected readonly position: GeodeticRadians = { longitude: 0, latitude: 0, heightMeters: 0 }
  protected placed = false
  /** The ground's height under the camera, metres over the ellipsoid: kept where no tile answers. */
  protected groundHeightMeters = 0
  /** Aborted when the source changes or the plugin goes: readings still out are dropped. */
  protected abort = new AbortController()

  constructor({ name = 'inland-water', data = null, source = null, lineWidthMeters, speedMetersPerSecond, ...settings }: InlandWaterOptions = {}) {
    if (typeof name !== 'string' || name.length === 0) throw new Error('InlandWater: give it a non-empty `name`, or leave it out for "inland-water".')

    this.name = name
    this.settingsValue = resolveInlandWaterSettings(settings)
    this.applySettings()
    this.setWater({ data, source, lineWidthMeters, speedMetersPerSecond })
  }

  /** The settings in effect: the defaults, overridden by those given. */
  get settings(): Readonly<InlandWaterSettings> {
    return this.settingsValue
  }

  /** Changes the settings: the defaults, overridden by `settings` (one left out goes back to its default). No shader is rebuilt. */
  setSettings(settings: Partial<InlandWaterSettings>): void {
    this.settingsValue = resolveInlandWaterSettings(settings)
    this.applySettings()
    this.earth?.requestFrame()
  }

  /** Draws other water: the app's `data` or a map style's `source`, and how its lines are read. Nothing given, nothing drawn. */
  setWater({
    data = null,
    source = null,
    lineWidthMeters,
    speedMetersPerSecond,
  }: { data?: InlandWaterData | null | undefined; source?: InlandWaterSource | null | undefined } & {
    [Name in keyof InlandWaterLineOptions]: InlandWaterLineOptions[Name] | undefined
  }): void {
    validateInlandWaterInput(data, source)
    this.features = data === null ? null : featuresOf(data)
    this.source = source
    this.lineOptions = {
      ...(lineWidthMeters === undefined ? {} : { lineWidthMeters }),
      ...(speedMetersPerSecond === undefined ? {} : { speedMetersPerSecond }),
    }
    this.reload()
  }

  /** Reads the water again where the camera is, for a source whose features changed. */
  reload(): void {
    this.abort.abort()
    this.abort = new AbortController()
    for (const level of this.levels) {
      this.builder.cancel(level)
      level.clear()
    }

    this.earth?.requestFrame()
  }

  install(context: PluginContext): void {
    this.earth = context.earth
    context.registerTerrainShading(createInlandWaterShading(this.name, this.nodes, SHADING_ORDER))
    context.onUpdate(frame => this.update(frame))
    context.onDispose(() => {
      this.reload()
      this.earth = null
      this.placed = false
    })
  }

  uninstall(): void {
    this.builder.dispose()
    this.nodes.ripples.dispose()
    this.map.dispose()
    for (const level of this.levels) level.reading = null
  }

  /** Whether water is being read or laid out: false once what the camera sees is drawn. */
  get loading(): boolean {
    return this.levels.some(level => level.reading !== null)
  }

  /** The water at a place (degrees), from the sharpest map there: null on land, or farther from the camera than the maps reach. */
  flowAt(longitudeDegrees: number, latitudeDegrees: number): InlandWaterFlow | null {
    const longitude = (longitudeDegrees * Math.PI) / 180
    const latitude = (latitudeDegrees * Math.PI) / 180

    for (const level of this.levels) {
      const { place } = level

      if (place === null) continue

      const column = Math.floor((wrapLongitude(longitude - place.longitude) / place.halfLongitude / 2 + 0.5) * FLOW_MAP_SIZE)
      const row = Math.floor(((latitude - place.latitude) / place.halfLatitude / 2 + 0.5) * FLOW_MAP_SIZE)

      if (column < 0 || row < 0 || column >= FLOW_MAP_SIZE || row >= FLOW_MAP_SIZE) continue

      return this.flowOf(level, (row * FLOW_MAP_SIZE + column) * 4)
    }

    return null
  }

  protected flowOf(level: FlowMapLevel, at: number): InlandWaterFlow | null {
    const data = level.shown
    const bankTexels = (data[at]! / 255 - 0.5) * FLOW_BANK_TEXELS * 2

    if (bankTexels <= 0) return null

    const speed = (data[at + 3]! / 255) * FLOW_MAXIMUM_SPEED * this.settingsValue.flowSpeedFactor

    return {
      eastMetersPerSecond: ((data[at + 1]! - 128) / 127) * speed,
      northMetersPerSecond: ((data[at + 2]! - 128) / 127) * speed,
      bankDistanceMeters: bankTexels * level.metersPerTexel,
    }
  }

  protected applySettings(): void {
    const { nodes, settingsValue: settings } = this
    const { deepAlbedo, diffuseAttenuationPerMeter } = computeWaterOptics(settings)
    const silt = new Color(settings.siltColor)
    const direction = (settings.windDirectionDegrees * Math.PI) / 180

    nodes.deepColor.value.setRGB(...deepAlbedo).lerp(silt, settings.silt)
    nodes.bedColor.value.set(settings.bedColor).lerp(silt, settings.silt)
    // Silt takes light from every colour: a metre of a river in flood hides its bed.
    nodes.attenuation.value.fromArray(diffuseAttenuationPerMeter).addScalar(settings.silt * 3)
    nodes.bankSlope.value = settings.bankSlope
    nodes.maximumDepth.value = settings.maximumDepthMeters
    nodes.opacity.value = settings.opacity
    nodes.rippleStrength.value = settings.rippleStrength
    nodes.rapids.value = settings.rapids
    nodes.flowSpeedFactor.value = settings.flowSpeedFactor
    nodes.windSpeed.value = settings.windSpeedMetersPerSecond
    this.windDirection.set(Math.sin(direction), Math.cos(direction))
  }

  /** Follows the camera, keeps the maps around it and moves the water. Returns true while it moves. @hot */
  protected update({ earth, camera, deltaSeconds, morph }: PluginFrame): boolean {
    const { position, plane } = this

    cameraEarth.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(earthInverse.copy(earth.matrixWorld).invert())
    earthCenteredToGeodetic(cameraEarth.x, cameraEarth.y, cameraEarth.z, position)
    this.groundHeightMeters = earth.terrain?.sampleElevation(position.longitude, position.latitude) ?? this.groundHeightMeters
    plane.follow(camera, earth)
    // On this frame's camera, not the last one's: after a jump the maps are sized by the plane where it now is.
    const { x, y } = plane.camera.value

    if (!this.placed || x * x + y * y > RELAY_METERS * RELAY_METERS) {
      this.layPlane(position.longitude, position.latitude)
      plane.follow(camera, earth)
    } else if (Math.abs(this.groundHeightMeters - plane.heightMeters) > RELAY_HEIGHT_METERS) {
      // Where it is: the ripples lie on the plane, and would jump with its anchor.
      this.layPlane(plane.longitudeRadians, plane.latitudeRadians)
      plane.follow(camera, earth)
    }

    if ((this.features === null && this.source === null) || morph >= 1) return false

    for (const level of this.levels) this.updateLevel(level)

    this.builder.run(BUILD_BUDGET_MILLISECONDS)

    return this.move(Math.min(deltaSeconds, 0.1)) || this.builder.busy
  }

  /** Carries the ripples on. True while any water near enough to see them move is drawn. @hot */
  protected move(seconds: number): boolean {
    const { nodes, windDirection, position } = this
    const { windSpeedMetersPerSecond, flowSpeedFactor } = this.settingsValue
    const drift = windSpeedMetersPerSecond * RIPPLE_DRIFT * seconds
    const near = this.levels[1]!

    nodes.time.value = (nodes.time.value + seconds) % (FLOW_PHASE_SECONDS * 100)
    nodes.windOffset.value.x += windDirection.x * drift
    nodes.windOffset.value.y += windDirection.y * drift

    return near.place !== null && position.heightMeters - this.groundHeightMeters < near.halfSizeMeters * HEIGHT_SHARE && (drift > 0 || flowSpeedFactor > 0)
  }

  protected layPlane(longitude: number, latitude: number): void {
    this.plane.place(longitude, latitude, this.groundHeightMeters)
    this.placed = true
    for (const level of this.levels) level.lay(this.plane)
  }

  /** @hot */
  protected updateLevel(level: FlowMapLevel): void {
    if (level.reading !== null || performance.now() < level.retryAt) return

    const height = this.position.heightMeters - this.groundHeightMeters

    if (height > level.halfSizeMeters * HEIGHT_SHARE || !level.left(this.position, RECENTRE_SHARE)) return

    void this.read(level)
  }

  /** Reads the water around the camera and has its map built, unless the water changed meanwhile. */
  protected async read(level: FlowMapLevel): Promise<void> {
    const reading = {}
    const place = level.placeAt(this.position, this.plane)

    level.reading = reading
    try {
      const features = this.features ?? (await readInlandWaterSource(this.source!, place, this.abort.signal))

      if (level.reading !== reading) return

      const water = waterOnMap(features, place, level.metersPerTexel, this.readLine)

      this.builder.add(level, water, level, () => {
        level.reading = null
        level.show(place, this.plane)
        this.earth?.requestFrame()
      })
    } catch (error) {
      if (level.reading !== reading) return

      // The same sources fail the same way for a scatter: a style still loading, a tile that failed.
      if (level.retryAt === 0) console.warn(`InlandWater: reading the water failed, trying again: ${error instanceof Error ? error.message : String(error)}`)

      level.reading = null
      level.retryAt = performance.now() + RETRY_MILLISECONDS
      // An idle earth draws no frame to try again in.
      setTimeout(() => this.earth?.requestFrame(), RETRY_MILLISECONDS + 1)
    }

    this.earth?.requestFrame()
  }

  /** A river's width and speed, from its feature. */
  protected readonly readLine: ReadLine = feature => {
    const { lineWidthMeters = riverWidthMeters, speedMetersPerSecond = DEFAULT_SPEED } = this.lineOptions
    const width = typeof lineWidthMeters === 'function' ? lineWidthMeters(feature) : lineWidthMeters
    const speed = typeof speedMetersPerSecond === 'function' ? speedMetersPerSecond(feature) : speedMetersPerSecond

    return { widthMeters: Number(width) || 0, speedMetersPerSecond: Math.min(Math.max(Number(speed) || 0, 0), FLOW_MAXIMUM_SPEED) }
  }
}
