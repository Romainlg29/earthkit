# @earthkit/scatter

[![npm](https://img.shields.io/npm/v/@earthkit/scatter/beta?label=npm&color=cb3837)](https://www.npmjs.com/package/@earthkit/scatter)
![status: beta](https://img.shields.io/badge/status-beta-yellow)
[![docs](https://img.shields.io/badge/docs-earthkit-blue)](https://romainlg29.github.io/earthkit/)

[Docs](https://romainlg29.github.io/earthkit/docs/scatter/) · [Playground](https://romainlg29.github.io/earthkit/playground/) · Beta: APIs can change between releases, so pin an
exact version and keep every `@earthkit/*` package on the same one.

Ground scattering for [`@earthkit/globe`](https://github.com/Romainlg29/earthkit), as a plugin: many copies of
your object (trees, rocks, anything) standing on the terrain.

- **Where**: by slope, elevation, spacing and density with no data at all, from a mask (an image or tiles), or inside map
  features such as forest polygons.
- **How each one looks**: scale, heading, tilt and height from MapLibre-style expressions, several geometries, and numbers of
  your own for the material.
- **Far away**: simpler levels of detail, crossfaded, down to octahedral impostors, and thinned at a constant density on
  screen.
- **On anything**: the terrain, following its exaggeration and edits, or your own meshes (`surface`).
- **Stable**: the same objects at every zoom and every load, placed in a worker and drawn instanced.

Apart from grass, it ships no objects: the geometry is yours.

```sh
pnpm add -E @earthkit/scatter@beta @earthkit/globe@beta three@0.187.0
```

```tsx no-check
import { Scatter } from '@earthkit/scatter/react'

const treeGeometry = new ConeGeometry(2, 8, 6).translate(0, 4, 0) // standing on y = 0, +y up, metres

<EarthProvider>
  <Canvas>
    <Earth>
      <Terrain>…</Terrain>
      <RenderPipeline>
        <Atmosphere />
      </RenderPipeline>
      <Scatter name="trees" geometry={treeGeometry} density={0.8} />
    </Earth>
  </Canvas>
</EarthProvider>
```

`<Grass>` (`@earthkit/scatter/react`, or `Grass` from `@earthkit/scatter/grass`) grows grass with no model and no data: blades
around the camera bending in the gusts, and past them a meadow shaded on the ground to the horizon. It stands on the
terrain, not on a `<Tileset>`: keep it off photogrammetry with a density map.

## Agent skills

`grass`, `scatter`, `scatter-objects`, `scatter-rendering`, in `skills/`: the setup, patterns and common mistakes, for coding agents and people.

## License

MIT
