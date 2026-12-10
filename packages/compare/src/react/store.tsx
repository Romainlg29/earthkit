import { createPluginStore, type PluginState } from '@earthkit/globe/react'
import { useEffect, useEffectEvent, type ReactNode } from 'react'

import { Compare, type CompareEventMap, type CompareOptions, type CompareOrientation } from '../Compare.js'

/** The functions the store holds beside the state: the `Compare`'s setters, bound so they can be picked and passed around. */
const createCompareActions = (compare: Compare) => ({
  setPosition: (positionFraction: number) => compare.setPosition(positionFraction),
  setOrientation: (orientation: CompareOrientation) => {
    compare.orientation = orientation
  },
  setFollowPointer: (followPointer: boolean) => {
    compare.followPointer = followPointer
  },
})

/**
 * What `useCompare` selects from: the `Compare`'s state (`orientation`, `positionFraction`, `followPointer`, `dragging`,
 * `before`, `after`), its setters and `instance`, the `Compare` itself.
 * @example
 * ```ts
 * import { type CompareStoreState } from '@earthkit/compare/react'
 * const pick = (state: CompareStoreState) => state.orientation
 * ```
 */
export type CompareStoreState = PluginState<Compare, ReturnType<typeof createCompareActions>>

/**
 * The props of `<CompareProvider>`: the `Compare`'s options, read once at mount, and the children.
 * @example
 * ```ts
 * import { type CompareProviderProps } from '@earthkit/compare/react'
 * const props: CompareProviderProps = { orientation: 'horizontal', positionFraction: 0.3 }
 * ```
 */
export type CompareProviderProps = CompareOptions & { children?: ReactNode }

const compareStore = createPluginStore({
  name: 'Compare',
  hookName: 'useCompare',
  create: (options: CompareOptions) => new Compare(options),
  actions: createCompareActions,
})

/**
 * Makes a `Compare`, installs it on the nearest `<EarthProvider>` and disposes it at unmount. Its props are the
 * `Compare`'s options, read once at mount. Put `<CompareBefore>` and `<CompareAfter>` in the canvas and a
 * `<CompareHandle>` anywhere under the provider.
 * @example
 * ```tsx
 * import { EarthProvider, Earth, MapStyleSource, RasterTileSource } from '@earthkit/globe/react'
 * import { CompareProvider, CompareHandle, CompareBefore, CompareAfter } from '@earthkit/compare/react'
 * import { Canvas } from '@react-three/fiber'
 * const Swipe = () => (
 *   <EarthProvider>
 *     <CompareProvider orientation="vertical">
 *       <CompareHandle className="swiper" />
 *       <Canvas>
 *         <Earth>
 *           <CompareBefore><MapStyleSource url="https://tiles.openfreemap.org/styles/liberty" /></CompareBefore>
 *           <CompareAfter><RasterTileSource url="https://example.com/satellite/{z}/{x}/{y}.jpg" /></CompareAfter>
 *         </Earth>
 *       </Canvas>
 *     </CompareProvider>
 *   </EarthProvider>
 * )
 * ```
 */
export const CompareProvider: (props: CompareProviderProps) => ReactNode = compareStore.Provider

/**
 * Without a selector, the `Compare` of the nearest `<CompareProvider>` (reading it never renders). With one, a value of
 * its store that renders again only when that value changed, compared one level deep. The position changes every frame
 * of a drag: read it in a small component, or place the handle with the `--compare-position` CSS property instead.
 * @example
 * import { useCompare } from '@earthkit/compare/react'
 * const [orientation, setOrientation] = useCompare(state => [state.orientation, state.setOrientation])
 * const dragging = useCompare(state => state.dragging)
 */
export const useCompare: {
  (): Compare
  <Selected>(selector: (state: CompareStoreState) => Selected): Selected
} = compareStore.usePluginStore

/**
 * Listens to an event of the nearest `<CompareProvider>`'s `Compare` (`change`, `slidestart`, `slide`, `slideend`) while
 * mounted. The latest handler is called, so an inline function is free.
 * @example
 * ```tsx
 * import { useCompareEvent } from '@earthkit/compare/react'
 * const Saver = () => {
 *   useCompareEvent('slideend', ({ positionFraction }) => localStorage.setItem('compare', String(positionFraction)))
 *   return null
 * }
 * ```
 */
export const useCompareEvent = <EventName extends keyof CompareEventMap>(
  type: EventName,
  handler: (event: CompareEventMap[EventName] & { type: EventName; target: Compare }) => void,
): void => {
  const compare = useCompare()
  const onEvent = useEffectEvent(handler)

  useEffect(() => {
    const listener = (event: CompareEventMap[EventName] & { type: EventName; target: Compare }) => onEvent(event)

    compare.addEventListener(type, listener as never)

    return () => compare.removeEventListener(type, listener as never)
  }, [compare, type])
}
