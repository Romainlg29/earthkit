import { RenderTarget } from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import { describe, expect, it, vi } from 'vitest'

import type { GeographicBounds } from '../../src/core/camera.js'
import { MapStyleSource } from '../../src/core/sources.js'
import { COMPOSITION_DEFERRED, ImageryCompositor } from '../../src/tiles/imagery/ImageryCompositor.js'
import type { MapStyleBackend } from '../../src/vector/MapStyleBackend.js'
import { bucketKey, MapStyleOverlay } from '../../src/vector/MapStyleOverlay.js'
import { RefCountedCache } from '../../src/vector/RefCountedCache.js'
import { MapStyleProcessor } from '../../src/vector/worker/MapStyleProcessor.js'
import { boundsToMercatorRectangles, tileOverlaps } from '../../src/vector/worker/rectangles.js'
import type { ImageChange, TileBucket, TileRequest } from '../../src/vector/worker/types.js'
import { createFakeFetch } from './encodeArchives.js'
import { encodeVectorTile } from './encodeVectorTile.js'

/** Just enough of `WebGPURenderer` for the compositor. */
export const fakeRenderer = (): WebGPURenderer => {
  let target: RenderTarget | null = null
  let mrt: object | null = null

  return {
    autoClear: false,
    getRenderTarget: () => target,
    setRenderTarget: (next: RenderTarget | null) => void (target = next),
    getActiveCubeFace: () => 0,
    getActiveMipmapLevel: () => 0,
    getMRT: () => mrt,
    setMRT: (next: object | null) => void (mrt = next),
    getClearAlpha: () => 1,
    getClearColor: <Value>(color: Value) => color,
    setClearColor: () => {},
    render: () => {},
  } as unknown as WebGPURenderer
}

/** Normalised Web Mercator x, y (y up) to degrees. */
export const toDegrees = (x: number, y: number): { longitudeDegrees: number; latitudeDegrees: number } => {
  return { longitudeDegrees: x * 360 - 180, latitudeDegrees: (Math.atan(Math.sinh(Math.PI * (2 * y - 1))) * 180) / Math.PI }
}

export const boundsAround = (minimumX: number, minimumY: number, maximumX: number, maximumY: number): GeographicBounds => {
  const southWest = toDegrees(minimumX, minimumY)
  const northEast = toDegrees(maximumX, maximumY)

  return {
    westDegrees: southWest.longitudeDegrees,
    southDegrees: southWest.latitudeDegrees,
    eastDegrees: northEast.longitudeDegrees,
    northDegrees: northEast.latitudeDegrees,
  }
}

export interface Draw {
  region: string
  output: RenderTarget
  /** Data version of each tile drawn, by tile key. */
  versions: Map<string, number>
}

/**
 * A `MapStyleOverlay` on a fake backend whose tiles carry a data version (in `byteLength`), drawn through a
 * real `ImageryCompositor` with a fake renderer. `drawRegion` records what each region drew.
 */
export class TestOverlay extends MapStyleOverlay {
  readonly draws: Draw[] = []
  /** Data version per tile key; bump it to change a tile "on the server". */
  readonly serverVersions = new Map<string, number>()
  readonly processed: string[] = []
  readonly invalidations: unknown[] = []
  /** Image ids each tile's patterns use, by tile key. */
  readonly tileImages = new Map<string, string[]>()
  /** What the fake worker answers to the next image change. */
  nextImageChange: ImageChange = { rebuild: true, backgroundPatternByZoom: [], missingBackgroundImages: [] }
  /** When set, tile loads wait for `releaseHeldTiles`. */
  holdTiles = false
  protected heldTiles: Array<() => void> = []
  readonly renderer = fakeRenderer()

  constructor() {
    super({ style: { version: 8, sources: {}, layers: [] }, baseUrl: 'https://maps.test/', createWorker: null })
    this.summary = {
      sources: [{ id: 'base', minimumZoom: 0, maximumZoom: 14 }],
      backgroundByZoom: [],
      skippedLayers: [],
      attributions: [],
      backgroundPatternByZoom: [],
      missingBackgroundImages: [],
      spriteImageIds: [],
      customLayerTypes: [],
      missingLayerTypes: [],
    }
    this.compositor = new ImageryCompositor({ budgetMilliseconds: Infinity })
    const backend: MapStyleBackend = {
      init: () => Promise.resolve(this.summary!),
      processTile: async (request: TileRequest) => {
        const key = bucketKey(request)

        this.processed.push(key)
        const version = this.serverVersions.get(key) ?? 1 // read when the request is made, as a fetch would

        if (this.holdTiles)
          await new Promise<void>(resolve => {
            this.heldTiles.push(resolve)
          })

        return {
          shapes: null,
          text: null,
          layers: [],
          atlas: null,
          images: this.tileImages.get(key) ?? [],
          missingImages: [],
          featureStateKeys: [],
          rebuildFeatureKeys: [],
          featureStateVersion: 0,
          byteLength: version,
        } satisfies TileBucket
      },
      invalidate: rectangles => void this.invalidations.push(rectangles),
      reload: () => Promise.resolve(this.summary!),
      updateStyle: () => Promise.resolve({ summary: this.summary!, rebuiltSources: [], errors: [] }),
      updateFeatureStates: () => {
        return Promise.resolve()
      },
      setImage: () => Promise.resolve(this.nextImageChange),
      queryRenderedFeatures: () => Promise.resolve([]),
      querySourceFeatures: () => Promise.resolve([]),
      setLayerTypes: () => Promise.resolve({ summary: this.summary!, rebuiltSources: [], errors: [] }),
      querySource: () => Promise.resolve(null),
      dispose: () => {},
    }

    this.backend = backend
    this.imagesSent = true
    this.resolveBackendReady()
  }

  releaseHeldTiles(): void {
    for (const resolve of this.heldTiles.splice(0)) resolve()
  }

  /** Lets promises settle, then draws one compositor frame; repeated until nothing is left to do. */
  async settle(): Promise<void> {
    for (let frame = 0; frame < 20; frame++) {
      await new Promise(resolve => {
        setTimeout(resolve, 0)
      })
      this.compositor!.render(this.renderer)
    }
  }

  drawsOf(range: number[]): Draw[] {
    const region = range.join('_')

    return this.draws.filter(draw => draw.region.startsWith(`${region}_`))
  }

  protected override drawRegion(
    _renderer: WebGPURenderer,
    _compositor: ImageryCompositor,
    output: RenderTarget,
    range: readonly number[],
    level: number,
    tiles: ReadonlyArray<{ key: string }>,
    buckets: ReadonlyArray<{ bucket: TileBucket }>,
  ): void {
    const versions = new Map(tiles.map((tile, index) => [tile.key, buckets[index]!.bucket.byteLength]))

    this.draws.push({ region: `${range.join('_')}_${level}`, output, versions })
  }
}

// Regions of 1/8 × 1/8 are textured at zoom 2 (tiles of 1/4); labels reach half a tile into neighbours.
export const tileCenter = [0.5, 0.5, 0.625, 0.625] // tile (2, 1)
export const neighbour = [0.625, 0.5, 0.75, 0.625] // tile (2, 1), next to tile (3, 1)
export const outOfReach = [0.25, 0.5, 0.375, 0.625] // tile (1, 1): tile (3, 1) is out of label reach
export const farAway = [0, 0, 0.125, 0.125] // tile (0, 3), far away
export const tile31 = bucketKey({ sourceId: 'base', x: 3, y: 1, z: 2, zoom: 2 })
export const tile21 = bucketKey({ sourceId: 'base', x: 2, y: 1, z: 2, zoom: 2 })

export const loadedOverlay = async () => {
  const overlay = new TestOverlay()

  overlay.tileImages.set(tile21, ['stripes'])
  for (const range of [tileCenter, neighbour, farAway, outOfReach]) {
    void overlay.lockTexture(range)
    await overlay.settle()
  }

  overlay.draws.length = 0
  overlay.processed.length = 0

  return overlay
}
