import { useLayoutEffect, useRef, type ReactNode } from 'react'

import { Earth as EarthImpl } from '../core/Earth.js'
import type { CameraLimits } from '../core/cameraLimits.js'
import type { MapViewChange } from '../core/EarthCamera.js'
import type { EarthPlugin } from '../plugins/plugin.js'
import type { ViewMode } from '../view/ViewMorph.js'
import { EarthContext } from './context.js'
import { disposeEarth } from './earthConnection.js'
import { useWarnWhenInitialPropChanges } from './initialProps.js'
import { useInstance } from './useInstance.js'

export interface EarthProviderProps {
  /** Drives the sun, moon and stars. Default: now, fixed at mount. */
  date?: Date
  /**
   * `'3d'` shows the globe, `'2d'` a flat Web Mercator map of the same terrain and imagery. Changing it
   * morphs between them over `viewTransitionSeconds`; the first value applies at once. Default: the first map
   * style's root `projection` (`'mercator'` is `'2d'`), else '3d'.
   */
  view?: ViewMode
  /** Length of the globe-to-map transition, in which the map unrolls off the globe. Default: 1.8. */
  viewTransitionSeconds?: number
  /**
   * Where the camera starts, applied on the first frame (`earth.camera.jumpTo`). Read once at mount (a change warns in development; remount
   * with a `key` to start from a new one); move the camera afterwards with `useEarthCamera()`. Default: the first map style's root `center`, `zoom`, `bearing`
   * and `pitch` when it loads, if nothing moved the camera before; otherwise the camera stays where it is.
   * @example <EarthProvider initialView={{ longitudeDegrees: 2.35, latitudeDegrees: 48.86, zoom: 11, pitchDegrees: -60 }}>
   */
  initialView?: MapViewChange
  /**
   * Bounds the camera stays within (`earth.camera.setLimits`): zoom, tilt from looking straight down, and the box the
   * centre of the screen stays in. Compared by value, so an inline object is fine. Default: none.
   * @example <EarthProvider cameraLimits={{ minimumZoom: 4, maximumZoom: 16, maximumTiltDegrees: 60 }}>
   */
  cameraLimits?: CameraLimits
  /**
   * Whether markers and popups get the built-in look: the popup's font, colours, box, tip and close button,
   * the focus rings (the default pin keeps its shape and `--earthkit-marker-color`). False leaves them unstyled
   * apart from what places them, for an app that brings its own CSS
   * (target `.earthkit-marker`, `.earthkit-popup`, `.earthkit-popup-content`, …). With it on, restyle through
   * the same classes or the `--earthkit-popup-*` and `--earthkit-marker-color` CSS variables. Read once at mount.
   * Default: true.
   */
  defaultOverlayStyles?: boolean
  /**
   * Plugins to install (`earth.addPlugin`). Compared by identity: create the array once, outside render or
   * in a `useMemo`, or every render reinstalls them. When the array changes, plugins in both arrays stay
   * installed; new ones are installed and dropped ones removed. Default: none.
   * @example const plugins = [sdfShapes()]  // module scope
   * <EarthProvider plugins={plugins}>…</EarthProvider>
   */
  plugins?: readonly EarthPlugin[]
  children?: ReactNode
}

/**
 * Owns the vanilla `Earth` and its stores. It sits outside `<Canvas>`, which carries it inside, so a panel next to the
 * canvas and a component in it read the same instance (`useEarth`, `useEarthView`, `useEarthEvent`). It makes the
 * instance at mount and disposes it at unmount; `<Earth>` inside the canvas connects it to the renderer and the frame
 * loop. Each provider is its own map and serves one canvas: several can share a page, each with its own provider. Never touches `document` or `window` while rendering.
 * @example
 * <EarthProvider initialView={{ longitudeDegrees: 2.35, latitudeDegrees: 48.86, zoom: 11 }}>
 *   <ZoomReadout />
 *   <Canvas>
 *     <Earth>…</Earth>
 *   </Canvas>
 * </EarthProvider>
 */
export const EarthProvider = ({ date, view, viewTransitionSeconds, initialView, cameraLimits, defaultOverlayStyles, plugins, children }: EarthProviderProps) => {
  const earth = useInstance(() => new EarthImpl({ date, view, initialView, cameraLimits, defaultOverlayStyles }), [], disposeEarth)
  useWarnWhenInitialPropChanges('EarthProvider', 'initialView', initialView)

  // By value: an inline object does not reset the limits on every render.
  // The constructor applied the first value; the key holds every value the closure reads.
  const cameraLimitsKey = JSON.stringify(cameraLimits ?? {})
  const appliedCameraLimitsKey = useRef(cameraLimitsKey)
  useLayoutEffect(() => {
    if (appliedCameraLimitsKey.current === cameraLimitsKey) return
    appliedCameraLimitsKey.current = cameraLimitsKey
    earth.camera.setLimits(JSON.parse(cameraLimitsKey) as CameraLimits)
  }, [earth, cameraLimitsKey])

  useLayoutEffect(() => {
    if (date !== undefined) earth.date = date
  }, [earth, date])

  useLayoutEffect(() => {
    // Without `view`, the style's root `projection` (or the globe) stands.
    if (view === undefined) return
    earth.setView(view, { durationSeconds: viewTransitionSeconds })
    earth.requestFrame()
  }, [earth, view, viewTransitionSeconds])

  // Plugins kept from one array to the next stay installed, with their state; only those added or dropped change.
  const installedPlugins = useRef<EarthPlugin[]>([])
  useLayoutEffect(() => {
    const next = plugins ?? []
    const installed = installedPlugins.current
    for (const plugin of [...installed].reverse()) if (!next.includes(plugin)) earth.removePlugin(plugin)
    const kept = installed.filter(plugin => next.includes(plugin))
    try {
      for (const plugin of next) {
        if (kept.includes(plugin)) continue
        earth.addPlugin(plugin)
        kept.push(plugin)
      }
    } finally {
      // A plugin that throws is not listed: those installed before it are still removed at unmount.
      installedPlugins.current = kept
    }
  }, [earth, plugins])
  useLayoutEffect(
    () => () => {
      for (const plugin of [...installedPlugins.current].reverse()) earth.removePlugin(plugin)
      installedPlugins.current = []
    },
    [earth],
  )

  return <EarthContext value={earth}>{children}</EarthContext>
}
