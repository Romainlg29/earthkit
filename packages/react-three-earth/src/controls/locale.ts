/** Every text the map controls show or announce. Give a partial object to translate some of it. */
export interface ControlsLocale {
  zoomIn: string
  zoomOut: string
  /** The compass button: clicking turns the map back to north. */
  resetNorth: string
  /** The compass button while the camera also looks tilted: clicking turns north and looks down. */
  resetNorthAndPitch: string
  /** The label of the navigation control's group of buttons. */
  navigation: string
  enterFullscreen: string
  exitFullscreen: string
  /** The view button while the globe shows: clicking flattens the map. */
  switchTo2D: string
  /** The view button while the flat map shows: clicking makes it a globe. */
  switchTo3D: string
  /** The text on the view button that switches to the flat map. */
  view2D: string
  /** The text on the view button that switches to the globe. */
  view3D: string
  geolocate: string
  geolocateWaiting: string
  geolocateStopTracking: string
  geolocateFollow: string
  geolocateDenied: string
  geolocateUnavailable: string
  geolocateFailed: string
  /** Accessible names of the user's dot and its accuracy circle on the map. */
  userLocation: string
  userLocationAccuracy: string
  /** The accessible name of the scale bar. */
  scale: string
  /** The accessible name of the overview map. */
  minimap: string
  /** The attribution's toggle in compact mode, and the name of its group. */
  showAttribution: string
  hideAttribution: string
  attribution: string
  /** Units of the scale bar: metres, kilometres, feet, miles and nautical miles. */
  unitMeters: string
  unitKilometers: string
  unitFeet: string
  unitMiles: string
  unitNauticalMiles: string
}

/**
 * English texts of every control: the accessible names, the button labels and the scale units.
 */
export const DEFAULT_CONTROLS_LOCALE: ControlsLocale = {
  zoomIn: 'Zoom in',
  zoomOut: 'Zoom out',
  resetNorth: 'Reset bearing to north',
  resetNorthAndPitch: 'Reset bearing to north and look straight down',
  navigation: 'Map navigation',
  enterFullscreen: 'Enter fullscreen',
  exitFullscreen: 'Exit fullscreen',
  switchTo2D: 'Switch to the flat map',
  switchTo3D: 'Switch to the globe',
  view2D: '2D',
  view3D: '3D',
  geolocate: 'Show my location',
  geolocateWaiting: 'Finding your location',
  geolocateStopTracking: 'Stop following my location',
  geolocateFollow: 'Follow my location',
  geolocateDenied: 'Location access is turned off for this site',
  geolocateUnavailable: 'This browser cannot tell where you are',
  geolocateFailed: 'Your location could not be found, try again',
  userLocation: 'Your location',
  userLocationAccuracy: 'Accuracy of your location',
  scale: 'Map scale',
  minimap: 'Overview map',
  showAttribution: 'Show attribution',
  hideAttribution: 'Hide attribution',
  attribution: 'Map attribution',
  unitMeters: 'm',
  unitKilometers: 'km',
  unitFeet: 'ft',
  unitMiles: 'mi',
  unitNauticalMiles: 'nm',
}

/**
 * The defaults with `locale` laid over them.
 *
 * @example
 * ```ts
 * import { resolveLocale } from '@earthkit/globe'
 *
 * const french = resolveLocale({ zoomIn: 'Zoomer', zoomOut: 'Dézoomer' })
 * console.log(french.zoomIn, french.resetNorth)
 * ```
 */
export const resolveLocale = (locale: Partial<ControlsLocale> | undefined): ControlsLocale => {
  return locale === undefined ? DEFAULT_CONTROLS_LOCALE : { ...DEFAULT_CONTROLS_LOCALE, ...locale }
}
