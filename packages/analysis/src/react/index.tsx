import { useInstance, useInstallPlugin } from '@earthkit/globe/react'
import { useImperativeHandle, useLayoutEffect, useSyncExternalStore, type Ref } from 'react'

import { Contours as ContoursImpl, CONTOURS_DEFAULTS, type ContoursSettings } from '../Contours.js'
import type { AnalysisState } from '../GridAnalysis.js'
import { LINE_OF_SIGHT_DEFAULTS, LineOfSight as LineOfSightImpl, type LineOfSightSettings, type LineOfSightState, type Sight } from '../LineOfSight.js'
import { createSunHoursDefaults, SunHours as SunHoursImpl, type SunHoursSettings } from '../SunHours.js'
import type { SunHoursResult } from '../computeSunHours.js'
import type { ViewshedResult } from '../computeViewshed.js'
import { Viewshed as ViewshedImpl, VIEWSHED_DEFAULTS, type ViewshedSettings } from '../Viewshed.js'

const defined = <Settings extends object>(settings: Settings): Partial<Settings> =>
  Object.fromEntries(Object.entries(settings).filter(([, value]) => value !== undefined)) as Partial<Settings>

/** Applies settings when their value changes (an object written in the JSX is new on every render); one left out is the default again. */
const useSettings = <Settings extends object>(plugin: { setSettings(settings: Settings): void }, defaults: Settings, settings: Settings): void => {
  const key = JSON.stringify(settings)

  useLayoutEffect(() => {
    plugin.setSettings({ ...defaults, ...defined(settings) })
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- keyed on the settings' value
  }, [plugin, key])
}

/** The props of `<Viewshed>`: the settings and a `ref` to the plugin. */
export interface ViewshedProps extends ViewshedSettings {
  /** Read once. Default: `'viewshed'`. */
  name?: string
  /** The `Viewshed` plugin: hand it to `useAnalysis` to read its result. */
  ref?: Ref<ViewshedImpl>
}

/**
 * What can be seen from a place, painted on the terrain, inside `<Earth>`: a `Viewshed` plugin installed while mounted.
 *
 * @example
 * ```tsx
 * import { Earth, QuantizedMeshSource, Terrain } from '@earthkit/globe/react'
 * import { Viewshed } from '@earthkit/analysis/react'
 *
 * export const Watchtower = ({ position }: { position: [number, number] }) => (
 *   <Earth>
 *     <Terrain><QuantizedMeshSource url="https://example.com/terrain/{z}/{x}/{y}.terrain" /></Terrain>
 *     <Viewshed observer={position} observerHeightMeters={25} radiusMeters={10_000} />
 *   </Earth>
 * )
 * ```
 */
export const Viewshed = ({ name, ref, ...settings }: ViewshedProps) => {
  const viewshed = useInstance(() => new ViewshedImpl({ name }), [name])

  useInstallPlugin(viewshed)
  useSettings(viewshed, VIEWSHED_DEFAULTS, settings)
  useImperativeHandle(ref, () => viewshed, [viewshed])

  return null
}

/** The props of `<SunHours>`: the settings and a `ref` to the plugin. */
export interface SunHoursProps extends SunHoursSettings {
  /** Read once. Default: `'sun-hours'`. */
  name?: string
  /** The `SunHours` plugin: hand it to `useAnalysis` to read its result. */
  ref?: Ref<SunHoursImpl>
}

// Read once, so "today" stays the same day between renders.
const SUN_HOURS_DEFAULTS = createSunHoursDefaults()

/**
 * The hours of sunshine the ground gets in a day, painted on the terrain, inside `<Earth>`: a `SunHours` plugin installed
 * while mounted.
 *
 * @example
 * ```tsx
 * import { Earth, QuantizedMeshSource, Terrain } from '@earthkit/globe/react'
 * import { SunHours } from '@earthkit/analysis/react'
 *
 * const midwinter = new Date('2026-12-21T12:00:00Z')
 *
 * export const WinterSun = () => (
 *   <Earth>
 *     <Terrain><QuantizedMeshSource url="https://example.com/terrain/{z}/{x}/{y}.terrain" /></Terrain>
 *     <SunHours center={[6.86, 45.92]} radiusMeters={8000} date={midwinter} />
 *   </Earth>
 * )
 * ```
 */
export const SunHours = ({ name, ref, ...settings }: SunHoursProps) => {
  const sunHours = useInstance(() => new SunHoursImpl({ name }), [name])

  useInstallPlugin(sunHours)
  useSettings(sunHours, SUN_HOURS_DEFAULTS, settings)
  useImperativeHandle(ref, () => sunHours, [sunHours])

  return null
}

/** The props of `<LineOfSight>`: the settings, the lines and a `ref` to the plugin. */
export interface LineOfSightProps extends LineOfSightSettings {
  /** Read once. Default: `'line-of-sight'`. */
  name?: string
  /** A new array has them worked out again, so keep it stable between renders. */
  sights: Iterable<Sight>
  /** The `LineOfSight` plugin: hand it to `useAnalysis` to read its results. */
  ref?: Ref<LineOfSightImpl>
}

/**
 * Lines of sight between places, inside `<Earth>`: a `LineOfSight` plugin installed while mounted.
 *
 * @example
 * ```tsx
 * import { Earth, QuantizedMeshSource, Terrain } from '@earthkit/globe/react'
 * import type { Sight } from '@earthkit/analysis'
 * import { LineOfSight } from '@earthkit/analysis/react'
 *
 * const sights: Sight[] = [{ observer: { position: [6.63, 46.52], heightAboveGroundMeters: 30 }, target: { position: [6.86, 45.83] } }]
 *
 * export const RadioLink = () => (
 *   <Earth>
 *     <Terrain><QuantizedMeshSource url="https://example.com/terrain/{z}/{x}/{y}.terrain" /></Terrain>
 *     <LineOfSight sights={sights} refraction={0.25} />
 *   </Earth>
 * )
 * ```
 */
export const LineOfSight = ({ name, sights, ref, ...settings }: LineOfSightProps) => {
  const lineOfSight = useInstance(() => new LineOfSightImpl({ name }), [name])

  useInstallPlugin(lineOfSight)
  useSettings(lineOfSight, LINE_OF_SIGHT_DEFAULTS, settings)
  useLayoutEffect(() => lineOfSight.setSights(sights), [lineOfSight, sights])
  useImperativeHandle(ref, () => lineOfSight, [lineOfSight])

  return null
}

/** The props of `<Contours>`: the settings and a `ref` to the plugin. */
export interface ContoursProps extends ContoursSettings {
  /** Read once. Default: `'contours'`. */
  name?: string
  /** The `Contours` plugin. */
  ref?: Ref<ContoursImpl>
}

/**
 * Contour lines drawn on the terrain, inside `<Earth>`: a `Contours` plugin installed while mounted.
 *
 * @example
 * ```tsx
 * import { Earth, QuantizedMeshSource, Terrain } from '@earthkit/globe/react'
 * import { Contours } from '@earthkit/analysis/react'
 *
 * export const Relief = () => (
 *   <Earth>
 *     <Terrain><QuantizedMeshSource url="https://example.com/terrain/{z}/{x}/{y}.terrain" /></Terrain>
 *     <Contours intervalMeters={50} color="white" opacity={0.5} />
 *   </Earth>
 * )
 * ```
 */
export const Contours = ({ name, ref, ...settings }: ContoursProps) => {
  const contours = useInstance(() => new ContoursImpl({ name }), [name])

  useInstallPlugin(contours)
  useSettings(contours, CONTOURS_DEFAULTS, settings)
  useImperativeHandle(ref, () => contours, [contours])

  return null
}

/** What `useAnalysis` reads: a plugin that holds a state. */
interface Analysis<State> {
  getState(): State
  subscribe(listener: (state: State) => void): () => void
}

/** The states of the analyses, by plugin. */
export type AnalysisStateOf<Plugin> = Plugin extends ViewshedImpl
  ? AnalysisState<ViewshedResult>
  : Plugin extends SunHoursImpl
    ? AnalysisState<SunHoursResult>
    : Plugin extends LineOfSightImpl
      ? LineOfSightState
      : never

const subscribeToNothing = () => () => {}
const getNull = () => null

/**
 * The state of an analysis (its result, whether it is still computing), outside the canvas or in it: take the plugin from
 * the component's `ref`. Null while there is no plugin.
 *
 * @example
 * ```tsx
 * import type { Viewshed } from '@earthkit/analysis'
 * import { useAnalysis } from '@earthkit/analysis/react'
 *
 * // With `const [viewshed, setViewshed] = useState<Viewshed | null>(null)` and `<Viewshed ref={setViewshed} … />`.
 * export const InView = ({ viewshed }: { viewshed: Viewshed | null }) => {
 *   const state = useAnalysis(viewshed)
 *
 *   return <output>{state?.result ? `${Math.round(state.result.visibleShare * 100)} % in view` : 'Computing'}</output>
 * }
 * ```
 */
export const useAnalysis = <Plugin extends ViewshedImpl | SunHoursImpl | LineOfSightImpl>(plugin: Plugin | null): AnalysisStateOf<Plugin> | null => {
  const analysis = plugin as Analysis<AnalysisStateOf<Plugin>> | null

  return useSyncExternalStore<AnalysisStateOf<Plugin> | null>(analysis?.subscribe ?? subscribeToNothing, analysis?.getState ?? getNull, getNull)
}
