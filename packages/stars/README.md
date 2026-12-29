# @earthkit/stars

[![npm](https://img.shields.io/npm/v/@earthkit/stars?label=npm&color=cb3837)](https://www.npmjs.com/package/@earthkit/stars)
![status: beta](https://img.shields.io/badge/status-beta-yellow)
[![docs](https://img.shields.io/badge/docs-earthkit-blue)](https://romainlg29.github.io/earthkit/)

[Docs](https://romainlg29.github.io/earthkit/docs/stars/) · [Playground](https://romainlg29.github.io/earthkit/playground/?example=stars) · Beta: APIs can change between releases, so pin an
exact version and keep every `@earthkit/*` package on the same one.

The real night sky for [`@earthkit/globe`](https://github.com/Romainlg29/earthkit): the 9 096 stars of the Yale Bright
Star Catalogue at their apparent places of date (proper motion, precession, nutation, the Earth's rotation and
aberration, within 0.1″ of ERFA), at their magnitudes and in their colours, lifted by refraction and dimmed by the air.
The catalogue is a 170 kB file the app serves; the astrometry is exported on its own too.

```sh
pnpm add -E @earthkit/stars @earthkit/globe three@0.187.0
```

```tsx no-check
import { starCatalogueUrl } from '@earthkit/stars'
import { Stars, useStarCatalogue } from '@earthkit/stars/react'

const catalogue = useStarCatalogue(starCatalogueUrl)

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

The Bright Star Catalogue, 5th Revised Edition (Hoffleit & Warren 1991, Yale University Observatory), from the CDS
(catalogue V/50). Nutation coefficients from ERFA (BSD-3-Clause), derived from the IAU's SOFA.
