---
name: clouds
description: >
  Use when an earthkit globe needs clouds or weather in the sky: a cloud layer over the whole globe with no data,
  partly cloudy to overcast (coverage), cloud height and thickness, clouds drifting with the wind, clouds lit by the
  atmosphere's sun at sunset and hazed with distance, seen from orbit, from a plane above them or from the ground
  under them, flying through volumetric clouds, the same clouds every load (seed), clouds on phones
  (quality), real cloud cover from a satellite image,
  a weather map or raster tiles (CloudCoverageSource, CloudCoverageMap), cloud shadows on the ground, the sea and
  buildings (CloudShadows), the cloud around an aircraft (createProbe).
metadata:
  purpose: 'Documents @earthkit/clouds: the Clouds plugin and <Clouds> component, its settings and quality levels, how it draws (a shell in the radiance stage) and how it composes with the atmosphere and the flat map.'
  type: framework
  framework: 'react'
  library: '@earthkit/clouds'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/clouds/src/Clouds.ts'
  - 'Romainlg29/earthkit:packages/clouds/src/cloudSettings.ts'
  - 'Romainlg29/earthkit:packages/clouds/src/cloudLayers.ts'
  - 'Romainlg29/earthkit:packages/clouds/src/cloudShading.ts'
  - 'Romainlg29/earthkit:packages/clouds/src/cloudShadingTypes.ts'
  - 'Romainlg29/earthkit:packages/clouds/src/cloudVolumeShape.ts'
  - 'Romainlg29/earthkit:packages/clouds/src/cloudLighting.ts'
  - 'Romainlg29/earthkit:packages/clouds/src/cloudShadowTransmittance.ts'
  - 'Romainlg29/earthkit:packages/clouds/src/cloudReflectionCover.ts'
  - 'Romainlg29/earthkit:packages/clouds/src/cloudVolumeLighting.ts'
  - 'Romainlg29/earthkit:packages/clouds/src/cloudViewNodes.ts'
  - 'Romainlg29/earthkit:packages/clouds/src/cloudMarchTypes.ts'
  - 'Romainlg29/earthkit:packages/clouds/src/cloudMarch.ts'
  - 'Romainlg29/earthkit:packages/clouds/src/cloudNoiseAlongRay.ts'
  - 'Romainlg29/earthkit:packages/clouds/src/volumeSteps.ts'
  - 'Romainlg29/earthkit:packages/clouds/src/cloudPass.ts'
  - 'Romainlg29/earthkit:packages/clouds/src/cloudNearLayer.ts'
  - 'Romainlg29/earthkit:packages/clouds/src/cloudPassTypes.ts'
  - 'Romainlg29/earthkit:packages/clouds/src/cloudDistances.ts'
  - 'Romainlg29/earthkit:packages/clouds/src/cloudTransmittance.ts'
  - 'Romainlg29/earthkit:packages/clouds/src/cloudProbe.ts'
  - 'Romainlg29/earthkit:packages/clouds/src/cloudFlashes.ts'
  - 'Romainlg29/earthkit:packages/clouds/src/cloudWind.ts'
  - 'Romainlg29/earthkit:packages/clouds/src/cloudLayerStack.ts'
  - 'Romainlg29/earthkit:packages/clouds/src/cirrus.ts'
  - 'Romainlg29/earthkit:packages/clouds/src/cloudNodes.ts'
  - 'Romainlg29/earthkit:packages/clouds/src/shell.ts'
  - 'Romainlg29/earthkit:packages/clouds/src/noise.ts'
  - 'Romainlg29/earthkit:packages/clouds/src/noiseVoxels.ts'
  - 'Romainlg29/earthkit:packages/clouds/src/noiseWorker.ts'
  - 'Romainlg29/earthkit:packages/clouds/src/CloudCoverageMap.ts'
  - 'Romainlg29/earthkit:packages/clouds/src/cloudBands.ts'
  - 'Romainlg29/earthkit:packages/clouds/src/react/index.tsx'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/plugins/renderPasses.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/plugins/sunShadows.ts'
  - 'Romainlg29/earthkit:packages/clouds/src/react/CloudShadows.tsx'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/plugins/skyLayers.ts'
requires:
  - '@earthkit/globe#getting-started'
  - '@earthkit/globe#atmosphere-and-sun'
---

# Clouds

Read `@earthkit/globe#getting-started` first. `@earthkit/clouds` draws a cloud layer over the whole globe, as a plugin.
It needs no input: the clouds come from seeded fractal noise, a weather noise that makes some regions cloudy and
others clear, and a cloud noise that shapes single clouds in them. A coverage map from the app (one image or tiles) can
replace the weather noise with real cover.

The layer sits on a base at `altitudeMeters` above the ellipsoid, `thicknessMeters` deep, drawn as a render pass in the
`radiance` stage, and terrain in front hides it. Where its thickness does not show (from orbit, looking down) each pixel
reads it once, as a sheet at mid-height (its top from above, its base from below); at a slant (towards the horizon,
from a plane, from the ground) the pixel steps through the thickness, so dense clouds stand up from the layer and hide
the gaps behind them. Under
`<Atmosphere>` the clouds are lit by its sun and sky at their own height, so they redden at sunset and are moonlit at night,
are white on top and grey underneath when thick, show a silver lining against the sun, and are hazed by the air between
them and the camera. Without an atmosphere they are drawn white, as on a map. They are a render pass, so a `<RenderPipeline>` must be in the tree (nothing is drawn without one).

## Setup

```tsx
import { Atmosphere, Earth, EarthProvider, QuantizedMeshSource, Terrain, RenderPipeline } from '@earthkit/globe/react'
import { Clouds, CloudShadows } from '@earthkit/clouds/react'

export function Globe({ url }: { url: string }) {
  return (
    <EarthProvider>
      <Canvas>
        <Earth>
          <Terrain>
            <QuantizedMeshSource url={url} />
          </Terrain>
          <RenderPipeline>
            <Atmosphere />
          </RenderPipeline>
          <Clouds>
            <CloudShadows />
          </Clouds>
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
```

`<Clouds>` installs a `Clouds` plugin while mounted and applies its props as they change. Vanilla:

```ts
import type { Earth } from '@earthkit/globe'
import { Clouds } from '@earthkit/clouds'

export function addClouds(earth: Earth): Clouds {
  const clouds = new Clouds({ coverage: 0.6 })
  earth.addPlugin(clouds) // earth.removePlugin(clouds) takes it off
  return clouds
}
```

## Core Patterns

### Settings

```tsx
import { Clouds } from '@earthkit/clouds/react'

export function Weather() {
  return <Clouds coverage={0.7} altitudeMeters={2000} densityScale={1.5} windMetersPerSecond={15} seed={4} />
}
```

- `coverage`: the share of the sky under cloud, 0 (clear) to 1 (overcast). Default 0.5.
- `altitudeMeters`: the layer's height, 100 to 20 000. Default 3000. Low cumulus sit at 1000 to 2000, high cloud at
  6000 and more.
- `thicknessMeters`: how far the densest clouds rise above the base, 0 to 20 000. Default 1500. 0 draws a flat sheet.
  At least 100 m makes the clouds near the camera volumetric.
- `densityScale`: the clouds' optical thickness. Under 1 thinner, paler clouds that let the ground through; over 1
  opaque clouds with grey bases. Default 1.
- `windMetersPerSecond`: carries the clouds and slowly reshapes them, from `windDirectionDegrees` (clockwise from north, default 270: from the west, so
  they drift east), at that speed and in that direction around the camera. Default 0. Non-zero
  keeps frames coming while the clouds show, on hosts that render on demand.
- `windFollowsDate`: the wind also blows by the `<EarthProvider date>` as it changes, so scrubbing the time of day carries the
  clouds as far as the wind would in that time, and back again to the same sky for a camera that stays there. Between changes they drift by frame
  time, which the next change takes into account (a clock ticking every second moves them at the wind's speed). A jump
  of days draws an unrelated sky. Default true; false drifts by frame time only.
- `weatherSizeMeters` (default 1 000 000) and `cloudSizeMeters` (default 20 000): the coarsest scales of the two noises.
  Smaller `cloudSizeMeters` makes smaller, more scattered clouds.
- `seed`: an integer from 0 to `MAXIMUM_SEED` (2³¹ - 1); the same seed draws the same clouds. Default 1.
- `cloudType`: `'varied'` (default: regions about half `weatherSizeMeters` across each form one kind, blending
  into one another; mostly heaped clouds, flat stratus decks the rarest), or one of `CLOUD_TYPES`: `'stratus'` (a flat, smooth sheet a fifth of `thicknessMeters` thick),
  `'stratocumulus'` (lumpy sheets about two fifths of it) or `'cumulus'` (heaped clouds up to the full thickness). It
  shapes the clouds seen at a slant and the volume; heaped clouds each cast a shadow of their own; the coverage is the
  same for every type. For a low grey overcast, `cloudType: 'stratus'` with a high `coverage`. `'cirrus'` is the
  odd one: fine ice fibres drawn out along the wind (as it blows where the camera is when `windDirectionDegrees` is set; each change lays them anew, so do not animate it) and hooked where they fall, with a small share of the others' optical
  depth (`CIRRUS_OPTICAL_DEPTH_SHARE`, so the sun shows through and the overcast stays light). It is drawn through its thickness (at least 800 m, whatever `thicknessMeters`), so a camera flies up through it, and near the horizon its fibres run together into soft patches.
  `quality="high"` draws the same as `'ultra'`. Use it for a
  second, high layer (`altitudeMeters` 8000 to 12 000, `thicknessMeters={0}`); `'varied'` never forms it.
- `showerVisibilityMeters`: rain or snow falling from the thickest cells, as grey shafts from the base to the ground,
  seen from below the layer: how far one sees through it under the cores, metres (1000 to 5000 moderate rain, a few
  hundred heavy snow). Default `Infinity`, none. Weak showers evaporate on the way down. The first finite value builds
  the shafts into the pass (one rebuild); after that they come and go by a uniform. `@earthkit/weather` sets it from its
  precipitation on the low layer.
- `shadows`: whether the clouds shade the ground from the sun (see below). Default true on the plugin; in React it is the `<CloudShadows />` child, off without it.

Changing the settings compiles nothing again (but for the first rain shafts, the first time `shadows` is turned on, and the first volume of a layer with a flash). Outside React: `clouds.setSettings({ ...clouds.settings, coverage: 0.8 })`;
`setSettings` replaces all settings, so spread the current ones. Out-of-range values throw an error stating the fix and
change nothing. `clouds.state` has the resolved settings, and `earth.inspect().plugins.clouds` the same plus the quality.

### Real cloud cover from an image or tiles

`<CloudCoverageSource>` inside `<Clouds>` (or `clouds.setCoverageMap(new CloudCoverageMap(...))`) replaces the
procedural weather with the app's map: where it is cloudy and where clear. The clouds' own noise still shapes single
clouds in it, and the wind drifts it. It loads once; until then, and if it fails (a console warning says why), the
weather stays procedural. The library fetches only the URLs you give; images from another origin need CORS headers.

```tsx
import { CloudCoverageSource, Clouds } from '@earthkit/clouds/react'

// One global image in plate carrée: longitude -180° to 180° left to right, 90° N at the top, twice as wide as high.
export function MappedClouds({ url }: { url: string }) {
  return (
    <Clouds>
      <CloudCoverageSource url={url} />
    </Clouds>
  )
}

// Tiles at one zoom level, stitched once into a global map (2048 × 1024 by default).
export function TiledClouds({ template }: { template: string }) {
  return (
    <Clouds>
      <CloudCoverageSource tiles={{ url: template, zoom: 2, projection: 'EPSG:4326' }} channel="luminance" clearValue={0.2} overcastValue={0.8} />
    </Clouds>
  )
}
```

- `tiles.projection`: `'EPSG:3857'` (Web Mercator, the default; rows are resampled to latitude, beyond ±85° stays
  clear) or `'EPSG:4326'` (geographic tiling, 2^(z+1) × 2^z tiles). At most `CLOUD_COVERAGE_MAXIMUM_TILES` (256) tiles:
  zoom 4 in Web Mercator, 3 in geographic.
- `channel` (`'luminance'` default, `'red'`, `'green'`, `'blue'`, `'alpha'`), `clearValue` and `overcastValue` (0 to 1)
  turn pixels into cover: at or below `clearValue` clear, at or above `overcastValue` overcast. Swap them when dark
  means cloud. A true-colour satellite picture works with `clearValue` above the brightness of the ground.
- With a map, `coverage` shifts it: 0.5 (the default) shows it as it is, lower clears, higher clouds over.
- `clouds.inspect().coverageMap` is `'none'`, `'loading'`, `'loaded'` or `'failed'`. Changing the source's props makes
  a new map; removing it brings the procedural weather back.

### Bands of cloud along a line

`<CloudBand>` gives the layer another cover in a strip of the globe: a front's overcast, or the clearing behind it. It lies from
`startMeters` to `endMeters` ahead of a line through `position`, square to `headingDegrees`, and fades over `startFadeMeters` and
`endFadeMeters`. A `coverage` of 0 clears the sky there; on `<Clouds coverage={0}>`, only the bands have clouds (the layer is
then drawn, and costs, as one with clouds). Up to 4 a layer.

```tsx
import { CloudBand, Clouds } from '@earthkit/clouds/react'

export function Front() {
  return (
    <Clouds coverage={0.3}>
      <CloudBand position={[2.35, 48.85]} headingDegrees={120} endMeters={300_000} coverage={0.95} />
    </Clouds>
  )
}
```

To move one, `const band = clouds.createBand()`, set its fields (`position` in Earth-centred metres) and ask for a frame.

### Shadows on the ground and the sea

Under `<Atmosphere>`, the clouds shade what its sun lights: terrain, the sea of `@earthkit/water`, buildings and your
own lit models. The clouds register a sun shadow (`context.registerSunShadow`), drawn into the atmosphere's sun shadow map
around the camera, and the atmosphere's light dims its direct sunlight by it. Turning the
shadows on or off recompiles no lit shader. For each texel the shadow reads the clouds where the ray towards the sun leaves the
layer, each heaped cloud standing apart as it is drawn (past a map texel of about a kilometre, seen from high up, a field of them shades the ground evenly by their cover), so shadows fall offset from their clouds by the sun's slant, grow longer with the clouds' towers as the sun sinks, and drift with
them in the wind. The sky's diffuse light stays, so shaded ground is dimmer, not black. Ground above `altitudeMeters`
(a high mountain) is in the clear. A coverage map shades the same way.

```tsx
import { Clouds, CloudShadows } from '@earthkit/clouds/react'

// Clouds cast no shadow unless `<CloudShadows />` is mounted: on while mounted, a uniform either way.
export function Shadows() {
  return (
    <Clouds coverage={0.6}>
      <CloudShadows />
    </Clouds>
  )
}
```

### Reflections in the sea

The clouds also register a sky layer (`context.registerSkyLayer`), so materials that reflect the sky can show them:
`earth.skyLayers.radiance({ positionKilometers, direction })` gives the clouds along a ray as a vec4 node (their light
premultiplied by their coverage, and the share of the sky behind them they let through), or null without clouds, to
compose as `sky * a + rgb`. The earth draws it into the atmosphere's sky layer map (every direction, from
the ground under the camera), which the atmosphere's light reads for every glossy material it lights (roughness under
0.6: `@earthkit/water`'s sea), so the clouds mirror in the sea with no code, and installing them recompiles no material.
That map costs 256 × 256 cloud lookups when it is drawn, a few times a second as the wind moves the clouds; a reflection reads them where its ray
meets the layer's height, so the clouds mirror where they stand. `clouds.reflectionRadiance(inputs)` is the same lookup. It is the flat layer's shading at
one point, with the drawn clouds' coverage, wind and light, hazed by the air between the point and the clouds; near
the camera eight steps through the layer leave the gaps between the volume's clouds clear (dozens of noise and texture reads: read the earth's map rather than calling it
per pixel). Call it from a material drawn with the scene's camera. Rays into the ground see none.

The shadow costs one texture read per lit pixel, plus the map's pass whenever it changes (1024 × 512 cloud lookups, a few times dearer under a sun lower than about 40°). Turning
`<CloudShadows />` mounted and unmounted again (`shadows` on the plugin) is a uniform: it compiles nothing (clouds installed with it off register their shadow when it is first turned on). Without an atmosphere there are no shadows (nothing is sunlit).
`<AtmosphereLightShafts />` inside `<Atmosphere>` lets the shadows fall on the haze too: shafts of light between the clouds at sunset, dimmer
haze under an overcast, for twelve more shadow map reads per pixel (see the globe's `atmosphere-and-sun` skill).

### Effects inside the clouds

Opaque objects fade into the clouds by their depth, and see-through ones on `TRANSLUCENT_LAYER` are drawn behind or in front of
them, fading over about 300 m. An effect that must fade within metres inside a cloud (a jet's vapor, a nozzle's glow) is drawn after the
clouds, in a render pass of the app's own (stage `radiance`, `order` over the clouds' -100), and multiplies its light by what they let through (those up to 50 km away). Added to the
scene without depth instead, it is covered by the clouds behind it:

```ts
import { Clouds } from '@earthkit/clouds'
import type { Camera } from 'three'
import { color, positionView } from 'three/tsl'
import { AdditiveBlending, MeshBasicNodeMaterial } from 'three/webgpu'

declare const clouds: Clouds
declare const camera: Camera

const through = clouds.createTransmittanceAlongRay(camera)
const glow = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: AdditiveBlending })

glow.colorNode = color(0xff8040).mul(through(positionView.length()))
```

Multiply colour and opacity for premultiplied light. Each call reads the clouds 6 times: call it once per pixel, not at every step of a
march. The ray is the rendered pixel's, so per vertex pass its direction too:
`varying(through(positionView.length(), positionWorld.sub(cameraPosition).normalize()))`. The 6 reads suit an effect within a few hundred
metres; farther, raise `{ steps }` so that the distance over `steps` stays under the size of a cloud. It is 1 where the clouds draw
without their volume, also while `'auto'` has given it up: an effect then sees clear air through the clouds that still draw. With two layers, multiply both.

### The cloud around a point

`clouds.createProbe()` reads the drawn volume at one point that moves, on the CPU: whether an aircraft is in a cloud, how
thick it is there, and the light to give its vapor or smoke so that they match the cloud.

```tsx
import { useCloudsInstance } from '@earthkit/clouds/react'
import { useFrame } from '@react-three/fiber'
import { useEffect, useRef, type RefObject } from 'react'
import type { CloudProbe } from '@earthkit/clouds'
import type { Object3D } from 'three'

// Inside <Clouds>
export function CloudAround({ aircraft }: { aircraft: RefObject<Object3D | null> }) {
  const clouds = useCloudsInstance()
  const probe = useRef<CloudProbe | null>(null)

  useEffect(() => {
    const created = clouds.createProbe()
    probe.current = created
    return () => created.dispose()
  }, [clouds])
  useFrame(() => {
    if (!probe.current || !aircraft.current) return
    probe.current.position.setFromMatrixPosition(aircraft.current.matrixWorld)
    const { extinctionPerMeter, sunTransmittance, radiance } = probe.current.reading
    // Fog the effect by exp(-extinctionPerMeter * d), dim its sun by sunTransmittance, light it all round by radiance.
  })
  return null
}
```

`reading` is updated in place, a frame or two late: clear air (0, 1 and black) until `isReady`, above and well away from the clouds, and where
the clouds are flat (cirrus, a flat sheet, the flat map). `sunTransmittance` counts the clouds over a point under them
too, and dims a little in the gaps between them. `radiance` (linear RGB, the atmosphere's units) leaves the sun's beam out and fades to 0 at a cloud's edge: keep the brighter of
it and the skylight over π. With two layers, probe each: add the extinctions, multiply the sun's shares. Each probe
draws two pixels a frame, so share one among effects that are close together.

### A flash inside the clouds

`@earthkit/weather`'s `Lightning` lights the clouds around each flash by itself. For a light of your own (a scripted strike, an explosion), make a
flash, place it and set its light each frame. The cloud between dims it, so a kilometre or two around it glows.

```ts
import type { Clouds } from '@earthkit/clouds'
import type { Earth } from '@earthkit/globe'
import type { Vector3 } from 'three'

export function createStrike(earth: Earth, clouds: Clouds, position: Vector3) {
  const flash = clouds.createFlash()
  flash.position.copy(position) // Earth-centred metres, inside the layer
  return (secondsSinceStrike: number) => {
    // Linear RGB one kilometre away through clear air, in the atmosphere's units: by day it takes tens to show.
    flash.illuminance.setScalar(100 * Math.exp(-secondsSinceStrike / 0.06))
    earth.requestFrame()
  }
}
```

The first flash of a layer builds its shader again, so make it before the clouds show. Four light a layer at once, the brightest. Set
`illuminance` back to 0, or `dispose()` it, when it is over. A layer without volume (cirrus, a flat sheet) shows none.

### Overcast light under the clouds

While installed, the clouds set three values of the atmosphere every frame: `sunOcclusion` from their cover over the
camera (the coverage map's there once loaded, else `coverage`, less what thin clouds let through: `cloudSunOcclusion`),
`overcastTopMeters` to their top, and `drawnCloudShare` to how much of them shows. Under them the haze and the skylight
on the ground turn an overcast's flat grey, while the sky stays clear in the gaps between the clouds, but for that haze near the horizon; where they do not
show (still compiling, or a flat sheet faded out within about a kilometre of it) the sky turns grey
instead, as dark as their thickness makes them (`atmosphere.context.undrawnDeckBrightness`), and an upper layer drawn behind them darkens with it. Above their top the sky is clear; from space it all fades out. Uninstalling puts the values back. Do not set
them yourself while the clouds are installed. To set them yourself (or from `@earthkit/weather`), pass
`overcast={false}`, which puts back the values from before; set `atmosphere.drawnCloudShare = 1` too, or the sky between
the clouds turns grey.

### Two layers, stacked

Real skies often hold two decks at once: low cumulus under a high sheet. Install a second `Clouds` with its own `name`
and a different `altitudeMeters`:

```tsx
import { Clouds } from '@earthkit/clouds/react'

export function TwoDecks() {
  return (
    <>
      <Clouds cloudType="cumulus" coverage={0.4} altitudeMeters={1200} thicknessMeters={1500} />
      <Clouds name="high" cloudType="stratocumulus" coverage={0.6} altitudeMeters={5500} thicknessMeters={1200} />
    </>
  )
}
```

The layers sort themselves each frame by their bases: the lower one is drawn over the higher one until the camera is
above the higher one's base, then under it. From the ground the low layer hides the high one, from a plane between them each is seen on its own
side, from space the high one covers the low one. The order is a uniform, so crossing a layer rebuilds nothing. They share the overcast: the atmosphere's `sunOcclusion` is the light both
let through (`1 - (1 - a) * (1 - b)`; between the two only the upper one's, the lower one's fading out over the last 500 m under its top), `overcastTopMeters` the higher top, and the last layer uninstalled puts back the
values from before. Sea reflections show the lowest layer in front.

For fair weather with high cirrus, add `<Clouds name="cirrus" cloudType="cirrus" highestQuality="high" coverage={0.4}
altitudeMeters={9000} thicknessMeters={0} />` over a cumulus layer; give it its own `seed` and a stronger `windMetersPerSecond` (jet-stream
winds) so it drifts apart from the clouds below.

### Quality on phones, and volumetric clouds

`quality` is read once: `'ultra'`, `'high'`, `'low'` or `'auto'` (default): low on a touch screen, ultra otherwise. Every
one draws volumetric clouds near the camera; they differ in steps, noise octaves and pixels (`CLOUD_QUALITY_LEVELS`):

| Quality | Steps through the volume's first 50 km | Share of the screen's width and height | Smallest clouds |
| --- | --- | --- | --- |
| `'ultra'` | 96 | 1/2 | about 600 m |
| `'high'` | 64 | 1/3 | about 600 m |
| `'low'` | 40 | 1/3 | about 2.5 km |

Within `CLOUD_VOLUME_RANGE_METERS` (200 km) of the camera the layer's clouds set how much of the sky 3D noise covers and how
high it rises, so heaped clouds stand apart as single, solid clouds of many sizes, up to about 3 km across (a cumulus field's core covers
about 40 % of the sky, up to 70 % at a full `coverage`), each with a nearly flat base and cauliflower billows: cumulus rise as towers with
rounded heads, the larger the taller, stratocumulus stay broad with flat tops, and their edges erode into wisps. The side towards the sun is
white, the other grey-blue, with light scattered many times. For towers as from an airliner: `cloudType="cumulus"`, `altitudeMeters={1300}`, `thicknessMeters={3000}`. The camera can fly into them. Farther away they cross-fade into a height field, seen
at a slant in up to 12 steps. Octaves finer than a few pixels are skipped, so the layer costs least from far away.

The clouds are drawn at `resolutionScale` (cirrus at a third at most) and rebuilt at full resolution from the frames before:
each frame offsets the rays and the steps a little, and each pixel blends in what it showed the frame before, moved with the
camera. While the view or the settings change (or tiles load in front of them), the earth draws about 32 more frames for the
clouds to settle, then stops. A fast turn can leave a soft edge on a cloud for a few frames. The clouds' shader (the largest
of the frame) compiles in the background (`compileInBackground`): the map keeps moving and the clouds appear once it is
ready, a few seconds on a first load (longer on WebGL 2), instead of freezing the page.

The 3D noise is generated in a worker when the plugin installs (a second or so; the earth counts as loading meanwhile, and
the clouds draw as they do far away). The worker starts with `new Worker(new URL(…, import.meta.url))`, which Vite, webpack
5 and Rollup follow; otherwise pass `createNoiseWorker` (a factory for your bundler's worker), or `createNoiseWorker: null`
to generate it on the main thread, a row at a time. If the worker fails to load, the clouds warn and fall back to the main thread.

With `'auto'`, the clouds measure frames for as long as they show (once compiled, the volume within reach), in windows of
`CLOUD_FRAME_SAMPLES` (90), each judged by its mean frame time past the slowest twentieth (`typicalFrameTime`), so dropped frames count and a hitch does not; a lone slow window under 40 per second waits for a second before stepping down, since other work on the device can cause it.
A window slower than `CLOUD_SLOWEST_FRAME_SECONDS` (50 per second) steps down through
`CLOUD_ULTRA_RESOLUTION_SCALES` (`CLOUD_LOW_RESOLUTION_SCALES` at `'high'` and on phones), to a sixth of the screen's width and
height; under 0.3 they are rebuilt from 16 frames of offsets, so they stay sharp. Still slow at the lowest, at 25 per second or
more (`CLOUD_GIVE_UP_FRAME_SECONDS`) they keep the finest resolution that was as fast; under 25 (50 on phones) they draw 90
frames without the volume, its reach shrinking by the same share each second for four seconds. No shorter (a capped display, a busy main thread): it comes
back; shorter: `clouds.inspect().volume` reads `'off'`, and the volume's own cells, read from cloud to cloud along each ray without a march,
stand in for it near the camera at about half its cost, with its shadows and reflections; from a plane, level rays are clear past 10 to 25 km. A window under `CLOUD_FAST_FRAME_SECONDS` (55 per second) tries one
resolution finer, or the volume again, judged on `CLOUD_TRY_SAMPLES` (30) frames; a resolution left as slow waits
`CLOUD_RETRY_WINDOWS` windows (about 30 s), twice as long after each failed try: a display's refresh hides spare GPU time. No step compiles anything; each is logged with its frame time.

Naming a quality skips the measuring and keeps its volume however slow, so leave `'auto'` on phones. `highestQuality="high"` caps
what `'auto'` picks, for a second layer. Layers on `'auto'` measure the same frames and step down together, so a slow device may
drop several volumes where one would do. A flat sheet (`thicknessMeters` under 100) costs least. Each layer keeps the frames
it is rebuilt from: two half-float pictures of the screen's size (about 47 MB on a 1170 × 2532 phone), and two more for rain shafts.

```ts
import { Clouds } from '@earthkit/clouds'

const clouds = new Clouds({ quality: 'low' })
const finest = new Clouds({ quality: 'ultra' })
```

### Close to the layer and the flat map

A flat layer (`thicknessMeters` under 100) reads as a sheet up close, so it fades out as the camera comes within about a kilometre of
the layer (`CLOUD_FADE_END_METERS` to `CLOUD_FADE_START_METERS`), above or below it, and is hidden inside it. Volumes
(and, under `'auto'`, the cells that stand in for one) and cirrus stay, to fly through. All fade out on the way to the flat map (`earth.setView('2d')`).

## Common Mistakes

### HIGH: A new `Clouds` every render

```tsx
import { useInstallPlugin } from '@earthkit/globe/react'
import { Clouds } from '@earthkit/clouds'

// Wrong: a new plugin (and shader) on every render
export function Wrong() {
  useInstallPlugin(new Clouds())
  return null
}
```

Use `<Clouds>` from `@earthkit/clouds/react`, or create the plugin once (`useInstance(() => new Clouds(), [])`).

### MEDIUM: Expecting lit clouds without the atmosphere

The sun, the sky's light and the haze come from `<Atmosphere>`. Without it the clouds are flat white.

### MEDIUM: A coverage map outside `<Clouds>`

`<CloudCoverageSource>` throws outside `<Clouds>`. A map image with no CORS headers fails to load (console warning) and
the weather stays procedural.

### MEDIUM: Two cloud plugins

The name (`'clouds'`) is unique on an earth: a second `Clouds` throws. Give each its own `name` (and a different
`altitudeMeters`) to layer two (see "Two layers, stacked"). Two layers overlapping in height are each drawn whole, one
over the other, not mixed in one volume.

## Completion

- White clouds cover about `coverage` of the globe from orbit, and none at coverage 0.
- Under `<Atmosphere>`, cloud tops are white by day and red at sunset, bases grey from below, far clouds hazed.
- On the flat map, no clouds.
- From a plane looking at the horizon, clouds stand up from the layer with greyer flanks; with `thicknessMeters={0}`
  they lie flat (cirrus keeps 800 m).
- Under `<Atmosphere>` and partly cloudy skies, the ground shows darker patches near the clouds, offset away from the
  sun; without `<CloudShadows />` it does not.
- With a `<CloudCoverageSource>`, `clouds.inspect().coverageMap` is `'loaded'` and the clouds follow the map.
- Clouds near the camera are lumpy volumes, and the camera inside the layer sees them around it.
