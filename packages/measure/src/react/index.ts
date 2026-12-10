import { createPluginStore, type PluginState } from '@earthkit/globe/react'
import { useEffect, useState, type ReactNode } from 'react'

import { Measure, type Measurement, type MeasureOptions } from '../Measure.js'
import type { ElevationProfile, ElevationProfileOptions } from '../profile.js'

/** The functions the store holds beside the state: the `Measure`'s actions, bound so they can be picked and passed around. */
const createMeasureActions = (measure: Measure) => ({
  setMode: (name: string) => measure.setMode(name),
  finish: () => measure.finish(),
  cancel: () => measure.cancel(),
  undo: () => measure.undo(),
  select: (ids: readonly string[]) => measure.select(ids),
  deleteSelected: () => measure.deleteSelected(),
  remove: (ids: readonly string[]) => measure.remove(ids),
  clear: () => measure.clear(),
})

/**
 * What `useMeasure` selects from: the `Measure`'s state (`mode`, `measurements`, `live`, `canFinish`, …), its actions
 * (`setMode`, `finish`, `undo`, …) and `instance`, the `Measure` itself.
 * @example const pick = (state: MeasureStoreState) => state.live
 */
export type MeasureStoreState = PluginState<Measure, ReturnType<typeof createMeasureActions>>

/**
 * The props of `<MeasureProvider>`: the `Measure`'s options, read once at mount, and the children.
 * @example const props: MeasureProviderProps = { keyboard: true }
 */
export type MeasureProviderProps = MeasureOptions & { children?: ReactNode }

const measureStore = createPluginStore({ name: 'Measure', hookName: 'useMeasure', create: (options: MeasureOptions) => new Measure(options), actions: createMeasureActions })

/**
 * Makes a `Measure`, installs it on the nearest `<EarthProvider>` and disposes it at unmount. Its props are the
 * `Measure`'s options, read once at mount. Everything under it, inside or outside `<Canvas>`, reads it with `useMeasure`.
 * @example
 * <EarthProvider>
 *   <MeasureProvider keyboard>
 *     <Readout />
 *     <Canvas><Earth>…</Earth></Canvas>
 *   </MeasureProvider>
 * </EarthProvider>
 */
export const MeasureProvider: (props: MeasureProviderProps) => ReactNode = measureStore.Provider

/**
 * Without a selector, the `Measure` of the nearest `<MeasureProvider>` (reading it never renders). With one, a value of
 * its store (state, actions and `instance`) that renders again only when that value changed, compared one level deep, so
 * an inline tuple is fine. Works anywhere under the provider, inside or outside the canvas.
 * @example
 * const [mode, setMode] = useMeasure(state => [state.mode, state.setMode])
 * const live = useMeasure(state => state.live)
 */
export const useMeasure: {
  (): Measure
  <Selected>(selector: (state: MeasureStoreState) => Selected): Selected
} = measureStore.usePluginStore

const selectMeasurementById = (id: string | null | undefined) => (state: MeasureStoreState): Measurement | null =>
  id === null || id === undefined ? null : id === state.live?.id ? state.live : (state.measurements.find(each => each.id === id) ?? null)

/**
 * The terrain's elevation profile along a measurement (by id) of the nearest `<MeasureProvider>`, or null without one (no
 * id, an unknown id, or the measure not installed yet). Sampled again when the measurement changes and whenever the earth
 * settles (`terrainchange`), so it gets finer as terrain loads. `sampleCount` defaults to 256.
 * @example
 * const profile = useElevationProfile(selectedId, { sampleCount: 128 })
 * if (profile !== null) chart(profile.samples.map(sample => [sample.distanceMeters, sample.heightMeters]))
 */
export const useElevationProfile = (id: string | null | undefined, { sampleCount }: ElevationProfileOptions = {}): ElevationProfile | null => {
  const measure = useMeasure()
  // The measurement itself: a new object whenever it changes, so the profile follows edits.
  const measurement = useMeasure(selectMeasurementById(id))
  const [terrainVersion, setTerrainVersion] = useState(0)
  useEffect(() => {
    const onTerrain = () => setTerrainVersion(version => version + 1)
    measure.addEventListener('terrainchange', onTerrain)
    return () => measure.removeEventListener('terrainchange', onTerrain)
  }, [measure])
  const [profile, setProfile] = useState<ElevationProfile | null>(null)
  useEffect(() => {
    if (measurement === null) {
      setProfile(null)
      return
    }
    // Not installed yet: install fires terrainchange, which samples it then.
    setProfile(measure.installed ? measure.elevationProfile(measurement.id, { sampleCount }) : null)
  }, [measure, measurement, sampleCount, terrainVersion])
  return profile
}
