# @earthkit/analysis

[![npm](https://img.shields.io/npm/v/@earthkit/analysis?label=npm&color=cb3837)](https://www.npmjs.com/package/@earthkit/analysis)
![status: beta](https://img.shields.io/badge/status-beta-yellow)
[![docs](https://img.shields.io/badge/docs-earthkit-blue)](https://romainlg29.github.io/earthkit/)

[Docs](https://romainlg29.github.io/earthkit/docs/analysis/) · [Playground](https://romainlg29.github.io/earthkit/playground/) · Beta: APIs can change between releases, so pin an
exact version and keep every `@earthkit/*` package on the same one.

Terrain analysis for [`@earthkit/globe`](https://github.com/Romainlg29/earthkit): what can be seen from a place, whether two places
see each other, how many hours of sunshine the ground gets, how much earth to move to level a plot, and contour lines. All from the terrain
already loaded, in the browser.

```sh
pnpm add -E @earthkit/analysis @earthkit/globe three@0.187.0
```

```tsx no-check
import { Contours, LineOfSight, SunHours, Viewshed } from '@earthkit/analysis/react'

<Earth>
  <Terrain>…</Terrain>
  <Viewshed observer={[6.86, 45.92]} observerHeightMeters={12} radiusMeters={6000} />
  <Contours intervalMeters={50} />
</Earth>
```

- The plugins work a few milliseconds per frame, sharpen as finer terrain loads, and paint the result on the ground.
- `useAnalysis(plugin)` gives their state: status, progress and result.
- `computeViewshed`, `computeLineOfSight`, `computeSunHours`, `computeCutAndFill` and `computeContourLines` do the same at once, on an
  `ElevationGrid` or a height function of yours.
- `computeFlood` finds where still water from one or more sources can reach on an `ElevationGrid`. Call
  `atLevel` on the result to read depths, area and volume at different water levels.

## Agent skill

`analyse-terrain`, in `skills/`: the setup, patterns and common mistakes, for coding agents and people.

## License

MIT
