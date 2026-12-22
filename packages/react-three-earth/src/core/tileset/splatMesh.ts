// The only module that loads three's splat code: imported when a tileset turns out to hold splats.
import { BufferAttribute, BufferGeometry, Mesh, type InstancedBufferGeometry } from 'three'
import { NodeMaterial } from 'three/webgpu'
import { GLTFGaussianSplatLoaderExtension } from 'three/addons/loaders/GLTFGaussianSplatLoaderExtension.js'
import { GaussianSplat } from 'three/addons/objects/GaussianSplat.js'

import { setBaseOutputNode } from '../../tiles/wrapFadeNodeMaterial.js'
import type { SplatAttribute } from './decodeSpz.js'
import { accelerateSplatRaycast } from './splatRaycast.js'
import { srgbPointOutputNode } from './tilesetNodes.js'

export { GLTFGaussianSplatLoaderExtension }

/** Coverage from which a splat writes depth: low, so that splats which only add up to a solid surface write it too. */
const DEPTH_COVERAGE = 0.35
/** GPU bytes per splat besides its harmonics: centre, covariance, colour, view-dependent colour and the sort's buffers. */
const BYTES_PER_SPLAT = 16 * 4 + 4 * 3

/** The GPU buffers three's `GaussianSplat` (r187) keeps private and never frees. */
interface SplatInternals {
  _buffers: Record<string, unknown>
  _sort: Record<string, unknown>
  _sphericalHarmonicsComputeNode: { dispose(): void } | null
}

/** Frees one of those fields: a storage node's attribute, an attribute, or a compute node. */
const disposeField = (field: unknown): void => {
  if (typeof field !== 'object' || field === null) return

  const { value, dispose } = field as { value?: { isBufferAttribute?: boolean; dispose(): void }; dispose?: () => void }

  if (value?.isBufferAttribute === true) value.dispose()
  else dispose?.call(field)
}

const disposeSplatBuffers = (splat: GaussianSplat): void => {
  const { _buffers, _sort, _sphericalHarmonicsComputeNode } = splat as unknown as SplatInternals

  for (const field of Object.values(_buffers)) disposeField(field)

  for (const field of Object.values(_sort)) disposeField(field)

  _sphericalHarmonicsComputeNode?.dispose()
}

/** Bytes a splat mesh takes on the GPU. */
const splatBytes = (splat: GaussianSplat): number => {
  const { attributes } = splat.splatGeometry
  let bytes = (splat.geometry as InstancedBufferGeometry).instanceCount * BYTES_PER_SPLAT

  for (const name of ['sphericalHarmonics1', 'sphericalHarmonics2', 'sphericalHarmonics3']) bytes += attributes[name]?.array.byteLength ?? 0

  return bytes
}

/**
 * Readies three's splats for a map: their colour under its light, their depth written after them (they blend, so write
 * none themselves, and the haze goes by depth), and their buffers freed with their geometry.
 */
export const prepareSplats = (splat: GaussianSplat): GaussianSplat => {
  const { geometry, material } = splat

  if (splat.boundingSphere === null) splat.computeBoundingSphere()

  // three sorts blended objects by their geometry's sphere: this one's is the quad all splats share.
  geometry.boundingSphere = splat.boundingSphere
  setBaseOutputNode(material, srgbPointOutputNode)
  const depthMaterial = new NodeMaterial()

  depthMaterial.vertexNode = material.vertexNode
  depthMaterial.colorNode = material.colorNode
  depthMaterial.alphaTest = DEPTH_COVERAGE
  depthMaterial.transparent = true
  depthMaterial.colorWrite = false
  depthMaterial.forceSinglePass = true
  const depth = new Mesh(geometry, depthMaterial)

  depth.name = 'Gaussian splats depth'
  // After the colour of every splat tile, which would be hidden behind the depth of the nearer ones otherwise.
  depth.renderOrder = 1
  depth.raycast = () => {}
  // On WebGL 2 three gives the splats another vertex shader at their first draw.
  depth.onBeforeRender = () => {
    if (depthMaterial.vertexNode === material.vertexNode) return

    depthMaterial.vertexNode = material.vertexNode
    depthMaterial.needsUpdate = true
  }
  splat.add(depth)
  accelerateSplatRaycast(splat)
  splat.userData.splatBytes = splatBytes(splat)
  geometry.addEventListener('dispose', () => disposeSplatBuffers(splat))

  return splat
}

/** The splats of decoded attributes, ready to draw. */
export const createSplatMesh = (attributes: readonly SplatAttribute[]): GaussianSplat => {
  const geometry = new BufferGeometry()

  for (const { name, array, itemSize, normalized } of attributes) geometry.setAttribute(name, new BufferAttribute(array, itemSize, normalized))

  return prepareSplats(new GaussianSplat(geometry))
}
