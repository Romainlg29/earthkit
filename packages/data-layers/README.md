# @earthkit/data-layers

[![npm](https://img.shields.io/npm/v/@earthkit/data-layers/beta?label=npm&color=cb3837)](https://www.npmjs.com/package/@earthkit/data-layers)
![status: beta](https://img.shields.io/badge/status-beta-yellow)
[![docs](https://img.shields.io/badge/docs-earthkit-blue)](https://romainlg29.github.io/earthkit/)

> **Beta:** APIs, defaults and behaviour may still change between `0.1.0-beta.*` releases without a deprecation period.
> Pin an exact version and read the [release notes](https://github.com/Romainlg29/earthkit/releases) before upgrading. [Docs](https://romainlg29.github.io/earthkit/) · [Playground](https://romainlg29.github.io/earthkit/playground/) ·
> [Report an issue](https://github.com/Romainlg29/earthkit/issues)

Data layers for [`@earthkit/globe`](https://github.com/Romainlg29/earthkit): wind and current particles, arcs between places,
columns, lines whose pulses show the way something flows, and a longitude and latitude grid. All hold on the globe and on the flat map.

```sh
pnpm add -E @earthkit/data-layers@beta @earthkit/globe@beta three@0.187.0
```

```tsx no-check
import { Arcs, Columns, Graticule, WindParticles } from '@earthkit/data-layers/react'

<Earth>
  <WindParticles field={wind} />
  <Arcs arcs={flights} flow={{ perSecond: 0.3 }} />
  <Columns columns={cities} radiusMeters={40_000} />
  <Graticule opacity={0.4} />
</Earth>
```

- `GridVectorField` reads wind from arrays (GFS, ECMWF) or from a picture (`GridVectorField.fromImage`); or write your own field.
- `Arcs`, `FlowLines` and `Columns` have `pick(screen)`, which returns the index of the item under the pointer.
- `useGraticuleLabels` gives the number of each grid line where it leaves the screen, for the app to write.

## Agent skills

In `skills/`: `draw-data-layers` (arcs, columns, flow lines, the grid) and `show-wind-and-currents` (particles and vector fields).

## License

MIT
