import type { Earth as EarthImpl, EarthEventMap } from '@earthkit/globe'
import { Imagery, RasterTileSource, useInstance } from '@earthkit/globe/react'
import { TrackClock, type Tracks as TracksImpl } from '@earthkit/tracks'
import { Tracks, useTrackClock } from '@earthkit/tracks/react'
import { useEffect, useState } from 'react'

import { ActionButton, ActionButtons, ControlStatus, SliderControl, SwitchControl } from './controls'
import { satelliteAttribution, satelliteTilesUrl, useFixtures } from './data'
import { ExampleShell } from './ExampleShell'
import { createAircraft, createFlights, DAY_SECONDS } from './fleet'

const FLIGHTS = createFlights(1000)
// Made once, outside render: a new model or clock would make a new plugin.
const aircraft = createAircraft()

const formatTime = (seconds: number) => `${String(Math.floor(seconds / 3600) % 24).padStart(2, '0')}:${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}`

/** Play, pause, speed and the time bar: plain elements on the clock's state. */
const ClockControls = ({ clock }: { clock: TrackClock }) => {
  const { timeSeconds, playing, rate } = useTrackClock(clock)

  return (
    <>
      <SliderControl label="Time" value={timeSeconds} min={0} max={DAY_SECONDS} step={60} format={formatTime} onValueChange={value => clock.seek(value)} />
      <SliderControl label="Speed" value={rate} min={-1200} max={1200} step={60} format={value => `${value} ×`} onValueChange={value => clock.setRate(value)} />
      <ActionButtons>
        <ActionButton onClick={() => (playing ? clock.pause() : clock.play())}>{playing ? 'Pause' : 'Play'}</ActionButton>
      </ActionButtons>
    </>
  )
}

/** `window.tracks` lets the browser checks drive the plugin. */
const exposeTracks = (tracks: TracksImpl | null) => {
  ;(window as unknown as { tracks: TracksImpl | null }).tracks = tracks
}

/**
 * `?example=tracks`: a day of flights played back with `@earthkit/tracks`: a thousand aircraft smoothed between their
 * positions, with trails, on a clock that plays both ways. Click one to follow it.
 */
export const TracksExample = () => {
  const [earth, setEarth] = useState<EarthImpl | null>(null)
  const [tracks, setTracks] = useState<TracksImpl | null>(null)
  const [trails, setTrails] = useState(true)
  const [selected, setSelected] = useState<string | null>(null)
  const clock = useInstance(() => new TrackClock({ range: [0, DAY_SECONDS], timeSeconds: 40_000, rate: 240, loop: true, playing: !useFixtures }), [])
  const flight = FLIGHTS.find(({ id }) => id === selected)

  useEffect(() => {
    exposeTracks(tracks)
    for (const { id, samples, color } of FLIGHTS) tracks?.add(id, { samples, color })

    return () => tracks?.clear()
  }, [tracks])
  useEffect(() => {
    if (earth === null || tracks === null) return

    const pick = ({ screen }: EarthEventMap['click']) => setSelected(tracks.pick(screen))

    earth.addEventListener('click', pick)

    return () => earth.removeEventListener('click', pick)
  }, [earth, tracks])
  useEffect(() => (selected === null || tracks === null ? undefined : earth?.camera.follow(tracks.target(selected))), [earth, tracks, selected])

  return (
    <ExampleShell
      title="Moving objects"
      description="A day of made-up flights, played back: the app gives timed positions, and the map moves a thousand aircraft smoothly between them, each with its trail. Drag the time, or run it backwards. Click an aircraft to follow it."
      camera={{ center: [20, 35, 0], distanceMeters: 14_000_000, headingDegrees: 0, pitchDegrees: -90 }}
      onEarth={setEarth}
      viewSwitch
      panel={
        <>
          <ClockControls clock={clock} />
          <SwitchControl label="Trails" checked={trails} onCheckedChange={setTrails} />
          <ControlStatus>{flight === undefined ? `${FLIGHTS.length} flights` : `Following ${flight.id}, ${flight.from} to ${flight.to}`}</ControlStatus>
        </>
      }
    >
      <Imagery>
        <RasterTileSource url={satelliteTilesUrl} levels={useFixtures ? 19 : 15} attribution={satelliteAttribution} />
      </Imagery>
      <Tracks
        ref={setTracks}
        model={aircraft}
        clock={clock}
        minimumSizePixels={16}
        showOutsideSamples={false}
        trail={trails ? { seconds: 3000, widthPixels: 2 } : null}
      />
    </ExampleShell>
  )
}
