---
name: water
description: >
  Use when an earthkit globe needs a sea, ocean, lakes or water that looks real or like a map: water coloured from its
  optics (chlorophyll, salinity), glossy from the wind with the sun's glint and sky reflection, whitecaps in a gale,
  the seafloor through shallow water (refracted by the waves, with caustics), a flat light-blue map sea, presets (map, calm, breeze, open-ocean, storm,
  coastal), FFT waves from wind, fetch and temperature, changing the wind at runtime, the sea on the flat 2D map.
metadata:
  purpose: 'Documents @earthkit/water: the Water plugin and <Water> component, its settings and presets, the optics behind the colour (computeWaterOptics, surfaceRoughness, whitecapCoverage), and how it composes with imagery, terrain styles and the atmosphere.'
  type: framework
  framework: 'react'
  library: '@earthkit/water'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/water/src/Water.ts'
  - 'Romainlg29/earthkit:packages/water/src/waterSettings.ts'
  - 'Romainlg29/earthkit:packages/water/src/waterShading.ts'
  - 'Romainlg29/earthkit:packages/water/src/waterState.ts'
  - 'Romainlg29/earthkit:packages/water/src/optics.ts'
  - 'Romainlg29/earthkit:packages/water/src/presets.ts'
  - 'Romainlg29/earthkit:packages/water/src/waves/spectrum.ts'
  - 'Romainlg29/earthkit:packages/water/src/waves/WaveField.ts'
  - 'Romainlg29/earthkit:packages/water/src/waves/WaveSurface.ts'
  - 'Romainlg29/earthkit:packages/water/src/waves/waveSurfaceSampling.ts'
  - 'Romainlg29/earthkit:packages/water/src/waves/waveSurfaceDefinitions.ts'
  - 'Romainlg29/earthkit:packages/water/src/waves/depth.ts'
  - 'Romainlg29/earthkit:packages/water/src/waves/WaveComputeField.ts'
  - 'Romainlg29/earthkit:packages/water/src/waves/slopeFiltering.ts'
  - 'Romainlg29/earthkit:packages/water/src/waves/foam.ts'
  - 'Romainlg29/earthkit:packages/water/src/waves/WaveMesh.ts'
  - 'Romainlg29/earthkit:packages/water/src/waves/waveMeshDefinitions.ts'
  - 'Romainlg29/earthkit:packages/water/src/waves/caustics.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/atmosphere/AtmosphereLight.ts'
  - 'Romainlg29/earthkit:packages/water/src/waves/WaveProbe.ts'
  - 'Romainlg29/earthkit:packages/water/src/waves/WaveInteraction.ts'
  - 'Romainlg29/earthkit:packages/water/src/waves/interaction.ts'
  - 'Romainlg29/earthkit:packages/water/src/waves/WaveDepthCache.ts'
  - 'Romainlg29/earthkit:packages/water/src/waves/surfRefraction.ts'
  - 'Romainlg29/earthkit:packages/water/src/waves/surfRefractionSolve.ts'
  - 'Romainlg29/earthkit:packages/water/src/waves/WaveSurfRefraction.ts'
  - 'Romainlg29/earthkit:packages/water/src/waves/WaveBathymetry.ts'
  - 'Romainlg29/earthkit:packages/water/src/react/Water.tsx'
  - 'Romainlg29/earthkit:packages/water/src/react/WaterParts.tsx'
  - 'Romainlg29/earthkit:packages/water/src/react/hooks.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/tiles/terrainWaterMask.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/plugins/terrainShadings.ts'
requires:
  - '@earthkit/globe#getting-started'
  - '@earthkit/globe#terrain-and-imagery-sources'
  - '@earthkit/globe#atmosphere-and-sun'
---

# Water

Read `@earthkit/globe#getting-started` first. `@earthkit/water` shades the terrain wherever it is water, as a plugin,
over the imagery and any terrain style. It needs a terrain source that says where the water is (`terrainWaterMask`):

- `QuantizedMeshSource` with a server that serves the quantized-mesh water mask (Cesium World Terrain does), with a
  `<QuantizedMeshWaterMask />` child to read it.
- `RasterDemSource`: heights at or below `seaLevelMeters` (default 0). With Terrarium, add `flattenBelowSeaLevel`.

Without a water mask nothing changes. `<Water>` alone draws the sea's colour and gloss; its parts switch on the rest:
`<WaterWaves />` waves near the camera (an FFT ocean, as normals; farther off the wind's roughness stands for them),
`<WaterWaveMesh />` the displaced mesh, `<WaterSeafloor />` the seafloor through the shallows.

## Setup

```tsx
import { Atmosphere, Earth, EarthProvider, QuantizedMeshSource, QuantizedMeshWaterMask, RenderPipeline, Terrain } from '@earthkit/globe/react'
import { Canvas } from '@react-three/fiber'
import { Water, WaterWaveMesh, WaterWaves } from '@earthkit/water/react'

export function Globe({ url }: { url: string }) {
  return (
    <EarthProvider>
      <Canvas>
        <Earth>
          <Terrain>
            <QuantizedMeshSource url={url}>
              <QuantizedMeshWaterMask />
            </QuantizedMeshSource>
          </Terrain>
          <RenderPipeline><Atmosphere /></RenderPipeline>
          <Water preset="breeze">
            <WaterWaves />
            <WaterWaveMesh />
          </Water>
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
```

`<Water>` makes a `Water` plugin, installs it while mounted and applies its props as they change (`name`, `quality` and
`adaptiveQuality` are read once). Everything under it, inside or outside `<Canvas>`, reads it with `useWater(selector)`:
the resolved settings (`state.significantWaveHeightMeters`, …), which parts are on (`state.waves`, `state.waveMesh`,
`state.seafloorFromShore`, `state.depthFromElevation`: read-only, a part is on while mounted), the `quality` drawn and
the action `setQuality`; `useWater()` is the plugin itself. Settings are props: change them from app state above `<Water>`. Vanilla:

```ts
import type { Earth } from '@earthkit/globe'
import { Water } from '@earthkit/water'

export function addSea(earth: Earth): Water {
  const water = new Water({ preset: 'open-ocean', waves: true }) // features are settings in vanilla
  earth.addPlugin(water) // earth.removePlugin(water) takes it off
  return water
}
```

## Core Patterns

### Presets

| Preset | Wind | Look |
| --- | --- | --- |
| `map` | — | flat light blue (`#a0c8f0`), matte, as street maps draw it |
| `calm` | 1.5 m/s | clear deep blue, a sharp sky reflection and sun glint, on a 0.5 m swell (11 s) |
| `breeze` (default) | 5 m/s | open ocean blue, a softer glint |
| `open-ocean` | 10 m/s | a broad glint, the first whitecaps (1 %), over a 1.5 m swell (13 s) |
| `storm` | 20 m/s | steep breaking seas, a tenth white with foam blown into streaks, spume, an overcast sky (`cloudCover` 0.9) |
| `coastal` | 4 m/s | phytoplankton-rich green-blue |

Settings override the preset: `<Water preset="calm" windSpeedMetersPerSecond={3} />`.

### Physical settings

- `windSpeedMetersPerSecond`: the gloss from the waves too small to draw (Cox & Munk), so the sun's glint widens as the
  wind rises, and whitecaps from 3 m/s (Monahan). Under `<Atmosphere>` the glossy sea mirrors the sky, Fresnel
  included: deep blue looking down, pale towards the horizon. On the GPU's wave mesh the water reflects with its
  index of refraction (`WATER_INDEX_OF_REFRACTION`, 1.34), and the atmosphere's sunlight glows through crests standing
  between the camera and the sun, turquoise from the optics (`crestTransmittance`): red absorbed in the crest, blue
  scattered out of it.
- `chlorophyllMilligramsPerCubicMeter`: the colour, from the absorption and scattering of seawater, phytoplankton and
  dissolved matter (ocean colour models). 0.03 deep blue gyres, 0.1 to 0.3 open ocean, 1 to 10 green-blue coasts.
- `salinityPartsPerThousand`: 35 sea, 0 fresh water (a little less scattering, lighter water).
- `cloudCover` (0 to 1, the preset's: 0.9 for `storm`, 0 otherwise): dims the sun's glow through the crests, its
  glitter and the light under the waves. The sky and the sun's light on the sea are the atmosphere's, so a storm also
  wants a dim one: `<Atmosphere exposure={4}>` (live), or haze, `AtmosphereParameters.fromVisibility(12_000)` (read once
  when it mounts; under about 10 km the haze washes the sea out).
- Sun shadows (`earth.sunShadows`, such as `@earthkit/clouds`'s) dim the wave mesh's glow through the crests, its
  glitter and the light under the waves, read from the atmosphere's sun shadow map as the sun's own light on the sea:
  no glint inside a cloud's shadow. With a cloud layer installed, leave `cloudCover` at 0, or it dims the sun a second time everywhere.
- Sky layers (`earth.skyLayers`, such as `@earthkit/clouds`'s) show in the sea's reflection, on the wave mesh and the
  terrain's sea alike: the atmosphere's light composes them over the mirrored sky (`sky * a + rgb`), so broken cloud
  mirrors in the water instead of a clear blue. Nothing to set: install both plugins, in either order. It costs one read
  of the atmosphere's sky layer map per glossy pixel, none where the mirror ray points into the ground. The sun's glint
  is already dimmed by the sun shadow at the sea point, which is the same path (from the sea towards the sun).

The wind shapes a storm beyond the whitecap share: from 8 m/s the waves steepen (choppiness from 1 to 1.3 by 20 m/s,
`choppinessForWind`), the foam left behind is blown into streaks along the wind (longer with it,
`WAVE_FOAM_STREAK_STRETCH_PER_METER_PER_SECOND`), and from 15 m/s spume whitens the steep faces around the breaking
crests.

### Waves

The physical presets draw waves near the camera (vanilla `waves`, default true but for `map`; in React `<WaterWaves />`, off unless mounted): a JONSWAP spectrum from the
wind's speed, `windDirectionDegrees` (where it blows from, default 270, a westerly) and `fetchKilometers` (open water it
has blown over: short fetch, short steep waves), dispersed through the water's density and surface tension
(`temperatureCelsius`, salinity: a small effect at the drawn scales). The energy spreads around the wind as Donelan and
Banner measured (`donelanBannerSpreading`): narrow at the peak, so the long waves run in long crests, wider for the
short waves that cross them.

`swell` adds long, regular, long-crested waves from a distant storm on top of the wind's sea, so a calm day still heaves:
`{ heightMeters, periodSeconds = 12, directionDegrees = the wind's }` (height 0 to 15 m, period 4 to 20 s, the direction
it comes from). It is free per frame (only the spectrum changes), adds to `significantWaveHeightMeters`, and feeds the
surf: its height joins the surf's default and, when taller than the wind's share, its period sets the surf's. `calm`
and `open-ocean` carry one; `swell: null` removes it.

```tsx
<Water preset="breeze" swell={{ heightMeters: 1.2, periodSeconds: 14, directionDegrees: 300 }} />
```

Four tiles of 800 m, 110 m, 15 m and 2.1 m are
simulated by FFT (256 texels a side on the GPU at quality high, whose tiles then repeat far less; a quarter of that on the CPU) and tilt the surface's normal. Under
WebGPU each tile is mipmapped with its slopes' mean square (LEAN mapping): a pixel reads every tile at the level of its
footprint, so the short waves are filtered instead of shimmering, and the slope variance they hide inside the pixel
becomes roughness texel by texel (rougher on a steep patch, glossier on a calm one). The longest tile carries on,
filtered, to where a pixel spans 100 to 400 m (`WAVE_FILTERED_FADE_LEVELS`), so the swell breaks up the glint far off
instead of the waves ending in a uniform gloss. On the CPU path (WebGL2, no mips) each tile fades out where a pixel
covers several of its texels, and the roughness takes back its average slopes. Either way the sea is sharp near the
camera and the glint stays right at a distance. So that no tile shows as a grid from above, each but the smallest is read
twice, as itself and as a copy `WAVE_TILE_VARIATION_SCALE` (1.236) times larger and shifted, mixed by a slow noise that
drifts over a couple of tiles (`tileVariationWeights`): no two tiles look alike, the wave height stays the sea state's,
and where the copy shows its slopes are a little gentler, the rest going to the roughness. The
ripples finer than the smallest tile (the rest of Cox & Munk's slopes) are drawn as detail within a few metres of the
camera (`WAVE_DETAIL_SCALES`), and on the GPU's wave mesh the sun's glint off them glitters: cells about a pixel wide
flash in turn along the glint, instead of one smooth, milky highlight.
Under WebGPU the simulation runs in compute shaders (two dispatches a frame, each FFT direction one pass in workgroup memory, the spectrum advanced in the first and the textures written by the second, then one small dispatch per mip level) and also draws foam on the
crests that break (where the choppy waves' Jacobian folds). The foam lasts: crests breaking now
(`WAVE_BREAKING_SHARE` of the whitecap share) leave patches that fade over `WAVE_FOAM_LIFETIME_SECONDS` (4 s) into a web
of bubbles, then wisps, together covering about the whitecap share (`whitecapCoverage`). The foam left behind drifts
downwind with the surface current (`WAVE_FOAM_WIND_DRIFT_SHARE`, 3 % of the wind) and spreads as it fades
(`WAVE_FOAM_SPREAD_SHARE`), at the same rate whatever the frame rate, except where the resampling of the drifted foam
alone spreads it more (the finer cascades in a fresh wind: a little more spreading, more at high frame rates); the water's orbits already carry it, as the fragments sample where
the waves moved each point from. Under and around the foam, the bubble cloud the crests drove down glows turquoise-white
through the water (`bubbleCloudAlbedo`: white bubbles half a metre down, red dimmed most) for a few seconds
(`WAVE_BUBBLE_LIFETIME_SECONDS`), wider than the foam and showing through its gaps; a custom mesh shading gets it as
`waves.bubbles` (0 to 1, optional). On WebGL2
it runs on the CPU (64 texels a side at high, about 1.5 ms a frame on a desktop; 32 at low and minimal, a quarter of that) without foam patterns: the whitecaps pale the sea evenly.

- `useWater(state => state.significantWaveHeightMeters)` (vanilla `water.state`) gives the sea state's wave height (about 1 m at 5 m/s over 100 km).
- Waves animate: the earth renders every frame while they can show, that is below 30 km and off the flat map.
  Unmount `<WaterWaves />` (vanilla `waves: false`) to stop them and their cost. Nothing is simulated from high above, nor
  while no water is in view (`water.pausesOutOfView = false` keeps the waves running there).
- The plane the waves lie on follows the camera, laid again after 20 km: the pattern shifts once then, unseen from
  the heights such a move takes.
- Under WebGPU, below 1.5 km over the sea, a displaced mesh draws the sea near the camera (`<WaterWaveMesh />`, vanilla `waveMesh`, default true):
  see below. Elsewhere the waves are normals only: the horizon stays straight.
- Where the waves fade out with distance, their foam gives way to the whitecap share spread evenly, so a windy sea
  keeps its pallor however far.
- `<WaterSeafloor source="elevation" />` (vanilla `depthFromElevation`): the seafloor (`seafloorColor`, default sand) shows through shallow water, fading with depth by
  the water's own attenuation (blue reaches farthest). Needs a source holding the seafloor: Terrarium through
  `RasterDemSource` with `flattenBelowSeaLevel`. Leave it off for quantized mesh, whose sea heights are not depths.
  Depth is measured from `seaLevelMeters` (default 0): set it to the source's `seaLevelMeters` when you change that.
  Terrarium on AWS fills the sea near most coasts with 0 m past zoom 10: add `seafloorMaximumZoom={10}` to its
  `RasterDemSource`, or the seafloor vanishes as the camera comes close. Where the elevation still sits exactly at sea
  level the sea shows no seafloor, not a sandbar; on the wave mesh the slope from the shore (below) stands in there.
- Without depth data, the seafloor still shows near shores on the wave mesh (`<WaterSeafloor />`, vanilla `seafloorFromShore`, default true): it
  slopes down from the nearest shore at `seafloorSlope` (default 0.03, `SURF_BEACH_SLOPE`, a sandy beach; 0.1 a steep
  shingle one; from 0.002 to 0.5), so clear water turns turquoise over the shallows and deepens to the water's own
  colour offshore, with no tiles. The same slope gives the surf its depth. It fades out with the mesh's outer ring, as
  the terrain's sea beyond knows no shore, and with the camera's height (in full below 1000 m, gone at 1500 m, where the
  mesh stops, eased over a fraction of a second), so zooming never snaps it in; it is not drawn on WebGL2 (no mesh there). Where `depthFromElevation`
  knows the depth, that wins. Leave `<WaterSeafloor />` out for a coast whose seafloor drops away (cliffs, fjords).

  ```tsx
  <Water preset="calm" seafloorSlope={0.05} seafloorColor="#d8c9a0" /> // with <WaterSeafloor /> inside
  ```

- `bathymetry`: the seafloor's real depth on the wave mesh, from elevation tiles of its own (GEBCO, EMODnet, Terrarium),
  optional and off by default. It takes a `RasterDemSource`'s options (`url` or `tileJsonUrl`, `encoding`,
  `maximumZoom`, `seaLevelMeters`, …, not `flattenBelowSeaLevel`): its tiles load only near the camera while the mesh
  shows, draw nowhere (a 64 MB budget), and give the seafloor's colour, the surf and the waves' breaking their depth
  where loaded. Where they are not loaded yet, the terrain's depth or the slope from the shore stands in. Use it when
  the terrain's sea is flat (quantized mesh on the geoid, a DEM with `flattenBelowSeaLevel`) or coarser than the
  bathymetry. Its depth is measured from the water's own level. Changing its options rebuilds its tiles; the other
  settings stay uniforms. Not drawn on WebGL2 (no mesh there).

  ```tsx
  <Water
    preset="calm"
    bathymetry={{ url: 'https://tiles.example.com/bathymetry/{z}/{x}/{y}.png', encoding: 'terrarium', maximumZoom: 12 }}
  />
  ```

### The sea mesh near the camera

Under WebGPU the waves also move geometry: rings of cells, each twice the size of the one inside it (geometry
clipmaps, as Crest lays them), so detail per pixel stays even out to the mesh's edge. The rings centre ahead of the
camera along its view (half the way to where the view meets the sea, at most four camera heights), so the finest lie in
view rather than under and behind it; each ring still snaps to its own cells, so the waves never swim. The innermost cell
shrinks with the camera's height, down to 1.6 cm at the water (`WAVE_MESH_MINIMUM_CELL_METERS`), where the short chop
becomes geometry; the mesh reaches about 380 m then, and about 6 km from 25 m up. Vertices take the waves' height and the
choppy waves' pull towards the crests; the fragments shade per pixel, with the foam. The outer ring flattens and the
terrain's sea takes over, seamlessly, Earth's curvature included. It has about 146 000 triangles and draws
only the blocks of each ring (4 × 4 a ring) that can be in the camera's view: another camera drawing the
mesh (`waveMesh.mesh`, a reflection or a shadow pass) sees only what the main camera sees.

- Without `<WaterWaveMesh />` (vanilla `waveMesh: false`) the sea stays normals-only. Mounting it compiles its shaders in the background. The mesh hides above 1.5 km, on the flat map and on WebGL2 (no GPU
  displacement there).
- The mesh reads the ground under it from a map of the terrain drawn from above (a depth cache, as Crest's): whether
  the terrain is water at each point, the water's level there (`terrainWaterLevelMeters`) and the elevation. So it draws
  only over water, at the water's own level: sea level for `RasterDemSource` (its seafloor drawn or flattened), the
  drawn height of the water under a quantized mesh's mask, so a lake below sea level (the Dead Sea) or a sea on the geoid
  comes out right. Only flat water counts: near a coast, where a coarse tile's triangles climb into the land under the
  mask, the water (and the land beside it) takes the level of the nearest flat water within about 60 texels, so the sea
  never rises into a plateau; a river too narrow to have flat water keeps its own level. The level follows the terrain's
  `exaggeration`. A quantized mesh that draws its seafloor under the water mask (bathymetry) puts the mesh on that
  seafloor: use a `RasterDemSource` for such data, or a quantized mesh whose water lies at its surface. The terrain's sea gives way under the mesh by the same map, with no gap; its land always
  stays. The map covers the mesh (768 texels a side) and scrolls with it like a clipmap: when the mesh moves (every two of
  its outer cells) only the strips it uncovered are drawn (about 2 % of the map for a move along one axis), and the whole
  map only when tiles change (at most once a second, `WAVE_DEPTH_CACHE_REFRESH_SECONDS`), the camera jumps further than
  the map or the cells change size. Each draw is of the tiles with a trivial shader, a copy of each strip into the map, then the shore pass over the whole
  map (twenty-two compute dispatches): the strips save the tile draws, not the shore pass. It holds a 768² float scratch
  target the strips are drawn into, the wrapping map and seafloor, and the shore's buffers.
- The waves flatten over the last texels of the shore. Where the depth is known (`depthFromElevation`, or the
  `bathymetry`), it shapes each cascade by its own wavelength, as a wave feels the bottom only where the water is
  shallower than about half its wavelength: the wind's sea follows the TMA spectrum (Kitaigorodskii's depth function,
  `kitaigorodskiiDepthFunction`, as Horvath 2015 uses it), so the long waves lose energy over the shallows while the
  short chop runs on, and a `swell` shoals (taller by Green's law, `swellDepthFactor`) on its way in. Each cascade is
  taken at its wind sea's and its swell's energy-weighted mean wavenumbers (`WaveCascade.windMeanWavenumber`,
  `swellMeanWavenumber`), from the spectrum when the sea state changes. The sea they make then calms where it would
  break (taller than 0.78 of the depth, `WAVE_BREAKING_DEPTH_RATIO`, McCowan), on its height after the depth shaped
  it. The mesh's vertices and pixels take the same depth, and so do the terrain's waves (the WebGL2 path and the sea
  beyond the mesh) with `depthFromElevation`; the pixels never steepen a shoaling swell past deep water's. Where no
  depth is known (a beach's slope stands in for the surf alone), the waves are deep water's. It costs a few
  instructions per cascade, a vertex and a pixel, and no texture read. The seafloor shows through the mesh as on the
  terrain. The surf (below) and the seafloor shown take a beach sloping at `seafloorSlope`
  (1 in 33 by default) from the nearest shore where the terrain gives no depth. A custom mesh shading gets the depth as
  `ground.depthMeters` and how much it is known as `ground.seafloorWeight` (0 to 1).
- Surf: near a shore, a train of waves comes in from offshore and refracts (`WaveSurfRefraction`): the crests slow
  where the water shallows, so they bend to follow the coast, wrap round headlands, fan into bays and keep the phase the
  swell had offshore, then shorten and steepen over the shallows (shoaling), lean forward, break with foam on the
  crests at 0.78 of the depth and shrink with it to the beach. Behind land no ray reaches (an island's lee in deep
  water, a coast facing away from the swell) the surf fades: diffraction is not modelled. `surfHeightMeters` sets its
  height off the coast (default `SURF_HEIGHT_SHARE`, 0.6, of the wind sea's significant wave height, combined with the
  `swell`'s height; 0 turns it off), `surfPeriodSeconds` its period and `surfDirectionDegrees` where it comes from
  (clockwise from north, 270 from the west; defaults: the swell's when it is the taller, else the wind sea's peak
  period, `peakPeriodSeconds`, from 4 to 16 s, and the wind's direction). It shows where the water is shallower than
  half its wavelength (within a few kilometres of a shore without depth data), on the mesh only, and probes and
  buoyancy ride it. The refraction is the eikonal of the swell's phase, `|∇φ| = k(h)` with `k` from the dispersion
  relation (`dispersionWavenumber`), solved over the depth cache's map at a quarter of its resolution (192 samples a
  side) after each redraw: 384 GPU iterations (`surfRefractionIterations`), 32 a frame
  (`SURF_REFRACTION_ITERATIONS_PER_FRAME`, about 1.2 million sample updates a frame for 12 frames), nothing between
  redraws; the last solve stays in use meanwhile, anchored to the Earth so the crests hold still as the map scrolls and
  the plane is laid again, and a new one takes over in 1.5 s (`SURF_REFRACTION_TRANSITION_SECONDS`), handing over by
  height, never by phase. The map knows nothing beyond its edges (about 1.5 km from the mesh's centre at 10 m camera
  height, 25 km at 100 m and above): the swell comes in over the edges it runs in by as over open water, its phase
  refracted along each edge where a coast or shoal crosses it (as a beach running on past it would). Until the first
  solve, and over the last 12 samples to its square's edge, the surf runs straight at the nearest shore, as on a beach.
  `solveSurfRefraction` is the same solver on the CPU. It costs three texture reads a vertex and two a pixel.

  ```tsx
  <Water preset="open-ocean" surfHeightMeters={1.5} surfPeriodSeconds={12} surfDirectionDegrees={300} />
  ```
- The surf zone, where the surf breaks: whitewater left behind each breaking crest that thins until the next one, a
  lasting sheen of foam between them (both broken into the whitecaps' bubbly patches), and water clouded with the
  sand the waves stir up (the `seafloorColor`, lightened). A fixed `color` keeps its colour there. A custom mesh
  shading gets the zone as `ground.surfZone` (0 to 1).
- The seafloor through the shallows, close up: seen where the view ray, bent by the waves as it enters the water
  (Snell, n = 1.34), meets it, in one step of depth × tan of the refracted angle (as Crest's and Unreal's single layer
  water; at most 56° from straight down and 10 m along), so it wavers with the waves; and lit by caustics, the sunlight
  each wave focuses (crests) or spreads (troughs) on its way down. The caustics come from the drawn waves' own
  curvature (the Laplacian of the height, from the two shortest cascades' slopes; one at low quality), where the sun's
  refracted ray to that point crossed the surface, as 1 / |Jacobian| of the refracted rays' map (`causticIntensity`, up
  to `CAUSTIC_MAXIMUM_GAIN`, 4): they move and change with the waves. They blur with depth by `CAUSTIC_SPREAD_RADIANS`
  (the sun's disc and the water's forward scattering: centimetre cells in the swash, decimetres a few metres down), fade
  out from 10 to 20 m (`CAUSTIC_FADE_START_METERS`, `CAUSTIC_FADE_END_METERS`), in a sun shadow (`earth.sunShadows`, the
  clouds') and with the sky's share of the light, which no wave focuses (none at night). `caustics` sets their strength:
  1 (default) is physical, 0 turns them off, up to 4 exaggerates them. Wave mesh only (not on WebGL2 or at quality
  minimal), wherever the seafloor shows (`depthFromElevation`, `bathymetry`, `seafloorFromShore`); nothing runs over
  water too deep to show it. They cost 8 texture reads a pixel there (4 at low), a few under the pixels that see them.

  ```tsx
  <Water preset="calm" caustics={2} />
  ```

- The map is as sharp as its texels: 16 m from 25 m up, 1 m at the water. Where no tile is drawn (off screen), the mesh
  falls back to sea level.
- The mesh shows no imagery (`imageryOpacity`): with it, the colour steps at the mesh's edge.

### Quality on phones and devices without a GPU

`quality` (read once, like `name`) sets what the sea costs. `'auto'` (the default) picks `'low'` on a touch screen (a
coarse pointer) and `'high'` otherwise, then `'minimal'` if the first frame shows a software renderer (SwiftShader,
llvmpipe, a fallback adapter: `isSoftwareRenderer`). Low simulates 128 texels a side instead of 256, stepping every
other frame, lays 32 cells a ring instead of 48 (about 66 000 triangles instead of 146 000, same reach), leaves out
the close-up ripples, the glitter and the foam's cells, and takes the caustics from one cascade instead of two. Minimal simulates 64 texels every third frame and draws no wave
mesh: the terrain's sea, tilted by the waves, with their foam (`WATER_QUALITY_LEVELS`). On WebGL2 (no GPU simulation, no
mesh) the CPU simulates a quarter of the level's texels a side (64 at high, 32 below, `cpuGridSizeFor`) and steps as
often as the level says, so low costs about an eighth of high there.

`adaptiveQuality` (default true, read once) lowers high to low while the wave mesh is drawn (on WebGL2, while the CPU
simulates the waves and the camera is as close as the mesh needs) and frames average slower
than `WATER_SLOW_FRAME_SECONDS` (50 a second) for `WATER_SLOW_SECONDS` (5 s, after 10 s to settle), and logs it. It
never raises the level again and never drops to minimal, which would take the mesh's waves away. `water.quality` says
the level drawn now; `water.setQuality(level)` changes it yourself, for a quality picker: everything at once (the
simulation, the mesh and its resolution, the close-up detail, with no new shaders), and the level picked stays, as it
turns `adaptiveQuality` off. Its shaders compile in the background (CPU waves, then the terrain's sea, stand in), as loading.

```tsx
import { Water } from '@earthkit/water/react'

export function PhoneSea() {
  return <Water preset="open-ocean" quality="low" />
}
```

To see what the sea costs on the GPU, create the renderer with `trackTimestamp: true` and read `water.gpuTimes`
(`WaterGpuTimes`): the waves' simulation, the depth cache's shore pass, one frame of the surf's refraction
(`surfRefractionMilliseconds`) and the probes, in milliseconds, as last
measured (read back every `WATER_GPU_TIME_RESOLVE_FRAMES` frames, 30). They stay null on a device without timestamp
queries (often phones) and on WebGL2's CPU simulation; the depth cache keeps its last time between its redraws.

```tsx
import { Canvas } from '@react-three/fiber'

export const canvasWithGpuTimes = <Canvas renderer={{ trackTimestamp: true }} />
// later, every second or so: console.log(water.gpuTimes)
```

### Seed and wave time

`waveSeed` (an integer, default 1) seeds the waves' random phases. The same seed, sea state and wave time draw the same
sea on every client at the same quality, so they agree on where the crests are (and where a probed boat floats): set
`water.waveSurface.timeSeconds` on each from a shared clock before the frame (it then advances by the frame's time; the
waves repeat every hour, `WAVE_REPEAT_PERIOD_SECONDS`). Each wave's phase is hashed from the seed and its wavenumber, so
a coarser grid (a lower quality, WebGL2's CPU) draws the same long waves: those over about 50 m between high and the
CPU at high, over about 100 m between low and the CPU below it. Shorter ones differ.

### Float a boat: wave probes

A probe samples the sea's height and normal at a few points, on the GPU, exactly as the mesh draws it (the choppy
waves' sideways pull included), and reads them back a frame or two late: `useWaveProbe([[longitudeDegrees,
latitudeDegrees]])` under `<Water>`, then read `probe?.samples[0]` (`ready`, `heightMeters` above the ellipsoid, the
`normal` in east-north-up) in a `useFrame`, never in render.

For a hull, use buoyancy instead of fitting the plane yourself: `useWaveBuoyancy` (vanilla `water.createBuoyancy(hull)`)
samples its four corners from `lengthMeters`, `beamMeters` and `headingDegrees`, and gives `state.heightMeters`,
`pitchRadians` (bow up) and `rollRadians` (starboard up), followed with a lag of `responseSeconds` (default 0.35 s, longer
for a heavier boat) so it rides the swell rather than every ripple. `draftMeters` sinks it to its waterline.

```tsx
import type { Anchor } from '@earthkit/globe'
import { useWaveBuoyancy } from '@earthkit/water/react'
import { useFrame } from '@react-three/fiber'
import type { Object3D } from 'three'

export function useBoat(anchor: Anchor, hull: Object3D) {
  const shape = { position: [0.19, 49.71] as [number, number], headingDegrees: 90, lengthMeters: 11, beamMeters: 3.6 }
  const buoyancy = useWaveBuoyancy(shape, { draftMeters: 0.4 })
  useFrame(() => {
    const state = buoyancy?.state
    if (state === undefined || !state.ready) return
    anchor.setPosition([...shape.position, state.heightMeters], shape.headingDegrees)
    // In the anchor's frame turned to the heading: x starboard, y forward, z up.
    hull.rotation.set(state.pitchRadians, -state.rollRadians, 0)
  })
}
```

Over a lake below sea level a sample's `heightMeters` is the lake's surface; where the terrain draws land, `onWater` is
false and the sample holds the ground's level. Vanilla: `const probe = water.createProbe({ capacity: 4 })`, then
`probe.setPoints(points)` and read `probe.samples` every frame; `probe.dispose()` stops it. Without the mesh (WebGL2, high camera, no `<WaterWaveMesh />`) the sea is drawn flat
and the samples say so: sea level, normal straight up. All the probes and buoyancies of one `Water` share one small dispatch and one read-back a frame, however many boats
float.

`useWater(selector)` (vanilla `water.state`, and `earth.inspect().plugins.water`) gives the resolved values: `albedo` (linear RGB), `roughness`,
`whitecapCoverage`, `diffuseAttenuationPerMeter`, `crestTransmittance` (0 for a fixed `color`, which draws the sea as given).

### Wakes: waves that pressures make

`water.createWavePressure({ lengthMeters, widthMeters, pressurePascals, foamPerSecond })` (React `useWavePressure(options)`) presses on the sea like a hull: move it with `pressure.setPose({ position: [longitudeDegrees, latitudeDegrees],
headingDegrees })` every frame, `setOptions` to change it, `dispose` to lift it. A hull presses about ρ g × its draft
(4 kPa for 0.4 m). Its waves are solved exactly (Tessendorf's eWave, an FFT per step), so the Kelvin pattern comes out by
itself: 19.5° arms behind a slow boat, narrower at speed, curved in a turn, crossing other wakes. The mesh draws them
with foam where they break or the pressure leaves it (`foamPerSecond`, fading over 25 s), and probes and buoyancy feel
them. A buoyancy under its own pressure feels that dip too: add `pressure.staticDepthMeters` (p / ρ g, ramped) back.

- They run on a square of `WAVE_INTERACTION_LENGTH_METERS` (384 m) following the camera, 256 texels at high (sharp
  wakes from about 3 m/s), 128 at low; on the mesh only (WebGPU, below 1.5 km, not minimal). A pressure presses in over
  1.5 s, makes no waves off the square, and none run 45 s after the last one left it (no cost then, nor before the first).
- Waves of two texels, which the grid cannot draw, die within a second and three-texel ones over a few (`shortWaveKept`,
  rising as k⁸ to `WAVE_INTERACTION_SHORT_WAVE_DAMPING_PER_SECOND` at the grid's limit), and the texture is read through a cubic
  B-spline, so the wakes and their foam stay round up close rather than showing the 1.5 m texels.
- Four FFT dispatches a step and four bilinear texture reads a vertex and a pixel (`gpuTimes.interactionMilliseconds`); up to 32
  pressures (one at 0 Pa and no foam takes no slot and wakes nothing). Linear waves: no bow wave curls over. `stepInteractionGrid` is the same step on the CPU.

### Change the weather at runtime

Settings are uniforms: changing them rebuilds no shader and reloads no tile. In React, change the props. Vanilla,
`setSettings` replaces the settings, so spread the current ones:

```ts
import type { Water } from '@earthkit/water'

export function setWind(water: Water, windSpeedMetersPerSecond: number): void {
  water.setSettings({ ...water.settings, windSpeedMetersPerSecond })
}
```

### Imagery and the flat map

- Over imagery, the sea takes the water's colour (`imageryOpacity: 0`, the default), so a satellite sea's
  photographed glare and haze do not fight the sky reflection. Raise `imageryOpacity` to let the imagery show through.
- On the flat map the terrain is drawn unlit, as a map, so the sea fades to `flatMapColor` as it unrolls (default the
  `color` or the preset's colour, else `#a0c8f0`). `flatMapColor: null` keeps the imagery's own sea there.
- A stylised sea: `color` (a CSS colour; an unknown one throws) replaces the optics' colour, `roughness` the wind's. The `map` preset sets both;
  `color: null` and `roughness: null` go back to the physics.

### The optics on their own

`computeWaterOptics({ chlorophyllMilligramsPerCubicMeter, salinityPartsPerThousand })` returns `deepAlbedo`,
`diffuseAttenuationPerMeter` and `crestTransmittance` (through `WATER_CREST_THICKNESS_METERS` of water) per band, `surfaceRoughness(wind)` and `whitecapCoverage(wind)` the surface's: for a
material of your own or a legend.

## Common Mistakes

### HIGH: No water mask from the terrain source

The plugin shades only where `terrainWaterMask` is above 0. A quantized-mesh server without the `watermask` extension,
or a `QuantizedMeshSource` without a `<QuantizedMeshWaterMask />` child, or `RasterDemSource seaLevelMeters={null}`, leaves the sea as land. Check `earth.inspect()`, and
try `RasterDemSource` with its default sea level.

### HIGH: A new `Water` every render

`new Water()` in a component body (with `useInstallPlugin`) installs a new plugin each render. Use `<Water>`, or
create the plugin once.

### MEDIUM: Two water plugins

The name (`'water'`) is unique on an earth: a second `Water` throws. Give each its own `name` only to layer two (the last wins).

## Completion

- The sea shows its own colour over imagery and terrain styles, and the land is unchanged.
- Under `<Atmosphere>`, the sea reflects the sky and the sun's glint, wider in stronger wind; on the flat map it shows `flatMapColor`.
