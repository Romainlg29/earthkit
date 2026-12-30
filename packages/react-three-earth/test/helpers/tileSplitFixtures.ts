import { QuantizedMeshLoader } from '3d-tiles-renderer/src/three/plugins/loaders/QuantizedMeshLoader.js'
import { ImageOverlayPlugin } from '3d-tiles-renderer/three/plugins'
import { WGS84_ELLIPSOID } from '3d-tiles-renderer/three'
import { BufferAttribute, BufferGeometry, Group, Matrix4, Mesh, MeshStandardMaterial, Vector3, type Object3D } from 'three'

import { encodeQuantizedMeshTile } from '../../../../apps/playground/fixtures/quantizedMesh.js'

/** A terrain tile's scene: one mesh in a group, its world matrices current, and its region when it has one. */
export interface TileScene {
  scene: Group
  region: number[] | null
}

const inGroup = (mesh: Mesh, region: number[] | null): TileScene => {
  const scene = new Group()

  scene.add(mesh)
  scene.updateMatrixWorld(true)

  return { scene, region }
}

/** A tile of the playground's fixture terrain, parsed as `QuantizedMeshPlugin` parses it (with skirts). */
export const quantizedMeshTile = (level: number, x: number, y: number): TileScene => {
  const loader = new QuantizedMeshLoader()
  const span = Math.PI / 2 ** level

  loader.ellipsoid.copy(WGS84_ELLIPSOID)
  loader.minLon = -Math.PI + x * span
  loader.maxLon = loader.minLon + span
  loader.minLat = -Math.PI / 2 + y * span
  loader.maxLat = loader.minLat + span
  loader.skirtLength = 100

  const bytes = encodeQuantizedMeshTile(level, x, y)
  const mesh = loader.parse(bytes.slice().buffer)

  return inGroup(mesh, [loader.minLon, loader.minLat, loader.maxLon, loader.maxLat, 0, 4000])
}

/**
 * A `cells` × `cells` grid on a 10 km patch of a sphere the Earth's size, like a raster DEM tile: positions about the mesh's
 * centre, normals, uvs and a layer's uvs (which a split leaves out).
 */
export const gridTile = (cells: number, region: number[] | null = null): TileScene => {
  const side = cells + 1
  const positions = new Float32Array(side * side * 3)
  const normals = new Float32Array(side * side * 3)
  const uvs = new Float32Array(side * side * 2)
  const center = new Vector3(6371000, 0, 0)

  for (let row = 0; row < side; row++) {
    for (let column = 0; column < side; column++) {
      const vertex = row * side + column
      const longitude = (column / cells - 0.5) * 0.0016 + 0.0001234
      const latitude = (row / cells - 0.5) * 0.0016 + 0.0000567
      const radius = 6371000 + 300 * Math.sin(column * 0.7) * Math.cos(row * 0.3)
      const normal = new Vector3(Math.cos(latitude) * Math.cos(longitude), Math.cos(latitude) * Math.sin(longitude), Math.sin(latitude))

      normal.toArray(normals, vertex * 3)
      normal
        .multiplyScalar(radius)
        .sub(center)
        .toArray(positions, vertex * 3)
      uvs[vertex * 2] = column / cells
      uvs[vertex * 2 + 1] = row / cells
    }
  }

  const index = new Uint16Array(cells * cells * 6)
  let corner = 0

  for (let row = 0; row < cells; row++) {
    for (let column = 0; column < cells; column++) {
      const first = row * side + column

      index.set([first, first + 1, first + side + 1, first, first + side + 1, first + side], corner)
      corner += 6
    }
  }

  const geometry = new BufferGeometry()

  geometry.setIndex(new BufferAttribute(index, 1))
  geometry.setAttribute('position', new BufferAttribute(positions, 3))
  geometry.setAttribute('normal', new BufferAttribute(normals, 3))
  geometry.setAttribute('uv', new BufferAttribute(uvs, 2))
  geometry.setAttribute(
    'layer_uv_0',
    new BufferAttribute(
      uvs.map(value => value * 0.5),
      2,
    ),
  )

  const mesh = new Mesh(geometry, new MeshStandardMaterial())

  mesh.position.copy(center)

  return inGroup(mesh, region)
}

/** A tile as upstream's split reads it, without children. */
export const splitTile = (region: number[] | null) => ({
  refine: 'REPLACE',
  children: [] as object[],
  internal: { virtualChildCount: 0 },
  boundingVolume: region === null ? { sphere: [6371000, 0, 0, 10000] } : { region: [...region] },
  engineData: { transformInverse: new Matrix4().makeTranslation(-6371000, 0, 0) },
  geometricError: 100,
})

type SplitVectors = (scene: Object3D, tile: object, center: Vector3) => { directions: Vector3[]; hash: string }

const upstream = ImageOverlayPlugin.prototype as unknown as {
  expandVirtualChildren(this: unknown, scene: Object3D, tile: object): Promise<void>
  _getSplitVectors: SplitVectors
}

export const upstreamExpandVirtualChildren = upstream.expandVirtualChildren

/** The plugin a split reads: one overlay with more detail than the tile, projected on the ellipsoid (two directions). */
export const splitHost = (tile: object) => {
  const overlay = { frame: null, shouldSplit: () => true }

  return {
    enableTileSplitting: true,
    resolution: 256,
    tiles: { surface: WGS84_ELLIPSOID },
    overlayInfo: new Map([[overlay, { tileInfo: new Map([[tile, { target: {}, range: [] }]]) }]]),
    _getSplitVectors: upstream._getSplitVectors,
  }
}
