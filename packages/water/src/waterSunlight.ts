import { type Earth } from '@earthkit/globe'
import { type SunShadowMap } from '@earthkit/globe/atmosphere'
import { Vector3 } from 'three'
import { float, Fn, uniform } from 'three/tsl'
import type { Node } from 'three/webgpu'

import { causticFocusingPerMeter, refractedSunDirection } from './waves/caustics.js'
import type { WaveMesh } from './waves/WaveMesh.js'
import { earthCenteredFromGeographic } from './waves/waveGeodesy.js'
import type { WaveSurface } from './waves/WaveSurface.js'

/** The share of the light on the seafloor coming straight from the sun without an atmosphere to say (a clear day's). */
const DIRECT_SUN_SHARE_WITHOUT_SKY = 0.8

/**
 * The sun as the sea sees it, as uniforms followed every frame: its direction and light in the wave plane, under the
 * water for the caustics, and the sun shadows' map over the plane.
 *
 * @internal
 */
export class WaterSunlight {
  /** Towards the sun from under a flat sea, in the wave plane's frame (`refractedSunDirection`). */
  readonly sunUnderWater = uniform(new Vector3(0, 0, 1))
  /** How strongly the waves focus sunlight per metre of depth (`causticFocusingPerMeter`). */
  readonly causticFocusing = uniform(causticFocusingPerMeter({ x: 0, y: 0, z: 1 }))
  /** The share of the light on the seafloor that comes straight from the sun (the rest is the sky's): what caustics focus. */
  readonly directSunShare = uniform(DIRECT_SUN_SHARE_WITHOUT_SKY)
  /** Towards the sun, in the wave plane's frame (x east, y north, z up). */
  readonly sunInPlane = uniform(new Vector3(0, 0, 1))
  /** The wave plane's frame in ECEF, kilometres for its origin (at sea level), for the sun shadows (`earth.sunShadows`) on the mesh. */
  readonly planeOriginKilometers = uniform(new Vector3())
  readonly planeEast = uniform(new Vector3(1, 0, 0))
  readonly planeNorth = uniform(new Vector3(0, 1, 0))
  /** Towards the sun, unit, in ECEF axes. */
  readonly sunDirection = uniform(new Vector3(0, 0, 1))
  /** The sunlight reaching the sea under the camera, through the atmosphere, in the scene's units; 0 without one. */
  readonly sunIlluminance = uniform(new Vector3())
  /** The share of the sun the clouds let through (`1 - cloudCover`), scaling `sunIlluminance`. */
  throughClouds = 1
  /** The sun shadow map the mesh's material was built with; undefined until built. */
  protected builtShadowMap: SunShadowMap | null | undefined = undefined
  protected readonly earth: () => Earth | null

  /** `earth`: the earth the plugin is installed on, read when the mesh's material is built. */
  constructor(earth: () => Earth | null) {
    this.earth = earth
  }

  /** Places the wave plane in ECEF for the sun shadows, after the surface laid (or moved) it this frame. @hot */
  followPlane(surface: WaveSurface): void {
    if (surface.planeOrigin(this.planeOriginKilometers.value) === null) return

    this.planeOriginKilometers.value.multiplyScalar(1 / 1000)
    surface.planeDirectionToEarth(this.planeEast.value.set(1, 0, 0))
    surface.planeDirectionToEarth(this.planeNorth.value.set(0, 1, 0))
  }

  /** Builds the mesh's material again when the atmosphere (and so its sun shadow map) changed since it was built. @hot */
  followShadowMap(earth: Earth, mesh: WaveMesh): void {
    const map = earth.atmosphere?.context.sunShadowMap ?? null

    if (this.builtShadowMap === undefined || this.builtShadowMap === map) return

    this.builtShadowMap = undefined
    mesh.material.needsUpdate = true
  }

  /** Points the light scattered through the crests at the atmosphere's sun, with its light where the camera is. @hot */
  follow(earth: Earth, surface: WaveSurface): void {
    const { atmosphere } = earth

    if (atmosphere === null || !Number.isFinite(surface.cameraHeightMeters)) {
      this.sunIlluminance.value.set(0, 0, 0)
      this.followUnderWater(DIRECT_SUN_SHARE_WITHOUT_SKY)

      return
    }

    surface.directionToPlane(atmosphere.sunDirectionECEF, this.sunInPlane.value)
    this.sunDirection.value.copy(atmosphere.sunDirectionECEF)
    const position = earthCenteredFromGeographic(
      (surface.cameraLongitudeRadians * 180) / Math.PI,
      (surface.cameraLatitudeRadians * 180) / Math.PI,
      surface.seaLevelMeters,
      scratchPosition,
    )
    const { sun, sky, skyAvailable } = atmosphere.getSunAndSkyIlluminance(position, scratchIlluminance)

    this.sunIlluminance.value.copy(sun).multiplyScalar(atmosphere.opacity * this.throughClouds)
    // The sun's light on the level seafloor against the sky's: caustics focus the sun's alone.
    const direct = luminance(this.sunIlluminance.value) * Math.max(this.sunInPlane.value.z, 0)
    const diffuse = luminance(sky) * atmosphere.opacity

    this.followUnderWater(skyAvailable ? direct / Math.max(direct + diffuse, 1e-9) : this.sunInPlane.value.z > 0 ? DIRECT_SUN_SHARE_WITHOUT_SKY : 0)
  }

  /** The sun seen from under the water, for the caustics: its refracted direction, how the waves focus it, and its share of the light. @hot */
  protected followUnderWater(directSunShare: number): void {
    refractedSunDirection(this.sunInPlane.value, this.sunUnderWater.value)
    this.causticFocusing.value = causticFocusingPerMeter(this.sunInPlane.value)
    this.directSunShare.value = directSunShare
  }

  /**
   * The share of the sun that reaches a point of the mesh past what stands in its way (`earth.sunShadows`: clouds), as
   * the material's own sunlight gets: 1 without a shadow. Read from the atmosphere's sun shadow map, so a shadow
   * registered or removed recompiles nothing; the material is built again only when the atmosphere itself changes.
   */
  shadow(plane: Node<'vec2'>): Node<'float'> {
    return Fn(() => {
      const map = this.earth()?.atmosphere?.context.sunShadowMap ?? null

      this.builtShadowMap = map
      if (map === null) return float(1)

      const positionKilometers = (this.planeOriginKilometers as unknown as Node<'vec3'>)
        .add((this.planeEast as unknown as Node<'vec3'>).mul(plane.x.div(1000)))
        .add((this.planeNorth as unknown as Node<'vec3'>).mul(plane.y.div(1000))) as unknown as Node<'vec3'>

      // The sea is at the bottom of the air, under every caster.
      return map.transmittance(positionKilometers, float(0))
    })() as unknown as Node<'float'>
  }
}

/** Relative luminance of a linear RGB colour (Rec. 709). */
const luminance = (color: { x: number; y: number; z: number }): number => {
  return 0.2126 * color.x + 0.7152 * color.y + 0.0722 * color.z
}

const scratchPosition = new Vector3()
const scratchIlluminance = { sun: new Vector3(), sky: new Vector3(), skyAvailable: false }
