import { createPluginStore, type PluginState } from '@earthkit/globe/react'
import { useEffect, useEffectEvent, type ReactNode } from 'react'

import { Draw, type DrawEventMap, type DrawOptions } from '../Draw.js'

type DrawFeatureInput = Parameters<Draw['addFeatures']>[0]

/** The functions the store holds beside the state: the `Draw`'s actions, bound so they can be picked and passed around. */
const createDrawActions = (draw: Draw) => ({
  setMode: (name: string) => draw.setMode(name),
  finish: () => draw.finish(),
  cancel: () => draw.cancel(),
  undo: () => draw.undo(),
  setGizmoTool: (tool: Parameters<Draw['setGizmoTool']>[0]) => draw.setGizmoTool(tool),
  setGizmoSpace: (space: Parameters<Draw['setGizmoSpace']>[0]) => draw.setGizmoSpace(space),
  setElementMode: (mode: Parameters<Draw['setElementMode']>[0]) => draw.setElementMode(mode),
  extrude: (distanceMeters?: number) => draw.extrude(distanceMeters),
  selectAllElements: () => draw.selectAllElements(),
  clearElementSelection: () => draw.clearElementSelection(),
  select: (ids: readonly string[]) => draw.select(ids),
  deleteSelected: () => draw.deleteSelected(),
  addFeatures: (features: DrawFeatureInput) => draw.addFeatures(features),
  removeFeatures: (ids: readonly string[]) => draw.removeFeatures(ids),
  clear: () => draw.clear(),
})

/**
 * What `useDraw` selects from: the `Draw`'s state (`mode`, `features`, `canFinish`, …), its actions (`setMode`, `finish`,
 * `undo`, …) and `instance`, the `Draw` itself.
 * @example
 * ```ts
 * import { type DrawStoreState } from '@earthkit/draw/react'
 * const pick = (state: DrawStoreState) => state.canFinish
 * ```
 */
export type DrawStoreState = PluginState<Draw, ReturnType<typeof createDrawActions>>

/**
 * The props of `<DrawProvider>`: the `Draw`'s options, read once at mount, and the children.
 * @example
 * ```ts
 * import { type DrawProviderProps } from '@earthkit/draw/react'
 * const props: DrawProviderProps = { keyboard: true }
 * ```
 */
export type DrawProviderProps = DrawOptions & { children?: ReactNode }

const drawStore = createPluginStore({ name: 'Draw', hookName: 'useDraw', create: (options: DrawOptions) => new Draw(options), actions: createDrawActions })

/**
 * Makes a `Draw`, installs it on the nearest `<EarthProvider>` and disposes it at unmount. Its props are the `Draw`'s
 * options, read once at mount. Everything under it, inside or outside `<Canvas>`, reads it with `useDraw`.
 * @example
 * ```tsx
 * import { useDraw, DrawProvider } from '@earthkit/draw/react'
 * import { type Polygon } from 'geojson'
 * import { EarthProvider, Earth } from '@earthkit/globe/react'
 * import { Canvas } from '@react-three/fiber'
 * const Toolbar = () => {
 *   const setMode = useDraw(state => state.setMode)
 *   return <button onClick={() => setMode('polygon')}>Polygon</button>
 * }
 *
 * const App = () => (
 *   <EarthProvider>
 *     <DrawProvider keyboard>
 *       <Toolbar />
 *       <Canvas><Earth>…</Earth></Canvas>
 *     </DrawProvider>
 *   </EarthProvider>
 * )
 * ```
 */
export const DrawProvider: (props: DrawProviderProps) => ReactNode = drawStore.Provider

/**
 * Without a selector, the `Draw` of the nearest `<DrawProvider>` (reading it never renders). With one, a value of its
 * store (state, actions and `instance`) that renders again only when that value changed, compared one level deep, so an
 * inline tuple is fine. Works anywhere under the provider, inside or outside the canvas.
 * @example
 * ```tsx
 * import { useDraw } from '@earthkit/draw/react'
 * import { type Polygon } from 'geojson'
 * const Toolbar = () => {
 *   const [mode, setMode] = useDraw(state => [state.mode, state.setMode])
 *   const canFinish = useDraw(state => state.canFinish)
 *   const draw = useDraw()
 *   return (
 *     <>
 *       <button onClick={() => setMode(mode === 'polygon' ? 'static' : 'polygon')}>Polygon</button>
 *       <button disabled={!canFinish} onClick={() => draw.finish()}>Finish</button>
 *     </>
 *   )
 * }
 * ```
 */
export const useDraw: {
  (): Draw
  <Selected>(selector: (state: DrawStoreState) => Selected): Selected
} = drawStore.usePluginStore

/**
 * Listens to an event of the nearest `<DrawProvider>`'s `Draw` (`create`, `update`, `delete`, `modechange`, `change`)
 * while mounted. The latest handler is called, so an inline function is free.
 * @example
 * ```tsx
 * import { useDrawEvent } from '@earthkit/draw/react'
 * const Saver = () => {
 *   useDrawEvent('create', ({ features }) => localStorage.setItem('features', JSON.stringify(features)))
 *   return null
 * }
 * ```
 */
export const useDrawEvent = <EventType extends keyof DrawEventMap>(
  type: EventType,
  handler: (event: DrawEventMap[EventType] & { type: EventType; target: Draw }) => void,
): void => {
  const draw = useDraw()
  const onEvent = useEffectEvent(handler)

  useEffect(() => {
    const listener = (event: DrawEventMap[EventType] & { type: EventType; target: Draw }) => onEvent(event)

    draw.addEventListener(type, listener as never)

    return () => draw.removeEventListener(type, listener as never)
  }, [draw, type])
}
