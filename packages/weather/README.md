# @earthkit/weather

[![npm](https://img.shields.io/npm/v/@earthkit/weather/alpha?label=npm&color=cb3837)](https://www.npmjs.com/package/@earthkit/weather)
![status: alpha](https://img.shields.io/badge/status-alpha-orange)
[![docs](https://img.shields.io/badge/docs-earthkit-blue)](https://romainlg29.github.io/earthkit/)

> **Alpha:** APIs, defaults and behaviour may change between `0.1.0-alpha.*` releases without a deprecation period.
> Pin an exact version and read the [release notes](https://github.com/Romainlg29/earthkit/releases) before upgrading. [Docs](https://romainlg29.github.io/earthkit/) · [Playground](https://romainlg29.github.io/earthkit/playground/) ·
> [Report an issue](https://github.com/Romainlg29/earthkit/issues)

One weather setting for [`@earthkit/globe`](https://github.com/Romainlg29/earthkit): a cloud cover, a wind, a haze, a
ground fog and rain or snow, from a preset (`clear`, `fair`, `hazy`, `overcast`, `storm`, `rain`, `snow`, `foggy`),
turned into the settings of each part so that they agree:

- [`@earthkit/clouds`](https://github.com/Romainlg29/earthkit/tree/master/packages/clouds): coverage, density, heights, and drift with the wind at their height;
- [`@earthkit/water`](https://github.com/Romainlg29/earthkit/tree/master/packages/water): the wind's speed and direction (waves, gloss, whitecaps and foam);
- the atmosphere: its haze, from a measured kind of aerosol at the weather's visibility (`AtmosphereParameters.fromAerosol`),
  and its height fog;
- the rain or snow around the camera, lightning and drops on the lens: the `Precipitation`, `Lightning` and
  `LensDroplets` screen effects (`@earthkit/weather/effects`, on
  [`@earthkit/postprocessing`](https://github.com/Romainlg29/earthkit/tree/master/packages/postprocessing)).

The weather itself installs nothing: a thin layer over the other packages' public settings.

```sh
pnpm add -E @earthkit/weather@alpha @earthkit/clouds@alpha @earthkit/water@alpha @earthkit/globe@alpha three@0.187.0
```

```tsx no-check
import { Precipitation } from '@earthkit/weather/effects/react'
import { useWeather, WeatherHaze } from '@earthkit/weather/react'

function Scene() {
  const weather = useWeather({ preset: 'storm' })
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
          <Water preset="open-ocean" {...weather.water} />
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
```

Cloud cover, wind, fog and rain or snow change live (`@earthkit/postprocessing` is needed only for the rain and snow). A new visibility or aerosol applies live through `<WeatherHaze>`: the atmosphere loads its lookup textures aside, swaps them in and compiles no shader.

Vanilla three.js: `const weather = new Weather({ preset: 'overcast' })`, `new Atmosphere({ parameters:
weather.createAtmosphereParameters() })`, then `weather.driveClouds(clouds)`, `weather.driveWater(water)`,
`weather.driveHeightFog(atmosphere)` and `weather.drivePrecipitation(new Precipitation())`; later `weather.setSettings(...)`
updates them all.

Agents: read the shipped skill, [skills/weather/SKILL.md](https://github.com/Romainlg29/earthkit/blob/master/packages/weather/skills/weather/SKILL.md).
