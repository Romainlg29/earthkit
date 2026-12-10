import { useInstance, useInstallPlugin } from '@earthkit/globe/react'
import { useEffect, useImperativeHandle, useLayoutEffect, useState, type Ref } from 'react'

import { Water as WaterImpl, type WaterOptions } from '../Water.js'
import type { WaveBuoyancy, WaveBuoyancyHull, WaveBuoyancyOptions } from '../waves/WaveBuoyancy.js'
import type { WavePressure, WavePressureOptions } from '../waves/WaveInteraction.js'
import type { WaveProbe, WaveProbeOptions, WaveProbePoint } from '../waves/WaveProbe.js'

export interface WaterProps extends WaterOptions {
  /** The `Water` plugin, for `water.state` or `setSettings` outside React. */
  ref?: Ref<WaterImpl>
}

/**
 * A physically based sea on the terrain, inside `<Earth>`: installs a `Water` plugin while mounted and applies its props
 * as they change (uniforms only, no reload). `name`, `quality` and `adaptiveQuality` are read once.
 *
 * ```tsx
 * <Earth>
 *   <Terrain><QuantizedMeshSource url={url} /></Terrain>
 *   <RenderPipeline>
 *     <Atmosphere />
 *   </RenderPipeline>
 *   <Water preset="open-ocean" />
 * </Earth>
 * ```
 */
export const Water = ({ ref, name, quality, adaptiveQuality, ...settings }: WaterProps) => {
  const water = useInstance(() => new WaterImpl({ name, quality, adaptiveQuality, ...settings }), [])
  useInstallPlugin(water)
  const key = JSON.stringify(settings)
  useLayoutEffect(() => {
    water.setSettings(settings)
  }, [water, key])
  useImperativeHandle(ref, () => water, [water])
  return null
}

/**
 * Samples the sea at `points` while mounted, to float a boat: a `WaveProbe` on `water` (the `<Water>`'s ref), its points
 * kept in step with the argument. Read `probe.samples` in a frame callback, never in render: they change every frame.
 * Null until `water` is set.
 *
 * ```tsx
 * const probe = useWaveProbe(water, [{ longitudeDegrees: 0.19, latitudeDegrees: 49.71 }])
 * useFrame(() => {
 *   const sample = probe?.samples[0]
 *   if (sample?.ready) anchor.setPosition({ longitudeDegrees: 0.19, latitudeDegrees: 49.71, heightMeters: sample.heightMeters })
 * })
 * ```
 */
export const useWaveProbe = (water: WaterImpl | null, points: ReadonlyArray<WaveProbePoint>, options?: WaveProbeOptions): WaveProbe | null => {
  const [probe, setProbe] = useState<WaveProbe | null>(null)
  const capacity = options?.capacity
  useEffect(() => {
    if (water === null) return
    const created = water.createProbe(capacity === undefined ? undefined : { capacity })
    setProbe(created)
    return () => {
      created.dispose()
      setProbe(current => (current === created ? null : current))
    }
  }, [water, capacity])
  const key = JSON.stringify(points.map(({ longitudeDegrees, latitudeDegrees }) => [longitudeDegrees, latitudeDegrees]))
  useLayoutEffect(() => {
    probe?.setPoints(points)
  }, [probe, key])
  return probe
}

/**
 * Floats a hull on the sea while mounted: a `WaveBuoyancy` on `water` (the `<Water>`'s ref), its hull kept in step with
 * the argument. Read `buoyancy.state` in a frame callback, never in render: it changes every frame. Null until `water`
 * is set. `options` are read when the buoyancy is made.
 *
 * ```tsx
 * const hull = { longitudeDegrees: 0.19, latitudeDegrees: 49.71, headingDegrees: 90, lengthMeters: 11, beamMeters: 3.6 }
 * const buoyancy = useWaveBuoyancy(water, hull)
 * useFrame(() => {
 *   const state = buoyancy?.state
 *   if (state?.ready) anchor.setPosition({ ...hull, heightMeters: state.heightMeters }, hull.headingDegrees)
 * })
 * ```
 */
export const useWaveBuoyancy = (water: WaterImpl | null, hull: WaveBuoyancyHull, options?: WaveBuoyancyOptions): WaveBuoyancy | null => {
  const [buoyancy, setBuoyancy] = useState<WaveBuoyancy | null>(null)
  const optionsKey = JSON.stringify(options ?? {})
  const hullKey = JSON.stringify(hull)
  useEffect(() => {
    if (water === null) return
    const created = water.createBuoyancy(hull, options)
    setBuoyancy(created)
    return () => {
      created.dispose()
      setBuoyancy(current => (current === created ? null : current))
    }
    // The hull follows below, without a new buoyancy.
  }, [water, optionsKey])
  useLayoutEffect(() => {
    if (buoyancy !== null && JSON.stringify(buoyancy.hull) !== hullKey) buoyancy.setHull(hull)
  }, [buoyancy, hullKey])
  return buoyancy
}

/**
 * A pressure that makes waves on the sea while mounted (a hull's wake): a `WavePressure` on `water` (the `<Water>`'s
 * ref), its size, pressure and foam kept in step with `options`. Move it in a frame callback with `pressure.setPose(...)`.
 * Null until `water` is set.
 *
 * ```tsx
 * const pressure = useWavePressure(water, { lengthMeters: 11, widthMeters: 3.6, pressurePascals: 4000 })
 * useFrame(() => pressure?.setPose({ longitudeDegrees, latitudeDegrees, headingDegrees }))
 * ```
 */
export const useWavePressure = (water: WaterImpl | null, options: WavePressureOptions): WavePressure | null => {
  const [pressure, setPressure] = useState<WavePressure | null>(null)
  useEffect(() => {
    if (water === null) return
    const created = water.createWavePressure(options)
    setPressure(created)
    return () => {
      created.dispose()
      setPressure(current => (current === created ? null : current))
    }
    // The options follow below, without a new pressure.
  }, [water])
  const key = JSON.stringify(options)
  useLayoutEffect(() => {
    pressure?.setOptions(options)
  }, [pressure, key])
  return pressure
}
