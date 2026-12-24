import { useThree } from '@react-three/fiber/extension'
import { useEffect, useLayoutEffect, useState } from 'react'
import type { WebGPURenderer } from 'three/webgpu'

import type { EarthInspection } from '../core/Earth.js'
import { PerformanceMonitor, type PerformanceSample } from '../core/PerformanceMonitor.js'
import { useEarth } from './context.js'
import { useInstance } from './useInstance.js'
import { useFrameJob } from './useFrameJob.js'

/**
 * The props of `<PerformanceStats>`: how often it refreshes and which corner it sits in.
 */
export interface PerformanceStatsProps {
  /** Overlay refreshes per second, clamped to 0.5–30. Default: 4. */
  refreshesPerSecond?: number
  /** Corner of the canvas to sit in. Default: `'top-left'`. */
  corner?: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'
}

/**
 * A small overlay over the canvas: frame rate, CPU and GPU frame times, stutters, memory, tiles and imagery
 * work. Put it inside `<Earth>`. It never re-renders React: it writes text into its own element a few times a
 * second. GPU time needs the canvas renderer created with `trackTimestamp: true`.
 *
 * @example
 * ```tsx
 * import { Earth, PerformanceStats } from '@earthkit/globe/react'
 *
 * export const Layers = () => (
 *   <Earth>
 *     <PerformanceStats corner="bottom-left" refreshesPerSecond={2} />
 *   </Earth>
 * )
 * ```
 */
export const PerformanceStats = ({ refreshesPerSecond = 4, corner = 'top-left' }: PerformanceStatsProps) => {
  const earth = useEarth()
  const renderer = useThree(state => state.renderer) as unknown as WebGPURenderer
  const monitor = usePerformanceMonitor()

  useLayoutEffect(() => {
    const element = createOverlay(renderer.domElement, corner)
    const refresh = () => {
      element.textContent = formatStatistics(monitor.sample(), earth.inspect())
    }

    refresh()
    const interval = setInterval(refresh, refreshIntervalMilliseconds(refreshesPerSecond))

    return () => {
      clearInterval(interval)
      element.remove()
    }
  }, [earth, monitor, renderer, corner, refreshesPerSecond])

  return null
}

/**
 * A `PerformanceMonitor` fed by the frame loop: started on mount, timed at the start of each frame, before the render
 * and after it, and disposed on unmount. Put the component inside `<Earth>`. Read `monitor.sample()` whenever you
 * like (from an interval, an event, a test); the hook itself never re-renders. GPU time needs the canvas renderer
 * created with `trackTimestamp: true`.
 *
 * @example
 * ```tsx
 * import { useEffect } from 'react'
 * import { usePerformanceMonitor } from '@earthkit/globe/react'
 *
 * export const Logger = () => {
 *   const monitor = usePerformanceMonitor()
 *   useEffect(() => {
 *     const interval = setInterval(() => console.log(monitor.sample().framesPerSecond), 1000)
 *     return () => clearInterval(interval)
 *   }, [monitor])
 *   return null
 * }
 * ```
 */
export const usePerformanceMonitor = (): PerformanceMonitor => {
  const renderer = useThree(state => state.renderer) as unknown as WebGPURenderer
  const monitor = useInstance(() => new PerformanceMonitor(renderer), [renderer])

  useLayoutEffect(() => {
    monitor.start()
  }, [monitor])

  // No ids: the scheduler generates unique ones, so several monitors can coexist.
  useFrameJob(() => monitor.beginFrame(), { phase: 'start' })
  useFrameJob(() => monitor.markRenderStart(), { phase: 'update', after: 'earth:update' })
  useFrameJob(() => monitor.endFrame(), { phase: 'finish' })

  return monitor
}

/**
 * How often `usePerformanceSample` renders again.
 */
export interface UsePerformanceSampleOptions {
  /** Samples per second, each one re-rendering the component, clamped to 0.5–30. Default: 4. */
  refreshesPerSecond?: number
}

/**
 * Frame rate, frame times, GPU time, draw calls and memory as React state, for an app's own performance panel: a
 * new `PerformanceSample` a few times a second (null until the first). Put the component inside `<Earth>`; lift the
 * sample out through a callback or a store when the panel renders outside the canvas. It re-renders the component
 * at `refreshesPerSecond`, never per frame. For a ready-made overlay, use `<PerformanceStats>`.
 *
 * @example
 * ```tsx
 * import { usePerformanceSample } from '@earthkit/globe/react'
 *
 * export const Fps = () => {
 *   const sample = usePerformanceSample({ refreshesPerSecond: 2 })
 *   return <output>{sample?.framesPerSecond.toFixed(0)} fps</output>
 * }
 * ```
 */
export const usePerformanceSample = ({ refreshesPerSecond = 4 }: UsePerformanceSampleOptions = {}): PerformanceSample | null => {
  const monitor = usePerformanceMonitor()
  const [sample, setSample] = useState<PerformanceSample | null>(null)

  useEffect(() => {
    const interval = setInterval(() => setSample(monitor.sample()), refreshIntervalMilliseconds(refreshesPerSecond))

    return () => clearInterval(interval)
  }, [monitor, refreshesPerSecond])

  return sample
}

const refreshIntervalMilliseconds = (refreshesPerSecond: number) => 1000 / Math.min(Math.max(refreshesPerSecond, 0.5), 30)

const createOverlay = (canvas: HTMLCanvasElement, corner: NonNullable<PerformanceStatsProps['corner']>): HTMLElement => {
  // R3F wraps the canvas in two divs; the outer one is already position: relative, so nothing is restyled.
  const container = canvas.parentElement?.parentElement ?? canvas.parentElement ?? document.body
  const element = document.createElement('pre')
  const [vertical, horizontal] = corner.split('-') as ['top' | 'bottom', 'left' | 'right']

  Object.assign(element.style, {
    position: 'absolute',
    [vertical]: '8px',
    [horizontal]: '8px',
    margin: '0',
    padding: '6px 8px',
    font: '11px/1.35 ui-monospace, SFMono-Regular, Menlo, monospace',
    color: '#e8ecf1',
    background: 'rgba(10, 14, 20, 0.72)',
    borderRadius: '6px',
    pointerEvents: 'none',
    whiteSpace: 'pre',
    zIndex: '10',
  })
  container.append(element)

  return element
}

const megabytes = (bytes: number) => `${(bytes / 1048576).toFixed(0)} MB`
const milliseconds = (value: number) => `${value.toFixed(1)} ms`

/**
 * The overlay's text. Exported so tests and agents can log the same summary.
 *
 * @example
 * ```tsx
 * import { formatStatistics, usePerformanceMonitor, useEarth } from '@earthkit/globe/react'
 *
 * export const Report = () => {
 *   const earth = useEarth()
 *   const monitor = usePerformanceMonitor()
 *   console.log(formatStatistics(monitor.sample(), earth.inspect()))
 *   return null
 * }
 * ```
 */
export const formatStatistics = (sample: PerformanceSample, inspection: EarthInspection): string => {
  const lines = [
    `${sample.framesPerSecond.toFixed(0)} fps   worst gap ${milliseconds(sample.frameIntervalMillisecondsWorst)}   long tasks ${sample.longTasks}`,
    `CPU ${milliseconds(sample.cpuFrameMillisecondsAverage)} (worst ${milliseconds(sample.cpuFrameMillisecondsWorst)})   ` +
      `GPU ${sample.gpuFrameMilliseconds === null ? 'n/a' : milliseconds(sample.gpuFrameMilliseconds)}`,
    `${
      sample.cpuUpdateMillisecondsAverage === null || sample.cpuRenderMillisecondsAverage === null
        ? ''
        : `CPU split: update ${milliseconds(sample.cpuUpdateMillisecondsAverage)}, render ${milliseconds(sample.cpuRenderMillisecondsAverage)}   `
    }earth.update ${milliseconds(inspection.updateMilliseconds)}`,
    `draws ${sample.drawCalls}   triangles ${(sample.triangles / 1000).toFixed(0)}k`,
    `GPU memory ${megabytes(sample.gpuMemoryBytes)}   textures ${sample.textures}   geometries ${sample.geometries}${sample.javascriptHeapBytes === null ? '' : `   JS heap ${megabytes(sample.javascriptHeapBytes)}`}`,
  ]
  const { terrain, atmosphere } = inspection

  if (terrain !== null) {
    lines.push(
      `tiles ${terrain.tilesVisible} visible / ${terrain.tilesLoaded} loaded   downloading ${terrain.tilesDownloading}   parsing ${terrain.tilesParsing}`,
      `tile cache ${megabytes(terrain.memoryUsedBytes)} / ${megabytes(terrain.memoryBudgetBytes)}`,
      `imagery ${milliseconds(terrain.imageryMainThreadMilliseconds)} (${terrain.imageryTilesComposited} composed, ${terrain.imageryCompositionsPending} pending)`,
    )
  }

  if (atmosphere !== null) {
    lines.push(
      atmosphere.ready
        ? `atmosphere ready (${atmosphere.loadedFromCache ? 'loaded from cache' : 'generated'} in ${((atmosphere.generationTimeMilliseconds ?? 0) / 1000).toFixed(1)} s, ${atmosphere.generationFrames} frames)`
        : 'atmosphere generating…',
    )
  }

  return lines.join('\n')
}
