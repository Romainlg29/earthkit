# @earthkit/globe

## 0.1.0-alpha.6

## 0.1.0-alpha.5

## 0.1.0-alpha.4

## 0.1.0-alpha.3

### Minor Changes

- 8a4b179: New shared shader helpers for render passes, the same ones the atmosphere, the translucent pass and `@earthkit/clouds` now use: `createScreenCameraNodes(camera)` (the scene camera's matrices and clip planes as uniforms), `screenViewDirection` and `viewToWorldDirection` (the ray through a pixel), `viewZFromDepth` (the depth buffer read in the renderer's depth mode, the counterpart of `depthFromViewZ`), `interleavedGradientNoise` and `henyeyGreenstein`. Rendering is unchanged.
- 9c492cb: Rain, snow and fog in `@earthkit/weather`. New settings `precipitation`, `precipitationMillimetersPerHour` and
  `fogVisibilityMeters` / `fogAltitudeMeters` / `fogScaleHeightMeters`, new `rain`, `snow` and `foggy` presets (the storm
  now rains), `drivePrecipitation` and `driveHeightFog`, and `useWeather` returns `precipitation` and `heightFog`. The new
  `Precipitation` screen effect (`@earthkit/weather/effects`, `<Precipitation>` in `@earthkit/weather/effects/react`) draws
  the rain or snow around the camera; it needs `@earthkit/postprocessing`, an optional peer.

  `@earthkit/postprocessing`: `ScreenEffect.wantsPass()` drops the pass while an effect has nothing to draw, and
  `useScreenEffect` is exported for components around effects of other packages.

  `@earthkit/globe`: `getHeightAboveEllipsoidMeters` and `getEastNorthUpAxes`, CPU helpers for effects around the camera.
  `@earthkit/clouds` uses the first instead of its own copy.

### Patch Changes

- fa8947d: Zooming no longer lags: the camera reads the terrain under the screen centre once per camera position instead of once per reader (the scale bar, the compass, the limits and the app's `getView` asked again each frame, each a raycast through the tiles), and on the flat map it reads the relief from the tiles' meshes instead of three raycasts per read.

## 0.1.0-alpha.2

## 0.1.0-alpha.1

### Minor Changes

- 8ab4f0a: `usePerformanceSample()` returns frame rate, frame times, GPU time, draw calls and memory as React state a few times a second, for an app's own performance panel; `usePerformanceMonitor()` returns the frame-loop-fed `PerformanceMonitor` without re-rendering.
- c0c51fb: `MapStyleSource.querySourceFeatures` reads any place: with `bounds` (and an optional `zoom`), it reads the source's tiles there, fetching those not loaded, rather than only the tiles drawn now, so any place of a vector, PMTiles or GeoJSON source can be queried, for data such as forests to scatter trees in. A tile that fails to load no longer fails the whole query. `createFeatureFilter` compiles a MapLibre filter expression into a test for the app's own GeoJSON features.

## 0.1.0-alpha.0

### Minor Changes

- c2a8479: New, opt-in: the haze on geometry within 256 km can come from a small precomputed volume (32 × 32 cells across the screen, 32 depth slices, refilled once per frame, after Hillaire 2020) instead of evaluating the atmosphere model for every pixel, within about 1/255 of the exact lookup on average. Turn it on with `aerialPerspectiveVolume` on `Atmosphere` and `<Atmosphere>`, or per pass with the `volume` option of `createAerialPerspective`. Also new: `AerialPerspectiveVolume` and `AtmosphereContext.getAerialPerspectiveVolume`.
- bc0833e: New `AtmosphereParameters.fromAerosol(type, visibilityMeters?, overrides?)`: haze from a measured aerosol type (`continentalClean`, `continentalAverage`, `urban`, `maritimeClean`, `desert`, after the OPAC climatology), each with its own absorption, phase asymmetry, colour (Ångström exponent), scale height and typical visibility. Urban haze greys and darkens the horizon, maritime haze is bright and nearly white, desert dust yellowish. New: `AEROSOL_TYPES`, `AerosolType`, `AerosolProperties`, and `getCornetteShanksAsymmetry` and `getCornetteShanksMeanCosine` to convert a measured asymmetry to `miePhaseAsymmetry`.
- d0921b3: Airglow: the upper air's faint light behind the stars, at a dark site's measured zenith brightness (about 22.3 V mag/arcsec²), brightening towards the horizon (van Rhijn, with Krisciunas & Schaefer's extinction) and, from orbit, a thin band along the night side's limb, fading out by day, so a moonless sky is no longer a void. `stars.airglowIntensity` (1 by default, 0 off), `Atmosphere.airglowIntensity` at run time, and `getAirglowPathKilometers` for the shell geometry on the CPU.
- f8e62bd: Faster first load, opt-in: `AtmosphereParameters.multipleScattering: 'approximated'` precomputes the light scattered more than once with Hillaire's (2020) multiple-scattering table, folded into the single-scattering pass, instead of Bruneton's iterated orders. The first generation takes about a sixth of the time (21 s to 3.6 s on SwiftShader), with the sky's luminance +0.5% at noon and +0.7% at sunset on average (1.6% and 3.2% at the 95th percentile), about a fifth brighter in deep twilight. The default, `'iterated'`, generates exactly the same textures as before; the iterated orders' scattering-density texture is now only allocated when they run.
- 066fdeb: The render pipeline dithers its output while an atmosphere is composited, so dusk and deep blue skies no longer band. Turn it off with `<Atmosphere dithering={false} />` or `EarthRenderPipeline`'s `dithering` option.
- 48b52e6: Height fog: `<Atmosphere heightFog={{ visibilityMeters, altitudeMeters, scaleHeightMeters }}>` (and `new Atmosphere({ heightFog })`, `atmosphere.heightFog.set(...)`) adds exponential fog that pools in valleys and over the sea, lit by the atmosphere's sun, sky and moonlight: white by day, orange at sunset, dark under the Moon, glowing towards the sun. Off by default, changeable at run time without recompiling. New: `HeightFog`, `HeightFogOptions`, `FOG_PHASE_ASYMMETRY`.
- f492cee: `AtmosphereParameters.higherOrderScatteringDensityAngularSamples` samples fewer directions for the third and higher scattering orders, for a faster first generation of the lookup textures: 6 is about 13% faster with the scattering 0.4% off on average, 4 about 18% faster and 1.1% off. Left unset (the default), it follows `scatteringDensityAngularSamples`, so the textures and their cache keys stay as they were.
- 6989bbb: Light shafts: `<Atmosphere lightShafts>` (`new Atmosphere({ lightShafts: true })`, or `createAerialPerspective(..., { lightShafts })`) lets the sun shadows (`earth.sunShadows`, the clouds of `@earthkit/clouds`) shade the haze as well as the ground: shafts of light converging on the sun under broken clouds, darker haze under an overcast. Off by default: twelve shadow reads per pixel, for desktop GPUs.
- b492e41: The Moon now lights the night: the moonlit sky, the haze and the ground (from the Moon's direction, with its glint on water), scaled by its phase and drawn as a dark-adapted eye sees it once the sun is well below the horizon. By day it is left out with its lookups. New: `moonlightIntensity` on `Atmosphere` and `<Atmosphere>`, `moon` in the shader illuminance (`getSunAndSkyIlluminanceNode`), `NightSky.moonDirection`, `NightSky.moonlight`, `NightSky.updateAdaptation` and `getMoonlightShare`. `Atmosphere.update` now uses its camera, to adapt the moonlight to the sun's elevation there.
- 9c38bf6: The sky now holds the Moon and stars. The Moon is placed by a low-precision ephemeris (seen from the camera, with its phase) at its physical brightness; stars are procedural by default, drawn as a dark-adapted eye sees them, and fade out as the sky brightens. New: the `stars` option of `Atmosphere` and `<Atmosphere>` (`starIntensity`, and `starMap` for an equirectangular star map instead), `Atmosphere.starIntensity`, `NightSky`, and the lunar ephemeris (`getMoonPositionECEF`, `getMoonPositionECI`, `getMoonEclipticCoordinates`, `getMoonIlluminatedFraction`, `MOON_RADIUS_KILOMETERS`).
- e45e667: The atmosphere's light now reflects the sky in glossy materials: below roughness 0.6 a surface mirrors the sky's
  radiance along its reflected direction (through the lighting model's indirect specular term, so Fresnel applies), and
  rougher surfaces get the even sky. A smooth sea turns blue overhead and pale towards the horizon. Matte materials skip
  the lookup; they gain only their small, previously missing specular share of the skylight. New:
  `AtmosphereContext.getSkyRadiance` for the sky's light along any direction from a point.
- 1b839a3: The sun's disk is drawn with limb darkening (darker and redder towards its edge, Hestroffer and Magnan's fit at each channel's wavelength, with the disk's total light unchanged), and atmospheric refraction lifts the sun, the Moon and the stars near the horizon (Bennett's formula, about 0.57° at the horizon, an approximation for observers near the ground), so the setting sun flattens and sets a few minutes later. New: `getRefractionRadians` and `removeRefraction`.
- ae2ba10: Overcast lighting: `atmosphere.sunOcclusion` (and `<Atmosphere sunOcclusion>`), 0 clear to 1 an unbroken overcast. The covered share of the sky shows the deck's underside, the haze and the sky reflections take the deck's light, the skylight on surfaces (GPU and `getSunAndSkyIlluminance` on the CPU) drops to the deck's diffuse light, and the sun's disc, the Moon, the stars and the moonlight fade, so storms no longer look sunlit. The sun's direct light on surfaces stays with the sun shadows. A camera above `atmosphere.overcastTopMeters` (default 8000) sees the sky clear. New: `OVERCAST_DIFFUSE_TRANSMITTANCE`, `DEFAULT_OVERCAST_TOP_METERS`, `getOvercastSkyIlluminance`, `AtmosphereContext.getOvercastRadiance` and `getSeenOcclusion`, and a `{ overcast: false }` option on `getSunAndSkyIlluminanceNode` for effects above the clouds.
- 108b2a4: Camera helpers: `earth.camera.follow(target)` keeps a moving marker, model or position at the centre (the user can still zoom, turn and tilt; a drag ends it), `earth.camera.orbit(point)` circles a point slowly, and `fitBounds` / `cameraForBounds` now take GeoJSON or a list of positions as well as a box (`geographicBoundsOf` gives that box, across the antimeridian too). Custom controls call `earth.camera.handleUserInput()`.
- bc47c3a: Camera limits: `<Earth cameraLimits>` and `earth.camera.setLimits` hold the camera within a minimum and maximum zoom,
  tilt and a box for the centre of the screen (MapLibre's `minZoom`, `maxZoom`, `minPitch`, `maxPitch`, `maxBounds`).
- e98455a: Sky layers, for clouds in reflections. `@earthkit/globe` adds `context.registerSkyLayer({ name, radiance })` and
  `earth.skyLayers`: materials that reflect the sky, such as a sea, read `earth.skyLayers.radiance({ positionKilometers,
direction })` and compose it over the atmosphere's sky as `sky * a + rgb`. Registering or removing a layer rebuilds the
  renderer's shaders once, so plugins can be added in either order. `@earthkit/clouds` registers its clouds as one
  (`clouds.reflectionRadiance`): the flat layer's shading along the ray, cheap per pixel, with the drawn clouds' coverage,
  wind and light.
- 855ab63: Cloud shadows. `@earthkit/globe` adds sun shadows for plugins: `context.registerSunShadow({ name, transmittance })` (and
  `earth.sunShadows`) dims the atmosphere light's direct sunlight per pixel on every material it shades, terrain, sea and
  models alike. `@earthkit/clouds` uses it to shade the ground under its clouds, offset by the sun's slant and drifting with
  the wind, with a coverage map too. The new `shadows` setting (default true) turns it off.
- 74f8a91: `draw.setSource(geoJsonSource)` (or `new Draw({ source })`) edits a GeoJSON source in place: Draw holds the source's own
  features, with no second copy, writes each change back with `updateData` on release, and hides the feature it edits from
  the source's tiles meanwhile. New `GeoJsonSource.setHiddenFeatureIds`: leaves features out of the tiles while they stay
  in the data, redrawing only around them, with no tiling again. A tap in the select mode now projects only the features
  near it, so selecting stays fast in large data sets.
- 8c6e8ee: First release under the `@earthkit` scope: `react-three-earth` is now `@earthkit/globe` (vanilla at the root,
  React at `@earthkit/globe/react`) and `react-three-earth-draw` is now `@earthkit/draw`.
- 26e6f3a: `GeoJsonSource.updateData` on an unclustered source no longer cuts the whole source again in the tile worker: the
  features changed since the last full cut are cut on their own, in a second index drawn over the first, and the whole
  data is cut again once the changed and removed features pass an eighth of it (and 256). One feature changed in 50,000
  polygons now takes under a millisecond in the worker instead of about 300 ms. Changed features draw above the others
  until the next full cut; with `generateId` they keep their ids, and new ones get ids after the base's.
- 12a1712: `Imagery.screenClip` (and `<Imagery screenClip>`): keep a layer, with a map style's labels and 3D buildings, to one side of a line across the canvas, for split and swipe views. `<Imagery ref>` gives the vanilla layer.
- f2e8e07: CSS hooks renamed from `react-three-earth-*` to `earthkit-*` (classes and CSS variables). The library now finds markers,
  popups and controls by data attributes (`data-earthkit-marker`, `-popup`, `-markers`, `-controls`), so `Controls` has
  no class of its own and `CONTROLS_CLASS_NAME` is replaced by `CONTROLS_ATTRIBUTE`. New `defaultOverlayStyles: false`
  on the Earth (and `<Earth>`) turns off the built-in marker and popup look for apps that bring their own CSS.
- bc47c3a: Map styles draw `fill-translate`, `line-translate` and `circle-translate` (queries follow them), the `fill-sort-key`,
  `line-sort-key` and `circle-sort-key` layout properties, and `line-blur` and `circle-blur`.
- 8fd8955: Terrain shadings: plugins change how the terrain is shaded above the imagery with `context.registerTerrainShading({ name, order, shade })` (or `earth.terrainShadings.register`). Each shading reads the material's colour, roughness, metalness, normal and emission as the shadings before it left them and returns the slots it changes, so a plugin's look composes with `createMaterial`, terrain styles and imagery. Registering or removing one rebuilds the loaded tiles' shaders without reloading them; `earth.inspect().terrainShadings` lists them.
- e09a9b4: Terrain materials can colour the ground by itself: new TSL nodes `terrainElevationMeters`, `terrainSlopeDegrees`,
  `terrainSlopeRadians`, `terrainSlopePercent`, `terrainAspectDegrees`, `terrainAspectRadians` and
  `terrainNormalEastNorthUp`, read from a `terrainSurface` attribute every terrain tile now carries. Imagery blends
  over the `colorNode` a `createMaterial` factory sets instead of replacing it, so a globe with no imagery can have a
  stylised look.
- be1d4d9: `terrainWaterLevelMeters`: a TSL node for the water's surface where `terrainWaterMask` says water, in metres above the
  ellipsoid: the source's sea level for `RasterDemSource`, the terrain's height under a quantized mesh's mask. For
  anything drawn on the water, as the terrain's drawn height is the seafloor's where the source draws it.
- 8a6d2b2: Water on the terrain: `terrainWaterMask`, a TSL node that is 1 on sea and lakes and 0 on land, from the terrain source
  (the quantized-mesh `watermask` extension, now kept instead of dropped, or heights at or below `RasterDemSource`'s new
  `seaLevelMeters`). `RasterDemSource` gains `flattenBelowSeaLevel`, which draws bathymetry (Terrarium) at sea level while
  `terrainElevationMeters` keeps the true depth. `QuantizedMeshSource` gains `waterMask` to skip the mask. Terrain style
  expressions read the mask as `['water']`.
- ce99b6d: The sea reflects the clouds. The atmosphere's light composes the sky layers (`earth.skyLayers`, such as `@earthkit/clouds`) over the sky it mirrors on glossy materials, as `sky * a + rgb`, so `@earthkit/water`'s wave mesh and terrain sea show broken cloud instead of a clear blue: one lookup per glossy pixel, skipped where the mirror ray points into the ground. `AtmosphereLight.skyLayers` is set by the `Earth`, as `sunShadows` is.
- 52c976d: Water: the sea mesh reads the ground under it from a map of the terrain drawn from above (a depth cache), so it draws only over water and at the water's own level, the height of its nearest shore (found by a jump flood on the GPU): lakes below sea level, a terrain whose sea sits on the geoid or over a drawn seafloor, polders and low coasts come out right. Its waves flatten at the shore and, with `depthFromElevation`, calm where they would break in the shallows, with the seafloor showing through. Probes report the water's level and whether the point is on land (`onWater`).

  Globe: `terrain.renderTiles(renderer, camera, target, material, clearColor)` draws the terrain's tiles alone with one node material, for a plugin's own view of the ground; tile meshes sit on `TERRAIN_LAYER`.

- ce8ef3d: Water: under WebGPU the waves are simulated in compute shaders (`WaveComputeField`), at no CPU cost, and draw foam on the crests that break: the Jacobian of the choppy displacement, thresholded so the foam covers the whitecap share (Monahan) and giving way to an even pallor where the waves fade out. WebGL2 keeps the CPU simulation. `WaveField` now writes every cascade into one array texture (`field.texture`, `cascade.slopes`). Globe: `PluginFrame.renderer`, the renderer drawing the frame, for a plugin's own GPU work.
- c406142: New package `@earthkit/water`: a physically based sea as a plugin (`new Water()`, `<Water>` from `@earthkit/water/react`). Wherever the terrain is water, it shades over the imagery and terrain styles: the colour from the water's optics (seawater, phytoplankton and dissolved matter absorption and scattering, from `chlorophyllMilligramsPerCubicMeter` and `salinityPartsPerThousand`), the gloss from the wind after Cox & Munk (so under `<Atmosphere>` the sea mirrors the sky and the glint widens with the wind), whitecaps after Monahan, the seafloor through shallow water (`depthFromElevation`), and a map colour on the flat map. Presets: `map`, `calm`, `breeze`, `open-ocean`, `storm`, `coastal`. Settings update uniforms only.

  `@earthkit/globe` exports `terrainFlatMorph`, 0 on the globe and 1 on the flat map, for terrain shadings that fade to a map colour.

- f0208e1: Water: under WebGPU, a displaced sea mesh near the camera (geometry clipmaps, finest at the camera's feet, morphing between rings, flattening into the terrain's sea at its edge), moved by the waves' height and choppy displacement computed on the GPU (`waveMesh`, default true). Wave probes sample the sea as the mesh draws it, on the GPU with an asynchronous readback, to float a boat (`water.createProbe()`, `useWaveProbe` in React). The waves are seeded (`waveSeed`), and `waveSurface.timeSeconds` can be set to show the same sea on several WebGPU clients.

  Globe: terrain shadings get a `mask` slot (`NodeMaterial.maskNode`), to discard the ground where a plugin draws geometry of its own.

### Patch Changes

- be1177b: Fix an occasional crash in `earth:update` (a bare `Error` from `setRegionVisible`): 3DTilesRenderer's overlay plugin
  can report a tile hidden whose showing it never counted, and its overlay threw. The imagery, map style and draped
  overlays now drop that unmatched hide.
- 2737a70: Export `HEIGHT_OFFSET_ATTRIBUTE`, the name of the terrain tile attribute holding each vertex's height as a vector (what exaggeration scales), for plugins that place objects on the terrain.
- ce82f7e: `Terrain.renderTiles` walks only the terrain's tiles, not the whole scene, so the sea's depth cache no longer pays for every label, building and marker when it refreshes; the water's adaptive quality steps down below 50 frames a second instead of 30.
- 5c3a3e6: Custom vector layer modules load under webpack too: the worker's URL import carries `webpackIgnore`, so webpack (and Next.js with webpack) leaves it to the browser instead of turning it into a context module.
