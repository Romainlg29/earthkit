import type { Earth as EarthImpl, PerformanceSample } from '@earthkit/globe'
import { Imagery, MapStyleSource, usePerformanceSample } from '@earthkit/globe/react'
import { CloudShadows, Clouds } from '@earthkit/clouds/react'
import { useEffect, useMemo, useState } from 'react'

import { SwitchControl } from './controls'
import { rasterBasemapStyle } from './data'
import { ExampleShell } from './ExampleShell'
import { type Place } from './places'
import { PlaceSelect } from './PlaceSelect'

const VIEWS: Place[] = [
  { name: 'Western Alps', view: { center: [7.1, 45.35, 0], distanceMeters: 260_000, headingDegrees: 15, pitchDegrees: -32 } },
  { name: 'Mont Blanc, low', view: { center: [6.865, 45.83, 3000], distanceMeters: 12_000, headingDegrees: 150, pitchDegrees: -8 } },
  { name: 'Whole Earth', view: { center: [8, 35, 0], distanceMeters: 14_000_000, headingDegrees: 0, pitchDegrees: -90 } },
]

/** Samples kept for the frame-rate chart: 30 s at 2 a second. */
const HISTORY_LENGTH = 60

declare global {
  interface Window {
    performanceSample?: PerformanceSample | null
  }
}

/** Inside `<Earth>`: `usePerformanceSample` there, the sample lifted out to the sidebar. */
const FrameStatistics = ({ onSample }: { onSample: (sample: PerformanceSample) => void }) => {
  const sample = usePerformanceSample({ refreshesPerSecond: 2 })

  useEffect(() => {
    window.performanceSample = sample
    if (sample !== null) onSample(sample)
  }, [sample, onSample])
  useEffect(() => () => void (window.performanceSample = undefined), [])

  return null
}

const milliseconds = (value: number | null) => (value === null ? 'n/a' : `${value.toFixed(1)} ms`)
const megabytes = (bytes: number | null) => (bytes === null ? 'n/a' : `${(bytes / 1048576).toFixed(0)} MB`)
const thousands = (value: number) => (value >= 10_000 ? `${(value / 1000).toFixed(0)}k` : value.toLocaleString('en'))

const Statistic = ({ label, value }: { label: string; value: string }) => {
  return (
    <div className="rounded-md bg-background/60 px-2.5 py-2 ring-1 ring-border">
      <div className="text-[11.5px] text-muted-foreground">{label}</div>
      <div className="font-mono text-[13px] text-foreground tabular-nums">{value}</div>
    </div>
  )
}

/** The frame rate over the last samples, as a line from 0 to 60 fps (or the highest seen, above it). */
const FrameRateChart = ({ history }: { history: number[] }) => {
  const width = 300
  const height = 56
  const top = Math.max(60, ...history)
  const points = history
    .map((value, index) => `${((index + HISTORY_LENGTH - history.length) / (HISTORY_LENGTH - 1)) * width},${height - (value / top) * (height - 2) - 1}`)
    .join(' ')

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="mt-3 h-14 w-full rounded-md bg-background/60 ring-1 ring-border"
      preserveAspectRatio="none"
      role="img"
      aria-label="Frame rate over the last 30 seconds"
    >
      <line
        x1="0"
        x2={width}
        y1={height - (60 / top) * (height - 2) - 1}
        y2={height - (60 / top) * (height - 2) - 1}
        stroke="currentColor"
        strokeOpacity="0.15"
        strokeDasharray="3 3"
        vectorEffect="non-scaling-stroke"
      />
      {history.length > 1 ? <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" /> : null}
    </svg>
  )
}

/** The frame rate and the worst gap of the latest sample. */
const FrameRateHeadline = ({ sample }: { sample: PerformanceSample | null }) => (
  <div className="mt-3 flex items-baseline gap-2">
    <span className="font-mono text-[28px] leading-none font-semibold tracking-tight tabular-nums">
      {sample === null ? '–' : sample.framesPerSecond.toFixed(0)}
    </span>
    <span className="text-muted-foreground">fps</span>
    <span className="ml-auto font-mono text-[12px] text-muted-foreground tabular-nums">
      {sample === null ? '' : `worst gap ${milliseconds(sample.frameIntervalMillisecondsWorst)}`}
    </span>
  </div>
)

/** The statistics of the latest sample that are times. */
const TimingStatistics = ({ sample }: { sample: PerformanceSample | null }) => (
  <>
    <Statistic label="Frame interval" value={milliseconds(sample?.frameIntervalMillisecondsAverage ?? null)} />
    <Statistic label="GPU frame" value={milliseconds(sample?.gpuFrameMilliseconds ?? null)} />
    <Statistic label="CPU frame" value={milliseconds(sample?.cpuFrameMillisecondsAverage ?? null)} />
    <Statistic label="CPU worst" value={milliseconds(sample?.cpuFrameMillisecondsWorst ?? null)} />
  </>
)

/** The statistics of the latest sample that are counts and sizes. */
const CountStatistics = ({ sample }: { sample: PerformanceSample | null }) => (
  <>
    <Statistic label="Draw calls" value={sample === null ? '–' : thousands(sample.drawCalls)} />
    <Statistic label="Triangles" value={sample === null ? '–' : thousands(sample.triangles)} />
    <Statistic label="GPU memory" value={megabytes(sample?.gpuMemoryBytes ?? null)} />
    <Statistic label="JS heap" value={megabytes(sample?.javascriptHeapBytes ?? null)} />
    <Statistic label="Textures" value={sample === null ? '–' : String(sample.textures)} />
    <Statistic label="Long tasks" value={sample === null ? '–' : String(sample.longTasks)} />
  </>
)

/** The other statistics of the latest sample. */
const SampleStatistics = ({ sample }: { sample: PerformanceSample | null }) => (
  <div className="mt-3 grid grid-cols-2 gap-1.5">
    <TimingStatistics sample={sample} />
    <CountStatistics sample={sample} />
  </div>
)

/** The frame rate, its chart and the other statistics of the latest sample. */
const SampleReadout = ({ sample, history }: { sample: PerformanceSample | null; history: number[] }) => (
  <>
    <FrameRateHeadline sample={sample} />
    <FrameRateChart history={history} />
    <SampleStatistics sample={sample} />
  </>
)

/**
 * `?example=performance`: `usePerformanceSample()` from `@earthkit/globe/react` drives a panel of the app's own (frame
 * rate, frame times, GPU time, draw calls, memory), with a chart of the frame rate. Turn the clouds off or fly low to
 * see the numbers move. GPU time needs timestamp queries, which this example asks the renderer for.
 */
export const PerformanceExample = () => {
  const [earth, setEarth] = useState<EarthImpl | null>(null)
  const [clouds, setClouds] = useState(true)
  const [sample, setSample] = useState<PerformanceSample | null>(null)
  const [history, setHistory] = useState<number[]>([])
  const style = useMemo(() => rasterBasemapStyle(), [])
  const onSample = useMemo(
    () => (next: PerformanceSample) => {
      setSample(next)
      // The renderer's first frames come in late: the chart starts at the first frame counted.
      setHistory(previous => (previous.length === 0 && next.framesPerSecond === 0 ? previous : [...previous, next.framesPerSecond].slice(-HISTORY_LENGTH)))
    },
    [],
  )

  return (
    <ExampleShell
      title="Performance"
      description={
        <>
          Frame rate, frame times, draw calls and memory from <code>usePerformanceSample()</code>, refreshed twice a second. Measure on the device you target: a
          laptop says little about a phone.
        </>
      }
      camera={VIEWS[0]!.view}
      onEarth={setEarth}
      gpuTimings
      panel={
        <>
          <SampleReadout sample={sample} history={history} />
          <PlaceSelect label="View" places={VIEWS} earth={earth} />
          <SwitchControl label="Clouds" checked={clouds} onCheckedChange={setClouds} />
        </>
      }
    >
      <Imagery>
        <MapStyleSource style={style} />
      </Imagery>
      {clouds ? (
        <Clouds>
          <CloudShadows />
        </Clouds>
      ) : null}
      <FrameStatistics onSample={onSample} />
    </ExampleShell>
  )
}
