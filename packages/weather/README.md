# @earthkit/weather

One weather setting for [`@earthkit/globe`](https://github.com/Romainlg29/react-three-earth): a cloud cover, a wind and a
haze, from a preset (`clear`, `fair`, `hazy`, `overcast`, `storm`), turned into the settings of each part so that they
agree:

- [`@earthkit/clouds`](../clouds): coverage, density, heights, and drift with the wind at their height;
- [`@earthkit/water`](../water): the wind's speed and direction (waves, gloss, whitecaps and foam);
- the atmosphere: its haze, from a measured kind of aerosol at the weather's visibility (`AtmosphereParameters.fromAerosol`).

It installs nothing and draws nothing: a thin layer over the other packages' public settings.

```sh
pnpm add @earthkit/weather @earthkit/clouds @earthkit/water @earthkit/globe three@0.187.0
```

```tsx no-check
import { useWeather } from '@earthkit/weather/react'

function Scene() {
  const weather = useWeather({ preset: 'storm' })
  return (
    <Earth>
      <Atmosphere key={weather.atmosphereKey} parameters={weather.atmosphereParameters} />
      <Clouds {...weather.clouds} />
      <Water preset="open-ocean" {...weather.water} />
    </Earth>
  )
}
```

Cloud cover and wind change live. The haze is compiled into the atmosphere: a new visibility or aerosol remounts
`<Atmosphere>` through its key and generates its lookup textures again.

Vanilla three.js: `const weather = new Weather({ preset: 'overcast' })`, `new Atmosphere({ parameters:
weather.createAtmosphereParameters() })`, then `weather.driveClouds(clouds)` and `weather.driveWater(water)`; later
`weather.setSettings(...)` updates both.

Agents: read the shipped skill, [skills/weather/SKILL.md](skills/weather/SKILL.md).
