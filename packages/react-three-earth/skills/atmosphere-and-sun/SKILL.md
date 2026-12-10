---
name: atmosphere-and-sun
description: >
  Use when adding or tuning the sky, sunlight, haze, time of day or exposure of an earthkit globe:
  the Atmosphere component or class, the date that drives the sun, brightness and tone mapping, hazier or
  clearer air, another planet's atmosphere, combining the atmosphere with your own post-processing,
  shading the sunlight from a plugin (registerSunShadow: clouds, smoke), or waiting for the atmosphere to be ready.
metadata:
  purpose: 'Explains the physically based atmosphere (Bruneton 2017 precomputed scattering), its lifecycle, the sun ephemeris, exposure, parameters, render-pipeline ownership and the screen helpers for render passes (createScreenCameraNodes, screenViewDirection, viewToWorldDirection, viewZFromDepth, interleavedGradientNoise, henyeyGreenstein, getHeightAboveEllipsoidMeters, getEastNorthUpAxes).'
  type: core
  library: '@earthkit/globe'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/Atmosphere.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/react/Atmosphere.tsx'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/atmosphere/AtmosphereTextureFile.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/atmosphere/StandInSky.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/EarthRenderPipeline.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/screenNodes.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/sceneNodes.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/react/RenderPipeline.tsx'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/atmosphere/AtmosphereParameters.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/atmosphere/air.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/atmosphere/HeightFog.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/atmosphere/ephemeris.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/atmosphere/NightSky.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/atmosphere/AerialPerspectiveNode.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/atmosphere/AtmosphereLight.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/plugins/sunShadows.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/atmosphere/refraction.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/atmosphere/AtmosphereLight.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/TranslucentPass.ts'
  - 'Romainlg29/earthkit:docs/spike/SPIKE.md'
requires:
  - getting-started
---

# Atmosphere and sun

Read `getting-started` first. The atmosphere is the library's own port of Bruneton's precomputed
atmospheric scattering (2017). It provides three things:

- a sun light (a `DirectionalLight`) that lights stock `MeshStandardNodeMaterial`s with attenuated
  sunlight, sky irradiance as ambient, and the sky's reflection: below roughness 0.6 a surface mirrors the sky along
  its reflected direction (a smooth sea turns blue overhead, pale towards the horizon, orange at sunset), fading to the
  even sky above. A draw whose roughness is 0.6 or more everywhere (the default terrain, roughness 1) skips that
  lookup; where glossy and matte pixels meet (a coast), the GPU pays for it on both. A material whose `roughnessNode` is
  a constant of 0.6 or more (`float(1)`, as on the default terrain and buildings) leaves it out of its shader entirely,
  which keeps the clouds' lookup out too; a `roughness` property or computed node keeps it, as it may change. With a sky layer installed
  (`earth.skyLayers`: `@earthkit/clouds`), the mirrored sky shows it too, as `sky * a + rgb`: one read of the sky
  layer map (`atmosphere.context.skyLayerMap`, drawn each frame) per glossy pixel, skipped for rays into the ground,
- a post-processing node that draws the sky and sun and hazes distant geometry (aerial perspective). With
  `aerialPerspectiveVolume` (`<Atmosphere aerialPerspectiveVolume />`, read at mount; off by default), geometry within
  256 km reads its haze from a 32 × 32 × 32 volume refilled once per frame (Hillaire 2020) instead of the full model per
  pixel, within about 1/255 of the exact result: try it where the atmosphere pass is the bottleneck,
- a solar ephemeris: the sun's direction is computed from `<EarthProvider date>`. The disk is drawn with limb darkening (darker
  and redder towards its edge), and the sun, the Moon and the stars are lifted by refraction near the horizon (about half
  a degree there, flattening the setting sun): they show slightly before they rise and after they set by the ephemeris.
  The sunlight on the ground follows the true sun.

Lookup textures are generated on the GPU at startup, within a GPU-time budget per frame
(`generationBudgetMillisecondsPerFrame`, default 4 ms), and cached in IndexedDB so later page loads with
the same parameters skip generation (`cache={false}` turns it off). Until they are ready, the stand-in sky
draws an approximate sky (`standInSky={false}`: neutral sunlight and no sky). No network request is made.

## Core Patterns

### Set the time of day

```tsx
import { Atmosphere, Earth, EarthProvider } from '@earthkit/globe/react'
import { Canvas } from '@react-three/fiber'

export function Sunset() { // 16:00 in Tokyo on 22 November: low sun in the south-west
  return (
    <EarthProvider date={new Date('2026-11-22T07:00:00Z')}>
      <Canvas>
        <Earth><Atmosphere /></Earth>
      </Canvas>
    </EarthProvider>
  )
}
```

`date` defaults to the time of mount and does not advance on its own. To animate time, change the prop, or
assign `earth.date = new Date(...)` in a frame callback; the sun is re-aimed every frame, at almost no cost.

```tsx
import { useEarthFrame } from '@earthkit/globe/react'

export function FastClock() {
  useEarthFrame((earth, deltaSeconds) => {
    earth.date = new Date(earth.date.getTime() + deltaSeconds * 600_000)
  })
  return null
}
```

### Stars and the Moon

The sky behind the atmosphere holds the Moon and stars, placed for `date` with no setup. The Moon (low-precision
ephemeris, about 0.3°, with its parallax seen from the camera) is lit by the sun with its phase (Lommel–Seeliger
reflectance, so the full Moon has no dark limb) at its physical brightness: faint by day, clear at night. Stars are
drawn as a dark-adapted eye sees them (far brighter than their physical light, which would not show at a daylight
exposure) and fade out as the sky behind them brightens. They are procedural by default; pass a star map to draw a
real sky instead: an equirectangular texture in right ascension and declination, loaded by the app, in the NASA SVS
star map orientation (right ascension 0 at the centre, increasing to the left, north at the top).

```tsx
import { Atmosphere } from '@earthkit/globe/react'
import type { Texture } from 'three'

export function StarrySky({ starMap }: { starMap: Texture | undefined }) {
  // The map is read once, at mount: mount the atmosphere after the texture has loaded, or remount it with a key.
  // starIntensity: 1 by default, 0 hides the stars; changeable at any time.
  return <Atmosphere key={starMap?.uuid ?? 'procedural'} stars={{ starIntensity: 1.5, starMap }} />
}
```

Behind the stars, the airglow (the upper air's own faint light, at the brightness a dark site measures, about 22.3
magnitudes per square arcsecond at the zenith) keeps a moonless sky from being a void: a dim greenish floor that
brightens about three times towards the horizon (Krisciunas & Schaefer's extinction model) and, from orbit,
a thin band along the night side's limb; it fades out by day and in twilight. It is drawn
with the stars' gain, so it stays faint next to them. `stars={{ airglowIntensity }}` scales it (1 by default, 0 off),
`atmosphere.airglowIntensity` at run time.

At night the Moon also lights the scene: the sky turns a deep moonlit blue, the haze glows faintly and the ground is
lit from the Moon's direction (with its glint on water), all scaled by its phase. Moonlight is drawn far brighter than
its physical light (about 2.5 millionths of sunlight at full moon) once the sun is 12° below the horizon at the camera,
as a dark-adapted eye sees it: the full moon lights the ground at about 1% of daylight. By day it is left out, and so
are its lookups. `moonlightIntensity` scales it (0 turns it off); it can change at any time.

```tsx
import { Atmosphere } from '@earthkit/globe/react'

export function DarkNights() {
  return <Atmosphere moonlightIntensity={0.5} />
}
```

Vanilla: `new Atmosphere({ stars: { starIntensity, starMap, airglowIntensity }, moonlightIntensity })`, then
`atmosphere.starIntensity`, `atmosphere.airglowIntensity` and `atmosphere.moonlightIntensity` at run time. `Atmosphere.update(camera, date)` adapts the moonlight to the sun's
elevation at that camera, so pass the rendered camera. In shaders, `getSunAndSkyIlluminanceNode` returns `moon`
(moonlight on a surface facing `NightSky.moonDirection`) beside `sun`, with the moonlit sky inside `sky`; the CPU
`getSunAndSkyIlluminance` leaves the moonlight out.
The Moon's position, lit fraction and light are on the CPU too: `getMoonPositionECEF(date)` (kilometres),
`getMoonIlluminatedFraction(date)` and `getMoonlightShare(phaseAngleRadians, distanceKilometers)`.

### Adjust brightness

`<Atmosphere exposure={10} />` (10 is the default) sets AgX tone mapping and `renderer.toneMappingExposure` (restored on
unmount). Luminance is scaled so sunlight at the top of the atmosphere is about 1.5: about 10 suits
daylight, raise it towards 20 to 40 at dusk. Vanilla: set `renderer.toneMapping = AgXToneMapping` and
`renderer.toneMappingExposure` yourself.

The pipeline dithers its output by default (half an 8-bit step of noise after tone mapping) so that dusk and deep blue
skies do not band. Turn it off with `<RenderPipeline dithering={false}>` or `new EarthRenderPipeline(earth, { atmosphere,
dithering: false })`, for example for pixel-exact screenshot comparisons.

### Change the air (haze, other planets)

```tsx
import { AtmosphereParameters } from '@earthkit/globe/atmosphere'
import { Atmosphere } from '@earthkit/globe/react'
import { Vector3 } from 'three'
import { useMemo } from 'react'

export function HazyAtmosphere() {
  const parameters = useMemo(
    () =>
      AtmosphereParameters.create({
        mieScatteringPerMeter: new Vector3(12e-6, 12e-6, 12e-6),
        mieExtinctionPerMeter: new Vector3(13.3e-6, 13.3e-6, 13.3e-6),
        mieScaleHeightMeters: 1600,
      }),
    [],
  )
  return <Atmosphere parameters={parameters} />
}
```

For realistic haze without picking coefficients, start from a measured aerosol type:
`AtmosphereParameters.fromAerosol('urban')` (also `'continentalClean'`, `'continentalAverage'`, `'maritimeClean'`,
`'desert'`) sets the haze's absorption, phase asymmetry, colour and scale height, at the type's typical visibility; pass
a visibility in metres to change the amount (`fromAerosol('maritimeClean', 20_000)`) and overrides third. Urban haze
absorbs (greyer, darker horizon), maritime haze is bright and nearly white, desert dust yellowish.
`AtmosphereParameters.fromVisibility(visibilityMeters)` sets only the amount, with continental optics. The types'
values are in `AEROSOL_TYPES`; their asymmetry is a measured mean scattering cosine, which
`getCornetteShanksAsymmetry` converts to the model's `miePhaseAsymmetry` (the Cornette-Shanks parameter; 0.71 measured is
about 0.65).

Fields are SI and documented in `AtmosphereParameters` (`rayleighScatteringPerMeter`,
`ozoneAbsorptionPerMeter`, `groundAlbedo`, `bottomRadiusMeters`, `scatteringOrders`,
`textureSizesTexels`...). The constructor takes no arguments: use `AtmosphereParameters.create({...})`.
A new haze (`fromVisibility`, `fromAerosol`) applies live: new `parameters` on `<Atmosphere>`, or `atmosphere.setParameters(p)`,
load the textures aside while the old sky stays, then swap them in one frame; no shader compiles. Other fields are compiled in: remount with a React `key` for them.

The lookup textures precompute the light scattered more than once with Hillaire's (2020) multiple-scattering table by
default (`multipleScattering: 'approximated'`), as Unreal's sky does: a first generation takes 2 to 3 s on a desktop GPU.
`AtmosphereParameters.create({ multipleScattering: 'iterated' })` precomputes Bruneton's orders one by one instead, the
reference sky, at three to six times the first generation's time (8 to 9 s on the same GPU; the IndexedDB cache makes
later loads fast either way). The approximated sky's luminance is +0.5% at noon and +0.7% at sunset on average (1.6% and
3.2% at the 95th percentile); in deep twilight (sun 5° below the horizon), the dim sky comes out about a fifth brighter. The skylight on the ground is a little
bluer (blue +5 to 7% by day), which tints distant haze by a few levels.
Use `'iterated'` when that twilight matters more than the first start.

With `'iterated'`, sampling fewer directions for the third and higher scattering orders speeds it up:
`higherOrderScatteringDensityAngularSamples: 6` is about 13% faster with the sky's light 0.4% off on average; 4 is about
18% faster and 1.1% off. Left unset it samples as many directions as `scatteringDensityAngularSamples`.

```ts
import { Atmosphere } from '@earthkit/globe'
import { AtmosphereParameters } from '@earthkit/globe/atmosphere'

const atmosphere = new Atmosphere({ parameters: AtmosphereParameters.create({ multipleScattering: 'iterated' }) })
```

### Fog in valleys and over the sea

```tsx
import { Atmosphere } from '@earthkit/globe/react'

export function ValleyFog() {
  // Visibility 300 m at the valley floor (400 m), thinning by a factor e every 80 m above it.
  return <Atmosphere heightFog={{ visibilityMeters: 300, altitudeMeters: 400, scaleHeightMeters: 80 }} />
}
```

`heightFog` is exponential height fog lit by the atmosphere: white by day, orange at sunset, dark blue under the Moon,
glowing towards the sun. It is denser below `altitudeMeters` (up to 20 times, `FOG_MAXIMUM_DEPTH_SCALE_HEIGHTS`), so it
fills deeper valleys and leaves the ridges clear. `altitudeMeters` is above the ellipsoid, not sea level: for fog on the
sea, add the local geoid offset (up to about ±100 m) that your terrain's heights leave out.
Under 1000 m of visibility is fog, a few kilometres mist; a scale height of 50 to 200 m keeps it in the valleys, a
kilometre or more makes a hazy layer. Off by default; its props change at run time without recompiling. Vanilla:
`new Atmosphere({ heightFog: {...} })` and `atmosphere.heightFog.set({ visibilityMeters: 500 })` (`set` resets the
fields it is not given; `set({})` turns it off). It covers the depth-writing scene and the sky, like the haze. Off, it
costs one branch per pixel; on, about two lookups and a short loop per pixel, `aerialPerspectiveVolume` or not.
`atmosphere.context.heightFog.getFog(context, cameraNodes, direction, distanceKilometers)` gives its transmittance and
light for an effect of your own.

### Overcast and storms

`atmosphere.sunOcclusion` (0 clear, the default, to 1 an unbroken overcast) tells the atmosphere how much of the sky
clouds cover. The covered share of the sky shows the deck's underside, the haze and the sky reflections take the deck's
light, the skylight on surfaces drops to the deck's diffuse light (`OVERCAST_DIFFUSE_TRANSMITTANCE`, a quarter of the
sun, Moon and sky light above it), and the sun's disc, the Moon, the stars and the moonlight fade. The sun's direct
light on surfaces is left to the sun shadows, which know where the clouds are. A camera above the deck's top
(`atmosphere.overcastTopMeters`, default 8000) sees the sky clear again, while the ground under it stays overcast.

`@earthkit/clouds` sets both from its cover while installed: leave the prop unset then. Without it, set it yourself (a
uniform, so any time), and give the ground a sun shadow too or it stays sunlit:

```tsx
import { Atmosphere } from '@earthkit/globe/react'

export function GreyDay() {
  // Unsetting the prop later returns the sky to clear.
  return <Atmosphere sunOcclusion={0.9} />
}
```

Effects drawn above the clouds (the clouds' own tops) light themselves with
`atmosphere.getSunAndSkyIlluminanceNode(position, normal, { overcast: false })`, which the overcast leaves alone.

### Wait for the atmosphere

```ts
import { Atmosphere } from '@earthkit/globe'
import type { WebGPURenderer } from 'three/webgpu'

export async function startAtmosphere(renderer: WebGPURenderer) {
  const atmosphere = new Atmosphere()
  atmosphere.install(renderer)
  const ready = await atmosphere.ready // true when generated, false if disposed or failed
  console.log(ready, atmosphere.generationTimeMilliseconds)
  return atmosphere
}
```

From anywhere, `earth.inspect().atmosphere` is `{ ready, generationTimeMilliseconds }`, or null without
an atmosphere. Tests should wait for `ready === true` before taking screenshots.

### Skip generation on first visits (precomputed textures)

Opt-in. Export the lookup textures once with your app's parameters, host the file with the app, and every first visit
downloads it (about 3 MB, gzipped by the export) instead of generating (2 to 3 s on a desktop GPU, longer on a phone):

```ts
import { Atmosphere } from '@earthkit/globe'

// Once, in development, with the parameters the app uses: saves atmosphere.bin.gz.
export async function saveAtmosphereTextures(atmosphere: Atmosphere) {
  const file = await atmosphere.exportTextures() // waits for `ready`
  const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([file])), download: 'atmosphere.bin.gz' })
  link.click()
}

// Then: fetched when generation would start (unless IndexedDB holds the textures), uploaded instead of generated.
export const atmosphere = new Atmosphere({ precomputedTextures: '/atmosphere.bin.gz' })
```

In React, `<Atmosphere precomputedTextures="/atmosphere.bin.gz" />`; `useAtmosphere().exportTextures()` exports. A file
serves only the parameters it was made with and this version of the library: for others (or a failed download) the
textures generate as before, with a warning, so re-export after changing `parameters` or upgrading. `loadedFromPrecomputed`
tells which happened. The textures are cached in IndexedDB as usual, so later visits skip the download too.

With the default parameters there is nothing to export: `@earthkit/baked-atmosphere` ships the file
(`<Atmosphere precomputedTextures={bakedAtmosphereTexturesUrl} />`, see its use-baked-atmosphere skill). Load the textures again with other options by `atmosphere.reload({ precomputedTextures, cache })` (`useAtmosphere().reload`), not a remount with a `key`:
a remount compiles every lit shader again and stalls the frame; `reload` loads them aside and swaps them in (`keepSky: false` refills in place), no lit shader compiles.

### Show a sky from the first frame (stand-in sky)

On by default. Until the lookup textures are ready, the stand-in sky draws an approximate sky and haze, computed on the CPU in a few milliseconds (single scattering from the same
parameters, refilled as the camera climbs or the sun moves), then fades it and the terrain's lighting into the real ones
over `STAND_IN_SKY_FADE_MILLISECONDS` once the textures are ready. It pairs with precomputed textures and the cache:
when they make the textures ready within a quarter of a second of the first frame, the real sky replaces the stand-in
at once, without a fade.

```ts
import { Atmosphere } from '@earthkit/globe'

// Turned off: the scene shows unhazed over the canvas's clear colour until the textures are ready.
export const atmosphere = new Atmosphere({ standInSky: false })
```

In React, `<Atmosphere standInSky={false} />`. Built at construction (a branch in the sky's and the lit materials' shaders);
once built, `atmosphere.standInSky` (or the prop) turns it off and on without a compile. It is a little darker than the real sky by day and much darker at twilight, since it leaves out the light
scattered more than once; the ground where tiles have not loaded shows in a flat grey-brown. `Atmosphere.update` returns
true while it fades, so a host with its own frame loop renders until it ends (`Earth` does this itself). Once the
textures are ready it costs only a slightly larger shader (a skipped branch) and one `mix` per lit fragment.

### Combine with your own post-processing

`<RenderPipeline>` runs an `EarthRenderPipeline` inside R3F's `useRenderPipeline`; an `<Atmosphere>` inside it is composited, and screen effects inside it register their passes. It builds the output in three
stages: `scene` (the scene colour) → `radiance` (after aerial perspective and the sky, linear HDR) →
`display` (tone-mapped; the built-in FXAA runs last here). The easiest way to add an effect is a render
pass in a plugin (`context.registerRenderPass`, see the write-a-plugin skill): it joins the
pipeline, and the output is rebuilt once, not per frame.

A pass that needs the pixel's ray or the scene's distance builds it from the shared screen helpers, the same ones
the atmosphere, the translucent pass and `@earthkit/clouds` use, so it lines up with the sky and the haze exactly:

```ts
import { createScreenCameraNodes, interleavedGradientNoise, screenViewDirection, viewToWorldDirection, viewZFromDepth } from '@earthkit/globe/nodes'
import type { RenderPassDefinition } from '@earthkit/globe/plugin'
import { screenUV, vec4 } from 'three/tsl'

export const distanceTint: RenderPassDefinition = {
  name: 'distance-tint',
  stage: 'radiance',
  build: ({ color, depth, camera }) => {
    // The scene camera's matrices: three's `cameraWorldMatrix` is the fullscreen pass's own camera here.
    const screenCamera = createScreenCameraNodes(camera)
    const viewDirection = screenViewDirection(screenUV, screenCamera.projectionMatrixInverse)
    const worldDirection = viewToWorldDirection(viewDirection, screenCamera.worldMatrix) // ECEF axes, unit
    const distanceMeters = viewZFromDepth(depth, screenCamera.near, screenCamera.far).div(viewDirection.z)
    const tint = distanceMeters.div(50_000).clamp(0, 1).mul(worldDirection.z.abs()).add(interleavedGradientNoise().mul(0.01))
    return vec4(color.rgb.mul(tint.oneMinus()), color.a)
  },
}
```

`viewZFromDepth` follows the renderer's depth mode (logarithmic, reversed or standard), the counterpart of
`depthFromViewZ`. `interleavedGradientNoise(offset?)` jitters samples per pixel without a texture, and
`henyeyGreenstein(cosine, asymmetry)` is the droplets' phase function the height fog and the clouds share.
On the CPU, `getHeightAboveEllipsoidMeters(position)` and `getEastNorthUpAxes(position, east, north, up)` give the
camera's height and its local axes, for an effect that fades with height or moves with the wind.

Vanilla, attach an `EarthRenderPipeline` to your own three `RenderPipeline`:

```ts
import { EarthRenderPipeline } from '@earthkit/globe/rendering'
import { type Atmosphere, type Earth } from '@earthkit/globe'
import type { Camera, Scene } from 'three'
import { pass } from 'three/tsl'
import { RenderPipeline, type WebGPURenderer } from 'three/webgpu'

export function createPipeline(renderer: WebGPURenderer, scene: Scene, camera: Camera, earth: Earth, atmosphere: Atmosphere) {
  const renderPipeline = new RenderPipeline(renderer)
  const earthPipeline = new EarthRenderPipeline(earth, { atmosphere, antialiasing: 'fxaa' })
  earthPipeline.attach(renderPipeline, pass(scene, camera), camera) // render with renderPipeline.render()
  return { renderPipeline, earthPipeline } // earthPipeline.dispose() when done
}
```

To compose the atmosphere into a pipeline of your own (for example @aeronautic/core's `volume_pass`), leave out
`<RenderPipeline>` (an `<Atmosphere>` outside one is not composited), set R3F's pipeline output yourself and build from `useAtmosphere()` with `createAerialPerspective` or
`createBackdropNode`; `new EarthRenderPipeline(earth, { atmosphere }).buildOutput({ color, depth, camera, scene })`
gives the staged output with plugin passes included.

### Shade the sunlight from a plugin

The atmosphere lights the terrain, the sea and lit models with its own light (`atmosphere.light`): the sun through the
air, plus the sky's diffuse light. A plugin dims the sun's direct part with `context.registerSunShadow`: the earth draws
every registered shadow's `transmittance` into the atmosphere's sun shadow map each frame (two cascades around the camera,
`atmosphere.context.sunShadowMap`), and the light multiplies the sun by the map on every material it shades. `@earthkit/clouds`
casts its cloud shadows this way (its `clouds` skill).

With `<Atmosphere lightShafts>` (`new Atmosphere({ lightShafts: true })`, read once) the map also shades the haze: twelve
jittered points along each pixel's ray, within 40 km, so broken clouds at a low sun draw shafts converging on the sun and
an overcast darkens the haze. Only the sun's single scattering is shaded, air beyond 40 km counts as sunlit (the shafts
fade out over about 20 km up), and edges against the sky and the fog are not shaded. Off by default: for desktop GPUs.

```ts
import { PLUGIN_API_VERSION, type EarthPlugin } from '@earthkit/globe/plugin'
import { Vector3 } from 'three'
import { float, smoothstep, uniform } from 'three/tsl'
import type { Node } from 'three/webgpu'

// A smoke plume's shadow: 30 % of the sun within 20 km of a point (ECEF, kilometres), all of it beyond 40 km.
const centreKilometers = uniform(new Vector3(4000, 0, 4900))
export const smokeShadow: EarthPlugin = {
  name: 'smoke-shadow',
  apiVersion: PLUGIN_API_VERSION,
  install(context) {
    context.registerSunShadow({
      name: 'smoke-shadow',
      transmittance: ({ positionKilometers }) => smoothstep(20, 40, positionKilometers.distance(centreKilometers)).max(float(0.3)) as unknown as Node<'float'>,
    })
  },
}
```

`transmittance` gets a point's ECEF position in kilometres (under every caster: the map evaluates one ray towards the
sun per texel), the light's direction and the map's texel size (`pixelSizeKilometers`, to skip finer detail). Animate it
through uniforms. Registering or removing a shadow recompiles only the map's own pass, in the background (the last shadows stay shown meanwhile). With `topAltitudeMeters` (the casters' top, a number or a function) points above are sunlit. The sky's diffuse light is not dimmed. Read the map in your own material with `atmosphere.context.sunShadowMap.transmittance(positionKilometers, altitudeKilometers)`.

## Common Mistakes

### HIGH: Two components setting the render pipeline

`<RenderPipeline>` owns R3F's render pipeline output through `useRenderPipeline`. Another component that
also calls `useRenderPipeline` replaces the sky (R3F warns that more than one component configures it).
Register effects as render passes instead (screen effects inside `<RenderPipeline>`), or leave `<RenderPipeline>` out and build the
one pipeline yourself. Without `<RenderPipeline>` R3F renders the scene directly and no plugin render pass runs.

### HIGH: Passing the post-processing camera to `createAerialPerspective`

Pass the scene camera. Inside a post-processing pass the renderer's camera is the full-screen quad's, so
every sky ray points the wrong way and the sky shows the ground colour.

### HIGH: Removing the lights' replacement

With `<Atmosphere>` removed, nothing lights the terrain and it renders black. Add `<ambientLight>` and
`<directionalLight>` in that case.

### MEDIUM: `scene.environment` set under `<Atmosphere>`

The atmosphere's light already gives physically based materials the sky's reflection. An environment map adds its own
on top, so glossy surfaces reflect twice. Leave `scene.environment` unset, or set `envMapIntensity` to 0 on materials that
should reflect only the sky.

### MEDIUM: No `reversedDepthBuffer`

Haze bands on distant terrain seen from orbit, and a one-time warning. Create the renderer with
`reversedDepthBuffer: true` (or a logarithmic depth buffer).

### MEDIUM: Screenshots taken before `ready`

The first frames show the approximate stand-in sky, not the real one. On a CPU rasteriser (SwiftShader in automated browser tests) paced generation takes minutes, so
tests pass `generationBudgetMillisecondsPerFrame={Infinity}`; on a real GPU it is much shorter. Wait for `ready`.

### MEDIUM: Expecting haze on objects that write no depth

The aerial perspective hazes a pixel by its depth. Transparent meshes and screen labels write none: over the ground
they take the ground's haze, and against the sky they are drawn over it, unhazed but for their edges, so a
see-through face crossing the horizon changes shade along it. Put see-through solids on `TRANSLUCENT_LAYER` instead:
they are drawn after the atmosphere, hazed at their own distance and hidden behind nearer ground.

```ts
import { TRANSLUCENT_LAYER, TRANSLUCENT_RENDER_PASS_NAME } from '@earthkit/globe/rendering'
import { type Earth } from '@earthkit/globe'
import { Mesh, type BufferGeometry } from 'three'
import { MeshStandardNodeMaterial } from 'three/webgpu'

function addGlassBox(earth: Earth, geometry: BufferGeometry): { update(): void; remove(): void } {
  const release = earth.renderPasses.retainTranslucentPass() // the pass runs while held (with an atmosphere)
  const mesh = new Mesh(geometry, new MeshStandardNodeMaterial({ transparent: true, opacity: 0.6, depthWrite: false }))
  earth.add(mesh)
  return {
    // Every frame: on the layer only while a pipeline draws it, or apps composing their own never see the box.
    update: () => void mesh.layers.set(earth.renderPasses.isBuilt(TRANSLUCENT_RENDER_PASS_NAME) ? TRANSLUCENT_LAYER : 0),
    remove: () => {
      mesh.removeFromParent()
      release()
    },
  }
}
```

The pass runs in an `EarthRenderPipeline` attached with the scene pass (`<RenderPipeline>` hosts one; vanilla apps call `attach(renderPipeline, scenePass, camera)`, or give `buildOutput` the `scene`). Lights the camera sees light the layer; faces behind faces still blend. Other effects can haze themselves with `createAerialPerspectiveAlongRay`. A `scene.background` colour covers the sky: leave it unset with an atmosphere.

## Completion

- Sky pixels are blue in daylight, terrain far away is hazed, and the console has no warnings.
- `earth.inspect().atmosphere.ready` is true.
- Not available yet: stars, moon, shadow length. Clouds come from `@earthkit/clouds` (its `clouds` skill).
