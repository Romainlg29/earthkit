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
  purpose: 'Documents @earthkit/weather: the Weather class, <WeatherProvider> and useWeather, the presets, the Precipitation, Lightning and LensDroplets effects and how one weather maps onto @earthkit/clouds, @earthkit/water, the atmosphere''s haze and height fog.'
  type: framework
  framework: 'react'
  library: '@earthkit/weather'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/weather/src/Weather.ts'
  - 'Romainlg29/earthkit:packages/weather/src/react/WeatherProvider.tsx'
  - 'Romainlg29/earthkit:packages/weather/src/react/WeatherParts.tsx'
  - 'Romainlg29/earthkit:packages/weather/src/precipitation.ts'
  - 'Romainlg29/earthkit:packages/weather/src/effects/Precipitation.ts'
  - 'Romainlg29/earthkit:packages/weather/src/effects/react.tsx'
  - 'Romainlg29/earthkit:packages/weather/src/effects/Lightning.ts'
  - 'Romainlg29/earthkit:packages/weather/src/effects/LensDroplets.ts'
  - 'Romainlg29/earthkit:packages/weather/src/effects/lensDropletsNodes.ts'
  - 'Romainlg29/earthkit:packages/weather/src/effects/precipitationDrops.ts'
  - 'Romainlg29/earthkit:packages/weather/src/lightning.ts'
  - 'Romainlg29/earthkit:packages/weather/src/lightningChannel.ts'
  - 'Romainlg29/earthkit:packages/weather/src/thunder.ts'
  - 'Romainlg29/earthkit:packages/weather/src/effects/lightningGlow.ts'
  - 'Romainlg29/earthkit:packages/weather/src/effects/lightningBolt.ts'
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
public settings: the vanilla core works with any of them missing; the React parts need `@earthkit/clouds` and `@earthkit/water`. The rain and snow are drawn by `Precipitation`, a separate entry
(`@earthkit/weather/effects`) built on `@earthkit/postprocessing`'s `ScreenEffect`.

## Setup

```sh
pnpm add @earthkit/weather @earthkit/clouds @earthkit/water @earthkit/globe three@0.187.0
```

```tsx
import { Clouds, CloudShadows } from '@earthkit/clouds/react'
import { Atmosphere, Earth, EarthProvider, QuantizedMeshSource, QuantizedMeshWaterMask, Terrain, RenderPipeline } from '@earthkit/globe/react'
import { Water, WaterWaves } from '@earthkit/water/react'
import { Canvas } from '@react-three/fiber'
import type { WeatherPreset } from '@earthkit/weather'
import { WeatherClouds, WeatherProvider, WeatherWater } from '@earthkit/weather/react'

function Scene({ preset, url }: { preset: WeatherPreset; url: string }) {
  return (
    <EarthProvider>
      <Canvas>
        <Earth>
          <Terrain>
            <QuantizedMeshSource url={url}>
              <QuantizedMeshWaterMask />
            </QuantizedMeshSource>
          </Terrain>
          <WeatherProvider preset={preset}>
            <RenderPipeline>
              <Atmosphere />
            </RenderPipeline>
            <Clouds>
              <CloudShadows />
              <WeatherClouds />
            </Clouds>
            <Water preset="open-ocean">
              <WeatherWater />
              <WaterWaves />
            </Water>
          </WeatherProvider>
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
```

`<WeatherProvider>` takes the settings as props (compared by value, so an inline object is fine) and sits inside `<Earth>`. It sets
the atmosphere's haze and height fog live itself. `<WeatherClouds>` (inside `<Clouds>`) and `<WeatherWater>` (inside `<Water>`)
make those plugins follow it over their other settings (seed, shadows, water preset; the clouds' `cloudType` is the weather's); a part you leave out is not driven.
`<Precipitation>`, `<Lightning>` and `<LensDroplets>` follow it with no part. Read it anywhere under the provider with
`useWeather(weather => weather.state.cloudCover)`; change it through the provider's props, which state above the canvas can hold.
The core (`Weather`, the presets, the mapping functions) comes from `@earthkit/weather`.

A prop on `<Precipitation>`, `<Lightning>` or `<LensDroplets>` wins over the weather (`<Precipitation kind="snow" />`). A prop on
`<Clouds>` or `<Water>` does not: with `<WeatherClouds>` or `<WeatherWater>` the weather writes those settings after it.

## Core Patterns

### Settings

The props of `<WeatherProvider>`, `new Weather(settings)` and `resolveWeatherState(settings)` take the same settings. Those
left out take the preset's.

| Setting | Range | Drives |
| --- | --- | --- |
| `preset` | `'clear'`, `'fair'` (default), `'hazy'`, `'overcast'`, `'storm'`, `'rain'`, `'snow'`, `'foggy'` | the defaults below |
| `cloudCover` | 0 to 1 | clouds' `coverage`, and their `densityScale` (`cloudDensityScaleForCover`: 0.7 + cover) |
| `windSpeedMetersPerSecond` | 0 to 60, 10 m up | sea's `windSpeedMetersPerSecond` (waves, gloss, whitecaps, foam); clouds' drift |
| `windDirectionDegrees` | from, clockwise from north | sea's `windDirectionDegrees`; clouds drift with its eastward part |
| `visibilityMeters` | 1000 to 300 000 | the atmosphere's haze (live) |
| `aerosol` | an `AerosolType` | the haze's colour and absorption (live) |
| `cloudAltitudeMeters` | 100 to 20 000 | clouds' `altitudeMeters` |
| `cloudThicknessMeters` | 0 to 10 000 | clouds' `thicknessMeters` |
| `cloudType` | a `CloudType` of `@earthkit/clouds`, or `'varied'` | clouds' `cloudType`: the low clouds' shape |
| `cloudLayersAbove` | `WeatherCloudLayer[]`, lowest first | the clouds of `<WeatherClouds layer={1} />` and up (see Layers above the low clouds) |
| `cloudDensityScale` | 0 and more | clouds' `densityScale`, instead of the cover's |
| `precipitation` | `'none'`, `'rain'`, `'snow'` | what `<Precipitation>` draws, and the low clouds' rain shafts |
| `precipitationMillimetersPerHour` | 0 to 100 | how hard it falls (1 light, 4 moderate, 10+ heavy); a kind the preset lacks takes `PRECIPITATION_DEFAULT_MILLIMETERS_PER_HOUR` |
| `fogVisibilityMeters` | 10 and more, Infinity for none | the atmosphere's `heightFog.visibilityMeters` (live) |
| `fogAltitudeMeters` | -1000 to 10 000 | `heightFog.altitudeMeters`: where the fog lies, above the ellipsoid |
| `fogScaleHeightMeters` | 1 to 10 000 | `heightFog.scaleHeightMeters`: 50 to 200 pools in valleys |
| `lightningFlashesPerMinute` | 0 to 60 | what `<Lightning>` flashes (`storm`: 6, others 0) |

The presets (`WEATHER_PRESETS`):

| Preset | Cover | Wind | Visibility, haze | Clouds | Layer above |
| --- | --- | --- | --- | --- | --- |
| `clear` | 0.05 | 3 m/s | 80 km, `continentalClean` | a few cumulus, 2 km up, 0.8 km deep | none |
| `fair` | 0.35 | 5 m/s | 40 km, `continentalAverage` | scattered cumulus, 1.5 km up, 1.5 km deep | cirrus, 0.25, 9 km |
| `hazy` | 0.1 | 2 m/s | 10 km, `continentalAverage` | few cumulus, 2.5 km up, 0.6 km deep | cirrus, 0.15, 10 km |
| `overcast` | 0.9 | 8 m/s | 20 km, `continentalAverage` | a stratocumulus deck, 1 km up, 1 km deep | altostratus, 0.6, 4.5 km |
| `storm` | 0.95 | 20 m/s | 6 km, `maritimeClean` (spray-laden: the sea fades into it within a few km) | towering cumulus, dark, 0.8 km up, 6 km deep; rain at 12 mm/h | none |
| `rain` | 0.9 | 7 m/s | 8 km, `continentalAverage` | a stratus deck, 0.7 km up, 2.5 km deep; rain at 4 mm/h | altostratus, 0.8, 4 km |
| `snow` | 0.9 | 4 m/s | 4 km, `continentalClean` | a stratus deck, 0.6 km up, 2 km deep; snow at 1.5 mm/h | none |
| `foggy` | 0.2 | 1 m/s | 15 km, `continentalAverage` | a few cumulus, 1.5 km up; ground fog of 300 m at 0 m, 100 m scale height | cirrus, 0.2, 9 km |

Only `foggy` has a ground fog, at the ellipsoid: set `fogAltitudeMeters` to the ground where it should lie (a valley
floor at 400 m, the sea plus the local geoid offset).

The clouds ride the wind at their height, `CLOUD_WIND_FACTOR` (2) times the wind 10 m up. `@earthkit/clouds` drifts
east or west only, so a north or south wind leaves them still while the waves run with it.

### Layers above the low clouds

Real skies stack clouds: cumulus low, altocumulus or altostratus in the middle, cirrus high up. One `<Clouds>` draws one
layer, so draw each layer the weather has with its own `<Clouds>` and a `<WeatherClouds layer={n} />` (0, the default,
the low clouds; 1 the first of `cloudLayersAbove`). A layer the weather lacks gets `coverage` 0 and draws nothing, so
keep the `<Clouds>` mounted across presets rather than mounting it per preset. A layer above rides a faster wind (the
1/7 power law over the low clouds' height) and takes `cloudDensityScaleForCover` of its own cover.

```tsx
import { Clouds } from '@earthkit/clouds/react'
import { WeatherClouds, WeatherProvider } from '@earthkit/weather/react'

const Sky = () => (
  <WeatherProvider
    preset="fair"
    cloudLayersAbove={[
      { cloudType: 'stratocumulus', cloudCover: 0.25, altitudeMeters: 5500, thicknessMeters: 400 },
      { cloudType: 'cirrus', cloudCover: 0.3, altitudeMeters: 9000, thicknessMeters: 0 },
    ]}
  >
    <Clouds><WeatherClouds /></Clouds>
    <Clouds name="altocumulus" quality="high" seed={2}><WeatherClouds layer={1} /></Clouds>
    <Clouds name="cirrus" quality="high" seed={3}><WeatherClouds layer={2} /></Clouds>
  </WeatherProvider>
)
```

Each `<Clouds>` is one more render pass every frame: cheap while it has no cover, but not free. Draw the layers above at
`highestQuality="high"` (their volume shows from farther away; `'auto'` still lowers it on slow devices), and give each its own
`seed` so its cloudy regions do not line up with the layer below. Only the low clouds' cover dims a sea with no cloud
shadows. Vanilla: `weather.driveClouds(clouds, { layer: 1 })`, or `cloudSettingsForWeather(state, 1)`.

### Live changes and the atmosphere

Cloud cover, wind and the cloud heights change live: the clouds and the sea update uniforms only. The haze
(`visibilityMeters`, `aerosol`) changes live too: `<WeatherProvider>` gives it to the atmosphere without a remount
(`useAtmosphere(state => state.setHaze)`, `Atmosphere.setParameters`: no shader compiles, the lookup textures load
aside, from the cache when it holds them, while the old sky stays on screen, then swap in within a frame). A haze set before
`<Atmosphere>` mounts is the one it starts with. Each new haze reloads the textures, so commit a visibility slider on release:

```tsx
import { Atmosphere, Earth, EarthProvider, RenderPipeline } from '@earthkit/globe/react'
import type { WeatherSettings } from '@earthkit/weather'
import { WeatherProvider } from '@earthkit/weather/react'
import { Canvas } from '@react-three/fiber'
import { useState } from 'react'

function WeatherPanel() {
  const [settings, setSettings] = useState<WeatherSettings>({ preset: 'fair' })
  const [visibilityDraft, setVisibilityDraft] = useState(40_000)
  const commit = () => setSettings({ ...settings, visibilityMeters: visibilityDraft })
  return (
    <EarthProvider>
      <input type="range" min={2000} max={100_000} value={visibilityDraft} onChange={event => setVisibilityDraft(Number(event.target.value))} onPointerUp={commit} onKeyUp={commit} />
      <Canvas>
        <Earth>
          <WeatherProvider {...settings}>
            <RenderPipeline>
              <Atmosphere />
            </RenderPipeline>
          </WeatherProvider>
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
```

Other haze fields go in `atmosphereOverrides` and follow live. Fields compiled into the shaders (`scatteringOrders`, `groundAlbedo`) do not: give them to
`<Atmosphere initialParameters>`, made with `atmosphereParametersForWeather(resolveWeatherState(settings), overrides)`.

### The sea's cloud cover and the cloud layer's shadows

`@earthkit/water`'s `cloudCover` dims the sun on the sea everywhere; a `<Clouds>` with `<CloudShadows />` already dims it under
each cloud. So `<WeatherWater>` gives the sea `cloudCover: 0` while such a layer is driven (a `<WeatherClouds>` mounted whose
clouds have shadows on when the sea is driven: put `<CloudShadows />` before `<WeatherClouds />`), and the weather's cover otherwise:
a dim, overcast sea with no cloud layer drawn, or clouds with no shadows.

### Darker skies under an overcast: `sunOcclusion`

`Atmosphere.sunOcclusion` (0 to 1) turns the covered share of the sky, the haze and the skylight into an overcast's
diffuse light, so a storm darkens instead of glowing in full sun (the sky itself stays clear between clouds that are drawn). `@earthkit/clouds` sets it itself while installed (from
the clouds over the camera), so while a `<WeatherClouds>` is mounted the provider leaves it alone. With no cloud layer
driven, the provider sets it to the weather's cover and clears it when it unmounts: nothing to do. Vanilla:
`weather.driveAtmosphere(atmosphere)`, and `sunOcclusionForWeather(state)` gives the value.

### Rain, snow and fog

`<Precipitation>` (`@earthkit/weather/effects/react`) draws the rain or snow around the camera as a `radiance` screen
effect: streaks or flakes of many sizes carried by the wind (near ones blurred, thicker here than there), hidden behind the scene, lit by the atmosphere, fading on the flat map and
above the clouds' base (`ceilingMeters`). Install `@earthkit/postprocessing` with it. Farther off, the low clouds draw the
same rain or snow as grey shafts under their thickest cells (`cloudSettingsForWeather` sets their `showerVisibilityMeters`
from the rate), so a shower shows from kilometres away. A dry weather gives a rate of 0:
the pass stands by (built once, skipped by a uniform branch), so rain starts without a shader compile. Keep it mounted. The fog is
set on the atmosphere by the provider, live, with no `<AtmosphereHeightFog>` needed:

```sh
pnpm add @earthkit/postprocessing
```

```tsx
import { Atmosphere, Earth, EarthProvider, RenderPipeline } from '@earthkit/globe/react'
import type { WeatherSettings } from '@earthkit/weather'
import { Precipitation } from '@earthkit/weather/effects/react'
import { WeatherProvider } from '@earthkit/weather/react'
import { Canvas } from '@react-three/fiber'

function RainyScene({ settings }: { settings: WeatherSettings }) {
  // { preset: 'rain' }, { preset: 'snow' }, { preset: 'foggy', fogAltitudeMeters: 400 }
  return (
    <EarthProvider>
      <Canvas>
        <Earth>
          <WeatherProvider {...settings}>
            <RenderPipeline>
              <Atmosphere />
              <Precipitation />
            </RenderPipeline>
          </WeatherProvider>
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
```

Lightning and drops on the lens come the same way: `<Lightning />` flashes
the sky and the clouds at `lightningFlashesPerMinute` (from one side, flickering, measured against the exposure so it
reads by day and night; `boltShare` of the flashes, 0.4 by default, also strike the ground 2.5 km to `farthestBoltMeters` away as a
branching bolt from the clouds' base, `cloudBaseMeters` above the ellipsoid; the weather sets the base to its clouds' altitude
and the farthest to 0.8 of its visibility, between 2.5 and 12 km, so bolts show through its haze), and `<LensDroplets />` wets the lens as it rains harder (none in snow
or dry weather; `LENS_WETNESS_IN_DOWNPOUR` at most). Both fade on the flat map and above their ceiling (the lens above
the clouds' base, the lightning above 10 km) and stand by when there is nothing to draw (a rate or amount of 0, or
a lens that stays dry): their pass stays built and skipped, the lens renders no texture, so keep them mounted. Without a provider, `<Lightning>` takes `flashesPerMinute` (0 to 60),
`intensity` (1), `seed` (the same seed gives the same storm and the same bolts), `boltShare` (0 to 1), `cloudBaseMeters` (1500) and `farthestBoltMeters` (12000, 2500 or more); its `inspect()` counts
`flashes` and `bolts`. `buildLightningChannel({ seed, heightMeters })` builds the same seeded channel (segments in metres east,
north and up from the strike) for an app that draws its own bolt. And `<LensDroplets>` takes `amount` (0 to 1), `radius`
(a large drop's, as a share of the screen's height, 0.025) and `ceilingMeters`. A drop shows the scene upside down and tiny; some run down, as gravity
pulls on the screen, wiping others off and leaving beads. `LensDroplets` renders the stage to a texture with mip levels to bend it, the one of the three with a real cost; leave it out on
a phone if frames are tight.

```tsx
import { LensDroplets, Lightning, Precipitation } from '@earthkit/weather/effects/react'

// Inside <RenderPipeline>, under a <WeatherProvider preset="storm">: screen effects register their passes there
function StormEffects() {
  return (
    <>
      <Precipitation />
      <Lightning />
      <LensDroplets />
    </>
  )
}
```

Each flash has a place. The `<Clouds>` layer whose volume holds `cloudBaseMeters` (the weather's low clouds) glows around it, with no
part to add, and the flare over the whole sky is weaker then. For sound, `onFlash` tells where it is and `onThunder` comes seconds later, once the
sound has reached the camera (340 m/s, up to 25 km): `loudness` is a gain, 1 at a kilometre, and `durationSeconds` how long it
rolls. Vanilla: `lightning.addEventListener('thunder', ({ thunder }) => …)`.

```tsx
import { Lightning } from '@earthkit/weather/effects/react'

declare function playThunder(options: { gain: number; seconds: number }): void

function StormWithSound() {
  return <Lightning onThunder={({ loudness, durationSeconds }) => playThunder({ gain: Math.min(loudness, 1), seconds: durationSeconds })} />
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
(`<CloudCoverageSource>`). With a map, the clouds' `coverage` shifts the map's cover (0.5 shows it as it is), so the weather's 0.9 of
`overcast` would cloud nearly the whole map. Set `cloudCover: 0.5` on the provider to show the map as it is (the sea and the haze follow that cover
too), with the map as a child of the driven clouds:

```tsx no-check
<WeatherProvider preset="overcast" cloudCover={0.5}>
  <Clouds>
    <CloudCoverageSource url={coverageUrl} />
    <WeatherClouds />
  </Clouds>
</WeatherProvider>
```

## Common Mistakes

### HIGH: Changing the haze on every slider step

Each new `visibilityMeters` or `aerosol` loads the atmosphere's lookup textures again (no freeze, but each takes seconds
of GPU time on a first visit, and the cache keeps only two hazes). Commit the value when the slider is released, or snap it to a
few steps.

### MEDIUM: Remounting `<Atmosphere>` for a new haze

A `key` on `<Atmosphere>` that changes with the haze builds a new atmosphere, so every lit shader compiles again
and the frame stalls. Leave the key off: `<WeatherProvider>` applies the haze live.

### MEDIUM: Dimming the sea twice

A sea with the weather's cover under a cloud layer that casts shadows dims the sun everywhere and again under each
cloud. Mount `<CloudShadows />` before `<WeatherClouds />` and leave it mounted, so `<WeatherWater>` (which reads it when it drives the sea) leaves the sea's cover at 0.

### MEDIUM: Two writers of `sunOcclusion`

With `<Clouds>` drawn, mount `<WeatherClouds>` (the provider then leaves `sunOcclusion` to the clouds) and never call
`driveAtmosphere`: the clouds set it from what is over the camera, and the weather's global cover would fight them.

### HIGH: No rain over high ground

The weather's `cloudAltitudeMeters` (above the ellipsoid) is the rain's ceiling: nothing falls above the clouds' base.
The presets put it low (600 m for `snow`, 800 m for `storm`), so a camera on ground higher than that (the Alps, Denver)
sees no rain or snow. Raise `cloudAltitudeMeters` above the ground for such places. Without a weather, `<Precipitation>`
falls up to 10 km (`PRECIPITATION_MAXIMUM_HEIGHT_METERS`) unless given `ceilingMeters`.

### MEDIUM: Mounting `<Precipitation>` only while it rains

It costs next to nothing at a rate of 0 (its pass stands by, a uniform branch), and starting the rain then compiles no shader. Keep it mounted and let the weather set the rate, rather than
mounting and unmounting it, which reinstalls the plugin.

### MEDIUM: A `cloudType` on a driven `<Clouds>`

The weather sets the clouds' `cloudType` (cumulus for `fair`, stratus for `rain`…), so `<Clouds cloudType="stratus">` with
a `<WeatherClouds />` inside loses its type. Set `cloudType` on the weather instead (`'varied'` for the clouds' own mix).

### MEDIUM: A part outside its host

`<WeatherClouds>` throws outside `<Clouds>`, `<WeatherWater>` outside `<Water>`, and `useWeather` outside `<WeatherProvider>`, each stating the fix. A
`<WeatherProvider>` outside `<Earth>` has no atmosphere to drive until one mounts.

## Completion

- The clouds, the sea and the haze follow one `<WeatherProvider>` (or `Weather`), not separate values.
- The haze changes on commit, not on every slider step; cover and wind can change live.
- `<WeatherClouds>` sits in `<Clouds>` and `<WeatherWater>` in `<Water>`; `<Precipitation />`, `<Lightning />` and `<LensDroplets />` under the provider
  follow it with no props.
- `<CloudShadows />` comes before `<WeatherClouds />`, so the sea is dimmed once.
