# @earthkit/analysis

[![npm](https://img.shields.io/npm/v/@earthkit/analysis/beta?label=npm&color=cb3837)](https://www.npmjs.com/package/@earthkit/analysis)
![status: beta](https://img.shields.io/badge/status-beta-yellow)
[![docs](https://img.shields.io/badge/docs-earthkit-blue)](https://romainlg29.github.io/earthkit/)

> **Beta:** APIs, defaults and behaviour may still change between `0.1.0-beta.*` releases without a deprecation period.
> Pin an exact version and read the [release notes](https://github.com/Romainlg29/earthkit/releases) before upgrading. [Docs](https://romainlg29.github.io/earthkit/) · [Playground](https://romainlg29.github.io/earthkit/playground/) ·
> [Report an issue](https://github.com/Romainlg29/earthkit/issues)

Terrain analysis for [`@earthkit/globe`](https://github.com/Romainlg29/earthkit): what can be seen from a place, whether two places
see each other, how many hours of sunshine the ground gets, how much earth to move to level a plot, and contour lines. All from the terrain
already loaded, in the browser.

```sh
pnpm add -E @earthkit/analysis@beta @earthkit/globe@beta three@0.187.0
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

## Agent skill

`analyse-terrain` (in `skills/`): each analysis, contour lines as GeoJSON, accuracy and common mistakes.

## License

MIT
