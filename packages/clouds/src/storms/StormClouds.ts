import { Clouds } from '../Clouds.js'
import type { CloudOptions, CloudSettings } from '../cloudSettings.js'
import type { CloudStorm } from './CloudStorm.js'
import { StormShading } from './StormShading.js'

/** How far from the camera the storms are volumetric: farther than a layer's clouds, as an anvil over clear air needs a volume. */
const STORM_VOLUME_RANGE_METERS = 400_000

/** The settings of a `StormClouds` layer, all optional: the ones of `Clouds` that storms placed one by one have a use for. */
export type StormCloudSettings = Pick<CloudSettings, 'altitudeMeters' | 'thicknessMeters' | 'densityScale' | 'showerVisibilityMeters' | 'shadows' | 'overcast'>

/** What `new StormClouds(...)` takes: the settings plus the plugin's name, quality and noise worker, read once. */
export interface StormCloudOptions extends StormCloudSettings, Pick<CloudOptions, 'name' | 'quality' | 'highestQuality' | 'createNoiseWorker'> {}

const STORM_DEFAULTS = { altitudeMeters: 1000, thicknessMeters: 13_000, densityScale: 1.5, showerVisibilityMeters: 1500 } as const satisfies CloudSettings
/** What a layer of storms has no use for, set so that the clouds' shaders take their shortest way. */
const STORM_FIXED = { coverage: 1, cloudType: 'cumulus', windMetersPerSecond: 0 } as const satisfies CloudSettings

/**
 * A cloud layer of storms that you place, each with its tower, anvil and rain, as a plugin beside `Clouds` (its other cloud,
 * in front of or behind them by distance). Empty, it costs nothing. `altitudeMeters` (1000 by default) is the storms'
 * base and `thicknessMeters` (13 000) the room above it: the thinner, the finer the steps. In React, `<StormClouds>`.
 *
 * @example
 * import { StormClouds } from '@earthkit/clouds'
 * import { geodeticToEarthCentered } from '@earthkit/globe/geodesy'
 *
 * const stormClouds = new StormClouds()
 * const oklahoma = [0, 0, 0]
 *
 * earth.addPlugin(stormClouds)
 * const storm = stormClouds.createStorm()
 *
 * geodeticToEarthCentered((-97.5 * Math.PI) / 180, (35.4 * Math.PI) / 180, 0, oklahoma)
 * storm.position.fromArray(oklahoma)
 * storm.anvilRadiusMeters = 25_000
 */
export class StormClouds extends Clouds {
  constructor({ name = 'storms', ...options }: StormCloudOptions = {}) {
    super({ name, ...options })
  }

  protected override createShading(): StormShading {
    return new StormShading(() => this.qualityValue)
  }

  protected get stormShading(): StormShading {
    return this.shading as StormShading
  }

  /** Replaces the settings, as `Clouds.setSettings` does: those left out take the storms' defaults. */
  override setSettings(settings: StormCloudSettings): void {
    super.setSettings({ ...STORM_DEFAULTS, ...definedOnly(settings), ...STORM_FIXED })
  }

  /**
   * A storm of this layer, to place and shape through its fields; dispose it when it is over. The nearest 8 are drawn.
   *
   * @example
   * import { StormClouds } from '@earthkit/clouds'
   *
   * const stormClouds = new StormClouds()
   * const storm = stormClouds.createStorm()
   */
  createStorm(): CloudStorm {
    return this.stormShading.storms.create()
  }

  /** Throws: the storms are this layer's only clouds. */
  override createBand(): never {
    throw new Error('StormClouds: it has no cover to change along a band; call createBand() on a Clouds layer beside it.')
  }

  protected override get volumeRangeMeters(): number {
    return STORM_VOLUME_RANGE_METERS
  }

  protected override coverAboveCamera(): number {
    return this.stormShading.storms.coverAt(this.cameraPositionMeters)
  }

  /** Takes in its storms instead of bands; with none, no pass draws. @hot */
  protected override followCover(): boolean {
    const { storms, coverage } = this.stormShading
    const changed = storms.update(this.stateValue.altitudeMeters, this.cameraPositionMeters)

    coverage.value = storms.count.value > 0 ? 1 : 0
    this.revision.followPlaced(storms.changes)

    return changed
  }
}

/** Without the settings left undefined, which would hide the defaults. */
const definedOnly = (settings: StormCloudSettings): StormCloudSettings =>
  Object.fromEntries(Object.entries(settings).filter(([, value]) => value !== undefined)) as StormCloudSettings
