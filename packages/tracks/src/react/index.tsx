import { useInstance, useInstallPlugin } from '@earthkit/globe/react'
import { use, useEffect, useImperativeHandle, useLayoutEffect, useSyncExternalStore, type ReactNode, type Ref } from 'react'

import { TracksContext } from './context.js'
import type { TrackSample } from '../Track.js'
import type { TrackClock, TrackClockState } from '../TrackClock.js'
import { Tracks as TracksImpl, type TracksOptions } from '../Tracks.js'

/** The props of `<Tracks>`: the `TracksOptions`, and a `ref` to the plugin. */
export interface TracksProps extends TracksOptions {
  /** The `Tracks` plugin, to add samples as they arrive (`ref.current.addSample`) without rendering. */
  ref?: Ref<TracksImpl>
  /** `<TrackedObject>` parts, for a few objects held in React state. */
  children?: ReactNode
}

/**
 * Moving objects inside `<Earth>`: installs a `Tracks` plugin while mounted and applies its settings and `trail` as they
 * change. `name`, `model`, `clock`, `interpolation`, `extrapolateSeconds` and `historySeconds` make a new plugin when they
 * change, without its objects: create the model and the clock once, outside render. For many objects or live data, add
 * samples through the `ref`; for a few, use `<TrackedObject>` children.
 *
 * @example
 * ```tsx
 * import { Earth } from '@earthkit/globe/react'
 * import { TrackClock } from '@earthkit/tracks'
 * import { TrackedObject, Tracks } from '@earthkit/tracks/react'
 * import { ConeGeometry, Mesh, MeshStandardMaterial } from 'three'
 *
 * const model = new Mesh(new ConeGeometry(20, 70), new MeshStandardMaterial())
 * const clock = new TrackClock({ range: [0, 3600], rate: 60, loop: true })
 * const flight = [
 *   { timeSeconds: 0, position: [2.55, 49.01, 100] as const },
 *   { timeSeconds: 3600, position: [7.21, 43.66, 100] as const },
 * ]
 *
 * export const Flights = () => (
 *   <Earth>
 *     <Tracks model={model} clock={clock} minimumSizePixels={20} trail={{ seconds: 1200 }}>
 *       <TrackedObject id="AF6202" samples={flight} color="#ffb347" />
 *     </Tracks>
 *   </Earth>
 * )
 * ```
 */
export const Tracks = ({ ref, children, name, model, clock, interpolation, extrapolateSeconds, historySeconds, trail = null, ...settings }: TracksProps) => {
  const tracks = useInstance(
    () => new TracksImpl({ name, model, clock, interpolation, extrapolateSeconds, historySeconds }),
    [name, model, clock, interpolation, extrapolateSeconds, historySeconds],
  )

  useInstallPlugin(tracks)
  const { minimumSizePixels = 0, scale = 1, heightReference = 'ellipsoid', showOutsideSamples = true } = settings

  useLayoutEffect(
    () => tracks.setSettings({ minimumSizePixels, scale, heightReference, showOutsideSamples }),
    [tracks, minimumSizePixels, scale, heightReference, showOutsideSamples],
  )
  const trailKey = JSON.stringify(trail)

  // oxlint-disable-next-line react-hooks/exhaustive-deps -- keyed on the trail's value: an object written in the JSX lays nothing again
  useLayoutEffect(() => tracks.setTrail(trail), [tracks, trailKey])
  useImperativeHandle(ref, () => tracks, [tracks])

  return <TracksContext value={tracks}>{children}</TracksContext>
}

/** The props of `<TrackedObject>`. */
export interface TrackedObjectProps {
  /** Its name in the `Tracks`: for `tracks.target(id)` and what `tracks.pick` returns. */
  id: string
  /** Its positions. A new array replaces them, so keep it stable between renders. */
  samples: readonly TrackSample[]
  /** Multiplies the model's colours, and colours the trail. Default: white. */
  color?: string | number
}

/**
 * One object of the `<Tracks>` it sits in, for as long as it is mounted.
 *
 * @example
 * ```tsx
 * import type { TrackSample } from '@earthkit/tracks'
 * import { TrackedObject, Tracks } from '@earthkit/tracks/react'
 * import type { Object3D } from 'three'
 *
 * export const Ferry = ({ model, samples }: { model: Object3D; samples: TrackSample[] }) => (
 *   <Tracks model={model}>
 *     <TrackedObject id="ferry" samples={samples} color="tomato" />
 *   </Tracks>
 * )
 * ```
 */
export const TrackedObject = ({ id, samples, color = 'white' }: TrackedObjectProps) => {
  const tracks = use(TracksContext)

  if (tracks === null) throw new Error('<TrackedObject> must sit inside <Tracks>.')

  useEffect(() => {
    tracks.add(id, { samples })

    return () => void tracks.remove(id)
  }, [tracks, id, samples])
  useEffect(() => void tracks.setColor(id, color), [tracks, id, samples, color])

  return null
}

/**
 * The state of a `TrackClock`, for a play button or a time bar: renders on every control and up to ten times a second
 * while the time runs.
 *
 * @example
 * ```tsx
 * import type { TrackClock } from '@earthkit/tracks'
 * import { useTrackClock } from '@earthkit/tracks/react'
 *
 * export const TimeBar = ({ clock }: { clock: TrackClock }) => {
 *   const { timeSeconds, playing, range } = useTrackClock(clock)
 *
 *   return (
 *     <div>
 *       <button type="button" onClick={() => (playing ? clock.pause() : clock.play())}>{playing ? 'Pause' : 'Play'}</button>
 *       <input type="range" min={range?.[0]} max={range?.[1]} value={timeSeconds} onChange={event => clock.seek(event.currentTarget.valueAsNumber)} />
 *     </div>
 *   )
 * }
 * ```
 */
export const useTrackClock = (clock: TrackClock): TrackClockState => useSyncExternalStore(clock.subscribe, clock.getState, clock.getState)

/**
 * The `Tracks` plugin of the nearest `<Tracks>`, for a component that feeds it. Throws, stating the fix, outside one.
 *
 * @example
 * ```tsx
 * import { useTracks } from '@earthkit/tracks/react'
 * import { useEffect } from 'react'
 *
 * export const ShipFeed = ({ url }: { url: string }) => {
 *   const tracks = useTracks()
 *
 *   useEffect(() => {
 *     const socket = new WebSocket(url)
 *
 *     socket.addEventListener('message', ({ data }) => {
 *       const { id, ...sample } = JSON.parse(data)
 *       tracks.addSample(id, sample)
 *     })
 *
 *     return () => socket.close()
 *   }, [tracks, url])
 *
 *   return null
 * }
 * ```
 */
export const useTracks = (): TracksImpl => {
  const tracks = use(TracksContext)

  if (tracks === null) throw new Error('useTracks: call it inside <Tracks>.')

  return tracks
}
