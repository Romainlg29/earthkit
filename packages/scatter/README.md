# @earthkit/scatter

Ground scattering for [`@earthkit/globe`](https://github.com/Romainlg29/react-three-earth), as a plugin: many copies of
your object (trees, rocks, anything) standing on the terrain.

- No data needed: objects go where procedural patches, the ground's slope and its elevation allow, from a preset of rules
  (`forest`, `woodland`, `boulders`) that any setting overrides. The package ships no objects: the geometry is yours.
- Or from your data: a forest mask or land cover, as one image over bounds or raster tiles (`<ScatterDensitySource>`).
- On the terrain, or on your own meshes: a model, photogrammetry, a 3D Tiles group (`surface`).
- The same objects at every zoom and every load: placement is hashed from a seeded grid over the globe.
- Placed in a worker, per terrain tile; drawn instanced, one draw per tile, culled with the terrain.
- Thinned with distance at a constant density on screen, each object fading at its own distance.
- Lit by the atmosphere, follows the terrain's exaggeration.

```sh
pnpm add @earthkit/scatter @earthkit/globe three@0.187.0
```

```tsx no-check
import { Scatter } from '@earthkit/scatter/react'

const treeGeometry = new ConeGeometry(2, 8, 6).translate(0, 4, 0) // standing on y = 0, +y up, metres

<Earth>
  <Terrain>…</Terrain>
  <Atmosphere />
  <Scatter name="trees" geometry={treeGeometry} preset="forest" density={0.8} />
</Earth>
```

See the `scatter` skill in `skills/scatter/SKILL.md`.
