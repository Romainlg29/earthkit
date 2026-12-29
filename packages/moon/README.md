# @earthkit/moon

[![npm](https://img.shields.io/npm/v/@earthkit/moon?label=npm&color=cb3837)](https://www.npmjs.com/package/@earthkit/moon)
![status: beta](https://img.shields.io/badge/status-beta-yellow)
[![docs](https://img.shields.io/badge/docs-earthkit-blue)](https://romainlg29.github.io/earthkit/)

[Docs](https://romainlg29.github.io/earthkit/docs/moon/) · [Playground](https://romainlg29.github.io/earthkit/playground/?example=moon&telescope) · Beta: APIs can change between releases, so pin an
exact version and keep every `@earthkit/*` package on the same one.

The real Moon for [`@earthkit/globe`](https://github.com/Romainlg29/earthkit): at its place in the sky to a few arcseconds
(ERFA's `moon98`, precession, nutation and the Earth's rotation, seen from the camera), turned by its libration, with a
map of its surface the app passes and earthshine on its night side. The ephemeris and orientation are exported on their own too.

```sh
pnpm add -E @earthkit/moon @earthkit/stars @earthkit/globe three@0.187.0
```

```tsx no-check
import { Moon, useMoonMap } from '@earthkit/moon/react'

const map = useMoonMap('/lroc_color_poles_1k.jpg')

<Earth>
  <RenderPipeline>
    <Atmosphere />
    <Moon map={map} />
  </RenderPipeline>
</Earth>
```

## Agent skill

`show-moon`, in `skills/`: the setup, patterns and common mistakes, for coding agents and people.

## Data

No map ships: the app passes an equirectangular map of the Moon it may use (NASA's CGI Moon Kit, for one, under its
terms). The Moon's series and its notice are from ERFA (BSD-3-Clause, in `LICENSE-ERFA`), derived from the IAU's SOFA.
