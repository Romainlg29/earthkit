import type { ViewMorph } from '../../view/ViewMorph.js'
import type { MapView } from '../EarthCamera.js'
import type { Store } from '../store.js'
import type { EarthState, EarthViewState } from './earthState.js'

/**
 * Writes this frame's load and view-morph status into `Earth.store`, only when a field changed.
 *
 * @internal
 */
export const syncStatusStore = (
  store: Store<EarthState>,
  { loaded, idle }: { loaded: boolean; idle: boolean },
  { mode, morph, transitioning }: ViewMorph,
): void => {
  const state = store.getState()

  if (state.loaded !== loaded || state.idle !== idle || state.viewMode !== mode || state.viewMorph !== morph || state.viewTransitioning !== transitioning) {
    store.setState({ loaded, idle, viewMode: mode, viewMorph: morph, viewTransitioning: transitioning })
  }
}

/**
 * Writes the camera's view into `Earth.viewStore`, only when it differs from the view there.
 *
 * @internal
 */
export const syncViewStore = (viewStore: Store<EarthViewState>, view: MapView): void => {
  if (sameView(viewStore.getState(), view)) return

  viewStore.setState({
    ready: true,
    center: view.center,
    zoom: view.zoom,
    headingDegrees: view.headingDegrees,
    pitchDegrees: view.pitchDegrees,
    distanceMeters: view.distanceMeters,
  })
}

const sameView = (current: EarthViewState, view: MapView): boolean => {
  if (!current.ready || current.zoom !== view.zoom || current.distanceMeters !== view.distanceMeters) return false

  if (current.center[0] !== view.center[0] || current.center[1] !== view.center[1] || current.center[2] !== view.center[2]) return false

  return current.headingDegrees === view.headingDegrees && current.pitchDegrees === view.pitchDegrees
}
