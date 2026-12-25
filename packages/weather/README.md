# @earthkit/weather

[![npm](https://img.shields.io/npm/v/@earthkit/weather?label=npm&color=cb3837)](https://www.npmjs.com/package/@earthkit/weather)
![status: beta](https://img.shields.io/badge/status-beta-yellow)
[![docs](https://img.shields.io/badge/docs-earthkit-blue)](https://romainlg29.github.io/earthkit/)

[Docs](https://romainlg29.github.io/earthkit/docs/weather/) · [Playground](https://romainlg29.github.io/earthkit/playground/) · Beta: APIs can change between releases, so pin an
exact version and keep every `@earthkit/*` package on the same one.

One weather setting for [`@earthkit/globe`](https://github.com/Romainlg29/earthkit): a cloud cover, a wind, a haze, a
ground fog and rain or snow, from a preset (`clear`, `fair`, `hazy`, `overcast`, `storm`, `rain`, `snow`, `foggy`),
turned into the settings of each part so that they agree:

- [`@earthkit/clouds`](https://github.com/Romainlg29/earthkit/tree/master/packages/clouds): cover, type, height and drift;
- [`@earthkit/water`](https://github.com/Romainlg29/earthkit/tree/master/packages/water): waves, gloss, whitecaps and foam;
- the atmosphere: haze and ground fog;
- thunderstorms that grow, rain, flash and die where you place them (`<Storm>`, in `<StormClouds>` of `@earthkit/clouds`);
- cold and warm fronts that cross the map (`<FrontClouds>`, `<SquallLine>`);
- rain, snow, lightning and drops on the lens (`@earthkit/weather/effects`, on [`@earthkit/postprocessing`](https://github.com/Romainlg29/earthkit/tree/master/packages/postprocessing)).

```sh
pnpm add -E @earthkit/weather @earthkit/clouds @earthkit/water @earthkit/globe three@0.187.0
```

```tsx no-check
import { Precipitation } from '@earthkit/weather/effects/react'
import { WeatherClouds, WeatherProvider, WeatherWater } from '@earthkit/weather/react'

function Scene() {
  return (
    <EarthProvider>
      <Canvas>
        <Earth>
          <WeatherProvider preset="storm">
            <RenderPipeline>
              <Atmosphere />
              <Precipitation />
            </RenderPipeline>
            <Clouds>
              <CloudShadows />
              <WeatherClouds />
            </Clouds>
            <Water preset="open-ocean">
              <WeatherWater />
            </Water>
          </WeatherProvider>
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
```

Everything changes live, haze included. `@earthkit/postprocessing` is needed only for the rain, snow, lightning and lens drops.

Vanilla three.js: `const weather = new Weather({ preset: 'overcast' })`, `new Atmosphere({ parameters:
weather.createAtmosphereParameters() })`, then `weather.driveClouds(clouds)`, `weather.driveWater(water)`,
`weather.driveHaze(atmosphere)`, `weather.driveHeightFog(atmosphere)` and `weather.drivePrecipitation(new Precipitation())`; later `weather.setSettings(...)`
updates them all.

## Agent skills

`weather`, `grow-storms` and `place-fronts`, in `skills/`: the setup, patterns and common mistakes, for coding agents and people.

## License

MIT
