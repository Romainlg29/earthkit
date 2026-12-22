# @earthkit/scatter

[![npm](https://img.shields.io/npm/v/@earthkit/scatter/beta?label=npm&color=cb3837)](https://www.npmjs.com/package/@earthkit/scatter)
![status: beta](https://img.shields.io/badge/status-beta-yellow)
[![docs](https://img.shields.io/badge/docs-earthkit-blue)](https://romainlg29.github.io/earthkit/)

> **Beta:** APIs, defaults and behaviour may still change between `0.1.0-beta.*` releases without a deprecation period.
> Pin an exact version and read the [release notes](https://github.com/Romainlg29/earthkit/releases) before upgrading. [Docs](https://romainlg29.github.io/earthkit/) · [Playground](https://romainlg29.github.io/earthkit/playground/) ·
> [Report an issue](https://github.com/Romainlg29/earthkit/issues)

Ground scattering for [`@earthkit/globe`](https://github.com/Romainlg29/earthkit), as a plugin: many copies of
your object (trees, rocks, anything) standing on the terrain.

- No data needed: objects go where procedural patches, the ground's slope and its elevation allow, by rules you set
  (slope, elevation, spacing, density), each with a default. No presets and no objects: the geometry and the rules are yours.
- Or from your data: a forest mask or land cover, as one image over bounds or raster tiles (`<ScatterDensitySource>`).
- Or inside map features a MapLibre filter picks: polygons tagged `landuse=forest` in vector tiles, PMTiles or GeoJSON
  (`<ScatterFeatureSource>`), with their properties in the expressions (`density={['get', 'canopy']}`).
- Every object's scale, heading, tilt and height from MapLibre-style expressions over elevation, slope, aspect and
  random numbers, evaluated in the worker (`scale={['interpolate', ['linear'], ['elevation'], 500, 1.2, 2000, 0.6]}`).
- Numbers per object for your material (`attributes`, read with `scatterAttribute(name)`): a colour per tree, an age.
- Several geometries in one scatter (a few kinds of tree), picked per object by an expression (`variant`).
- Simpler levels of detail from a distance, crossfaded per object, down to octahedral impostors (`levelsOfDetail`).
- On the terrain, or on your own meshes: a model, photogrammetry, a 3D Tiles group (`surface`).
- The same objects at every zoom and every load: placement is hashed from a seeded grid over the globe.
- Placed in a worker, per terrain tile; drawn instanced, one draw per tile (and per variant), culled with the terrain.
- Thinned with distance at a constant density on screen, each object fading at its own distance.
- Lit by the atmosphere, follows the terrain's exaggeration.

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
around the camera bending in the gusts, and past them a meadow shaded on the ground to the horizon. See `skills/grass/SKILL.md`.

See the `scatter` skill in `skills/scatter/SKILL.md`, `skills/scatter-rendering/SKILL.md` for levels of detail, impostors, shadows, wind and foliage, and
`skills/scatter-objects/SKILL.md` for objects near a point and tile events.
