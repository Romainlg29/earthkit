# @earthkit/stars

[![npm](https://img.shields.io/npm/v/@earthkit/stars?label=npm&color=cb3837)](https://www.npmjs.com/package/@earthkit/stars)
![status: beta](https://img.shields.io/badge/status-beta-yellow)
[![docs](https://img.shields.io/badge/docs-earthkit-blue)](https://romainlg29.github.io/earthkit/)

[Docs](https://romainlg29.github.io/earthkit/docs/stars/) · [Playground](https://romainlg29.github.io/earthkit/playground/?example=stars) · Beta: APIs can change between releases, so pin an
exact version and keep every `@earthkit/*` package on the same one.

The real night sky for [`@earthkit/globe`](https://github.com/Romainlg29/earthkit): a star catalogue's stars at their
apparent places of date (proper motion, precession, nutation, the Earth's rotation and aberration, within 0.1″ of ERFA),
at their magnitudes and in their colours, lifted by refraction and dimmed by the air. The package ships no star data: the
app builds a catalogue file with `earthkit-stars-catalogue` from a catalogue it may use, passes its own stars, or draws a
made-up sky with `createRandomStarCatalogue`. The astrometry is exported on its own too.

```sh
pnpm add -E @earthkit/stars @earthkit/globe three@0.187.0
```

```sh
# From the Yale Bright Star Catalogue (CDS V/50 catalog.gz), obtained under its own terms: 9 096 stars, 170 kB.
npx earthkit-stars-catalogue catalog.gz public/stars.bin.gz
```

```tsx no-check
import { Stars, useStarCatalogue } from '@earthkit/stars/react'

const catalogue = useStarCatalogue('/stars.bin.gz')

<Earth>
  <RenderPipeline>
    <Atmosphere>
      <AtmosphereStars />
    </Atmosphere>
    <Stars catalogue={catalogue} />
  </RenderPipeline>
</Earth>
```

## Agent skill

`show-stars`, in `skills/`: the setup, patterns and common mistakes, for coding agents and people.

## Data

No star catalogue ships: the common ones are non-commercial (Hipparcos, Tycho-2 and Gaia are CC BY-NC 3.0 IGO) or
restrict changed copies (the Bright Star Catalogue), so the app picks one it may use. Nutation coefficients from ERFA
(BSD-3-Clause), derived from the IAU's SOFA.
