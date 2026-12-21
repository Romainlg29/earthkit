import { useInstance, useInstallPlugin } from '@earthkit/globe/react'
import { useImperativeHandle, useLayoutEffect, useSyncExternalStore, type Ref } from 'react'

import { ARCS_DEFAULTS, Arcs as ArcsImpl, type Arc, type ArcsSettings } from '../Arcs.js'
import { COLUMNS_DEFAULTS, Columns as ColumnsImpl, type Column, type ColumnsOptions } from '../Columns.js'
import { defined } from '../defined.js'
import { FLOW_LINES_DEFAULTS, FlowLines as FlowLinesImpl, type FlowLine, type FlowLinesSettings } from '../FlowLines.js'
import { GRATICULE_DEFAULTS, Graticule as GraticuleImpl, type GraticuleLabel, type GraticuleSettings } from '../Graticule.js'
import type { VectorField } from '../VectorField.js'
import { WIND_PARTICLES_DEFAULTS, WindParticles as WindParticlesImpl, type WindParticlesOptions } from '../WindParticles.js'

/** Applies settings when their value changes (an object written in the JSX is new on every render); one left out is the default again. */
const useSettings = <Settings extends object>(plugin: { setSettings(settings: Settings): void }, defaults: Settings, settings: Settings): void => {
  const key = JSON.stringify(settings)

  useLayoutEffect(() => {
    plugin.setSettings({ ...defaults, ...defined(settings) })
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- keyed on the settings' value
  }, [plugin, key])
}

/** The props of `<Arcs>`: the settings, the arcs and a `ref` to the plugin. */
export interface ArcsProps extends ArcsSettings {
  /** Names the plugin: give each `<Arcs>` its own. Read once. Default: `'arcs'`. */
  name?: string
  /** A new array lays them all again, so keep it stable between renders. */
  arcs: Iterable<Arc>
  /** The `Arcs` plugin, for `pick`. */
  ref?: Ref<ArcsImpl>
}

/**
 * Arcs between pairs of places, inside `<Earth>`: an `Arcs` plugin installed while mounted.
 *
 * @example
 * ```tsx
 * import { Earth } from '@earthkit/globe/react'
 * import type { Arc } from '@earthkit/data-layers'
 * import { Arcs } from '@earthkit/data-layers/react'
 *
 * const routes: Arc[] = [{ from: [2.35, 48.86], to: [-74.01, 40.71], toColor: '#ff6b6b' }]
 *
 * export const Routes = () => (
 *   <Earth>
 *     <Arcs arcs={routes} color="#ffd43b" flow={{ count: 2 }} />
 *   </Earth>
 * )
 * ```
 */
export const Arcs = ({ name, arcs: data, ref, ...settings }: ArcsProps) => {
  const arcs = useInstance(() => new ArcsImpl({ name }), [name])

  useInstallPlugin(arcs)
  useSettings(arcs, ARCS_DEFAULTS, settings)
  useLayoutEffect(() => arcs.setArcs(data), [arcs, data])
  useImperativeHandle(ref, () => arcs, [arcs])

  return null
}

/** The props of `<FlowLines>`: the settings, the lines and a `ref` to the plugin. */
export interface FlowLinesProps extends FlowLinesSettings {
  /** Names the plugin: give each `<FlowLines>` its own. Read once. Default: `'flow-lines'`. */
  name?: string
  /** A new array lays them all again, so keep it stable between renders. */
  lines: Iterable<FlowLine>
  /** The `FlowLines` plugin, for `pick`. */
  ref?: Ref<FlowLinesImpl>
}

/**
 * Lines with pulses running along them, inside `<Earth>`: a `FlowLines` plugin installed while mounted.
 *
 * @example
 * ```tsx
 * import { Earth } from '@earthkit/globe/react'
 * import type { FlowLine } from '@earthkit/data-layers'
 * import { FlowLines } from '@earthkit/data-layers/react'
 *
 * const river: FlowLine[] = [{ coordinates: [[5.72, 45.18], [5.64, 45.24], [5.6, 45.3]] }]
 *
 * export const River = () => (
 *   <Earth>
 *     <FlowLines lines={river} spacingMeters={600} speedMetersPerSecond={150} />
 *   </Earth>
 * )
 * ```
 */
export const FlowLines = ({ name, lines, ref, ...settings }: FlowLinesProps) => {
  const flowLines = useInstance(() => new FlowLinesImpl({ name }), [name])

  useInstallPlugin(flowLines)
  useSettings(flowLines, FLOW_LINES_DEFAULTS, settings)
  useLayoutEffect(() => flowLines.setLines(lines), [flowLines, lines])
  useImperativeHandle(ref, () => flowLines, [flowLines])

  return null
}

/** The props of `<Columns>`: the options, the columns and a `ref` to the plugin. */
export interface ColumnsProps extends ColumnsOptions {
  /** A new array places them all again, so keep it stable between renders. */
  columns: Iterable<Column>
  /** The `Columns` plugin, for `pick`. */
  ref?: Ref<ColumnsImpl>
}

/**
 * Columns as tall as a number, inside `<Earth>`: a `Columns` plugin installed while mounted. `name`, `sides` and `material`
 * make a new plugin when they change.
 *
 * @example
 * ```tsx
 * import { Earth } from '@earthkit/globe/react'
 * import type { Column } from '@earthkit/data-layers'
 * import { Columns } from '@earthkit/data-layers/react'
 *
 * const cities: Column[] = [{ position: [2.35, 48.86], heightMeters: 1_100_000 }]
 *
 * export const Cities = () => (
 *   <Earth>
 *     <Columns columns={cities} radiusMeters={20_000} sides={24} color="#ff6b6b" />
 *   </Earth>
 * )
 * ```
 */
export const Columns = ({ name, sides, material, columns: data, ref, ...settings }: ColumnsProps) => {
  const columns = useInstance(() => new ColumnsImpl({ name, sides, material }), [name, sides, material])

  useInstallPlugin(columns)
  useSettings(columns, COLUMNS_DEFAULTS, settings)
  useLayoutEffect(() => columns.setColumns(data), [columns, data])
  useImperativeHandle(ref, () => columns, [columns])

  return null
}

/** The props of `<WindParticles>`: the options and a `ref` to the plugin. */
export interface WindParticlesProps extends WindParticlesOptions {
  /** The flow; null draws nothing (while it loads). */
  field: VectorField | null
  /** The `WindParticles` plugin. */
  ref?: Ref<WindParticlesImpl>
}

/**
 * Particles carried by a wind or a current, inside `<Earth>`: a `WindParticles` plugin installed while mounted. `name`,
 * `count` and `segments` make a new plugin when they change.
 *
 * @example
 * ```tsx
 * import { Earth } from '@earthkit/globe/react'
 * import type { VectorField } from '@earthkit/data-layers'
 * import { WindParticles } from '@earthkit/data-layers/react'
 *
 * export const Wind = ({ field }: { field: VectorField | null }) => (
 *   <Earth>
 *     <WindParticles field={field} count={4000} widthPixels={2} />
 *   </Earth>
 * )
 * ```
 */
export const WindParticles = ({ name, count, segments, field, ref, ...settings }: WindParticlesProps) => {
  const particles = useInstance(() => new WindParticlesImpl({ name, count, segments }), [name, count, segments])

  useInstallPlugin(particles)
  useSettings(particles, WIND_PARTICLES_DEFAULTS, settings)
  useLayoutEffect(() => particles.setField(field), [particles, field])
  useImperativeHandle(ref, () => particles, [particles])

  return null
}

/** The props of `<Graticule>`: the settings and a `ref` to the plugin. */
export interface GraticuleProps extends GraticuleSettings {
  /** Read once. Default: `'graticule'`. */
  name?: string
  /** The `Graticule` plugin: hand it to `useGraticuleLabels` to write the lines' numbers. */
  ref?: Ref<GraticuleImpl>
}

/**
 * A grid of longitudes and latitudes on the terrain, inside `<Earth>`: a `Graticule` plugin installed while mounted.
 *
 * @example
 * ```tsx
 * import { Earth } from '@earthkit/globe/react'
 * import { Graticule } from '@earthkit/data-layers/react'
 *
 * export const Grid = () => (
 *   <Earth>
 *     <Graticule color="white" opacity={0.4} />
 *   </Earth>
 * )
 * ```
 */
export const Graticule = ({ name, ref, ...settings }: GraticuleProps) => {
  const graticule = useInstance(() => new GraticuleImpl({ name }), [name])

  useInstallPlugin(graticule)
  useSettings(graticule, GRATICULE_DEFAULTS, settings)
  useImperativeHandle(ref, () => graticule, [graticule])

  return null
}

const NO_LABELS: readonly GraticuleLabel[] = []
const subscribeToNothing = () => () => {}

/**
 * The numbers of the grid's lines and where to write them along the edges of the screen. Works outside the canvas: take
 * the plugin from the `ref` of `<Graticule>`.
 *
 * @example
 * ```tsx
 * import type { Graticule } from '@earthkit/data-layers'
 * import { useGraticuleLabels } from '@earthkit/data-layers/react'
 *
 * // With `const [graticule, setGraticule] = useState<Graticule | null>(null)` and `<Graticule ref={setGraticule} />`.
 * export const GridLabels = ({ graticule }: { graticule: Graticule | null }) =>
 *   useGraticuleLabels(graticule).map(({ text, axis, xPixels, yPixels }) => (
 *     <span key={`${axis} ${text}`} style={{ position: 'absolute', left: xPixels, top: yPixels, transform: axis === 'longitude' ? 'translate(-50%, -100%)' : 'translateY(-50%)' }}>
 *       {text}
 *     </span>
 *   ))
 * ```
 */
export const useGraticuleLabels = (graticule: GraticuleImpl | null): readonly GraticuleLabel[] => {
  const getLabels = () => graticule?.getState().labels ?? NO_LABELS

  return useSyncExternalStore(graticule?.subscribe ?? subscribeToNothing, getLabels, getLabels)
}
