import { Vector3, type Camera } from 'three'
import type { WebGPURenderer } from 'three/webgpu'

import type { AtmosphereParameters } from '../../atmosphere/AtmosphereParameters.js'
import type { AtmosphereMapView } from '../../atmosphere/SunShadowMap.js'
import type { SkyLayerRegistry } from '../../plugins/skyLayers.js'
import type { SunShadowRegistry } from '../../plugins/sunShadows.js'
import type { Atmosphere } from '../Atmosphere.js'
import type { Store } from '../store.js'
import { NO_ATMOSPHERE_FEATURES, type EarthAtmosphereState } from './earthState.js'

const mapCameraScratch = /*#__PURE__*/ new Vector3()
// Its sun direction is the atmosphere's own vector, set each frame.
const mapViewScratch: AtmosphereMapView = {
  cameraPositionMeters: mapCameraScratch,
  sunDirection: /*#__PURE__*/ new Vector3(),
  altitudeKilometers: 0,
  lightRevision: 0,
}
const mapAtmosphereScratch = /*#__PURE__*/ new Vector3()

/**
 * The haze `EarthAtmosphereState.setHaze` gave: applied to the earth's atmosphere, and kept for one set later.
 *
 * @internal
 */
export class AtmosphereHaze {
  /** The last haze given to `set`, for an atmosphere set later. */
  parameters: AtmosphereParameters | null = null
  /** True while `set` applies a haze, which warns about fields it cannot change; an atmosphere set later skips it silently. */
  setting = false

  /** `currentAtmosphere` reads the earth's atmosphere. */
  constructor(protected readonly currentAtmosphere: () => Atmosphere | null) {}

  /** Applies the haze to the atmosphere set, and keeps it for the next one. */
  set(parameters: AtmosphereParameters): void {
    const atmosphere = this.currentAtmosphere()

    this.parameters = parameters
    this.setting = true
    if (atmosphere !== null) this.apply(atmosphere)

    this.setting = false
  }

  apply(atmosphere: Atmosphere): void {
    const haze = this.parameters

    if (haze === null) return

    if (atmosphere.canSetParameters(haze)) atmosphere.setParameters(haze)
    // An atmosphere set later was built on purpose with other compiled-in fields: the remembered haze stays out.
    else if (atmosphere === this.currentAtmosphere() && this.setting) {
      console.warn(
        'setHaze: these parameters change more than the haze, which is compiled into the shaders. Give <Atmosphere initialParameters> the new parameters and remount it with a key that changes with them.',
      )
    }
  }
}

/** What plugins draw into the atmosphere's maps: shadows between the sun and the ground, and the sky. */
export interface AtmosphereMapLayers {
  sunShadows: SunShadowRegistry
  skyLayers: SkyLayerRegistry
}

/**
 * Draws the sun shadows into the atmosphere's sun shadow map and the sky layers into its sky layer map, where this
 * frame's camera, sun or layers changed them; with no layers (the flat map, unlit) the maps are cleared of them.
 *
 * @internal
 */
export const drawAtmosphereMaps = (atmosphere: Atmosphere, camera: Camera, renderer: WebGPURenderer, layers: AtmosphereMapLayers | null): void => {
  const { context } = atmosphere

  camera.updateMatrixWorld()
  mapCameraScratch.setFromMatrixPosition(camera.matrixWorld)
  const altitudeKilometers = context.toAtmosphereFrameKilometers(mapCameraScratch, mapAtmosphereScratch).length() - context.model.bottomRadiusKilometers

  mapViewScratch.sunDirection = context.sunDirection.value
  mapViewScratch.altitudeKilometers = altitudeKilometers
  mapViewScratch.lightRevision = context.followLight()
  context.sunShadowMap.update(renderer, camera, layers?.sunShadows ?? null, mapViewScratch)
  context.skyLayerMap.update(renderer, camera, layers?.skyLayers ?? null, mapViewScratch)
}

/**
 * Copies the features of the earth's atmosphere into its `atmosphereStore`, all off without one.
 *
 * @internal
 */
export class AtmosphereMirror {
  protected stop: (() => void) | null = null

  constructor(protected readonly store: Store<EarthAtmosphereState>) {}

  /** Copies this atmosphere from now on, in place of the last one. */
  follow(atmosphere: Atmosphere | null): void {
    this.stop?.()
    this.stop = atmosphere?.store.subscribe(() => this.copy(atmosphere)) ?? null
    this.copy(atmosphere)
  }

  protected copy(atmosphere: Atmosphere | null): void {
    this.store.setState({ ...(atmosphere?.store.getState() ?? NO_ATMOSPHERE_FEATURES), instance: atmosphere })
  }
}
