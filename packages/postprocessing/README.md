# @earthkit/postprocessing

[![npm](https://img.shields.io/npm/v/@earthkit/postprocessing/beta?label=npm&color=cb3837)](https://www.npmjs.com/package/@earthkit/postprocessing)
![status: beta](https://img.shields.io/badge/status-beta-yellow)
[![docs](https://img.shields.io/badge/docs-earthkit-blue)](https://romainlg29.github.io/earthkit/)

[Docs](https://romainlg29.github.io/earthkit/docs/postprocessing/) · [Playground](https://romainlg29.github.io/earthkit/playground/) · Beta: APIs can change between releases, so pin an
exact version and keep every `@earthkit/*` package on the same one.

Screen effects for [`@earthkit/globe`](https://github.com/Romainlg29/earthkit), composited with the atmosphere:

- `ScreenEffect`, a small base class: one effect, one render pass, added and removed as a plugin, off at no cost.
- `Bloom`, `ColorGrading` and `Vignette`, each its own plugin: add only the ones you use.

Any package or app writes its own effects on `ScreenEffect` and adds them when it needs them.

```sh
pnpm add -E @earthkit/postprocessing@beta @earthkit/globe@beta three@0.187.0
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

`add-screen-effects`, in `skills/`: the setup, patterns and common mistakes, for coding agents and people.

## License

MIT
