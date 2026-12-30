// oxlint-disable-next-line typescript/triple-slash-reference -- 3d-tiles-renderer ships no types for its sources; every package compiling this file needs them.
/// <reference path="./upstreamClipping.d.ts" />
// 3DTilesRenderer 0.5.4's `ImageOverlayPlugin.expandVirtualChildren` with `TileSplitClipper` in place of its `GeometryClipper`.
import { getMeshesCartographicRange } from '3d-tiles-renderer/src/three/plugins/images/overlays/utils.js'
import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Group,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  Vector3,
  type Material,
  type Object3D,
  type Texture,
} from 'three'

import { TileSplitClipper } from './TileSplitClipper.js'

/** The private keys upstream's `ImageOverlayPlugin` sets on a split tile and its virtual children (module symbols there). */
export interface SplitKeys {
  splitTileData: symbol
  splitHash: symbol
  originalRefine: symbol
  originalGeometricError: symbol
}

/** The parts of upstream's `ImageOverlayPlugin` a split reads. */
export interface SplitHost {
  enableTileSplitting: boolean | undefined
  resolution: number
  tiles: { surface: object } | null
  _getSplitVectors(scene: Object3D, tile: object, center: Vector3): { directions: Vector3[]; hash: string }
}

/** The parts of a 3DTilesRenderer tile a split reads and writes. */
interface SplitTile {
  refine: string
  children: object[]
  internal: { virtualChildCount: number }
  geometricError: number
  boundingVolume: { region?: number[]; box?: number[]; sphere?: number[] }
  engineData: { transformInverse: Matrix4 }
}

type Keyed = Record<symbol, unknown>

const center = new Vector3()
const sphereCenter = new Vector3()
const scratch = new Vector3()
const box = new Box3()

const symbolNamed = (target: object, name: string): symbol | undefined => Object.getOwnPropertySymbols(target).find(key => key.description === name)

/**
 * Upstream's private keys, read off a one-triangle tile it splits: they are module symbols of its `ImageOverlayPlugin`.
 * Null when it no longer splits that way (another 3d-tiles-renderer version): tiles are then split by upstream.
 *
 * @internal
 */
export const findSplitKeys = (expandVirtualChildren: (scene: Object3D, tile: object) => Promise<void>): SplitKeys | null => {
  const geometry = new BufferGeometry()

  geometry.setAttribute('position', new BufferAttribute(new Float32Array([-1, 0, 0, 1, 0, 0, 0, 1, 0]), 3))
  geometry.setIndex([0, 1, 2])

  const material = new MeshBasicMaterial()
  const scene = new Group().add(new Mesh(geometry, material))
  const tile = {
    refine: 'REPLACE',
    children: [] as object[],
    internal: { virtualChildCount: 0 },
    boundingVolume: { sphere: [0, 0, 0, 1] },
    engineData: { transformInverse: new Matrix4() },
    geometricError: 1,
  }
  const host = {
    enableTileSplitting: true,
    resolution: 1,
    // Upstream's split value subtracts its own scratch centre, which another tile may have left anywhere: whichever
    // side the triangle falls on, one child keeps it.
    _getSplitVectors: () => ({ directions: [new Vector3(1, 0, 0)], hash: 'probe' }),
  }

  try {
    // Upstream's method is `async` but never awaits: the split is done when it returns.
    expandVirtualChildren.call(host, scene, tile).catch(() => {})
  } catch {
    return null
  }

  const child = tile.children[0]
  const splitTileData = child === undefined ? undefined : symbolNamed(child, 'SPLIT_TILE_DATA')
  const splitHash = symbolNamed(tile, 'SPLIT_HASH')
  const originalRefine = symbolNamed(tile, 'ORIGINAL_REFINE')
  const originalGeometricError = symbolNamed(tile, 'ORIGINAL_GEOMETRIC_ERROR')

  for (const split of splitTileData === undefined ? [] : tile.children) {
    ;((split as Keyed)[splitTileData!] as Object3D).traverse(object => {
      if (!(object instanceof Mesh)) return

      ;(object.geometry as BufferGeometry).dispose()
      ;(object.material as Material).dispose()
    })
  }

  geometry.dispose()
  material.dispose()

  if (splitTileData === undefined || splitHash === undefined || originalRefine === undefined || originalGeometricError === undefined) return null

  return { splitTileData, splitHash, originalRefine, originalGeometricError }
}

/** A child's copy of an `ImageBitmap` texture, upstream's: sharing it, the child's disposal would free the parent's image. */
const copyBitmapTexture = (texture: Texture): CanvasTexture => {
  const image = texture.image as { width: number; height: number }
  const canvas = document.createElement('canvas')

  canvas.width = image.width
  canvas.height = image.height

  const context = canvas.getContext('2d')!

  context.scale(1, -1)
  context.drawImage(texture.source.data as ImageBitmap, 0, 0, canvas.width, -canvas.height)

  const copy = new CanvasTexture(canvas)

  copy.mapping = texture.mapping
  copy.wrapS = texture.wrapS
  copy.wrapT = texture.wrapT
  copy.minFilter = texture.minFilter
  copy.magFilter = texture.magFilter
  copy.format = texture.format
  copy.type = texture.type
  copy.anisotropy = texture.anisotropy
  copy.colorSpace = texture.colorSpace
  copy.generateMipmaps = texture.generateMipmaps

  return copy
}

/** Gives the child's meshes materials of their own, upstream's way. Returns the meshes. */
const takeMaterials = (result: Object3D): Mesh[] => {
  const meshes: Mesh[] = []

  result.traverse(object => {
    if (!(object instanceof Mesh)) return

    const material = (object.material as Material).clone() as Material & Partial<Record<string, unknown>>

    object.material = material

    for (const key in material) {
      const value = material[key] as Texture | null | undefined

      if (value?.isTexture === true && typeof ImageBitmap !== 'undefined' && value.source.data instanceof ImageBitmap) {
        material[key] = copyBitmapTexture(value)
      }
    }

    meshes.push(object as Mesh)
  })

  return meshes
}

/** A child's bounding sphere, upstream's: about its box's centre, out to its farthest vertex. */
const boundingSphere = (result: Object3D): number[] => {
  box.setFromObject(result, true).getCenter(sphereCenter)

  let maximumSquaredRadius = 0

  result.traverse(object => {
    const { geometry } = object as Object3D & { geometry?: BufferGeometry }

    if (geometry === undefined) return

    const position = geometry.getAttribute('position')

    for (let index = 0; index < position.count; index++) {
      const squaredRadius = scratch.fromBufferAttribute(position, index).applyMatrix4(object.matrixWorld).distanceToSquared(sphereCenter)

      maximumSquaredRadius = Math.max(maximumSquaredRadius, squaredRadius)
    }
  })

  return [sphereCenter.x, sphereCenter.y, sphereCenter.z, Math.sqrt(maximumSquaredRadius)]
}

/**
 * Splits a tile into virtual children along its imagery's tile boundaries, as upstream's `expandVirtualChildren` does
 * (0.5.4, `src/three/plugins/images/ImageOverlayPlugin.js`), with `TileSplitClipper`: the same children, several times
 * sooner. `keys` from `findSplitKeys`.
 *
 * @internal
 */
export const splitTileForImagery = (host: SplitHost, scene: Object3D, tile: SplitTile, keys: SplitKeys): void => {
  const { refine } = tile
  const keyed = tile as unknown as Keyed
  // Only leaves of a replacing tile set, and every additive tile, gain from a split; a tile split already is left alone.
  const shouldSplit = (refine === 'REPLACE' && tile.children.length === 0) || refine === 'ADD'
  const alreadySplit = tile.internal.virtualChildCount !== 0

  if (host.enableTileSplitting === false || !shouldSplit || alreadySplit) return

  const clone = scene.clone()

  clone.updateMatrixWorld()

  const { directions, hash } = host._getSplitVectors(clone, tile, center)

  if (directions.length === 0) return

  keyed[keys.splitHash] = hash

  const clipper = new TileSplitClipper()

  clipper.attributeList = key => !/^layer_uv_\d+/.test(key)
  for (const direction of directions) clipper.addSplitPlane(direction, center)

  // A texel of the composed imagery is about the tile's size over the resolution: the tile's error stays at least that while
  // split, so traversal keeps choosing its children (upstream #1636). Not for additive tiles, whose real children it would load.
  if (tile.refine !== 'ADD' && !(keys.originalGeometricError in keyed)) {
    const texelError = box.setFromObject(clone).getSize(scratch).length() / host.resolution

    keyed[keys.originalGeometricError] = tile.geometricError
    tile.geometricError = Math.max(tile.geometricError, texelError)
  }

  const splitChildren: object[] = []

  clipper.forEachSplitPermutation(() => {
    const result = clipper.clipObject(clone)

    // The parent's transform is multiplied back in when the child is placed.
    result.matrix.premultiply(tile.engineData.transformInverse).decompose(result.position, result.quaternion, result.scale)

    const meshes = takeMaterials(result)

    if (meshes.length === 0) return

    const boundingVolume: { region?: number[]; sphere?: number[] } = {}

    if (tile.boundingVolume.region !== undefined) boundingVolume.region = getMeshesCartographicRange(meshes, host.tiles!.surface).region

    if (tile.boundingVolume.box !== undefined || tile.boundingVolume.sphere !== undefined) boundingVolume.sphere = boundingSphere(result)

    splitChildren.push({
      internal: { isVirtual: true },
      refine: 'REPLACE',
      geometricError: tile.geometricError * 0.5,
      boundingVolume,
      content: { uri: './child.image_overlay_tile_split' },
      children: [],
      [keys.splitTileData]: result,
    })
  })

  // The children replace the tile's own geometry; the tile's refine is put back when they are removed.
  keyed[keys.originalRefine] = tile.refine
  tile.refine = 'REPLACE'
  tile.children.push(...splitChildren)
  tile.internal.virtualChildCount += splitChildren.length
}

/** Upstream's private keys on split tiles, found at the first split; null: upstream splits. */
let splitKeys: SplitKeys | null | undefined

/**
 * Splits a tile as upstream's `expandVirtualChildren` (given) would: with `splitTileForImagery` once its private keys are
 * found, else with it.
 *
 * @internal
 */
export const splitForImagery = (
  host: SplitHost,
  scene: Object3D,
  tile: object,
  expandVirtualChildren: (scene: Object3D, tile: object) => Promise<void>,
): void => {
  splitKeys ??= findSplitKeys(expandVirtualChildren)

  // Upstream's implementation is `async` but never awaits: it is done when it returns.
  if (splitKeys === null) {
    void expandVirtualChildren.call(host, scene, tile)

    return
  }

  try {
    splitTileForImagery(host, scene, tile as SplitTile, splitKeys)
  } catch (error) {
    // Upstream's split is `async`: a failure rejected its promise, and the frame went on.
    console.error('ImageOverlayPlugin: a terrain tile could not be split for its imagery; it is drawn whole.', error)
  }
}
