import type { WeatherCloudLayer, WeatherPreset, WeatherPresetValues } from './Weather.js'

/** Cirrus streaks 9 km up, over fair weather. */
const CIRRUS_ABOVE: WeatherCloudLayer = { cloudType: 'cirrus', cloudCover: 0.25, altitudeMeters: 9000, thicknessMeters: 0 }

/** A grey altostratus sheet in the middle of the sky, over a low deck. */
const ALTOSTRATUS_ABOVE: WeatherCloudLayer = { cloudType: 'stratus', cloudCover: 0.6, altitudeMeters: 4500, thicknessMeters: 500 }

/** No ground fog: the fields a preset without fog sets. */
const NO_FOG = { fogVisibilityMeters: Infinity, fogAltitudeMeters: 0, fogScaleHeightMeters: 100 } as const

/**
 * The presets. The cloud heights follow the cloud types each weather brings (WMO cloud atlas): small fair-weather cumulus
 * about 1.5 km up, a stratocumulus deck about 1 km up, cumulonimbus from under 1 km up to the tropopause (shortened here
 * to 6 km), altostratus 2 to 7 km up and cirrus 6 to 12 km up. The haze's visibilities are typical days. Rain and snow
 * follow the usual rates (moderate rain 2.5 to 7.6 mm/h). The fog in `foggy` sits at the ellipsoid: set
 * `fogAltitudeMeters` to the ground where it should lie.
 */
export const WEATHER_PRESETS: Readonly<Record<WeatherPreset, Readonly<WeatherPresetValues>>> = {
  /** Clean air after a front: a few small clouds, a light breeze, the horizon sharp at 80 km. */
  clear: {
    cloudCover: 0.05,
    windSpeedMetersPerSecond: 3,
    windDirectionDegrees: 270,
    visibilityMeters: 80_000,
    aerosol: 'continentalClean',
    cloudAltitudeMeters: 2000,
    cloudThicknessMeters: 800,
    cloudType: 'cumulus',
    cloudLayersAbove: [],
    precipitation: 'none',
    precipitationMillimetersPerHour: 0,
    lightningFlashesPerMinute: 0,
    ...NO_FOG,
  },
  /** A fine day: scattered cumulus, a gentle breeze, 40 km visibility. The default. */
  fair: {
    cloudCover: 0.35,
    windSpeedMetersPerSecond: 5,
    windDirectionDegrees: 270,
    visibilityMeters: 40_000,
    aerosol: 'continentalAverage',
    cloudAltitudeMeters: 1500,
    cloudThicknessMeters: 1500,
    cloudType: 'cumulus',
    cloudLayersAbove: [CIRRUS_ABOVE],
    precipitation: 'none',
    precipitationMillimetersPerHour: 0,
    lightningFlashesPerMinute: 0,
    ...NO_FOG,
  },
  /** A still summer day under high pressure: little cloud, little wind, the distance lost in haze at 10 km. */
  hazy: {
    cloudCover: 0.1,
    windSpeedMetersPerSecond: 2,
    windDirectionDegrees: 270,
    visibilityMeters: 10_000,
    aerosol: 'continentalAverage',
    cloudAltitudeMeters: 2500,
    cloudThicknessMeters: 600,
    cloudType: 'cumulus',
    cloudLayersAbove: [{ ...CIRRUS_ABOVE, cloudCover: 0.15, altitudeMeters: 10_000 }],
    precipitation: 'none',
    precipitationMillimetersPerHour: 0,
    lightningFlashesPerMinute: 0,
    ...NO_FOG,
  },
  /** A grey day: a low, nearly unbroken deck of cloud and a fresh wind. */
  overcast: {
    cloudCover: 0.9,
    windSpeedMetersPerSecond: 8,
    windDirectionDegrees: 270,
    visibilityMeters: 20_000,
    aerosol: 'continentalAverage',
    cloudAltitudeMeters: 1000,
    cloudThicknessMeters: 1000,
    cloudType: 'stratocumulus',
    cloudLayersAbove: [ALTOSTRATUS_ABOVE],
    precipitation: 'none',
    precipitationMillimetersPerHour: 0,
    lightningFlashesPerMinute: 0,
    ...NO_FOG,
  },
  /** A gale: towering, dark clouds, spray-laden air, breaking seas. */
  storm: {
    cloudCover: 0.95,
    windSpeedMetersPerSecond: 20,
    windDirectionDegrees: 270,
    visibilityMeters: 6000,
    aerosol: 'maritimeClean',
    cloudAltitudeMeters: 800,
    cloudThicknessMeters: 6000,
    cloudType: 'cumulus',
    cloudLayersAbove: [],
    precipitation: 'rain',
    precipitationMillimetersPerHour: 12,
    lightningFlashesPerMinute: 6,
    ...NO_FOG,
  },
  /** Steady rain from a low grey deck: a fresh wind, the distance greyed at 8 km. */
  rain: {
    cloudCover: 0.9,
    windSpeedMetersPerSecond: 7,
    windDirectionDegrees: 270,
    visibilityMeters: 8000,
    aerosol: 'continentalAverage',
    cloudAltitudeMeters: 700,
    cloudThicknessMeters: 2500,
    cloudType: 'stratus',
    cloudLayersAbove: [{ ...ALTOSTRATUS_ABOVE, cloudCover: 0.8, altitudeMeters: 4000, thicknessMeters: 800 }],
    precipitation: 'rain',
    precipitationMillimetersPerHour: 4,
    lightningFlashesPerMinute: 0,
    ...NO_FOG,
  },
  /** Snow falling from a low deck in light wind, the distance whitened at 4 km. */
  snow: {
    cloudCover: 0.9,
    windSpeedMetersPerSecond: 4,
    windDirectionDegrees: 270,
    visibilityMeters: 4000,
    aerosol: 'continentalClean',
    cloudAltitudeMeters: 600,
    cloudThicknessMeters: 2000,
    cloudType: 'stratus',
    cloudLayersAbove: [],
    precipitation: 'snow',
    precipitationMillimetersPerHour: 1.5,
    lightningFlashesPerMinute: 0,
    ...NO_FOG,
  },
  /** A still morning: fog of 300 m lying in the low ground, a few clouds and high cirrus above it. */
  foggy: {
    cloudCover: 0.2,
    windSpeedMetersPerSecond: 1,
    windDirectionDegrees: 270,
    visibilityMeters: 15_000,
    aerosol: 'continentalAverage',
    cloudAltitudeMeters: 1500,
    cloudThicknessMeters: 500,
    cloudType: 'cumulus',
    cloudLayersAbove: [{ ...CIRRUS_ABOVE, cloudCover: 0.2 }],
    precipitation: 'none',
    precipitationMillimetersPerHour: 0,
    fogVisibilityMeters: 300,
    fogAltitudeMeters: 0,
    fogScaleHeightMeters: 100,
    lightningFlashesPerMinute: 0,
  },
}
