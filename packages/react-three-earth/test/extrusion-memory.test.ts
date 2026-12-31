import type { BufferAttribute, Mesh } from 'three'
import type { Renderer } from 'three/webgpu'
import { describe, expect, it, vi } from 'vitest'

import { Extrusions } from '../src/vector/extrusions/Extrusions.js'
import { createExtrusionTile, type ExtrusionTile } from '../src/vector/extrusions/extrusionTiles.js'
import { ExtrusionBuilder } from '../src/vector/worker/extrusions.js'
import type { ExtrusionMesh } from '../src/vector/worker/types.js'

const request = { sourceId: 'base', x: 8192, y: 8192, z: 14, zoom: 14, extrusions: true }

/** Two layers of one building each. */
const processedTile = (): ExtrusionMesh => {
  const builder = new ExtrusionBuilder(request)
  const corners = [
    [1000, 1000],
    [1200, 1000],
    [1200, 1200],
    [1000, 1200],
    [1000, 1000],
  ]

  for (const [index, layerId] of ['near', 'far'].entries()) {
    builder.beginLayer(layerId, index, 1, 1)
    builder.addBuilding([[corners.map(([x, y]) => ({ x: x! + index * 500, y: y! }))]], {
      baseMeters: 0,
      heightMeters: 30,
      nextZoomBaseMeters: 0,
      nextZoomHeightMeters: 30,
      color: [255, 255, 255, 255],
      verticalGradient: false,
    })
  }

  return builder.build()!
}

/** A renderer that holds what it `uploaded`, under the name its backend gives the buffer. */
const rendererHolding = (bufferName: 'buffer' | 'bufferGPU') => {
  const uploaded = new Map<object, object>()
  const renderer = {
    backend: { has: (attribute: object) => uploaded.has(attribute), get: (attribute: object) => uploaded.get(attribute) },
  } as unknown as Renderer

  return { renderer, upload: (attribute: BufferAttribute) => void uploaded.set(attribute, { [bufferName]: {} }) }
}

interface Internals {
  tiles: Map<string, ExtrusionTile>
  setTileExtrusions(tile: ExtrusionTile, extrusions: ExtrusionMesh | null): void
  releaseTile(tile: ExtrusionTile): void
  followRenderer(renderer: Renderer | null): void
}

const setUp = () => {
  const rebuildTiles = vi.fn()
  const extrusions = new Extrusions({ summary: null, maximumZoom: 14, opacity: 1, acquireExtrusionTile: () => null as never }, rebuildTiles)
  const internals = extrusions as unknown as Internals
  const place = (mesh: ExtrusionMesh): ExtrusionTile => {
    const tile = createExtrusionTile('tile', request, { promise: new Promise<never>(() => {}), release: () => {} })

    internals.tiles.set('tile', tile)
    internals.setTileExtrusions(tile, mesh)

    return tile
  }

  return { extrusions, internals, place, rebuildTiles }
}

const attributesOf = ({ geometry }: Mesh): Map<string, BufferAttribute> =>
  new Map([...Object.entries(geometry.attributes as Record<string, BufferAttribute>), ['index', geometry.index!]])

const draw = (mesh: Mesh, renderer: Renderer): void => {
  mesh.onAfterRender(renderer as never, null as never, null as never, mesh.geometry, mesh.material as never, null as never)
}

describe('the vertices of buildings on the page', () => {
  it.each(['buffer', 'bufferGPU'] as const)('are let go once uploaded, but for the elevations written later (%s)', bufferName => {
    const { place } = setUp()
    const mesh = processedTile()
    const [near, far] = place(mesh).buildings!.layers
    const attributes = attributesOf(near!.color)
    const counts = [...attributes.values()].map(({ count }) => count)
    const { renderer, upload } = rendererHolding(bufferName)

    // The shader has not taken the colours yet (a depth pass): they stay, the rest goes.
    for (const [name, attribute] of attributes) if (name !== 'extrusionColor') upload(attribute)

    draw(near!.color, renderer)
    const held = () => [...attributes].filter(([, { array }]) => array.length > 0).map(([name]) => name)

    expect(held()).toEqual(['extrusionColor', 'elevation'])
    upload(attributes.get('extrusionColor')!)
    draw(near!.color, renderer)
    expect(held()).toEqual(['elevation'])
    // What three still reads of them.
    expect([...attributes.values()].map(({ count }) => count)).toEqual(counts)
    expect(attributes.get('index')!.array).toBeInstanceOf(Uint16Array)
    // Another layer's triangles wait for its own draw, and the processed tile holds no second reference.
    expect(far!.color.geometry.index!.array.length).toBeGreaterThan(0)
    expect(mesh.positions.length + mesh.flatPositions.length + mesh.normals.length + mesh.colors.length + mesh.indices.length).toBe(0)
  })

  it('are not read again when a mesh is first drawn after they went: its bounding sphere is known', () => {
    const { place } = setUp()
    const [near] = place(processedTile()).buildings!.layers
    const { renderer, upload } = rendererHolding('buffer')

    for (const attribute of attributesOf(near!.color).values()) upload(attribute)

    draw(near!.color, renderer)
    // Three measures it for its sort when there is none: here, once the layer turns translucent.
    expect(near!.depth.geometry.boundingSphere!.radius).toBeGreaterThan(10)
  })

  it('leave their meshes with the processed tile, drawn again when it is held again and freed when it leaves the cache', () => {
    const { extrusions, internals, place } = setUp()
    const mesh = processedTile()
    const first = place(mesh)
    const buildings = first.buildings!
    const disposed = vi.fn()

    buildings.layers[0]!.color.geometry.addEventListener('dispose', disposed)
    internals.releaseTile(first)
    expect(extrusions.object.children).toEqual([])
    expect(disposed).not.toHaveBeenCalled()
    expect(place(mesh).buildings).toBe(buildings)
    expect(extrusions.object.children).toEqual([buildings.group])
    extrusions.disposeBuildings(mesh)
    expect(disposed).toHaveBeenCalledOnce()
    expect(extrusions.object.children).toEqual([])
  })

  it('are processed again for another renderer, which draws none of the old meshes', () => {
    const { extrusions, internals, place, rebuildTiles } = setUp()

    internals.followRenderer(rendererHolding('buffer').renderer)
    place(processedTile())

    expect(rebuildTiles).not.toHaveBeenCalled()
    internals.followRenderer(rendererHolding('buffer').renderer)
    expect(rebuildTiles).toHaveBeenCalledOnce()
    expect(extrusions.object.children).toEqual([])
    // Asked for again as new tiles.
    expect(internals.tiles.size).toBe(0)
  })
})
