import { type TerrainShadingDefinition } from '@earthkit/globe/plugin'
import { terrainElevationMeters, terrainFlatMorph, terrainWaterMask } from '@earthkit/globe/nodes'
import { type Color, type Vector3 } from 'three'
import {
  abs,
  cameraViewMatrix,
  ceil,
  dFdx,
  dFdy,
  dot,
  exp,
  exp2,
  float,
  floor,
  Fn,
  fwidth,
  hash,
  If,
  length,
  log2,
  max,
  min,
  mix,
  normalize,
  pow,
  saturate,
  select,
  smoothstep,
  sqrt,
  step,
  vec2,
  vec3,
  vec4,
} from 'three/tsl'
import type { Node, UniformNode } from 'three/webgpu'

import {
  CAUSTIC_FADE_END_METERS,
  CAUSTIC_FADE_START_METERS,
  CAUSTIC_SPREAD_RADIANS,
  causticIntensityNode,
  refractedSeafloorOffsetNode,
} from './waves/caustics.js'
import { WAVE_UNKNOWN_DEPTH_METERS } from './waves/depth.js'
import type { WaveMesh } from './waves/WaveMesh.js'
import { WATER_INDEX_OF_REFRACTION, type WaveMeshGround, type WaveMeshShading, type WaveMeshView } from './waves/waveMeshDefinitions.js'
import type { WaveSurface } from './waves/WaveSurface.js'
import { type WaveSurfaceNodes } from './waves/waveSurfaceDefinitions.js'

/** Albedo of whitecap foam (Koepke 1984: about 0.22 effective, up to 0.55 for fresh foam). */
const FOAM_ALBEDO = 0.4
/** The most of the water's colour a dense bubble cloud under a breaking crest takes over: the water above it still shows. */
const BUBBLE_CLOUD_OPACITY = 0.5
/** How much of the surf zone's colour is the sand its breaking waves stir up. */
const SURF_ZONE_TURBIDITY = 0.3
/** Suspended sand against the seafloor's albedo (which `SURFACE_TRANSMITTANCE` halved): brighter, nearer the surface. */
const SURF_ZONE_SEDIMENT_BRIGHTNESS = 1.4
/** How strongly sunlight glows through a crest standing between the camera and the sun (Atlas's k1, tuned on the scene's units). */
const SCATTER_THROUGH_CRESTS = 0.6
/** How much scattered light every face turned to the camera sends (Atlas's k2). */
const SCATTER_TOWARDS_CAMERA = 0.3
/** How bright the waves' underside is, per unit of sunlight through a crest. */
const UNDERSIDE_BRIGHTNESS = 0.3
/** Water's reflectance looking straight down: ((n - 1) / (n + 1))². */
const WATER_REFLECTANCE_STRAIGHT_ON = ((WATER_INDEX_OF_REFRACTION - 1) / (WATER_INDEX_OF_REFRACTION + 1)) ** 2
/** The glitter's smallest cells, metres. */
const GLITTER_CELL_METERS = 0.01
/** Keeps the cells' indices positive (the plane spans ±20 km), and exact in 32-bit floats. */
const GLITTER_CELL_OFFSET = 4_000_000
/** The share of cells flashing at once. */
const GLITTER_SHARE = 0.08
/** How much brighter than the fine ripples' smooth highlight a flashing cell is, on top of it. */
const GLITTER_GAIN = 2
/** The most a fine ripples' highlight counts for a flash, per unit of sunlight. */
const GLITTER_MAXIMUM_HIGHLIGHT = 16
/** How often a cell draws again whether it flashes. */
const GLITTER_FLASHES_PER_SECOND = 6

/**

 * What `WaterShading` reads: the plugin's uniforms and wave layers, and its sun shadow.

 *

 * @internal

 */
export interface WaterShadingNodes {
  name: string
  waveSurface: WaveSurface
  /** The wave mesh, made after the shading (it builds its material with `meshShading`). */
  waveMesh: () => WaveMesh
  /** The share of the sun reaching a point of the wave plane past the shadows' casters. */
  sunShadow: (plane: Node<'vec2'>) => Node<'float'>
  albedo: UniformNode<'color', Color>
  roughness: UniformNode<'float', number>
  whitecaps: UniformNode<'float', number>
  imageryOpacity: UniformNode<'float', number>
  flatMapColor: UniformNode<'color', Color>
  flatMapColorWeight: UniformNode<'float', number>
  depthWeight: UniformNode<'float', number>
  seaLevelMeters: UniformNode<'float', number>
  seafloorAlbedo: UniformNode<'color', Color>
  seafloorVisibleDepthMeters: UniformNode<'float', number>
  causticStrength: UniformNode<'float', number>
  sunUnderWater: UniformNode<'vec3', Vector3>
  causticFocusing: UniformNode<'float', number>
  directSunShare: UniformNode<'float', number>
  surfZoneWeight: UniformNode<'float', number>
  diffuseAttenuation: UniformNode<'vec3', Vector3>
  scatterColor: UniformNode<'color', Color>
  crestColor: UniformNode<'color', Color>
  bubbleColor: UniformNode<'color', Color>
  sunInPlane: UniformNode<'vec3', Vector3>
  glitterTime: UniformNode<'float', number>
  sunIlluminance: UniformNode<'vec3', Vector3>
  fixedRoughnessWeight: UniformNode<'float', number>
  meanSquareSlope: UniformNode<'float', number>
}

/**

 * The sea's colour, light and roughness, on the terrain and on the wave mesh, as node graphs over `Water`'s uniforms.

 *

 * @internal

 */
export class WaterShading {
  protected readonly nodes: WaterShadingNodes

  constructor(nodes: WaterShadingNodes) {
    this.nodes = nodes
  }

  /**
   * The sea's roughness at the fragment: what the drawn waves leave of the wind's slope variance (Cox & Munk), as GGX
   * roughness, roughened by the whitecaps. Near the camera the waves carry the slopes and the surface sharpens; far off
   * no wave is drawn and the roughness is the wind's whole. A fixed roughness stays as given.
   */
  protected waterRoughness(resolvedMeanSquareSlope: Node<'float'>, foam: Node<'float'>): Node<'float'> {
    const residual = pow(max(this.nodes.meanSquareSlope.sub(resolvedMeanSquareSlope), 1e-4), 0.25)
    const withFoam = residual.add(float(1).sub(residual).mul(foam))

    return mix(withFoam, this.nodes.roughness, this.nodes.fixedRoughnessWeight) as unknown as Node<'float'>
  }

  /**
   * Sunlight scattered through the waves to the eye (after Atlas's water, GDC 2019): through the thin crests and backs
   * of waves standing between the camera and the sun, glowing in the water's own scattered colour, the more the higher
   * the crest; and a little through every face turned to the camera. None under foam.
   */
  protected scatteredSunlight(view: WaveMeshView, foam: Node<'float'>): Node<'vec3'> {
    const sun = this.nodes.sunInPlane
    const { normal, toCamera, waveHeightMeters, significantWaveHeightMeters } = view
    // Towards the sun along the sea: crests glow when the camera looks towards it, however high it stands.
    const sunAlong = normalize(vec3(sun.x, sun.y, 0).add(vec3(1e-4, 0, 0)))
    const behind = pow(saturate(dot(sunAlong, toCamera.negate())), 2)
    const turnedAway = saturate(float(0.5).sub(dot(sun, normal).mul(0.5)))
    const crest = pow(saturate(waveHeightMeters.div(max(significantWaveHeightMeters.mul(0.5), 0.05))), 2)
    const facing = pow(saturate(dot(toCamera, normal)), 2)
    const throughCrests = (this.nodes.crestColor as unknown as Node<'vec3'>).mul(crest.mul(behind).mul(turnedAway).mul(SCATTER_THROUGH_CRESTS))
    const towardsCamera = (this.nodes.scatterColor as unknown as Node<'vec3'>).mul(facing.mul(SCATTER_TOWARDS_CAMERA))
    const daylight = saturate(sun.z.mul(4))

    return throughCrests
      .add(towardsCamera)
      .mul(this.nodes.sunIlluminance as unknown as Node<'vec3'>)
      .mul(daylight)
      .mul(float(1).sub(foam)) as unknown as Node<'vec3'>
  }

  /**
   * The sun's glint off the ripples too fine to draw, as glitter: the few facets among them that catch the sun flash.
   * A share of cells on the plane, each about a pixel, light up in turn with a multiple of the highlight the roughness
   * spreads there (three's GGX, as the material draws it). It only adds light, about `GLITTER_SHARE × GLITTER_GAIN` of
   * the fine ripples' highlight on average: dimming the cells between would need the material's own highlight, which
   * its specular anti-aliasing widens.
   */
  protected sunGlitter(waves: WaveSurfaceNodes, view: WaveMeshView, foam: Node<'float'>): Node<'vec3'> {
    const sun = this.nodes.sunInPlane
    const { normal, toCamera } = view
    // The facets' slope variance left over: GGX's alpha² as the material's roughness gives it (roughness⁴).
    const alphaSquared = max(this.nodes.meanSquareSlope.sub(waves.resolvedMeanSquareSlope), 1e-4)
    const halfway = normalize(sun.add(toCamera))
    const facingHalfway = saturate(dot(normal, halfway))
    const facingCamera = max(dot(normal, toCamera), 0.05)
    const facingSun = saturate(dot(normal, sun))
    const spread = facingHalfway.mul(facingHalfway).mul(alphaSquared.sub(1)).add(1)
    const distribution = alphaSquared.div(spread.mul(spread).mul(Math.PI))
    // Smith's height-correlated visibility, as three's.
    const towardsSun = facingCamera.mul(sqrt(alphaSquared.add(float(1).sub(alphaSquared).mul(facingSun.mul(facingSun)))))
    const towardsCamera = facingSun.mul(sqrt(alphaSquared.add(float(1).sub(alphaSquared).mul(facingCamera.mul(facingCamera)))))
    const visibility = float(0.5).div(max(towardsSun.add(towardsCamera), 1e-6))
    const fresnel = float(1)
      .sub(saturate(dot(toCamera, halfway)))
      .pow(5)
      .mul(1 - WATER_REFLECTANCE_STRAIGHT_ON)
      .add(WATER_REFLECTANCE_STRAIGHT_ON)
    // Bounded: a half-float target overflows past 65504, and one infinite pixel blackens the bloom and exposure.
    const highlight = min(fresnel.mul(distribution).mul(visibility).mul(facingSun), GLITTER_MAXIMUM_HIGHLIGHT)
    // Cells about a pixel wide (the footprint's geometric mean), by powers of two, from a centimetre.
    const plane = waves.plane
    const footprint = max(sqrt(fwidth(plane.x).mul(fwidth(plane.y))), GLITTER_CELL_METERS)
    const level = ceil(log2(footprint.div(GLITTER_CELL_METERS)))
    const cell = floor(plane.div(exp2(level).mul(GLITTER_CELL_METERS))).add(GLITTER_CELL_OFFSET)
    const first = hash(cell.x)
    const second = hash(cell.y.add(floor(first.mul(16777216))))
    const flash = floor(this.nodes.glitterTime.mul(GLITTER_FLASHES_PER_SECOND).add(second.mul(64)))
    const chance = hash(floor(second.mul(1048576)).add(flash).add(level.mul(977)))
    const flashing = step(chance, GLITTER_SHARE)
    const daylight = saturate(sun.z.mul(4))

    return (this.nodes.sunIlluminance as unknown as Node<'vec3'>).mul(
      highlight.mul(flashing).mul(GLITTER_GAIN).mul(daylight).mul(float(1).sub(foam)),
    ) as unknown as Node<'vec3'>
  }

  /**
   * The surface seen from below (a crest over the camera): the sunlight through the water above, turquoise as through a
   * crest (`crestTransmittance`), dimmed to about what a diver sees looking up past the bright window overhead.
   */
  protected undersideLight(): Node<'vec3'> {
    const daylight = saturate(this.nodes.sunInPlane.z.mul(4))

    return (this.nodes.crestColor as unknown as Node<'vec3'>)
      .mul(this.nodes.sunIlluminance as unknown as Node<'vec3'>)
      .mul(daylight.mul(UNDERSIDE_BRIGHTNESS)) as unknown as Node<'vec3'>
  }

  /** The light the mesh sends out: scattered through the crests, and with `detail`, the sun's glitter; dimmed in a sun shadow. */
  protected emissiveLight(waves: WaveSurfaceNodes, view: WaveMeshView, shadow: Node<'float'>): Node<'vec3'> {
    const scattered = this.scatteredSunlight(view, waves.foam)

    return Fn(() => {
      const light = vec3(scattered).toVar()

      If(this.nodes.waveSurface.detailWeight.greaterThan(0.5), () => {
        light.addAssign(this.sunGlitter(waves, view, waves.foam))
      })

      return light.mul(shadow)
    })() as unknown as Node<'vec3'>
  }

  /** The sea on the wave mesh: the water's colour, seafloor and the wind's roughness, as on the terrain, and the light scattered through its crests. */
  meshShading(waves: WaveSurfaceNodes, ground: WaveMeshGround, view: WaveMeshView): WaveMeshShading {
    const shadow = this.nodes.sunShadow(waves.plane)
    const seafloor = this.seafloorThroughWaves(waves, ground, view, shadow)
    const body = this.waterBody(seafloor.x as unknown as Node<'float'>, ground.seafloorWeight, seafloor.y as unknown as Node<'float'>)

    return {
      emissive: this.emissiveLight(waves, view, shadow),
      color: mix(
        this.withBubbles(this.surfZoneBody(body, ground.surfZone), waves.bubbles ?? float(0)),
        vec3(FOAM_ALBEDO),
        waves.foam,
      ) as unknown as Node<'vec3'>,
      roughness: this.waterRoughness(waves.resolvedMeanSquareSlope, waves.foam),
      underside: this.undersideLight().mul(shadow) as unknown as Node<'vec3'>,
    }
  }

  /**
   * The seafloor seen through the waves at a fragment of the mesh, packed: its depth where the refracted view ray meets
   * it (x, metres), and the sunlight the waves focus there (y, times a flat sea's: the caustics). Only where the seafloor
   * shows (`seafloorVisibleDepthMeters`). How: `docs/spike/SPIKE.md`, "Water: the seafloor through the waves".
   */
  protected seafloorThroughWaves(waves: WaveSurfaceNodes, ground: WaveMeshGround, view: WaveMeshView, shadow: Node<'float'>): Node<'vec2'> {
    const { plane } = waves
    const depth = ground.depthMeters
    // Derivatives where every pixel runs, before the branch.
    // On the stack here, where every pixel of a quad runs: used only inside the branches below, they would otherwise be
    // emitted there, where the quad's other pixels may not run.
    const planeAcross = dFdx(plane).toVar()
    const planeDown = dFdy(plane).toVar()
    const depthAcross = dFdx(depth).toVar()
    const depthDown = dFdy(depth).toVar()
    const footprint = max(fwidth(plane.x), fwidth(plane.y)).toVar()
    const surface = this.nodes.waveSurface

    return Fn(() => {
      const result = vec2(depth, 1).toVar()

      If(ground.seafloorWeight.greaterThan(0.01).and(depth.lessThan(this.nodes.seafloorVisibleDepthMeters)), () => {
        const offset = refractedSeafloorOffsetNode(view.toCamera, view.normal, depth)
        // The depth's gradient along the plane: the pixel's derivatives of the depth through the inverse of the plane's.
        const determinant = planeAcross.x.mul(planeDown.y).sub(planeAcross.y.mul(planeDown.x))
        const safe = select(abs(determinant).greaterThan(1e-12), determinant, float(1e12))
        const gradient = vec2(
          depthAcross.mul(planeDown.y).sub(planeAcross.y.mul(depthDown)),
          planeAcross.x.mul(depthDown).sub(planeDown.x.mul(depthAcross)),
        ).div(safe)
        const bounded = gradient.mul(min(float(1).div(max(length(gradient), 1e-6)), 1))
        const seen = max(depth.add(dot(bounded, offset)), 0).toVar()

        result.x.assign(seen)
        If(this.nodes.causticStrength.greaterThan(0).and(this.nodes.directSunShare.greaterThan(0)).and(seen.lessThan(CAUSTIC_FADE_END_METERS)), () => {
          // Up the sun's refracted ray from the seafloor to the surface it came through.
          const sun = this.nodes.sunUnderWater as unknown as Node<'vec3'>
          const path = seen.div(max(sun.z, 0.1))
          const entry = plane.add(offset).add(sun.xy.mul(path))
          const baseline = max(footprint, path.mul(CAUSTIC_SPREAD_RADIANS)) as unknown as Node<'float'>
          const focusing = this.nodes.causticFocusing.mul(seen) as unknown as Node<'float'>
          const curvature = surface.sampleCurvature(entry as unknown as Node<'vec2'>, baseline, focusing)
          const intensity = causticIntensityNode(curvature, seen as unknown as Node<'float'>, this.nodes.causticFocusing as unknown as Node<'float'>)
          const fade = float(1).sub(smoothstep(CAUSTIC_FADE_START_METERS, CAUSTIC_FADE_END_METERS, seen))
          // Faded in with the mesh's shallows (`shallowsWeight`): the terrain's sea it gives way to draws none.
          const weight = this.nodes.causticStrength.mul(this.nodes.directSunShare).mul(shadow).mul(fade).mul(this.nodes.waveMesh().shallowsWeight)

          result.y.assign(max(intensity.sub(1).mul(weight).add(1), 0))
        })
      })

      return result
    })() as unknown as Node<'vec2'>
  }

  /**
   * The water in the surf zone (`surfZone` 1), churned by the breaking waves: clouded with the sand they stir up, as
   * suspended sediment's colour (the seafloor's, lightened by the bubbles), over `SURF_ZONE_TURBIDITY` of the light.
   */
  protected surfZoneBody(body: Node<'vec3'>, surfZone: Node<'float'>): Node<'vec3'> {
    const sediment = (this.nodes.seafloorAlbedo as unknown as Node<'vec3'>).mul(SURF_ZONE_SEDIMENT_BRIGHTNESS)

    return mix(body, sediment, surfZone.mul(this.nodes.surfZoneWeight).mul(SURF_ZONE_TURBIDITY)) as unknown as Node<'vec3'>
  }

  /**
   * The water's colour with the bubble cloud a breaking crest left under the surface (`bubbles`, 0 to 1): a turquoise-white
   * haze around and behind the crests' foam, which shows through the gaps of thinning foam and fades within a few seconds
   * (`WAVE_BUBBLE_LIFETIME_SECONDS`). At most `BUBBLE_CLOUD_OPACITY` of the light: the water above still shows.
   */
  protected withBubbles(body: Node<'vec3'>, bubbles: Node<'float'>): Node<'vec3'> {
    return mix(body, this.nodes.bubbleColor as unknown as Node<'vec3'>, saturate(bubbles).mul(BUBBLE_CLOUD_OPACITY)) as unknown as Node<'vec3'>
  }

  /**
   * The water's own colour over a seafloor `depth` metres down, known as much as `known` (0 to 1): the seafloor's light,
   * dimmed going down and coming back up (Maritorena et al. 1994), brightened where the waves focus the sun on it
   * (`seafloorLight`, the caustics: 1 for none).
   */
  protected waterBody(depth: Node<'float'>, known: Node<'float'>, seafloorLight?: Node<'float'>): Node<'vec3'> {
    const seafloorShare = exp(this.nodes.diffuseAttenuation.mul(depth).mul(-2)).mul(known)
    const seafloor = seafloorLight === undefined ? this.nodes.seafloorAlbedo : this.nodes.seafloorAlbedo.mul(seafloorLight)

    return mix(this.nodes.albedo, seafloor, seafloorShare) as unknown as Node<'vec3'>
  }

  /** The terrain shading: built once per terrain shader, read from the plugin's uniforms. */
  terrainShading(): TerrainShadingDefinition {
    return {
      name: this.nodes.name,
      shade: inputs => {
        const ground = inputs.color.rgb
        // Under the wave mesh the terrain's water gives way to it, by the mesh's own map of the ground (so no gap opens
        // between them). Land stays, though the map (a texel of up to 64 m) says water there: a cliff or a beach within
        // half a texel of the coast would otherwise be cut away, opening a hole to whatever lies behind it.
        const plane = this.nodes.waveSurface.fragmentPlane()
        const underMesh = this.nodes
          .waveMesh()
          .coverage(plane, 4)
          .greaterThanEqual(0.5)
          .and(this.nodes.waveMesh().coversWater(plane))
          .and(terrainWaterMask.greaterThanEqual(0.5))
        const depth = max(this.nodes.seaLevelMeters.sub(terrainElevationMeters), 0) as unknown as Node<'float'>
        // Elevation models fill the sea with sea level where they hold no depth (Terrarium's land data near coasts, in
        // rectangles): no depth there is no seafloor, not a sandbar. Real shallows, half a metre down, still show.
        const depthKnown = smoothstep(0.05, 0.5, depth).mul(this.nodes.depthWeight) as unknown as Node<'float'>
        // The depth the waves take, as on the mesh: the long waves flatten over the shallows; deep water where unknown.
        const waveDepth = mix(float(WAVE_UNKNOWN_DEPTH_METERS), depth, depthKnown) as unknown as Node<'float'>
        // Waves only on the globe's sea, outside the mesh: land and the sea the mesh covers skip them.
        const waves = this.nodes.waveSurface.sampleWaves(
          plane,
          terrainWaterMask.greaterThan(0).and(terrainFlatMorph.lessThan(1)).and(underMesh.not()) as unknown as Node<'bool'>,
          waveDepth,
        )
        const onSea = terrainWaterMask.mul(float(1).sub(terrainFlatMorph))
        const body = this.waterBody(depth, depthKnown)
        // Off the sea (and on the flat map) the foam is the whitecap share, as without waves.
        const foam = mix(this.nodes.whitecaps, waves.foam, onSea)
        const bubbles = (waves.bubbles ?? float(0)).mul(onSea) as unknown as Node<'float'>
        const surface = mix(this.withBubbles(body, bubbles), vec3(FOAM_ALBEDO), foam)
        const onGlobe = mix(surface, ground, this.nodes.imageryOpacity)
        const onFlatMap = mix(ground, this.nodes.flatMapColor, this.nodes.flatMapColorWeight)
        const sea = mix(onGlobe, onFlatMap, terrainFlatMorph)

        return {
          color: vec4(mix(ground, sea, terrainWaterMask), inputs.color.a) as unknown as Node<'vec4'>,
          roughness: mix(
            inputs.roughness,
            this.waterRoughness(waves.resolvedMeanSquareSlope.mul(onSea), foam as unknown as Node<'float'>),
            terrainWaterMask,
          ) as unknown as Node<'float'>,
          metalness: mix(inputs.metalness, float(0), terrainWaterMask) as unknown as Node<'float'>,
          mask: inputs.mask.and(underMesh.not()) as unknown as Node<'bool'>,
          // The waves tilt the surface: their slopes, east and north, taken off the ground's normal.
          normal: inputs.normal
            .sub(cameraViewMatrix.mul(vec4(waves.east, 0)).xyz.mul(waves.slope.x.mul(onSea)))
            .sub(cameraViewMatrix.mul(vec4(waves.north, 0)).xyz.mul(waves.slope.y.mul(onSea)))
            .normalize() as unknown as Node<'vec3'>,
        }
      },
    }
  }
}
