# @earthkit/postprocessing

[![npm](https://img.shields.io/npm/v/@earthkit/postprocessing/alpha?label=npm&color=cb3837)](https://www.npmjs.com/package/@earthkit/postprocessing)
![status: alpha](https://img.shields.io/badge/status-alpha-orange)
[![docs](https://img.shields.io/badge/docs-earthkit-blue)](https://romainlg29.github.io/earthkit/)

> **Alpha:** APIs, defaults and behaviour may change between `0.1.0-alpha.*` releases without a deprecation period.
> Pin an exact version and read the [release notes](https://github.com/Romainlg29/earthkit/releases) before upgrading. [Docs](https://romainlg29.github.io/earthkit/) · [Playground](https://romainlg29.github.io/earthkit/playground/) ·
> [Report an issue](https://github.com/Romainlg29/earthkit/issues)

Screen effects for [`@earthkit/globe`](https://github.com/Romainlg29/earthkit), composited with the atmosphere:

- `ScreenEffect`, a small base class: one effect, one render pass, added and removed as a plugin, off at no cost.
- `Bloom`, `ColorGrading` and `Vignette`, each its own plugin: add only the ones you use.

Any package or app writes its own effects on `ScreenEffect` and adds them when it needs them.

```sh
pnpm add -E @earthkit/postprocessing@alpha @earthkit/globe@alpha three@0.187.0
```

```tsx no-check
import { Bloom, Vignette } from '@earthkit/postprocessing/react'

<EarthProvider>
  <Canvas>
    <Earth>
      <RenderPipeline>
        <Atmosphere />
        <Bloom strength={0.4} />
        <Vignette strength={0.4} />
      </RenderPipeline>
    </Earth>
  </Canvas>
</EarthProvider>
```

## Agent skill

The package ships the `add-screen-effects` skill (TanStack Intent format) in `skills/`.
