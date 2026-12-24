import { useLayoutEffect, useState, type ReactNode, type Ref } from 'react'

import { Imagery as ImageryImpl } from '../core/Imagery.js'
import type { ScreenClip } from '../core/screenClip.js'
import type { ImagerySource } from '../core/sources.js'
import { ImagerySourceContext, useEarth, useSourceRegistry } from './context.js'
import { useSourcedLayer } from './useSourcedLayer.js'

/**
 * The props of `<Imagery>`: its opacity, its screen clip and the sources it stacks.
 */
export interface ImageryProps {
  /** 0 to 1. Changing it costs nothing: no reload, no shader rebuild. Default: 1. */
  opacity?: number
  /**
   * Keeps the layer to one side of a line across the canvas (`Imagery.screenClip`): its imagery, and a map style's
   * labels and 3D buildings. Compared by value, so an inline object is fine; changing it costs nothing. For a line that
   * moves every frame (a swipe slider), set `imagery.screenClip` through a callback `ref` instead of re-rendering. Default: null.
   * @example <Imagery screenClip={{ side: 'left', positionFraction: 0.5 }} />
   */
  screenClip?: ScreenClip | null
  /**
   * Shows the layer as the ground's lights at night, this bright (`Imagery.nightLights`): 1 for the image's own brightness.
   * Needs an `<Atmosphere>`. Changing the number costs nothing. Default: null, an ordinary layer.
   */
  nightLights?: number | null
  /**
   * The vanilla `Imagery` once its sources are registered, null before and after. Changing the sources builds a new one,
   * which starts with the `screenClip` prop's clip: use a callback ref, which is called with it, to set its clip again.
   */
  ref?: Ref<ImageryImpl | null>
  /** Imagery source components, stacked bottom to top. */
  children?: ReactNode
}

/**
 * A raster layer draped on the terrain. Several `<Imagery>` stack in the order they mount.
 *
 * @example
 * ```tsx
 * import { Earth, Imagery, RasterTileSource } from '@earthkit/globe/react'
 *
 * export const Layers = () => (
 *   <Earth>
 *     <Imagery opacity={0.8}>
 *       <RasterTileSource url="https://tile.openstreetmap.org/{z}/{x}/{y}.png" attribution="© OpenStreetMap contributors" />
 *     </Imagery>
 *   </Earth>
 * )
 * ```
 */
export const Imagery = ({ opacity = 1, screenClip = null, nightLights = null, ref, children }: ImageryProps) => {
  const earth = useEarth()
  const [sources, setSources] = useState<ImagerySource[]>([])
  const registry = useSourceRegistry(setSources)
  // By value: an inline object does not reset the clip on every render, nor undo one set through `ref`.
  const screenClipSide = screenClip?.side ?? null
  const screenClipPosition = screenClip?.positionFraction ?? null
  const applyScreenClip = (layer: ImageryImpl) => {
    layer.screenClip = screenClipSide === null ? null : { side: screenClipSide, positionFraction: screenClipPosition! }
    earth.requestFrame()
  }

  // opacity is applied below without rebuilding the layer
  const built = useSourcedLayer(registry, sources, [earth], sources => {
    const next = new ImageryImpl({ sources: [...sources], opacity, nightLights })

    earth.addImagery(next)
    applyScreenClip(next)

    return {
      layer: next,
      release() {
        earth.removeImagery(next)
        next.dispose()
      },
    }
  })

  useLayoutEffect(() => {
    if (built.current !== null) built.current.layer.opacity = opacity
  }, [built, opacity])

  useLayoutEffect(() => {
    if (built.current !== null) applyScreenClip(built.current.layer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [built, earth, screenClipSide, screenClipPosition])

  useLayoutEffect(() => {
    if (built.current === null) return

    built.current.layer.nightLights = nightLights
    earth.requestFrame()
  }, [built, earth, nightLights])

  // After a rebuild the sources state catches up one render later: hand the new layer to the ref then.
  useLayoutEffect(() => {
    const layer = built.current?.layer ?? null

    if (typeof ref === 'function') ref(layer)
    else if (ref) ref.current = layer

    return () => {
      if (typeof ref === 'function') ref(null)
      else if (ref) ref.current = null
    }
  }, [built, ref, sources])

  return <ImagerySourceContext value={registry}>{children}</ImagerySourceContext>
}
