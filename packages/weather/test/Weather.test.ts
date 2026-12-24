import { Clouds, type CloudSettings } from '@earthkit/clouds'
import { AEROSOL_TYPES, AtmosphereParameters, getVisibilityMeters } from '@earthkit/globe/atmosphere'
import { Atmosphere } from '@earthkit/globe'
import { Water, type WaterSettings } from '@earthkit/water'
import { describe, expect, it, vi } from 'vitest'

import {
  atmosphereKeyForWeather,
  atmosphereParametersForWeather,
  CLOUD_WIND_FACTOR,
  cloudSettingsForWeather,
  heightFogForWeather,
  precipitationSettingsForWeather,
  resolveWeatherState,
  sunOcclusionForWeather,
  waterSettingsForWeather,
  Weather,
  WEATHER_PRESETS,
  type WeatherCloudSettings,
  type WeatherPreset,
  type WeatherWaterSettings,
} from '../src/index.js'

// The weather's outputs stay assignable to the plugins' settings: a renamed setting there fails the typecheck here.
const cloudsAccept: CloudSettings = {} as WeatherCloudSettings
const waterAccepts: WaterSettings = {} as WeatherWaterSettings

void cloudsAccept
void waterAccepts

describe('resolveWeatherState', () => {
  it('starts from the fair preset and lets settings override it', () => {
    const fair = resolveWeatherState()

    expect(fair).toMatchObject({ preset: 'fair', ...WEATHER_PRESETS.fair })
    expect(resolveWeatherState({ preset: 'storm', windSpeedMetersPerSecond: 25 })).toMatchObject({
      preset: 'storm',
      windSpeedMetersPerSecond: 25,
      cloudCover: WEATHER_PRESETS.storm.cloudCover,
    })
  })

  it('derives the clouds’ density from the cover unless given', () => {
    const thin = resolveWeatherState({ cloudCover: 0.1 })
    const thick = resolveWeatherState({ cloudCover: 0.9 })

    expect(thick.cloudDensityScale).toBeGreaterThan(thin.cloudDensityScale)
    expect(resolveWeatherState({ cloudCover: 0.9, cloudDensityScale: 0.5 }).cloudDensityScale).toBe(0.5)
  })

  it('rejects values out of range, stating the fix', () => {
    expect(() => resolveWeatherState({ cloudCover: 1.5 })).toThrow(/cloudCover must be between 0/)
    expect(() => resolveWeatherState({ windSpeedMetersPerSecond: -1 })).toThrow(/windSpeedMetersPerSecond/)
    expect(() => resolveWeatherState({ visibilityMeters: 10 })).toThrow(/visibilityMeters must be between 1000/)
    expect(() => resolveWeatherState({ preset: 'drizzle' as WeatherPreset })).toThrow(/use one of clear, fair/)
    expect(() => resolveWeatherState({ aerosol: 'smoke' as never })).toThrow(/unknown aerosol 'smoke'/)
    expect(() => resolveWeatherState({ cloudThicknessMeters: 20_000 })).toThrow(/cloudThicknessMeters/)
    expect(() => resolveWeatherState({ cloudType: 'nimbus' as never })).toThrow(/cloudType must be 'varied' or one of cirrus/)
    const highLayer = { cloudType: 'cirrus', cloudCover: 0.3, altitudeMeters: 9000, thicknessMeters: 0 } as const

    expect(() => resolveWeatherState({ cloudLayersAbove: [{ ...highLayer, altitudeMeters: 30_000 }] })).toThrow(/cloudLayersAbove\[0\]\.altitudeMeters/)
    expect(() => resolveWeatherState({ cloudLayersAbove: [highLayer, { ...highLayer, cloudType: 'fog' as never }] })).toThrow(
      /cloudLayersAbove\[1\]\.cloudType/,
    )
  })

  it('keeps every preset within the plugins’ ranges', () => {
    for (const preset of Object.keys(WEATHER_PRESETS) as WeatherPreset[]) {
      const state = resolveWeatherState({ preset })

      expect(() => new Clouds(cloudSettingsForWeather(state))).not.toThrow()

      for (let layer = 1; layer <= state.cloudLayersAbove.length; layer++) expect(() => new Clouds(cloudSettingsForWeather(state, layer))).not.toThrow()

      expect(() => new Water({ ...waterSettingsForWeather(state, { cloudShadows: false }) })).not.toThrow()
      expect(AEROSOL_TYPES[state.aerosol]).toBeDefined()
    }
  })
})

describe('cloudSettingsForWeather', () => {
  it('hangs rain shafts under the low clouds only while it rains or snows, denser in snow', () => {
    const dry = cloudSettingsForWeather(resolveWeatherState({ preset: 'overcast' }))
    const rain = cloudSettingsForWeather(resolveWeatherState({ preset: 'overcast', precipitation: 'rain', precipitationMillimetersPerHour: 10 }))
    const snow = cloudSettingsForWeather(resolveWeatherState({ preset: 'overcast', precipitation: 'snow', precipitationMillimetersPerHour: 10 }))

    expect(dry.showerVisibilityMeters).toBe(Infinity)
    // 0.25 · 10^0.63 ≈ 1.07 per km: about 3.7 km.
    expect(rain.showerVisibilityMeters).toBeCloseTo(3660, -2)
    expect(snow.showerVisibilityMeters).toBeLessThan(rain.showerVisibilityMeters)
    expect(cloudSettingsForWeather(resolveWeatherState({ preset: 'storm' }), 1).showerVisibilityMeters).toBe(Infinity)
  })

  it('carries the clouds with the eastward part of the wind at their height', () => {
    const westerly = cloudSettingsForWeather(resolveWeatherState({ windSpeedMetersPerSecond: 10, windDirectionDegrees: 270 }))

    expect(westerly.windMetersPerSecond).toBeCloseTo(10 * CLOUD_WIND_FACTOR)
    const easterly = cloudSettingsForWeather(resolveWeatherState({ windSpeedMetersPerSecond: 10, windDirectionDegrees: 90 }))

    expect(easterly.windMetersPerSecond).toBeCloseTo(-10 * CLOUD_WIND_FACTOR)
    const northerly = cloudSettingsForWeather(resolveWeatherState({ windSpeedMetersPerSecond: 10, windDirectionDegrees: 0 }))

    expect(Object.is(northerly.windMetersPerSecond, 0)).toBe(true)
  })

  it('passes the cover and heights through', () => {
    const state = resolveWeatherState({ preset: 'overcast', cloudAltitudeMeters: 1200 })

    expect(cloudSettingsForWeather(state)).toMatchObject({
      coverage: 0.9,
      altitudeMeters: 1200,
      thicknessMeters: WEATHER_PRESETS.overcast.cloudThicknessMeters,
      densityScale: state.cloudDensityScale,
      cloudType: 'stratocumulus',
    })
  })

  it('gives a layer above its own type, cover and heights, a faster wind, and no cover for a layer the weather lacks', () => {
    const state = resolveWeatherState({ preset: 'fair', windSpeedMetersPerSecond: 10, windDirectionDegrees: 270 })
    const cirrus = cloudSettingsForWeather(state, 1)

    expect(cirrus).toMatchObject({ cloudType: 'cirrus', coverage: 0.25, altitudeMeters: 9000, thicknessMeters: 0 })
    expect(cirrus.windMetersPerSecond).toBeCloseTo(10 * CLOUD_WIND_FACTOR * (9000 / 1500) ** (1 / 7), 2)
    expect(cloudSettingsForWeather(state, 2)).toMatchObject({ coverage: 0, altitudeMeters: 9000 })
    expect(() => cloudSettingsForWeather(state, 1.5)).toThrow(/a cloud layer is 0/)
  })
})

describe('waterSettingsForWeather', () => {
  it('leaves the sea’s cloud cover to the cloud layer’s shadows unless told otherwise', () => {
    const state = resolveWeatherState({ preset: 'storm' })

    expect(waterSettingsForWeather(state)).toEqual({ windSpeedMetersPerSecond: 20, windDirectionDegrees: 270, cloudCover: 0 })
    expect(waterSettingsForWeather(state, { cloudShadows: false }).cloudCover).toBe(WEATHER_PRESETS.storm.cloudCover)
  })
})

describe('atmosphereParametersForWeather', () => {
  it('gives the haze of the weather’s aerosol at its visibility', () => {
    const state = resolveWeatherState({ preset: 'hazy' })
    const parameters = atmosphereParametersForWeather(state)

    expect(parameters).toBeInstanceOf(AtmosphereParameters)
    expect(getVisibilityMeters(parameters)).toBeCloseTo(state.visibilityMeters, -2)
    const storm = atmosphereParametersForWeather(resolveWeatherState({ preset: 'storm' }), { scatteringOrders: 2 })

    expect(storm.scatteringOrders).toBe(2)
  })

  it('keys the atmosphere on the haze only', () => {
    const base = resolveWeatherState({ preset: 'fair' })

    expect(atmosphereKeyForWeather(resolveWeatherState({ preset: 'fair', cloudCover: 0.8, windSpeedMetersPerSecond: 12 }))).toBe(atmosphereKeyForWeather(base))
    expect(atmosphereKeyForWeather(resolveWeatherState({ preset: 'fair', visibilityMeters: 15_000 }))).not.toBe(atmosphereKeyForWeather(base))
    expect(atmosphereKeyForWeather(resolveWeatherState({ preset: 'fair', aerosol: 'desert' }))).not.toBe(atmosphereKeyForWeather(base))
  })
})

describe('Weather', () => {
  it('drives clouds and seas over their own settings until stopped', () => {
    const weather = new Weather({ preset: 'overcast' })
    const clouds = new Clouds({ seed: 7, shadows: false })
    const water = new Water({ preset: 'coastal' })
    const stopClouds = weather.driveClouds(clouds)

    weather.driveWater(water)
    expect(clouds.state).toMatchObject({ seed: 7, shadows: false, coverage: 0.9 })
    expect(water.settings).toMatchObject({ preset: 'coastal', windSpeedMetersPerSecond: 8, cloudCover: 0 })

    weather.setSettings({ ...weather.settings, windSpeedMetersPerSecond: 14 })
    expect(water.state.windSpeedMetersPerSecond).toBe(14)
    expect(clouds.state.windMetersPerSecond).toBeCloseTo(14 * CLOUD_WIND_FACTOR)

    stopClouds()
    weather.setSettings({ preset: 'clear' })
    expect(clouds.state.coverage).toBe(0.9) // keeps the last weather it was given
    expect(water.state.windSpeedMetersPerSecond).toBe(WEATHER_PRESETS.clear.windSpeedMetersPerSecond)
  })

  it('drives a layer above with its own settings, following the preset', () => {
    const weather = new Weather({ preset: 'fair' })
    const cirrus = new Clouds({ seed: 5 })

    weather.driveClouds(cirrus, { layer: 1 })
    expect(cirrus.state).toMatchObject({ seed: 5, cloudType: 'cirrus', altitudeMeters: 9000 })

    weather.setSettings({ preset: 'overcast' })
    expect(cirrus.state).toMatchObject({ cloudType: 'stratus', altitudeMeters: 4500 })

    weather.setSettings({ preset: 'storm' })
    expect(cirrus.state).toMatchObject({ coverage: 0, altitudeMeters: 9000 }) // stays above the low clouds
  })

  it('changes nothing on a value out of range', () => {
    const weather = new Weather({ preset: 'storm' })
    const water = new Water()

    weather.driveWater(water, { cloudShadows: false })
    expect(() => weather.setSettings({ cloudCover: 2 })).toThrow(/cloudCover/)
    expect(weather.state.preset).toBe('storm')
    expect(water.state.cloudCover).toBe(WEATHER_PRESETS.storm.cloudCover)
  })
})

describe('Weather, atmosphere', () => {
  it('reports when the atmosphere needs remaking', () => {
    const weather = new Weather()
    const key = weather.atmosphereKey

    weather.setSettings({ cloudCover: 0.7 })
    expect(weather.atmosphereKey).toBe(key)
    weather.setSettings({ preset: 'hazy' })
    expect(weather.atmosphereKey).not.toBe(key)
    expect(weather.createAtmosphereParameters()).not.toBe(weather.createAtmosphereParameters())
  })

  it("drives an atmosphere's haze live, over its own other parameters", () => {
    const weather = new Weather({ preset: 'fair' })
    const atmosphere = new Atmosphere({
      parameters: AtmosphereParameters.fromAerosol('continentalAverage', 30_000, { temperatureOffsetKelvin: 20 }),
      cache: false,
    })
    const setParameters = vi.spyOn(atmosphere, 'setParameters')
    const stop = weather.driveHaze(atmosphere)

    expect(setParameters).toHaveBeenCalledTimes(1)
    weather.setSettings({ preset: 'fair', visibilityMeters: 12_000, aerosol: 'urban' })
    const expected = atmosphereParametersForWeather(weather.state, { temperatureOffsetKelvin: 20 })

    expect(atmosphere.parameters.mieExtinctionPerMeter.y).toBeCloseTo(expected.mieExtinctionPerMeter.y, 12)
    expect(atmosphere.parameters.miePhaseAsymmetry).toBe(expected.miePhaseAsymmetry)
    expect(atmosphere.parameters.temperatureOffsetKelvin).toBe(20)
    stop()
    weather.setSettings({ preset: 'hazy' })
    expect(setParameters).toHaveBeenCalledTimes(2)
  })

  it('drives an atmosphere’s sun occlusion from the cloud cover', () => {
    const weather = new Weather({ preset: 'storm' })
    const atmosphere = { sunOcclusion: 0 }
    const stop = weather.driveAtmosphere(atmosphere)

    expect(atmosphere.sunOcclusion).toBe(sunOcclusionForWeather(weather.state))
    expect(atmosphere.sunOcclusion).toBe(WEATHER_PRESETS.storm.cloudCover)
    weather.setSettings({ preset: 'clear' })
    expect(atmosphere.sunOcclusion).toBe(WEATHER_PRESETS.clear.cloudCover)
    stop()
    weather.setSettings({ preset: 'overcast' })
    expect(atmosphere.sunOcclusion).toBe(WEATHER_PRESETS.clear.cloudCover)
  })

  it('drives an atmosphere’s height fog', () => {
    const weather = new Weather({ preset: 'foggy' })
    const fogs: unknown[] = []
    const atmosphere = { heightFog: { set: (options: unknown) => void fogs.push(options) } }
    const stop = weather.driveHeightFog(atmosphere)

    expect(fogs.at(-1)).toEqual({ visibilityMeters: 300, altitudeMeters: 0, scaleHeightMeters: 100 })
    weather.setSettings({ preset: 'foggy', fogAltitudeMeters: 450 })
    expect(fogs.at(-1)).toMatchObject({ altitudeMeters: 450 })
    stop()
    weather.setSettings({ preset: 'fair' })
    expect(fogs).toHaveLength(2)
  })
})

describe('precipitation and fog', () => {
  it('gives a kind the preset brings its rate, another kind its default rate, and none nothing', () => {
    expect(resolveWeatherState({ preset: 'storm' })).toMatchObject({ precipitation: 'rain', precipitationMillimetersPerHour: 12 })
    expect(resolveWeatherState({ preset: 'storm', precipitation: 'snow' }).precipitationMillimetersPerHour).toBe(1.5)
    expect(resolveWeatherState({ preset: 'fair', precipitation: 'rain' }).precipitationMillimetersPerHour).toBe(4)
    expect(resolveWeatherState({ preset: 'rain', precipitation: 'none', precipitationMillimetersPerHour: 0 }).precipitationMillimetersPerHour).toBe(0)
    expect(() => resolveWeatherState({ precipitationMillimetersPerHour: 8 })).toThrow(/set precipitation: 'rain' or 'snow' too/)
    expect(() => resolveWeatherState({ precipitationMillimetersPerHour: Number.NaN })).toThrow(/between 0 and 100/)
    expect(resolveWeatherState({ preset: 'rain', precipitationMillimetersPerHour: 9 }).precipitationMillimetersPerHour).toBe(9)
  })

  it('maps the weather onto the precipitation effect, with the clouds’ base as its ceiling', () => {
    expect(precipitationSettingsForWeather(resolveWeatherState({ preset: 'rain' }))).toEqual({
      kind: 'rain',
      millimetersPerHour: 4,
      windSpeedMetersPerSecond: 7,
      windDirectionDegrees: 270,
      ceilingMeters: 700,
    })
    expect(precipitationSettingsForWeather(resolveWeatherState({ preset: 'clear' })).millimetersPerHour).toBe(0)
  })

  it('has no fog but in the foggy preset, and rejects a fog out of range', () => {
    expect(heightFogForWeather(resolveWeatherState({ preset: 'storm' })).visibilityMeters).toBe(Infinity)
    expect(heightFogForWeather(resolveWeatherState({ preset: 'foggy' })).visibilityMeters).toBe(300)
    expect(() => resolveWeatherState({ fogVisibilityMeters: 0 })).toThrow(/fogVisibilityMeters must be 10 or more/)
    expect(() => resolveWeatherState({ precipitation: 'hail' as never })).toThrow(/'none', 'rain' or 'snow'/)
    expect(() => resolveWeatherState({ precipitation: 'rain', precipitationMillimetersPerHour: 500 })).toThrow(/precipitationMillimetersPerHour/)
  })
})
