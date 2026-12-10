---
name: weather
description: >
  Use when an earthkit globe needs one weather setting instead of tuning the clouds, the haze and the sea one by one:
  clear, fair, hazy, overcast or stormy weather from a preset, a weather picker or slider in the app's UI, cloud cover,
  wind speed and direction shared by the clouds and the waves, foam and whitecaps that follow the wind, visibility and
  the kind of haze (urban smog, sea spray, desert dust), a storm with low dark clouds, spray-laden air and breaking
  seas, rain or snow falling around the camera, lightning flashing in the clouds, raindrops on the lens, a ground fog
  lying in the valleys, or weather driven from the app's own
  data (a forecast, a weather API).
metadata:
  purpose: 'Documents @earthkit/weather: the Weather class, the useWeather hook, the presets, the Precipitation, Lightning and LensDroplets effects and how one weather maps onto @earthkit/clouds, @earthkit/water, the atmosphere''s haze and height fog.'
  type: framework
  framework: 'react'
  library: '@earthkit/weather'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/weather/src/Weather.ts'
  - 'Romainlg29/earthkit:packages/weather/src/react/index.ts'
  - 'Romainlg29/earthkit:packages/weather/src/precipitation.ts'
  - 'Romainlg29/earthkit:packages/weather/src/effects/Precipitation.ts'
  - 'Romainlg29/earthkit:packages/weather/src/effects/react.tsx'
  - 'Romainlg29/earthkit:packages/weather/src/effects/Lightning.ts'
  - 'Romainlg29/earthkit:packages/weather/src/effects/LensDroplets.ts'
  - 'Romainlg29/earthkit:packages/weather/src/lightning.ts'
  - 'Romainlg29/earthkit:packages/weather/src/lensDroplets.ts'
  - 'Romainlg29/earthkit:packages/weather/src/effects/ceiling.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/atmosphere/HeightFog.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/atmosphere/AtmosphereParameters.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/atmosphere/air.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/Atmosphere.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/react/Atmosphere.tsx'
requires:
  - '@earthkit/globe#atmosphere-and-sun'
  - '@earthkit/clouds#clouds'
  - '@earthkit/water#water'
  - '@earthkit/postprocessing#add-screen-effects'
---

# Weather

Read `@earthkit/globe#atmosphere-and-sun`, `@earthkit/clouds#clouds` and `@earthkit/water#water` first.
`@earthkit/weather` holds one weather (a cloud cover, a wind, a haze, a ground fog and rain or snow, from a preset) and
turns it into the settings of each part, so that they agree: the clouds' coverage, density, heights and drift, the sea's
wind (its waves, gloss, whitecaps and foam), the atmosphere's haze (`AtmosphereParameters.fromAerosol`) and height fog,
and the `Precipitation` screen effect. The weather itself installs nothing: it is a thin layer over the other packages'
public settings, and works with any of them missing. The rain and snow are drawn by `Precipitation`, a separate entry
(`@earthkit/weather/effects`) built on `@earthkit/postprocessing`'s `ScreenEffect`.

## Setup

```sh
pnpm add @earthkit/weather @earthkit/clouds @earthkit/water @earthkit/globe three@0.187.0
```

```tsx
import { Clouds } from '@earthkit/clouds/react'
import { Atmosphere, Earth, EarthProvider, QuantizedMeshSource, QuantizedMeshWaterMask, Terrain, RenderPipeline } from '@earthkit/globe/react'
import { Water, WaterWaves } from '@earthkit/water/react'
import { Canvas } from '@react-three/fiber'
import type { WeatherPreset } from '@earthkit/weather'
import { useWeather, WeatherHaze } from '@earthkit/weather/react'

function Scene({ preset, url }: { preset: WeatherPreset; url: string }) {
  const weather = useWeather({ preset })
  return (
    <EarthProvider>
      <Canvas>
        <Earth>
          <Terrain>
            <QuantizedMeshSource url={url}>
              <QuantizedMeshWaterMask />
            </QuantizedMeshSource>
          </Terrain>
          <WeatherHaze weather={weather} />
          <RenderPipeline>
            <Atmosphere />
          </RenderPipeline>
          <Clouds {...weather.clouds} />
          <Water preset="open-ocean" {...weather.water}>
            <WaterWaves />
          </Water>
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
```

`useWeather` comes from `@earthkit/weather/react`; the core (`Weather`, the presets, the mapping functions) from
`@earthkit/weather`.

Spread the parts after the component's own props when the weather should win, before them when a prop should win
(`<Water {...weather.water} windDirectionDegrees={180} />`).

## Core Patterns

### Settings

`useWeather(settings, options)`, `new Weather(settings)` and `resolveWeatherState(settings)` take the same settings. Those
left out take the preset's.

| Setting | Range | Drives |
| --- | --- | --- |
| `preset` | `'clear'`, `'fair'` (default), `'hazy'`, `'overcast'`, `'storm'`, `'rain'`, `'snow'`, `'foggy'` | the defaults below |
| `cloudCover` | 0 to 1 | clouds' `coverage`, and their `densityScale` (`cloudDensityScaleForCover`: 0.7 + cover) |
| `windSpeedMetersPerSecond` | 0 to 60, 10 m up | sea's `windSpeedMetersPerSecond` (waves, gloss, whitecaps, foam); clouds' drift |
| `windDirectionDegrees` | from, clockwise from north | sea's `windDirectionDegrees`; clouds drift with its eastward part |
| `visibilityMeters` | 1000 to 300 000 | the atmosphere's haze (read when it mounts) |
| `aerosol` | an `AerosolType` | the haze's colour and absorption (read when it mounts) |
| `cloudAltitudeMeters` | 100 to 20 000 | clouds' `altitudeMeters` |
| `cloudThicknessMeters` | 0 to 10 000 | clouds' `thicknessMeters` |
| `cloudDensityScale` | 0 and more | clouds' `densityScale`, instead of the cover's |
| `precipitation` | `'none'`, `'rain'`, `'snow'` | what `<Precipitation>` draws |
| `precipitationMillimetersPerHour` | 0 to 100 | how hard it falls (1 light, 4 moderate, 10+ heavy); a kind the preset lacks takes `PRECIPITATION_DEFAULT_MILLIMETERS_PER_HOUR` |
| `fogVisibilityMeters` | 10 and more, Infinity for none | the atmosphere's `heightFog.visibilityMeters` (live) |
| `fogAltitudeMeters` | -1000 to 10 000 | `heightFog.altitudeMeters`: where the fog lies, above the ellipsoid |
| `fogScaleHeightMeters` | 1 to 10 000 | `heightFog.scaleHeightMeters`: 50 to 200 pools in valleys |
| `lightningFlashesPerMinute` | 0 to 60 | what `<Lightning>` flashes (`storm`: 6, others 0) |

The presets (`WEATHER_PRESETS`):

| Preset | Cover | Wind | Visibility, haze | Clouds |
| --- | --- | --- | --- | --- |
| `clear` | 0.05 | 3 m/s | 80 km, `continentalClean` | a few, 2 km up, 0.8 km deep |
| `fair` | 0.35 | 5 m/s | 40 km, `continentalAverage` | scattered cumulus, 1.5 km up, 1.5 km deep |
| `hazy` | 0.1 | 2 m/s | 10 km, `continentalAverage` | few, 2.5 km up, 0.6 km deep |
| `overcast` | 0.9 | 8 m/s | 20 km, `continentalAverage` | a low deck, 1 km up, 1 km deep |
| `storm` | 0.95 | 20 m/s | 6 km, `maritimeClean` (spray-laden: the sea fades into it within a few km) | towering and dark, 0.8 km up, 6 km deep; rain at 12 mm/h |
| `rain` | 0.9 | 7 m/s | 8 km, `continentalAverage` | a low deck, 0.7 km up, 2.5 km deep; rain at 4 mm/h |
| `snow` | 0.9 | 4 m/s | 4 km, `continentalClean` | a low deck, 0.6 km up, 2 km deep; snow at 1.5 mm/h |
| `foggy` | 0.2 | 1 m/s | 15 km, `continentalAverage` | a few, 1.5 km up; ground fog of 300 m at 0 m, 100 m scale height |

Only `foggy` has a ground fog, at the ellipsoid: set `fogAltitudeMeters` to the ground where it should lie (a valley
floor at 400 m, the sea plus the local geoid offset).

The clouds ride the wind at their height, `CLOUD_WIND_FACTOR` (2) times the wind 10 m up. `@earthkit/clouds` drifts
east or west only, so a north or south wind leaves them still while the waves run with it.

### Live changes and the atmosphere

Cloud cover, wind and the cloud heights change live: the clouds and the sea update uniforms only. The haze
(`visibilityMeters`, `aerosol`) changes live too: `atmosphereParameters` stays the same object until it changes, then
`<WeatherHaze weather={weather} />` gives it to the atmosphere without a remount (`useAtmosphere(state => state.setHaze)`, `Atmosphere.setParameters`: no shader compiles, the lookup textures load
aside, from the cache when it holds them, while the old sky stays on screen, then swap in within a frame). No `key` is needed (`atmosphereKey`
changes only with `atmosphereOverrides`, which compile in: then also give `<Atmosphere initialParameters={weather.atmosphereParameters}>`). `<WeatherHaze>` works anywhere under `<EarthProvider>`, and a haze set before `<Atmosphere>` mounts is the one it starts with. Each new haze reloads the textures, so commit a visibility slider on release:

```tsx
import type { WeatherSettings } from '@earthkit/weather'
import { useWeather } from '@earthkit/weather/react'
import { useState } from 'react'

function useWeatherPanel() {
  const [settings, setSettings] = useState<WeatherSettings>({ preset: 'fair' })
  const [visibilityDraft, setVisibilityDraft] = useState(40_000)
  const weather = useWeather(settings)
  const visibilityInput = (
    <input
      type="range"
      min={2000}
      max={100_000}
      value={visibilityDraft}
      onChange={event => setVisibilityDraft(Number(event.target.value))}
      onPointerUp={() => setSettings({ ...settings, visibilityMeters: visibilityDraft })}
      onKeyUp={() => setSettings({ ...settings, visibilityMeters: visibilityDraft })}
    />
  )
  return { weather, visibilityInput, setSettings }
}
```

Other atmosphere fields go in `atmosphereOverrides` (`useWeather(settings, { atmosphereOverrides: { groundAlbedo: new Vector3(0.3, 0.3, 0.3) } })`).

### The sea's cloud cover and the cloud layer's shadows

`@earthkit/water`'s `cloudCover` dims the sun on the sea everywhere; `@earthkit/clouds` with `shadows` (its default)
already dims it under each cloud. So the weather's water part has `cloudCover: 0` by default. With no cloud layer, or
clouds with `shadows={false}`, pass `{ cloudShadows: false }` to give the sea the weather's cover instead:

```tsx no-check
const weather = useWeather({ preset: 'storm' }, { cloudShadows: false })
<Water {...weather.water} /> // cloudCover 0.95: a dim, overcast sea with no cloud layer drawn
```

### Darker skies under an overcast: `sunOcclusion`

`Atmosphere.sunOcclusion` (0 to 1) turns the covered share of the sky, the haze and the skylight into an overcast's
diffuse light, so a storm darkens instead of glowing in full sun. `@earthkit/clouds` sets it itself while installed (from
the clouds over the camera), so the weather leaves it alone by default. With no cloud layer (or clouds given
`overcast: false`), say so and pass it on:

```tsx
import { Atmosphere, Earth, EarthProvider, RenderPipeline } from '@earthkit/globe/react'
import { Water, WaterWaves } from '@earthkit/water/react'
import { useWeather, WeatherHaze } from '@earthkit/weather/react'

function SeaWithoutClouds() {
  const weather = useWeather({ preset: 'storm' }, { cloudLayer: false, cloudShadows: false })
  return (
    <EarthProvider>
      <Canvas>
        <Earth>
          <WeatherHaze weather={weather} />
          <RenderPipeline>
            <Atmosphere sunOcclusion={weather.sunOcclusion} />
          </RenderPipeline>
          <Water {...weather.water}>
            <WaterWaves />
          </Water>
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
```

Vanilla: `weather.driveAtmosphere(atmosphere)` sets `atmosphere.sunOcclusion` to the cloud cover now and on every
`setSettings`. `sunOcclusionForWeather(state)` gives the value.

### Rain, snow and fog

`<Precipitation>` (`@earthkit/weather/effects/react`) draws the rain or snow around the camera as a `radiance` screen
effect: streaks or flakes carried by the wind, hidden behind the scene, lit by the atmosphere, fading on the flat map and
above the clouds' base (`ceilingMeters`). Install `@earthkit/postprocessing` with it. A dry weather gives a rate of 0:
the pass stands by (built once, skipped by a uniform branch), so rain starts without a shader compile. Keep it mounted. The fog goes on `<AtmosphereHeightFog {...weather.heightFog} />`, live:

```sh
pnpm add @earthkit/postprocessing
```

```tsx
import { Clouds } from '@earthkit/clouds/react'
import { Atmosphere, AtmosphereHeightFog, Earth, EarthProvider, RenderPipeline } from '@earthkit/globe/react'
import type { WeatherSettings } from '@earthkit/weather'
import { Precipitation } from '@earthkit/weather/effects/react'
import { useWeather, WeatherHaze } from '@earthkit/weather/react'

function RainyScene({ settings }: { settings: WeatherSettings }) {
  const weather = useWeather(settings) // { preset: 'rain' }, { preset: 'snow' }, { preset: 'foggy', fogAltitudeMeters: 400 }
  return (
    <EarthProvider>
      <Canvas>
        <Earth>
          <WeatherHaze weather={weather} />
          <RenderPipeline>
            <Atmosphere>
              <AtmosphereHeightFog {...weather.heightFog} />
            </Atmosphere>
            <Precipitation {...weather.precipitation} />
          </RenderPipeline>
          <Clouds {...weather.clouds} />
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
```

Lightning and drops on the lens come the same way, from the same entry: `<Lightning {...weather.lightning} />` flashes
the sky and the clouds at `lightningFlashesPerMinute` (from one side, flickering, measured against the exposure so it
reads by day and night), and `<LensDroplets {...weather.lensDroplets} />` wets the lens as it rains harder (none in snow
or dry weather; `LENS_WETNESS_IN_DOWNPOUR` at most). Both fade on the flat map and above their ceiling (the lens above
the clouds' base, the lightning above 10 km) and stand by when there is nothing to draw (a rate or amount of 0, or
a lens that stays dry): their pass stays built and skipped, the lens renders no texture, so keep them mounted. Without a weather, `<Lightning>` takes `flashesPerMinute` (0 to 60),
`intensity` (1) and `seed` (the same seed gives the same storm), and `<LensDroplets>` takes `amount` (0 to 1), `radius`
(a large drop's, as a share of the screen's height, 0.025) and `ceilingMeters`. `LensDroplets` renders the stage to a texture to bend it, the one of the three with a real cost; leave it out on
a phone if frames are tight.

```tsx
import { LensDroplets, Lightning, Precipitation } from '@earthkit/weather/effects/react'
import { useWeather } from '@earthkit/weather/react'

// Inside <RenderPipeline>: screen effects register their passes there
function StormEffects() {
  const weather = useWeather({ preset: 'storm' })
  return (
    <>
      <Precipitation {...weather.precipitation} />
      <Lightning {...weather.lightning} />
      <LensDroplets {...weather.lensDroplets} />
    </>
  )
}
```

`<Precipitation>` also takes `intensity` (opacity, default 1; a rate or an intensity of 0 stands its pass by and stops its per-frame work, so keep it mounted; `active={false}` drops the pass instead), and works without a weather
(`<Precipitation kind="snow" millimetersPerHour={2} />`). Its settings are uniforms: rain to snow, the rate and the wind
change without rebuilding anything. Vanilla: `new Precipitation(settings)` from `@earthkit/weather/effects`, added with
`earth.addPlugin`, then `weather.drivePrecipitation(precipitation)` and `weather.driveHeightFog(atmosphere)`; likewise
`new Lightning()` with `weather.driveLightning` and `new LensDroplets()` with `weather.driveLensDroplets`.

### Vanilla three.js

`Weather` drives the `Clouds` and `Water` plugins given to it, over their other settings (seed, shadows, water preset,
swell), now and on every `setSettings`:

```ts
import { Clouds } from '@earthkit/clouds'
import { Atmosphere, Earth } from '@earthkit/globe'
import { Water } from '@earthkit/water'
import { Weather } from '@earthkit/weather'
import type { WebGPURenderer } from 'three/webgpu'

declare const renderer: WebGPURenderer

const weather = new Weather({ preset: 'overcast' })
const earth = new Earth()
const atmosphere = new Atmosphere({ parameters: weather.createAtmosphereParameters() })
atmosphere.install(renderer)
earth.setAtmosphere(atmosphere)
const clouds = new Clouds()
const water = new Water({ preset: 'open-ocean' })
earth.addPlugin(clouds)
earth.addPlugin(water)
const stopClouds = weather.driveClouds(clouds)
weather.driveWater(water)
weather.driveHeightFog(atmosphere)
weather.driveHaze(atmosphere) // a new haze loads its textures aside, then swaps them in; no shader compiles

weather.setSettings({ ...weather.settings, windSpeedMetersPerSecond: 14 }) // the clouds and the sea follow
weather.setSettings({ ...weather.settings, visibilityMeters: 12_000 }) // and the haze, live
stopClouds()
```

The pure functions do the same without holding anything: `resolveWeatherState`, `cloudSettingsForWeather`,
`waterSettingsForWeather`, `atmosphereParametersForWeather`, `atmosphereKeyForWeather`, `heightFogForWeather` and
`precipitationSettingsForWeather`.

### Weather from the app's data

Map a forecast onto the settings; the library makes no request. Cloud cover in oktas is `oktas / 8`; visibility and wind
at 10 m are what weather APIs report. For cover that varies over the globe, give the clouds a coverage map
(`<CloudCoverageSource>`). With a map, the clouds' `coverage` shifts the map's cover (0.5 shows it as it is), so put
`coverage={0.5}` after the spread, or the weather's 0.9 of `overcast` clouds over nearly the whole map:

```tsx no-check
<Clouds {...weather.clouds} coverage={0.5}>
  <CloudCoverageSource url={coverageUrl} />
</Clouds>
```

## Common Mistakes

### HIGH: Changing the haze on every slider step

Each new `visibilityMeters` or `aerosol` loads the atmosphere's lookup textures again (no freeze, but each takes seconds
of GPU time on a first visit, and the cache keeps only two hazes). Commit the value when the slider is released, or snap it to a
few steps.

### MEDIUM: Remounting `<Atmosphere>` for a new haze

`key={weather.atmosphereKey}` with the haze in it (older code) builds a new atmosphere, so every lit shader compiles again
and the frame stalls. Mount `<WeatherHaze weather={weather} />` and leave the key off: the haze applies live.

### MEDIUM: Dimming the sea twice

Passing `cloudShadows: false` while a cloud layer casts shadows dims the sun on the sea everywhere and again under each
cloud. Leave the default when `<Clouds>` is drawn with its shadows.

### MEDIUM: Two writers of `sunOcclusion`

With `<Clouds>` drawn, leave `cloudLayer` at its default and `sunOcclusion` off `<Atmosphere>`, and never call
`driveAtmosphere`: the clouds set it from what is over the camera, and the weather's global cover would fight them.

### HIGH: No rain over high ground

The weather's `cloudAltitudeMeters` (above the ellipsoid) is the rain's ceiling: nothing falls above the clouds' base.
The presets put it low (600 m for `snow`, 800 m for `storm`), so a camera on ground higher than that (the Alps, Denver)
sees no rain or snow. Raise `cloudAltitudeMeters` above the ground for such places. Without a weather, `<Precipitation>`
falls up to 10 km (`PRECIPITATION_MAXIMUM_HEIGHT_METERS`) unless given `ceilingMeters`.

### MEDIUM: Mounting `<Precipitation>` only while it rains

It costs next to nothing at a rate of 0 (its pass stands by, a uniform branch), and starting the rain then compiles no shader. Keep it mounted and let the weather set the rate, rather than
mounting and unmounting it, which reinstalls the plugin.

### MEDIUM: Spreading the weather before a prop it should override

`<Clouds {...weather.clouds} coverage={0.2} />` keeps 0.2 whatever the weather. Put the spread last when the weather
should win.

## Completion

- The clouds, the sea and the haze follow one `useWeather` (or `Weather`), not separate values.
- `<WeatherHaze weather={weather} />` is mounted under `<EarthProvider>` (no haze key: it applies live).
- The haze changes on commit, not on every slider step; cover and wind can change live.
- Rain and snow come from `<Precipitation {...weather.precipitation} />`, the fog from `<AtmosphereHeightFog {...weather.heightFog} />`,
  lightning and a wet lens from `<Lightning {...weather.lightning} />` and `<LensDroplets {...weather.lensDroplets} />`.
- `cloudShadows` matches whether a cloud layer shades the sea, and `cloudLayer` whether one is drawn (then the weather
  leaves `sunOcclusion` to the clouds).
