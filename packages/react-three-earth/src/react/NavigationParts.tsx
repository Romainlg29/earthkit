import { useLayoutEffect, useMemo, useRef, useSyncExternalStore, type ComponentProps, type ReactNode } from 'react'

import { MinimapControl as MinimapControlImpl, type MinimapControlOptions } from '../controls/MinimapControl.js'
import { NavigationControl as NavigationControlImpl, type NavigationControlOptions, type NavigationControlState } from '../controls/NavigationControl.js'
import {
  useFullscreenControl,
  useGeolocateControl,
  useNavigationControl,
  useScaleControl,
  useViewControl,
  type UseFullscreenControlOptions,
  type UseGeolocateControlOptions,
  type UseNavigationControlOptions,
  type UseScaleControlOptions,
  type UseViewControlOptions,
} from './controlHooks.js'
import { buttonProps, localeKey } from './controls.js'
import { useEarth } from './context.js'
import { useInstance } from './useInstance.js'

/**
 * The control and one string of its state: a part that shows only a label renders again when the label changes, not
 * with every turn of the camera.
 */
const useNavigationLabel = (options: Omit<NavigationControlOptions, 'earth'>, pick: (state: NavigationControlState) => string) => {
  const earth = useEarth()
  const { visualizePitch, zoomStep, durationSeconds, locale } = options
  const control = useInstance(
    () => new NavigationControlImpl({ earth, visualizePitch, zoomStep, durationSeconds, locale }),
    [earth, visualizePitch, zoomStep, durationSeconds, localeKey(locale)],
  )
  const label = useSyncExternalStore(
    control.subscribe,
    () => pick(control.getState()),
    () => pick(control.getState()),
  )

  return { control, label }
}

/** `className` after the part's own class, so the app adds to it. */
const withClass = (own: string, className: string | undefined) => (className === undefined ? own : `${own} ${className}`)

// Plain elements with stable class names and full ARIA, and no CSS: the app styles them. Each is a thin skin over its
// `use*Control` hook, so an app that needs another element uses the hook.

type ButtonAttributes<Options> = Omit<ComponentProps<'button'>, keyof Options | 'type' | 'onClick'>

/** The part of `UseNavigationControlOptions` the zoom buttons take. */
/** Props of `NavigationZoomIn` and `NavigationZoomOut`: button attributes and the zoom options. */
export type NavigationZoomProps = ButtonAttributes<UseNavigationControlOptions> & Pick<UseNavigationControlOptions, 'zoomStep' | 'durationSeconds' | 'locale'>

/**
 * A headless zoom-in `<button class="earthkit-navigation-zoom-in">` with its accessible name. Works anywhere under `<EarthProvider>`, inside the
 * canvas or beside it. Style it yourself; its children replace the "+".
 * @example
 * ```tsx
 * import { NavigationZoomIn } from '@earthkit/globe/react'
 *
 * export const Example = () => (
 *   <NavigationZoomIn className="round-button" />
 * )
 * ```
 */
export const NavigationZoomIn = ({ zoomStep, durationSeconds, locale, children, className, ...attributes }: NavigationZoomProps) => {
  const { control, label } = useNavigationLabel({ zoomStep, durationSeconds, locale }, state => state.zoomInLabel)

  return (
    <button {...attributes} {...buttonProps(label, control.zoomIn)} className={withClass('earthkit-navigation-zoom-in', className)}>
      {children ?? '+'}
    </button>
  )
}

/**
 * A headless zoom-out `<button class="earthkit-navigation-zoom-out">`. Its children replace the "−".
 * @example
 * ```tsx
 * import { NavigationZoomOut } from '@earthkit/globe/react'
 *
 * export const Example = () => (
 *   <NavigationZoomOut />
 * )
 * ```
 */
export const NavigationZoomOut = ({ zoomStep, durationSeconds, locale, children, className, ...attributes }: NavigationZoomProps) => {
  const { control, label } = useNavigationLabel({ zoomStep, durationSeconds, locale }, state => state.zoomOutLabel)

  return (
    <button {...attributes} {...buttonProps(label, control.zoomOut)} className={withClass('earthkit-navigation-zoom-out', className)}>
      {children ?? '−'}
    </button>
  )
}

/** Props of `NavigationCompass`. */
export interface NavigationCompassProps extends ButtonAttributes<UseNavigationControlOptions & { children: unknown }> {
  /** Tilt the needle with the camera's pitch. Default: false. */
  visualizePitch?: boolean
  /** Length of the turn back to north. Default: 0.3. */
  durationSeconds?: number
  /** Translated names of the buttons. */
  locale?: UseNavigationControlOptions['locale']
  /** The needle, or a function of the compass state (use `compassTransform`). Default: a "▲" turned to point north. */
  children?: ReactNode | ((state: NavigationControlState) => ReactNode)
}

/**
 * A headless compass `<button class="earthkit-navigation-compass">` that turns the map back to north. It sets `data-north`
 * while the map already faces north. Its children are the needle: a function receives the state, for `compassTransform`.
 * @example
 * ```tsx
 * import { NavigationCompass } from '@earthkit/globe/react'
 *
 * export const Example = () => (
 *   <NavigationCompass visualizePitch>{state => <svg style={{ transform: state.compassTransform }}>…</svg>}</NavigationCompass>
 * )
 * ```
 */
export const NavigationCompass = ({ visualizePitch, durationSeconds, locale, children, className, ...attributes }: NavigationCompassProps) => {
  const navigation = useNavigationControl({ visualizePitch, durationSeconds, locale })
  const needleStyle = useMemo(() => ({ transform: navigation.compassTransform }), [navigation.compassTransform])
  const needle = typeof children === 'function' ? children(navigation) : (children ?? <span style={needleStyle}>▲</span>)

  return (
    <button
      data-north={navigation.north || undefined}
      {...attributes}
      {...navigation.compassButtonProps}
      className={withClass('earthkit-navigation-compass', className)}
    >
      {needle}
    </button>
  )
}

/**
 * A `<div role="group" class="earthkit-navigation-group">` named for assistive technology, for the zoom buttons and compass.
 * @example
 * ```tsx
 * import { NavigationCompass, NavigationGroup, NavigationZoomIn, NavigationZoomOut } from '@earthkit/globe/react'
 *
 * export const Example = () => (
 *   <NavigationGroup><NavigationZoomIn /><NavigationZoomOut /><NavigationCompass /></NavigationGroup>
 * )
 * ```
 */
export const NavigationGroup = ({ children, className, ...attributes }: Omit<ComponentProps<'div'>, 'role'>) => {
  const { label } = useNavigationLabel({}, state => state.groupLabel)

  return (
    <div {...attributes} role="group" aria-label={label} className={withClass('earthkit-navigation-group', className)}>
      {children}
    </div>
  )
}

/** Props of `NavigationScale`: div attributes and the scale options. */
export type NavigationScaleProps = Omit<ComponentProps<'div'>, 'role' | 'children'> & UseScaleControlOptions

/**
 * A headless scale bar `<div role="img" class="earthkit-navigation-scale">`: its width is the bar's length in pixels, its text a
 * round distance ("5 km"), and it is `hidden` while no scale can be drawn. Follows the camera.
 * @example
 * ```tsx
 * import { NavigationScale } from '@earthkit/globe/react'
 *
 * export const Example = () => (
 *   <NavigationScale unit="metric" maximumWidthPixels={120} />
 * )
 * ```
 */
export const NavigationScale = ({ unit, maximumWidthPixels, locale, style, className, ...attributes }: NavigationScaleProps) => {
  const { scaleProps, widthPixels, label } = useScaleControl({ unit, maximumWidthPixels, locale })
  const barStyle = useMemo(() => ({ ...style, width: widthPixels }), [style, widthPixels])

  return (
    <div {...attributes} {...scaleProps} className={withClass('earthkit-navigation-scale', className)} style={barStyle}>
      {label}
    </div>
  )
}

/** Props of `NavigationMinimap`: canvas attributes and the options of the vanilla `MinimapControl`. */
export type NavigationMinimapProps = Omit<ComponentProps<'canvas'>, 'role' | 'children' | 'ref'> & Omit<MinimapControlOptions, 'earth'>

/**
 * An overview map `<canvas role="img" class="earthkit-navigation-minimap">`: the same place from further out, with the part the
 * camera shows outlined on it. A click goes there and a drag pulls the map along. Give it a size in CSS.
 * @example
 * ```tsx
 * import { Controls, NavigationMinimap } from '@earthkit/globe/react'
 *
 * export const Overview = () => (
 *   <Controls>
 *     <NavigationMinimap url="https://tile.openstreetmap.org/{z}/{x}/{y}.png" style={{ width: 160, height: 120 }} />
 *   </Controls>
 * )
 * ```
 */
export const NavigationMinimap = ({
  url,
  maximumTileLevel,
  tileDimensionPixels,
  zoomOffset,
  interactive,
  durationSeconds,
  footprintColor,
  locale,
  className,
  'aria-label': label,
  ...attributes
}: NavigationMinimapProps) => {
  const earth = useEarth()
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const options = { url, maximumTileLevel, tileDimensionPixels, zoomOffset, interactive, durationSeconds, footprintColor }
  const control = useInstance(() => new MinimapControlImpl({ earth, ...options, locale }), [earth, JSON.stringify(options), localeKey(locale)])

  useLayoutEffect(() => (canvasRef.current === null ? undefined : control.attachCanvas(canvasRef.current)), [control])

  return (
    <canvas
      {...attributes}
      ref={canvasRef}
      role="img"
      aria-label={label ?? control.getState().accessibleLabel}
      className={withClass('earthkit-navigation-minimap', className)}
    />
  )
}

/** Props of `NavigationView`: button attributes and the view options. */
export type NavigationViewProps = ButtonAttributes<UseViewControlOptions> & UseViewControlOptions

/**
 * A headless globe/flat-map switch `<button class="earthkit-navigation-view">` whose text is "2D" or "3D". Its children replace the text.
 * @example
 * ```tsx
 * import { NavigationView } from '@earthkit/globe/react'
 *
 * declare const setView: (mode: string) => void
 *
 * export const Example = () => <NavigationView onViewChange={setView} />
 * ```
 */
export const NavigationView = ({ transition, locale, onViewChange, children, className, ...attributes }: NavigationViewProps) => {
  const { buttonProps: viewButtonProps, label } = useViewControl({ transition, locale, onViewChange })

  return (
    <button {...attributes} {...viewButtonProps} className={withClass('earthkit-navigation-view', className)}>
      {children ?? label}
    </button>
  )
}

/** Props of `NavigationFullscreen`. */
export type NavigationFullscreenProps = ButtonAttributes<UseFullscreenControlOptions> & UseFullscreenControlOptions

/**
 * A headless fullscreen `<button class="earthkit-navigation-fullscreen">` for the element around the canvas, hidden where
 * fullscreen would do nothing. Use it inside the canvas (a `<Controls>` element). Its children are the icon.
 * @example
 * ```tsx
 * import { NavigationFullscreen } from '@earthkit/globe/react'
 *
 * export const Example = () => (
 *   <NavigationFullscreen>⛶</NavigationFullscreen>
 * )
 * ```
 */
export const NavigationFullscreen = ({ container, unsupported, locale, children, className, ...attributes }: NavigationFullscreenProps) => {
  const { buttonProps: fullscreenButtonProps } = useFullscreenControl({ container, unsupported, locale })

  return (
    <button {...attributes} {...fullscreenButtonProps} className={withClass('earthkit-navigation-fullscreen', className)}>
      {children ?? '⛶'}
    </button>
  )
}

/** Props of `NavigationGeolocate`. */
export type NavigationGeolocateProps = ButtonAttributes<UseGeolocateControlOptions> & UseGeolocateControlOptions

/**
 * A headless "find me" `<button class="earthkit-navigation-geolocate">`: hidden without a Geolocation API, disabled when
 * the user blocked it, `aria-pressed` while following with `trackUser`. Use it inside the canvas (a `<Controls>`
 * element). Draw the user's dot yourself with `useGeolocateControl`.
 * @example
 * ```tsx
 * import { NavigationGeolocate } from '@earthkit/globe/react'
 *
 * export const Example = () => <NavigationGeolocate trackUser onGeolocate={(event) => console.log(event.coordinates.longitude)} />
 * ```
 */
export const NavigationGeolocate = ({
  container,
  trackUser,
  positionOptions,
  fitMaximumZoom,
  locale,
  onGeolocate,
  onError,
  onTrackUserLocationStart,
  onTrackUserLocationEnd,
  children,
  className,
  ...attributes
}: NavigationGeolocateProps) => {
  const { buttonProps: geolocateButtonProps } = useGeolocateControl({
    container,
    trackUser,
    positionOptions,
    fitMaximumZoom,
    locale,
    onGeolocate,
    onError,
    onTrackUserLocationStart,
    onTrackUserLocationEnd,
  })

  return (
    <button {...attributes} {...geolocateButtonProps} className={withClass('earthkit-navigation-geolocate', className)}>
      {children ?? '◎'}
    </button>
  )
}
