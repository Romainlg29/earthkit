# @earthkit/data-layers

[![npm](https://img.shields.io/npm/v/@earthkit/data-layers/beta?label=npm&color=cb3837)](https://www.npmjs.com/package/@earthkit/data-layers)
![status: beta](https://img.shields.io/badge/status-beta-yellow)
[![docs](https://img.shields.io/badge/docs-earthkit-blue)](https://romainlg29.github.io/earthkit/)

[Docs](https://romainlg29.github.io/earthkit/docs/data-layers/) · [Playground](https://romainlg29.github.io/earthkit/playground/) · Beta: APIs can change between releases, so pin an
exact version and keep every `@earthkit/*` package on the same one.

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

`draw-data-layers`, `show-wind-and-currents`, in `skills/`: the setup, patterns and common mistakes, for coding agents and people.

## License

MIT
