import { useStableValue } from '@earthkit/globe/react'
import { useEffect, useLayoutEffect, useState } from 'react'

import type { WaveBuoyancy, WaveBuoyancyHull, WaveBuoyancyOptions } from '../waves/WaveBuoyancy.js'
import type { WavePressure, WavePressureOptions } from '../waves/WaveInteraction.js'
import type { WaveProbe, WaveProbeOptions, WaveProbePoint } from '../waves/WaveProbe.js'
import { useWater } from './Water.js'

/**
 * Samples the sea at `points` while mounted, to float a boat: a `WaveProbe` on the nearest `<Water>`, its points kept in
 * step with the argument (compared by value, so an inline array is fine). Read `probe.samples` in a frame callback,
 * never in render: they change every frame. Null until the probe is made.
 *
 * @example
 * const probe = useWaveProbe([{ longitudeDegrees: 0.19, latitudeDegrees: 49.71 }])
 * useFrame(() => {
 *   const sample = probe?.samples[0]
 *   if (sample?.ready) anchor.setPosition([0.19, 49.71, sample.heightMeters])
 * })
 */
export const useWaveProbe = (points: ReadonlyArray<WaveProbePoint>, options?: WaveProbeOptions): WaveProbe | null => {
  const water = useWater()
  const [probe, setProbe] = useState<WaveProbe | null>(null)
  const capacity = options?.capacity
  useEffect(() => {
    const created = water.createProbe(capacity === undefined ? undefined : { capacity })
    setProbe(created)
    return () => {
      created.dispose()
      setProbe(current => (current === created ? null : current))
    }
  }, [water, capacity])
  const stablePoints = useStableValue(points.map(({ longitudeDegrees, latitudeDegrees }) => ({ longitudeDegrees, latitudeDegrees })))
  useLayoutEffect(() => {
    probe?.setPoints(stablePoints)
  }, [probe, stablePoints])
  return probe
}

/**
 * Floats a hull on the sea while mounted: a `WaveBuoyancy` on the nearest `<Water>`, its hull kept in step with the
 * argument (compared by value). Read `buoyancy.state` in a frame callback, never in render: it changes every frame. Null
 * until the buoyancy is made. `options` are read when the buoyancy is made: a change of draft or response makes a new one.
 *
 * @example
 * const hull = { longitudeDegrees: 0.19, latitudeDegrees: 49.71, headingDegrees: 90, lengthMeters: 11, beamMeters: 3.6 }
 * const buoyancy = useWaveBuoyancy(hull)
 * useFrame(() => {
 *   const state = buoyancy?.state
 *   if (state?.ready) anchor.setPosition([hull.longitudeDegrees, hull.latitudeDegrees, state.heightMeters], hull.headingDegrees)
 * })
 */
export const useWaveBuoyancy = (hull: WaveBuoyancyHull, options?: WaveBuoyancyOptions): WaveBuoyancy | null => {
  const water = useWater()
  const [buoyancy, setBuoyancy] = useState<WaveBuoyancy | null>(null)
  const stableOptions = useStableValue(options)
  const stableHull = useStableValue(hull)
  useEffect(() => {
    const created = water.createBuoyancy(stableHull, stableOptions)
    setBuoyancy(created)
    return () => {
      created.dispose()
      setBuoyancy(current => (current === created ? null : current))
    }
    // The hull follows below, without a new buoyancy.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [water, stableOptions])
  useLayoutEffect(() => {
    buoyancy?.setHull(stableHull)
  }, [buoyancy, stableHull])
  return buoyancy
}

/**
 * A pressure that makes waves on the sea while mounted (a hull's wake): a `WavePressure` on the nearest `<Water>`, its
 * size, pressure and foam kept in step with `options` (compared by value). Move it in a frame callback with
 * `pressure.setPose(...)`. Null until the pressure is made.
 *
 * @example
 * const pressure = useWavePressure({ lengthMeters: 11, widthMeters: 3.6, pressurePascals: 4000 })
 * useFrame(() => pressure?.setPose({ longitudeDegrees, latitudeDegrees, headingDegrees }))
 */
export const useWavePressure = (options: WavePressureOptions): WavePressure | null => {
  const water = useWater()
  const [pressure, setPressure] = useState<WavePressure | null>(null)
  const stableOptions = useStableValue(options)
  useEffect(() => {
    const created = water.createWavePressure(stableOptions)
    setPressure(created)
    return () => {
      created.dispose()
      setPressure(current => (current === created ? null : current))
    }
    // The options follow below, without a new pressure.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [water])
  useLayoutEffect(() => {
    pressure?.setOptions(stableOptions)
  }, [pressure, stableOptions])
  return pressure
}
