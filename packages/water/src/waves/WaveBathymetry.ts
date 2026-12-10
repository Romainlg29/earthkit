import { RasterDemSource, Terrain, type RasterDemSourceOptions } from '@earthkit/globe'
import type { Camera, Object3D } from 'three'
import type { WebGPURenderer } from 'three/webgpu'

/** The seafloor's depth from elevation tiles, as `Water`'s `bathymetry` takes it: a raster DEM source's options. */
export type WaterBathymetry = Omit<RasterDemSourceOptions, 'flattenBelowSeaLevel'>

/** The memory the bathymetry's tiles may take, bytes: it only needs the coasts near the camera. */
export const WAVE_BATHYMETRY_MEMORY_BUDGET_BYTES = 64 * 1024 * 1024
/**
 * The bathymetry's screen-space error target, pixels: coarser than a terrain's, as the depth cache's texels are a few
 * metres to tens of metres wide and bathymetry is rarely finer than 100 m.
 */
export const WAVE_BATHYMETRY_ERROR_TARGET_PIXELS = 12

/**
 * The seafloor from elevation tiles (GEBCO, EMODnet, Terrarium), for the sea's depth cache: a terrain of its own that no
 * frame draws. Its tiles load for the camera as the earth's do, lie flat on the ellipsoid (exaggeration 0, so a trench
 * stays in the cache's view) and are drawn only by `Terrain.renderTiles`, from above, into the depth cache.
 * @example
 * import { WaveBathymetry } from '@earthkit/water'
 *
 * // `Water` builds one from its `bathymetry` setting; one made by hand loads for a camera each frame the sea is drawn.
 * const bathymetry = new WaveBathymetry({
 *   url: 'https://tiles.example.com/bathymetry/{z}/{x}/{y}.png',
 *   encoding: 'terrarium',
 *   maximumZoom: 12,
 * })
 * const seaLevelMeters = bathymetry.seaLevelMeters
 * bathymetry.dispose()
 */
export class WaveBathymetry {
  readonly terrain: Terrain
  readonly options: WaterBathymetry

  constructor(options: WaterBathymetry) {
    this.options = options
    const source = new RasterDemSource({ ...options, flattenBelowSeaLevel: false })

    this.terrain = new Terrain({
      sources: [source],
      fade: false,
      memoryBudgetBytes: WAVE_BATHYMETRY_MEMORY_BUDGET_BYTES,
      errorTargetPixels: WAVE_BATHYMETRY_ERROR_TARGET_PIXELS,
      exaggeration: 0,
    })
    // Off the frame's layer: the earth's camera never draws these tiles (nor rays pick them); `renderTiles` still does.
    ;(this.terrain.tiles as unknown as { addEventListener(type: 'load-model', listener: (event: { scene: Object3D }) => void): void }).addEventListener(
      'load-model',
      ({ scene }) => {
        scene.traverse(object => object.layers.disable(0))
      },
    )
  }

  /** The heights' sea level, metres: depths are measured down from it. */
  get seaLevelMeters(): number {
    return this.options.seaLevelMeters ?? 0
  }

  /** The object to add under the earth (in ECEF), so the tiles have a place in the scene. */
  get object(): Object3D {
    return this.terrain.object
  }

  /** Loads the tiles this camera sees. Call each frame the sea's mesh is drawn. */
  update(camera: Camera, renderer: WebGPURenderer): void {
    this.terrain.update(camera, renderer)
  }

  dispose(): void {
    this.terrain.dispose()
  }
}
