// Adapted from takram three-geospatial (MIT, (c) 2024 Shota Matsuda),
// storybook-webgpu at b012ad06, itself ported to TSL from 3DTilesRendererJS (Apache-2.0).

// Ported to TSL from: https://github.com/NASA-AMMOS/3DTilesRendererJS/blob/v0.4.24/src/three/plugins/images/overlays/wrapOverlaysMaterial.js

import { Color, Texture, Vector3 } from 'three'
import { attribute, Fn, fwidth, If, materialColor, modelViewProjection, smoothstep, texture, uniform, varying, vec2, vec4 } from 'three/tsl'
import type { Node, NodeMaterial } from 'three/webgpu'

import { screenClipFactor, screenClipPlane } from '../core/screenClip.js'
import { reinterpretType } from '../core/types.js'

import type { OverlayParams } from './ImageOverlayPlugin.js'
import { setTerrainMaterialOverlay } from './terrainMaterialSlots.js'

const OVERLAY_PARAMS = Symbol('OVERLAY_PARAMS')

interface OverlayNodeMaterial extends NodeMaterial {
  [OVERLAY_PARAMS]?: OverlayParams
  defines: Record<string, unknown>
}

const emptyTexture = new Texture()
const emptyColor = new Color()
const unclippedPlane = screenClipPlane(null)

/**
 * Gives a copy of a wrapped material layer parameters of its own, empty (its layers then sample the placeholder, as the
 * shader is the same): a copy kept apart from its tile must not hold the tile's imagery textures, freed when it unloads.
 */
export const detachOverlayTextures = (material: NodeMaterial): void => {
  const overlay = material as OverlayNodeMaterial

  if (overlay[OVERLAY_PARAMS] != null) overlay[OVERLAY_PARAMS] = { layerMaps: { value: [] }, layerInfo: { value: [] } }
}

/**
 * Terrain layer slots: every imagery source and every draped layer takes one. `ImageOverlayPlugin` refuses
 * overlays past it (the terrain shader has no slot for them).
 */
export const MAXIMUM_TERRAIN_LAYERS = 10
const MAX_LAYER_COUNT = MAXIMUM_TERRAIN_LAYERS

// Not mergeable: three merges texture nodes that hold the same texture when it builds a shader, and these hold
// whatever the last object set (all the same placeholder before any tile has textures). A shader built then
// would sample one layer's texture for every layer: an imagery layer above the first would never show.
const layerMap = Array.from({ length: MAX_LAYER_COUNT }, (_value, index) => {
  const node = texture(emptyTexture).onObjectUpdate(({ material }, self) => {
    const { [OVERLAY_PARAMS]: params } = material as OverlayNodeMaterial

    self.value = params?.layerMaps.value[index] ?? emptyTexture
  })

  node.mergeable = false

  return node
})

// Layer UVs have v = 0 at the south edge; three r187 samples an ImageBitmap decoded with imageOrientation 'flipY'
// (a tile covered by one imagery tile) and a render target (an `ImageryCompositor` composite) with v = 0 at the top
// on both backends, so v flips for them. Canvas textures (upstream CPU composition) need no flip.
const layerMapFlipY = Array.from({ length: MAX_LAYER_COUNT }, (_value, index) =>
  uniform('bool').onObjectUpdate(({ material }, self) => {
    const { [OVERLAY_PARAMS]: params } = material as OverlayNodeMaterial
    const map = params?.layerMaps.value[index]

    self.value = map?.image instanceof ImageBitmap || map?.isRenderTargetTexture === true
  }),
)

// Whether the slot holds a layer with a texture for this tile (upstream's `LAYER_i_EXISTS`): a shader keeps the slots
// it was built with after a layer goes (see `OverlayShaderLayers`), and an empty one skips at a uniform branch.
const layerPresent = Array.from({ length: MAX_LAYER_COUNT }, (_value, index) =>
  uniform('bool').onObjectUpdate(({ material }, self) => {
    const { [OVERLAY_PARAMS]: params } = material as OverlayNodeMaterial

    self.value = params?.layerMaps.value[index] != null && params.layerInfo.value[index] != null
  }),
)

const layerColor = Array.from({ length: MAX_LAYER_COUNT }, (_value, index) =>
  uniform('color').onObjectUpdate(({ material }, { value }) => {
    const { [OVERLAY_PARAMS]: params } = material as OverlayNodeMaterial

    value.copy(params?.layerInfo.value[index]?.color ?? emptyColor)
  }),
)

const layerOpacity = Array.from({ length: MAX_LAYER_COUNT }, (_value, index) =>
  uniform('float').onObjectUpdate(({ material }, self) => {
    const { [OVERLAY_PARAMS]: params } = material as OverlayNodeMaterial

    self.value = params?.layerInfo.value[index]?.opacity ?? 0
  }),
)

const layerAlphaMask = Array.from({ length: MAX_LAYER_COUNT }, (_value, index) =>
  uniform('bool').onObjectUpdate(({ material }, self) => {
    const { [OVERLAY_PARAMS]: params } = material as OverlayNodeMaterial

    self.value = params?.layerInfo.value[index]?.alphaMask ?? false
  }),
)

const layerAlphaInvert = Array.from({ length: MAX_LAYER_COUNT }, (_value, index) =>
  uniform('bool').onObjectUpdate(({ material }, self) => {
    const { [OVERLAY_PARAMS]: params } = material as OverlayNodeMaterial

    self.value = params?.layerInfo.value[index]?.alphaInvert ?? false
  }),
)

// Layers drawn with premultiplied alpha (a draped layer that asks for it): their colour is already multiplied.
const layerPremultipliedAlpha = Array.from({ length: MAX_LAYER_COUNT }, (_value, index) =>
  uniform('bool').onObjectUpdate(({ material }, self) => {
    const { [OVERLAY_PARAMS]: params } = material as OverlayNodeMaterial

    self.value = params?.layerInfo.value[index]?.premultipliedAlpha ?? false
  }),
)

// The part of the canvas each layer keeps (`Imagery.screenClip`), as a half-plane over the screen's UV.
const layerScreenClip = Array.from({ length: MAX_LAYER_COUNT }, (_value, index) =>
  uniform(new Vector3()).onObjectUpdate(({ material }, { value }) => {
    const { [OVERLAY_PARAMS]: params } = material as OverlayNodeMaterial

    value.copy(params?.layerInfo.value[index]?.screenClipPlane ?? unclippedPlane)
  }),
)

const layerUV = Array.from({ length: MAX_LAYER_COUNT }, (_value, index) => attribute(`layer_uv_${index}`, 'vec3').toVarying(`layerUV${index}`))

interface LayerNodes {
  map: (typeof layerMap)[number]
  flipY: Node<'bool'>
  present: Node<'bool'>
  color: Node<'vec3'>
  opacity: Node<'float'>
  alphaMask: Node<'bool'>
  alphaInvert: Node<'bool'>
  premultipliedAlpha: Node<'bool'>
  screenClip: Node<'vec3'>
  uv: Node<'vec3'>
}

const layerNodes: LayerNodes[] = layerMap.map((map, index) => ({
  map,
  flipY: layerMapFlipY[index]!,
  present: layerPresent[index]!,
  color: layerColor[index] as unknown as Node<'vec3'>,
  opacity: layerOpacity[index]!,
  alphaMask: layerAlphaMask[index]!,
  alphaInvert: layerAlphaInvert[index]!,
  premultipliedAlpha: layerPremultipliedAlpha[index]!,
  screenClip: layerScreenClip[index]!,
  uv: layerUV[index]!,
}))

/** Blends one layer over `result`: upstream's per-layer block of the overlay shader. */
const blendLayer = (result: Node<'vec4'>, layer: LayerNodes, canvasUV: Node<'vec2'>): void => {
  If(layer.present, () => {
    const tint = layer.map.sample(layer.flipY.select(layer.uv.xy.flipY(), layer.uv.xy).uniformFlow()).toVar()

    // Discard texture outside 0, 1 on w - offset the stepped value by an
    // epsilon to avoid cases where wDelta is near 0 (eg a flat surface) at
    // the w boundary, resulting in artifacts on some hardware.
    const wDelta = fwidth(layer.uv.z).max(1e-7).toConst()
    const wOpacity = smoothstep(wDelta.negate(), 0, layer.uv.z)
      .mul(smoothstep(wDelta.add(1), 1, layer.uv.z))
      .toConst()

    // Apply tint color and opacity. A straight-alpha layer takes the opacity on its alpha only: its colour is
    // multiplied by that alpha below, and scaling both would darken the layer by the opacity once more (upstream's
    // blend drew a layer at opacity 0.5 at a quarter of its colour over half of what is below).
    tint.rgb.mulAssign(layer.color)
    const fade = layer.opacity.mul(wOpacity).mul(screenClipFactor(layer.screenClip, canvasUV))

    If(layer.premultipliedAlpha, () => {
      tint.mulAssign(fade)
    }).Else(() => {
      tint.a.mulAssign(fade)
    })

    // Invert the alpha
    If(layer.alphaInvert, () => {
      tint.a.assign(tint.a.oneMinus())
    })

    // Apply the alpha across all existing layers if alpha mask is true
    If(layer.alphaMask, () => {
      result.a.mulAssign(tint.a)
    }).Else(() => {
      If(layer.premultipliedAlpha.not(), () => {
        tint.rgb.mulAssign(tint.a)
      })
      result.assign(tint.add(result.mul(tint.a.oneMinus())))
    })
  })
}

// By the base colour node (the material's own `colorNode`, or none for `material.color`), then by layer count.
// Weak: a factory that builds its colour node per tile must not keep every one alive.
const colorNodeCache = new WeakMap<object, Map<number, Node>>()
const MATERIAL_COLOR_KEY = {}

const getColorNode = (layerCount: number, baseColorNode: Node | null): Node => {
  const key = baseColorNode ?? MATERIAL_COLOR_KEY
  let byLayerCount = colorNodeCache.get(key)

  if (byLayerCount === undefined) {
    byLayerCount = new Map()
    colorNodeCache.set(key, byLayerCount)
  }

  if (byLayerCount.has(layerCount)) {
    return byLayerCount.get(layerCount)!
  }

  const colorNode = Fn(() => {
    // Layers blend over the material's own colour node when its factory set one (terrain coloured by elevation or
    // slope), else over its `color`.
    const result = vec4((baseColorNode ?? materialColor) as Node<'vec4'>).toVar()
    // The pixel's place on the canvas (0 to 1 from the top left) from its clip position, not three's `screenUV`: that
    // one's size uniform takes a place in the shared render uniforms that differs from build to build (r187), so a tile's
    // shader would not match the one the terrain compiled ahead of time (`TerrainShadingWarmUps.start`), and compile in its frame.
    const clipPosition = varying(modelViewProjection) as unknown as Node<'vec4'>
    const ndc = clipPosition.xy.div(clipPosition.w)
    const canvasUV = vec2(ndc.x.mul(0.5).add(0.5), ndc.y.mul(-0.5).add(0.5)) as unknown as Node<'vec2'>

    for (let i = 0; i < layerCount; ++i) blendLayer(result, layerNodes[i]!, canvasUV)

    return result
  })()

  byLayerCount.set(layerCount, colorNode)

  return colorNode
}

/**
 * The layer count a terrain's tile shaders are built for, shared by its tile materials: one count for every tile, so a
 * tile never needs a shader of its own. It grows when a tile needs more layers (once the new shader has compiled, when
 * the terrain has drawn) and does not shrink when a layer goes: the slot is left empty, skipped at a uniform branch, so
 * taking a layer away compiles nothing.
 */
export interface OverlayShaderLayers {
  /** The count a tile material's shader is built for, given the layers its tile has now. */
  shaderLayerCount(tileLayerCount: number): number
}

/** Builds a copy's imagery blend for `layerCount` layers (a stand-in compiled before the tiles take that count). */
export const setOverlayShaderLayers = (material: NodeMaterial, layerCount: number): void => {
  if ((material as OverlayNodeMaterial)[OVERLAY_PARAMS] == null) return

  setTerrainMaterialOverlay(material, `overlayLayers${layerCount}`, baseColorNode => getColorNode(layerCount, baseColorNode))
}

/** Builds the material's imagery blend again for the count its terrain's shaders take now (`OverlayShaderLayers`). */
export const refreshOverlayShaderLayers = (material: NodeMaterial): void => {
  const overlay = material as OverlayNodeMaterial

  // Assigning it to itself runs the defines' setter, which marks the material for recompilation
  // oxlint-disable-next-line no-self-assign
  if (overlay[OVERLAY_PARAMS] != null) overlay.defines.LAYER_COUNT = overlay.defines.LAYER_COUNT
}

export const wrapOverlaysNodeMaterial = (material: NodeMaterial, shaderLayers: OverlayShaderLayers | null = null): OverlayParams => {
  reinterpretType<OverlayNodeMaterial>(material)

  if (material[OVERLAY_PARAMS] != null) {
    return material[OVERLAY_PARAMS]
  }

  const params: OverlayParams = {
    layerMaps: { value: [] },
    layerInfo: { value: [] },
  }

  material[OVERLAY_PARAMS] = params

  let layerCount = 0
  // The count its blend is built for: 0 before any is set, as no blend (a terrain without imagery).
  let shaderLayerCount = 0
  // The blend goes over the factory's colour and under the plugins' terrain shadings (`terrainMaterialSlots`). The layer
  // count names it in the program cache: each count's colour node is a parameterless `Fn` three's cache key cannot tell
  // apart, so a layer added after the first compile would keep the old shader.

  // The same interface as non-node materials. Copies the descriptors, not the values, so the fade wrapper's accessor
  // survives whichever wraps first: spreading would turn it into a plain value whose setter never runs again.
  material.defines = Object.defineProperties({}, Object.getOwnPropertyDescriptors(material.defines ?? {}))
  Object.defineProperty(material.defines, 'LAYER_COUNT', {
    configurable: true,
    enumerable: true,
    get() {
      return layerCount
    },
    set(value: number) {
      layerCount = value
      const count = shaderLayers?.shaderLayerCount(value) ?? value

      if (count === shaderLayerCount) return

      shaderLayerCount = count
      setTerrainMaterialOverlay(material, `overlayLayers${count}`, baseColorNode => getColorNode(count, baseColorNode))
    },
  })

  return params
}
