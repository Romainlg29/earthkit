import type { ComponentProps, ReactNode } from 'react'

import type { NavigationControlState } from '../controls/NavigationControl.js'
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
} from './controls.js'

// Plain elements with stable class names and full ARIA, and no CSS: the app styles them. Each is a thin skin over its
// `use*Control` hook, so an app that needs another element uses the hook.

type ButtonAttributes<Options> = Omit<ComponentProps<'button'>, keyof Options | 'type' | 'onClick'>

/** The part of `UseNavigationControlOptions` the zoom buttons take. */
export type NavigationZoomProps = ButtonAttributes<UseNavigationControlOptions> & Pick<UseNavigationControlOptions, 'zoomStep' | 'durationSeconds' | 'locale'>

/**
 * A headless zoom-in `<button class="earthkit-navigation-zoom-in">` with its accessible name. Works anywhere under `<EarthProvider>`, inside the
 * canvas or beside it. Style it yourself; its children replace the "+".
 * @example
 * <NavigationZoomIn className="round-button" />
 */
export const NavigationZoomIn = ({ zoomStep, durationSeconds, locale, children, ...attributes }: NavigationZoomProps) => {
  const { zoomInButtonProps } = useNavigationControl({ zoomStep, durationSeconds, locale })
  return (
    <button className="earthkit-navigation-zoom-in" {...attributes} {...zoomInButtonProps}>
      {children ?? '+'}
    </button>
  )
}

/**
 * A headless zoom-out `<button class="earthkit-navigation-zoom-out">`. Its children replace the "−".
 * @example
 * <NavigationZoomOut />
 */
export const NavigationZoomOut = ({ zoomStep, durationSeconds, locale, children, ...attributes }: NavigationZoomProps) => {
  const { zoomOutButtonProps } = useNavigationControl({ zoomStep, durationSeconds, locale })
  return (
    <button className="earthkit-navigation-zoom-out" {...attributes} {...zoomOutButtonProps}>
      {children ?? '−'}
    </button>
  )
}

export interface NavigationCompassProps extends ButtonAttributes<UseNavigationControlOptions & { children: unknown }> {
  /** Tilt the needle with the camera's pitch. Default: false. */
  visualizePitch?: boolean
  durationSeconds?: number
  locale?: UseNavigationControlOptions['locale']
  /** The needle, or a function of the compass state (use `compassTransform`). Default: a "▲" turned to point north. */
  children?: ReactNode | ((state: NavigationControlState) => ReactNode)
}

/**
 * A headless compass `<button class="earthkit-navigation-compass">` that turns the map back to north. It sets `data-north`
 * while the map already faces north. Its children are the needle: a function receives the state, for `compassTransform`.
 * @example
 * <NavigationCompass visualizePitch>{state => <svg style={{ transform: state.compassTransform }}>…</svg>}</NavigationCompass>
 */
export const NavigationCompass = ({ visualizePitch, durationSeconds, locale, children, ...attributes }: NavigationCompassProps) => {
  const navigation = useNavigationControl({ visualizePitch, durationSeconds, locale })
  const needle = typeof children === 'function' ? children(navigation) : (children ?? <span style={{ display: 'inline-block', transform: navigation.compassTransform }}>▲</span>)
  return (
    <button className="earthkit-navigation-compass" data-north={navigation.north || undefined} {...attributes} {...navigation.compassButtonProps}>
      {needle}
    </button>
  )
}

/**
 * A `<div role="group" class="earthkit-navigation-group">` named for assistive technology, for the zoom buttons and compass.
 * @example
 * <NavigationGroup><NavigationZoomIn /><NavigationZoomOut /><NavigationCompass /></NavigationGroup>
 */
export const NavigationGroup = ({ children, ...attributes }: Omit<ComponentProps<'div'>, 'role'>) => {
  const { groupProps } = useNavigationControl()
  return (
    <div className="earthkit-navigation-group" {...attributes} {...groupProps}>
      {children}
    </div>
  )
}

export type NavigationScaleProps = Omit<ComponentProps<'div'>, 'role' | 'children'> & UseScaleControlOptions

/**
 * A headless scale bar `<div role="img" class="earthkit-navigation-scale">`: its width is the bar's length in pixels, its text a
 * round distance ("5 km"), and it is `hidden` while no scale can be drawn. Follows the camera.
 * @example
 * <NavigationScale unit="metric" maximumWidthPixels={120} />
 */
export const NavigationScale = ({ unit, maximumWidthPixels, locale, style, ...attributes }: NavigationScaleProps) => {
  const { scaleProps, widthPixels, label } = useScaleControl({ unit, maximumWidthPixels, locale })
  return (
    <div className="earthkit-navigation-scale" {...attributes} {...scaleProps} style={{ ...style, width: widthPixels }}>
      {label}
    </div>
  )
}

export type NavigationViewProps = ButtonAttributes<UseViewControlOptions> & UseViewControlOptions

/**
 * A headless globe/flat-map switch `<button class="earthkit-navigation-view">` whose text is "2D" or "3D". Its children replace the text.
 * @example
 * <NavigationView onViewChange={setView} />
 */
export const NavigationView = ({ transition, locale, onViewChange, children, ...attributes }: NavigationViewProps) => {
  const { buttonProps, label } = useViewControl({ transition, locale, onViewChange })
  return (
    <button className="earthkit-navigation-view" {...attributes} {...buttonProps}>
      {children ?? label}
    </button>
  )
}

export type NavigationFullscreenProps = ButtonAttributes<UseFullscreenControlOptions> & UseFullscreenControlOptions

/**
 * A headless fullscreen `<button class="earthkit-navigation-fullscreen">` for the element around the canvas, hidden where
 * fullscreen would do nothing. Use it inside the canvas (a `<Controls>` element). Its children are the icon.
 * @example
 * <NavigationFullscreen>⛶</NavigationFullscreen>
 */
export const NavigationFullscreen = ({ container, unsupported, locale, children, ...attributes }: NavigationFullscreenProps) => {
  const { buttonProps } = useFullscreenControl({ container, unsupported, locale })
  return (
    <button className="earthkit-navigation-fullscreen" {...attributes} {...buttonProps}>
      {children ?? '⛶'}
    </button>
  )
}

export type NavigationGeolocateProps = ButtonAttributes<UseGeolocateControlOptions> & UseGeolocateControlOptions

/**
 * A headless "find me" `<button class="earthkit-navigation-geolocate">`: hidden without a Geolocation API, disabled when
 * the user blocked it, `aria-pressed` while following with `trackUser`. Use it inside the canvas (a `<Controls>`
 * element). Draw the user's dot yourself with `useGeolocateControl`.
 * @example
 * <NavigationGeolocate trackUser onGeolocate={event => console.log(event.longitudeDegrees)} />
 */
export const NavigationGeolocate = ({ container, trackUser, positionOptions, fitMaximumZoom, locale, onGeolocate, onError, onTrackUserLocationStart, onTrackUserLocationEnd, children, ...attributes }: NavigationGeolocateProps) => {
  const { buttonProps } = useGeolocateControl({ container, trackUser, positionOptions, fitMaximumZoom, locale, onGeolocate, onError, onTrackUserLocationStart, onTrackUserLocationEnd })
  return (
    <button className="earthkit-navigation-geolocate" {...attributes} {...buttonProps}>
      {children ?? '◎'}
    </button>
  )
}
