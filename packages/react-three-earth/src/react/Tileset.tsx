import { useImperativeHandle, useLayoutEffect, type Ref } from 'react'

import { Tileset as TilesetImpl } from '../core/Tileset.js'
import type { TilesetOptions } from '../core/tileset/TilesetOptions.js'
import { useEarth } from './context.js'
import { useInstance } from './useInstance.js'
import { useStableCallback } from './useStableCallback.js'
import { useStableValue } from './useStableValue.js'

/**
 * The props of `<Tileset>`: the `TilesetOptions`, `visible` and a `ref` to the vanilla `Tileset`.
 */
export interface TilesetProps extends TilesetOptions {
  /** False hides the tileset, which then loads nothing and keeps its tiles. Default: true. */
  visible?: boolean
  /** The vanilla `Tileset`, for `getBounds()` or `raycast` outside the props. */
  ref?: Ref<TilesetImpl>
}

/** Gives a tileset the app's callbacks, which may be inline functions. */
const useTilesetCallbacks = (tileset: TilesetImpl, { material, onLoad, onError }: Pick<TilesetOptions, 'material' | 'onLoad' | 'onError'>): void => {
  const customize = useStableCallback((...callbackArguments: Parameters<NonNullable<TilesetOptions['material']>>) => material?.(...callbackArguments))
  const loaded = useStableCallback((loadedTileset: TilesetImpl) => onLoad?.(loadedTileset))
  const failed = useStableCallback((...callbackArguments: Parameters<NonNullable<TilesetOptions['onError']>>) => onError?.(...callbackArguments))
  const hasErrorHandler = onError !== undefined

  useLayoutEffect(() => {
    tileset.material = customize
    tileset.onLoad = loaded
    tileset.onError = hasErrorHandler ? failed : null
  }, [tileset, customize, loaded, failed, hasErrorHandler])
}

type TilesetSettings = Required<
  Pick<
    TilesetProps,
    'visible' | 'errorTargetPixels' | 'memoryBudgetBytes' | 'position' | 'headingDegrees' | 'heightOffsetMeters' | 'pointSizePixels' | 'ground'
  >
> &
  Pick<TilesetProps, 'attribution'>

/** Applies the props that change a tileset without a reload. */
const useTilesetSettings = (
  tileset: TilesetImpl,
  { visible, errorTargetPixels, memoryBudgetBytes, position, headingDegrees, heightOffsetMeters, pointSizePixels, ground, attribution }: TilesetSettings,
): void => {
  // Written inline in JSX, these are new objects on every render.
  const stablePosition = useStableValue(position)
  const stableAttribution = useStableValue(attribution)

  useLayoutEffect(() => {
    tileset.position = stablePosition
    tileset.headingDegrees = headingDegrees
    tileset.heightOffsetMeters = heightOffsetMeters
  }, [tileset, stablePosition, headingDegrees, heightOffsetMeters])
  useLayoutEffect(() => {
    tileset.attribution = stableAttribution
  }, [tileset, stableAttribution])
  useLayoutEffect(() => {
    tileset.errorTargetPixels = errorTargetPixels
    tileset.memoryBudgetBytes = memoryBudgetBytes
    tileset.pointSizePixels = pointSizePixels
    tileset.ground = ground
    tileset.visible = visible
  }, [tileset, errorTargetPixels, memoryBudgetBytes, pointSizePixels, ground, visible])
}

/**
 * A 3D Tiles layer inside `<Earth>`: photogrammetry, buildings, point clouds or Gaussian splats. `visible`, `position`,
 * `headingDegrees`, `heightOffsetMeters`, `errorTargetPixels`, `memoryBudgetBytes`, `pointSizePixels`, `ground` and
 * `attribution` change in place. A new `url`, `fade`, `fetchOptions` or decoder loads it again; `material`, `onLoad` and
 * `onError` may be inline functions. `createPlugins` and `createSplatWorker` are read once: give a new `key` to change them.
 *
 * @example
 * ```tsx
 * import { Atmosphere, Earth, RenderPipeline, Tileset, useEarth } from '@earthkit/globe/react'
 *
 * const City = () => {
 *   const earth = useEarth()
 *
 *   return (
 *     <Tileset
 *       url="https://example.com/city/tileset.json"
 *       attribution="© Example City"
 *       onLoad={tileset => {
 *         const bounds = tileset.getBounds()
 *         if (bounds !== null) void earth.camera.fitBounds(bounds)
 *       }}
 *     />
 *   )
 * }
 *
 * export const Map = () => (
 *   <Earth>
 *     <City />
 *     <RenderPipeline>
 *       <Atmosphere />
 *     </RenderPipeline>
 *   </Earth>
 * )
 * ```
 */
export const Tileset = ({
  ref,
  visible = true,
  url,
  createPlugins,
  fetchOptions,
  errorTargetPixels = 16,
  memoryBudgetBytes = 300 * 2 ** 20,
  fade = true,
  dracoLoader,
  ktx2Loader,
  meshoptDecoder,
  createSplatWorker,
  position = null,
  headingDegrees = 0,
  heightOffsetMeters = 0,
  material,
  pointSizePixels = 3,
  ground = true,
  attribution,
  onLoad,
  onError,
}: TilesetProps) => {
  const earth = useEarth()
  // Written inline in JSX, this is a new object on every render.
  const stableFetchOptions = useStableValue(fetchOptions)

  const tileset = useInstance(
    () =>
      new TilesetImpl({
        url,
        createPlugins,
        fetchOptions,
        fade,
        dracoLoader,
        ktx2Loader,
        meshoptDecoder,
        createSplatWorker,
      }),
    [url, stableFetchOptions, fade, dracoLoader, ktx2Loader, meshoptDecoder],
  )

  // Before the tileset is added, so its first tiles load with these.
  useTilesetCallbacks(tileset, { material, onLoad, onError })
  useTilesetSettings(tileset, {
    visible,
    errorTargetPixels,
    memoryBudgetBytes,
    position,
    headingDegrees,
    heightOffsetMeters,
    pointSizePixels,
    ground,
    attribution,
  })
  useLayoutEffect(() => {
    earth.addTileset(tileset)

    return () => earth.removeTileset(tileset)
  }, [earth, tileset])
  useImperativeHandle(ref, () => tileset, [tileset])

  return null
}
