import { Raycaster, type Camera, type Intersection, type Object3D, type Ray, type Vector3 } from 'three'

/** A double click or a double tap halves the distance to the point, over this long. */
const DOUBLE_CLICK_ZOOM_SECONDS = 0.25

/** Two presses this close in time and place are a double click or a double tap. */
export const DOUBLE_CLICK_MILLISECONDS = 300
export const DOUBLE_CLICK_PIXELS = 30
/** A press that moves less than this is a tap or a click. */
export const TAP_TOLERANCE_PIXELS = 3
/**
 * A press held still this long, in frames' time, and over at least `FLING_MINIMUM_PAUSE_FRAMES` frames, stops: its
 * release is not a fling. The frames count for slow ones, where a single frame can outlast a pause between two moves.
 */
export const FLING_MAXIMUM_PAUSE_SECONDS = 0.08
export const FLING_MINIMUM_PAUSE_FRAMES = 2
/** A fling ends once its speed falls below this share of its speed at the release. */
export const FLING_STOP_SHARE = 0.02
/** How much of the speed measured over a sixtieth of a second goes into the drag's velocity; the rest is the time before. */
export const VELOCITY_SMOOTHING = 0.6
/** After a pause, this many frames with travel before a release flings: a twitch is not a fling. */
export const FLING_MINIMUM_MOVING_FRAMES = 2

/** A press of the pointer on the map, from `pointerdown` to its lift. */
export interface PointerPress {
  /** `pan` drags the map; `rotate` (the right button, or Ctrl or Shift with the left) turns and tilts about the pivot. */
  mode: 'pan' | 'rotate'
  pointerId: number
  startX: number
  startY: number
  /**
   * Pan: the point grabbed at the press (`grabPoint`), which a drag keeps under the pointer. Rotate: the point turned
   * about, under the pointer at the press (`pointUnder`).
   */
  point: Vector3
  /** The ground's normal at `point` (`groundUpAt`). */
  groundUp: Vector3
  /** Rotate: the pointer's travel since the last frame, in client pixels. */
  pendingXPixels: number
  pendingYPixels: number
  /** The mouse button held for the press, as a bit of `PointerEvent.buttons` (1 left, 2 right); 0 for touch and pen. */
  buttonBit: number
}

/**
 * A step of a drag, for `PointerCameraController.drag`: the point grabbed, the pointer's ray now, the time the travel
 * took (0 for a release's last move) and how much of the drag's velocity it blends in.
 */
export interface DragStep {
  point: Vector3
  ray: Ray
  travelSeconds: number
  smoothing: number
}

/** A new press at the pointer of `event`, on `point`, panning or turning (`rotate`). */
export const createPointerPress = (event: PointerEvent, point: Vector3, groundUp: Vector3, rotate: boolean): PointerPress => {
  const mouseButtonBit = event.button === 2 ? 2 : 1

  return {
    mode: rotate ? 'rotate' : 'pan',
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    point,
    groundUp,
    pendingXPixels: 0,
    pendingYPixels: 0,
    buttonBit: event.pointerType === 'mouse' ? mouseButtonBit : 0,
  }
}

/** Whether a press turns the view: the right button, or Ctrl or Shift with the left (Shift reaches here only with box zoom off). */
export const pressTurns = (event: PointerEvent): boolean => {
  return event.button === 2 || (event.button === 0 && (event.ctrlKey || event.shiftKey))
}

/** A wheel event's travel in pixels, whatever unit it came in (lines, pages). */
export const wheelEventPixels = (event: WheelEvent): number => {
  if (event.deltaMode === 2) return event.deltaY * 800

  return event.deltaMode === 1 ? event.deltaY * 40 : event.deltaY
}

export interface DoubleClickZoom {
  point: Vector3
  /** Distance from the camera to the point when the zoom began, in metres. */
  startDistanceMeters: number
  elapsedSeconds: number
}

const raycaster = new Raycaster()
const intersections: Intersection[] = []

/** The nearest point of `objects` along `ray`, into `target`; null when the ray meets none. */
export const nearestIntersection = (ray: Ray, camera: Camera, objects: readonly Object3D[], target: Vector3): Vector3 | null => {
  raycaster.ray.copy(ray)
  raycaster.camera = camera
  intersections.length = 0
  raycaster.intersectObjects(objects as Object3D[], true, intersections)
  const nearest = intersections[0]

  intersections.length = 0

  return nearest === undefined ? null : target.copy(nearest.point)
}

/** One frame of a double click's zoom, easing out towards the point; true once it has finished. */
export const stepDoubleClick = (camera: Camera, zoom: DoubleClickZoom, deltaSeconds: number, minimumHeightMeters: number): boolean => {
  zoom.elapsedSeconds = Math.min(zoom.elapsedSeconds + deltaSeconds, DOUBLE_CLICK_ZOOM_SECONDS)
  const progress = 1 - (1 - zoom.elapsedSeconds / DOUBLE_CLICK_ZOOM_SECONDS) ** 3
  const targetDistance = Math.max(zoom.startDistanceMeters * 0.5 ** progress, minimumHeightMeters)
  const distance = camera.position.distanceTo(zoom.point)

  if (distance > 0) camera.position.lerp(zoom.point, 1 - targetDistance / distance)

  camera.updateMatrixWorld()

  return zoom.elapsedSeconds >= DOUBLE_CLICK_ZOOM_SECONDS
}
