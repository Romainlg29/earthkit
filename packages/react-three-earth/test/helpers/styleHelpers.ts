import type { RenderTarget } from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import { describe, expect, it, vi } from 'vitest'

import type { StyleSpecification } from '../../src/vector/styleTypes.js'

import { MapStyleSource } from '../../src/core/sources.js'
import { ImageryCompositor } from '../../src/tiles/imagery/ImageryCompositor.js'
import { MapStyle, type SequencedStyleChange } from '../../src/vector/MapStyle.js'
import type { MapStyleBackend } from '../../src/vector/MapStyleBackend.js'
import { bucketKey, MapStyleOverlay } from '../../src/vector/MapStyleOverlay.js'
import { StyleLayer } from '../../src/vector/StyleLayer.js'
import { FeatureColorTable, featureKey } from '../../src/vector/worker/featureState.js'
import { MapStyleProcessor } from '../../src/vector/worker/MapStyleProcessor.js'
import { applyStyleCommand, copyStyleDocument, type StyleDocumentLayer } from '../../src/vector/worker/styleDocument.js'
import type { FeatureStateChange, StyleCommand, TileBucket, TileRequest } from '../../src/vector/worker/types.js'
import { createFakeFetch } from './encodeArchives.js'
import { encodeVectorTile } from './encodeVectorTile.js'

export const TILES = 'https://maps.test/{z}/{x}/{y}.pbf'
export const square = (min: number, max: number) =>
  [
    [min, min],
    [max, min],
    [max, max],
    [min, max],
    [min, min],
  ] as Array<[number, number]>

export const baseStyle = () => {
  return {
    version: 8,
    state: { highlight: { default: 'none' } },
    sources: { base: { type: 'vector', tiles: [TILES] }, other: { type: 'vector', tiles: ['https://other.test/{z}/{x}/{y}.pbf'] } },
    layers: [
      { id: 'background', type: 'background', paint: { 'background-color': '#000000' } },
      {
        id: 'buildings',
        type: 'fill',
        source: 'base',
        'source-layer': 'buildings',
        paint: { 'fill-color': ['case', ['boolean', ['feature-state', 'hover'], false], '#ff0000', 'rgba(0, 0, 0, 0)'] },
      },
      {
        id: 'roads',
        type: 'line',
        source: 'base',
        'source-layer': 'roads',
        paint: { 'line-color': '#00ff00', 'line-width': ['case', ['boolean', ['feature-state', 'selected'], false], 8, 2] },
      },
      {
        id: 'parks',
        type: 'fill',
        source: 'other',
        'source-layer': 'parks',
        filter: ['==', ['global-state', 'highlight'], 'parks'],
        paint: { 'fill-color': '#0000ff' },
      },
    ],
  } as StyleSpecification & { layers: StyleDocumentLayer[] }
}

export const tileFiles = () => {
  const base = encodeVectorTile([
    {
      name: 'buildings',
      features: [
        { type: 'Polygon', id: 7, geometry: [square(0, 1024)], properties: { ref: 'b-7' } },
        { type: 'Polygon', geometry: [square(2048, 3072)] },
      ],
    },
    {
      name: 'roads',
      features: [
        {
          type: 'LineString',
          id: 3,
          geometry: [
            [
              [0, 3000],
              [4096, 3000],
            ],
          ],
        },
      ],
    },
  ])
  const other = encodeVectorTile([{ name: 'parks', features: [{ type: 'Polygon', geometry: [square(0, 4096)] }] }])

  return { 'https://maps.test/0/0/0.pbf': base, 'https://other.test/0/0/0.pbf': other }
}

export const createProcessor = async (style: object = baseStyle(), extra: object = {}) => {
  const { fetch } = createFakeFetch(tileFiles())
  const fetchSpy = vi.fn(fetch)
  const processor = await MapStyleProcessor.create(
    { style, baseUrl: 'https://maps.test/', requestHeaders: {}, localFontFamily: 'sans-serif', ...extra },
    { fetch: fetchSpy as typeof globalThis.fetch },
  )
  const process = (sourceId = 'base') => processor.processTile({ sourceId, x: 0, y: 0, z: 0, zoom: 0 })

  return { processor, process, fetchSpy }
}

/** Distinct (r, g, b, a) colours of a bucket's shape vertices that use no slot. */
export const bakedColors = (bucket: TileBucket): string[] => {
  const shapes = bucket.shapes!
  const colors = new Set<string>()

  for (let vertex = 0; vertex < shapes.colors.length / 4; vertex++) {
    if ((shapes.colorSlots?.[vertex] ?? 0) !== 0) continue

    colors.add([...shapes.colors.subarray(vertex * 4, vertex * 4 + 4)].join(','))
  }

  return [...colors]
}

/** A loaded MapStyle and the changes it hands out. */
export const loadedStyle = async (style: StyleSpecification = baseStyle()) => {
  const mapStyle = new MapStyle({ style, baseUrl: 'https://maps.test/' })
  const changes: SequencedStyleChange[] = []

  mapStyle.subscribe(batch => changes.push(...batch))
  await mapStyle.load()

  return { mapStyle, changes, commands: () => changes.flatMap(({ change }) => (change.type === 'command' ? [change.command] : [])) }
}

export const microtask = () =>
  new Promise<void>(resolve => {
    queueMicrotask(resolve)
  })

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

/**
 * A `MapStyleOverlay` on a fake backend: tile (2, 1) at zoom 2 of source "base" draws feature "hot" with a slot,
 * tile (0, 3) bakes feature "wide". Records processed tiles, drawn regions and messages sent.
 */
export class StyleTestOverlay extends MapStyleOverlay {
  readonly processed: string[] = []
  readonly drawnRegions: string[] = []
  readonly sentStates: FeatureStateChange[][] = []
  readonly sentCommands: StyleCommand[][] = []
  rebuiltSources: string[] = ['base']
  readonly renderer = fakeRenderer()

  constructor(style: MapStyle) {
    super({ style, createWorker: null })
    this.compositor = new ImageryCompositor({ budgetMilliseconds: Infinity })
    const summary = {
      sources: [
        { id: 'base', minimumZoom: 0, maximumZoom: 14 },
        { id: 'other', minimumZoom: 0, maximumZoom: 14 },
      ],
      backgroundByZoom: [],
      skippedLayers: [],
      attributions: [],
      backgroundPatternByZoom: [],
      missingBackgroundImages: [],
      spriteImageIds: [],
      customLayerTypes: [],
      missingLayerTypes: [],
    }
    const backend: MapStyleBackend = {
      init: () => Promise.resolve(summary),
      reload: () => Promise.resolve(summary),
      processTile: (request: TileRequest) => {
        const key = bucketKey(request)

        this.processed.push(key)
        const hot = request.sourceId === 'base' && request.x === 2 && request.y === 1
        const wide = request.sourceId === 'base' && request.x === 0 && request.y === 3

        return Promise.resolve({
          shapes: null,
          text: null,
          layers: [],
          atlas: null,
          images: [],
          missingImages: [],
          featureStateKeys: hot ? ['hot'] : [],
          rebuildFeatureKeys: wide ? ['wide'] : [],
          featureStateVersion: this.featureStateVersion,
          byteLength: 1,
        })
      },
      invalidate: () => {},
      updateStyle: commands => {
        this.sentCommands.push(commands)

        return Promise.resolve({ summary, rebuiltSources: this.rebuiltSources, errors: [] })
      },
      updateFeatureStates: changes => Promise.resolve(void this.sentStates.push(changes)),
      setImage: () => Promise.resolve({ rebuild: false, backgroundPatternByZoom: [], missingBackgroundImages: [] }),
      queryRenderedFeatures: () => Promise.resolve([]),
      querySourceFeatures: () => Promise.resolve([]),
      setLayerTypes: () => Promise.resolve({ summary, rebuiltSources: [], errors: [] }),
      querySource: () => Promise.resolve(null),
      dispose: () => {},
    }

    this.backend = backend
    this.summary = summary
    this.snapshotSequence = 0
    this.unsubscribe = style.subscribe(this.receiveStyleChanges)
  }

  async settle(): Promise<void> {
    for (let frame = 0; frame < 20; frame++) {
      await new Promise(resolve => {
        setTimeout(resolve, 0)
      })
      this.compositor!.render(this.renderer)
    }
  }

  protected override drawRegion(_renderer: WebGPURenderer, _compositor: ImageryCompositor, _output: RenderTarget, range: readonly number[]): void {
    this.drawnRegions.push(range.join('_'))
  }
}

// Regions of 1/8 × 1/8 are textured at zoom 2 (tiles of 1/4).
export const tileCenter = [0.5, 0.5, 0.625, 0.625] // tile (2, 1)
export const farAway = [0, 0, 0.125, 0.125] // tile (0, 3)

export const setUp = async () => {
  const mapStyle = new MapStyle({
    style: { version: 8, sources: { base: { type: 'vector', tiles: [TILES] }, other: { type: 'vector', tiles: [TILES] } }, layers: [] },
    baseUrl: 'https://maps.test/',
  })

  await mapStyle.load()
  const overlay = new StyleTestOverlay(mapStyle)

  void overlay.lockTexture(tileCenter)
  void overlay.lockTexture(farAway)
  await overlay.settle()
  overlay.processed.length = 0
  overlay.drawnRegions.length = 0

  return { mapStyle, overlay }
}

export const setUpOfMapstyleoverlayFeatureQueries = async () => {
  const mapStyle = new MapStyle({
    style: { version: 8, sources: { base: { type: 'vector', tiles: [TILES] }, other: { type: 'vector', tiles: [TILES] } }, layers: [] },
    baseUrl: 'https://maps.test/',
  })

  await mapStyle.load()
  const overlay = new StyleTestOverlay(mapStyle)

  void overlay.lockTexture(tileCenter)
  void overlay.lockTexture(farAway)
  await overlay.settle()
  const backend = (overlay as unknown as { backend: MapStyleBackend }).backend
  const rendered = vi.spyOn(backend, 'queryRenderedFeatures')
  const source = vi.spyOn(backend, 'querySourceFeatures')

  return { overlay, rendered, source }
}
