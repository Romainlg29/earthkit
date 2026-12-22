import { WGS84_ELLIPSOID } from '3d-tiles-renderer'
import { MathUtils, Raycaster, Vector3, type Camera, type Intersection } from 'three'

import { holdContainerPosition, releaseContainerPosition } from './containerPosition.js'
import type { Earth } from './Earth.js'
import { isOccludedByEllipsoid } from './horizon.js'
import { headingAndPitch, type LocalFrame, type ScreenPosition } from './projection.js'

/**
 * Whether an anchored element shows. `'visible'`; `'occluded'` behind terrain (drawn at `occludedOpacity`); `'hidden'`
 * behind the globe's horizon or the camera, or before the first frame.
 */
export type ScreenVisibility = 'visible' | 'occluded' | 'hidden'

/** What every anchored element reads in a frame, computed once by `ScreenOverlay`. */
export interface ScreenOverlayFrame {
  earth: Earth
  camera: Camera
  cameraPosition: Vector3
  /** The camera's forward and up directions, in the scene. */
  cameraForward: Vector3
  cameraUp: Vector3
  widthPixels: number
  heightPixels: number
  /** True when anchored elements sit on the flat map rather than the globe (the morph is past half way). */
  onFlatMap: boolean
  /** `performance.now()` for this frame. */
  timeMilliseconds: number
  /** Terrain raycasts left this frame, shared by every anchored element on the earth. Take one with `takeRaycast`. */
  raycastsLeft: number
  /**
   * Goes up whenever terrain checks may give a new answer: the camera moved, the view morphed, or terrain tiles
   * loaded. An element checked at the current version needs no new check.
   */
  sceneVersion: number
  /**
   * Set by an item whose terrain check is stale but had to wait: the overlay asks for a frame this many
   * milliseconds later (0 when only the budget was short). Infinity when nothing waits.
   */
  followUpDelayMilliseconds: number
}

/**
 * When an item last read the terrain: see `startTerrainCheck`.
 * @internal
 */
export interface TerrainCheckState {
  lastCheckMilliseconds: number
  lastCheckSceneVersion: number
}

/**
 * A state that checks on the next frame with budget: for a new item, or one that moved.
 * @internal
 */
export const staleTerrainCheck = (): TerrainCheckState => {
  return { lastCheckMilliseconds: -Infinity, lastCheckSceneVersion: -1 }
}

/** Something drawn over the canvas at a place on the earth, updated once per frame by `ScreenOverlay`. */
export interface ScreenOverlayItem {
  /** Places the item for this frame. */
  updateScreen(frame: ScreenOverlayFrame): void
}

/** Terrain raycasts per frame, for every anchored element of an earth together. Each samples the loaded tiles. */
export const TERRAIN_RAYCASTS_PER_FRAME = 4

const overlays = new WeakMap<Earth, ScreenOverlay>()

/**
 * Milliseconds between two terrain checks of one item, and the delay of a follow-up frame.
 * @internal
 */
export const TERRAIN_CHECK_INTERVAL_MILLISECONDS = 250

/**
 * Updates the anchored elements (`AnchorHtml`) of one `Earth` at the end of each `earth.update`, once the camera is
 * final for the frame about to be drawn, so they never lag behind the map. Shares per-frame work (camera vectors, the
 * terrain raycast budget) between them. `AnchorHtml` registers itself; apps rarely touch it.
 *
 * @example
 * ```ts
 * import { ScreenOverlay, type Earth } from '@earthkit/globe'
 *
 * declare const earth: Earth
 *
 * const overlay = ScreenOverlay.of(earth)
 * overlay.add({ updateScreen: (frame) => console.log(frame.widthPixels) })
 * ```
 */
export class ScreenOverlay {
  protected readonly items: ScreenOverlayItem[] = []
  protected readonly frame: ScreenOverlayFrame
  protected readonly onUpdate = () => this.update()
  /** The item served first next frame: the one after the last that got a raycast, so all get their turn. */
  protected cursor = 0
  protected readonly lastCameraMatrix = new Float64Array(16)
  protected terrainWasLoading = false
  protected lastTerrainTileCount = -1
  protected lastTerrainExaggeration = 1
  protected lastTilesetsVersion = 0
  protected followUpTimer: ReturnType<typeof setTimeout> | null = null

  /** The overlay of an earth, created on first use. */
  static of(earth: Earth): ScreenOverlay {
    let overlay = overlays.get(earth)

    if (overlay === undefined) {
      overlay = new ScreenOverlay(earth)
      overlays.set(earth, overlay)
    }

    return overlay
  }

  constructor(protected readonly earth: Earth) {
    this.frame = {
      earth,
      camera: null as unknown as Camera,
      cameraPosition: new Vector3(),
      cameraForward: new Vector3(),
      cameraUp: new Vector3(),
      widthPixels: 0,
      heightPixels: 0,
      onFlatMap: false,
      timeMilliseconds: 0,
      raycastsLeft: 0,
      sceneVersion: 0,
      followUpDelayMilliseconds: Infinity,
    }
  }

  add(item: ScreenOverlayItem): void {
    if (this.items.includes(item)) return

    if (this.items.length === 0) this.earth.addEventListener('update', this.onUpdate)

    this.items.push(item)
    // Placed at once when the earth has drawn a frame, so an element added between frames shows in place; its
    // terrain checks wait for the next frame's budget, which it asks for.
    this.refresh(item)
    this.earth.requestFrame()
  }

  delete(item: ScreenOverlayItem): void {
    const index = this.items.indexOf(item)

    if (index === -1) return

    this.items.splice(index, 1)
    if (this.items.length > 0) return

    this.earth.removeEventListener('update', this.onUpdate)
    if (this.followUpTimer !== null) clearTimeout(this.followUpTimer)

    this.followUpTimer = null
  }

  /** Places one item now, from the last frame's camera. False before the earth's first `update`. */
  refresh(item: ScreenOverlayItem): boolean {
    if (!this.prepareFrame()) return false

    // Between frames there is no raycast budget: terrain checks wait for the next frame.
    this.frame.raycastsLeft = 0
    item.updateScreen(this.frame)

    return true
  }

  /** Places every item. Called for you at the end of every `earth.update`. */
  update(): void {
    const frame = this.frame

    if (!this.prepareFrame()) return

    this.updateSceneVersion()
    frame.raycastsLeft = TERRAIN_RAYCASTS_PER_FRAME
    frame.followUpDelayMilliseconds = Infinity
    // Round robin: start where the budget ran out last frame, so every item gets its checks however many there are.
    const count = this.items.length
    const start = count === 0 ? 0 : this.cursor % count
    let next = -1

    for (let offset = 0; offset < count; offset++) {
      const index = (start + offset) % count

      this.items[index]!.updateScreen(frame)
      if (next === -1 && frame.raycastsLeft === 0) next = (index + 1) % count
    }

    if (next !== -1) this.cursor = next

    // With on-demand rendering no frame may come: ask for one when a stale check had to wait.
    if (frame.followUpDelayMilliseconds !== Infinity && this.followUpTimer === null) {
      this.followUpTimer = setTimeout(() => {
        this.followUpTimer = null
        this.earth.requestFrame()
      }, frame.followUpDelayMilliseconds)
    }
  }

  /**
   * Bumps `sceneVersion` when the camera moved, the view morphs, or the terrain's tiles changed (loaded, shown,
   * or loading started or ended). Not on every frame a download is pending: nothing changed for a raycast then.
   *
   * @hot
   */
  protected updateSceneVersion(): void {
    const changed = this.rememberCameraMatrix()
    const tilesChanged = this.rememberTerrainTiles()
    const tilesetsChanged = this.rememberTilesets()

    if (changed || tilesChanged || tilesetsChanged || this.earth.view.transitioning) this.frame.sceneVersion++
  }

  /**
   * Keeps the camera's world matrix; true when it changed since the last frame.
   *
   * @hot
   */
  protected rememberCameraMatrix(): boolean {
    const elements = this.frame.camera.matrixWorld.elements
    let changed = false

    for (let index = 0; index < 16; index++) {
      if (elements[index] !== this.lastCameraMatrix[index]) changed = true

      this.lastCameraMatrix[index] = elements[index]!
    }

    return changed
  }

  /** @hot */
  protected rememberTilesets(): boolean {
    const version = this.earth.tilesets?.groundVersion ?? 0
    const changed = version !== this.lastTilesetsVersion

    this.lastTilesetsVersion = version

    return changed
  }

  /**
   * Keeps the terrain's tile count, loading state and exaggeration; true when one changed since the last frame.
   *
   * @hot
   */
  protected rememberTerrainTiles(): boolean {
    const terrain = this.earth.terrain
    const loading = terrain?.loading === true
    // Runtime fields 3DTilesRenderer's typings leave out.
    const tiles = terrain?.tiles as { stats?: { loaded?: number }; visibleTiles?: Set<unknown> } | undefined
    const tileCount = (tiles?.stats?.loaded ?? 0) * 100_003 + (tiles?.visibleTiles?.size ?? 0)
    const exaggeration = terrain?.exaggeration ?? 1
    const tilesChanged = tileCount !== this.lastTerrainTileCount || loading !== this.terrainWasLoading || exaggeration !== this.lastTerrainExaggeration

    this.lastTerrainExaggeration = exaggeration
    this.terrainWasLoading = loading
    this.lastTerrainTileCount = tileCount

    return tilesChanged
  }

  protected prepareFrame(): boolean {
    const earthCamera = this.earth.camera

    if (!earthCamera.ready) return false

    const camera = earthCamera.camera!

    camera.updateMatrixWorld()
    const frame = this.frame

    frame.camera = camera
    frame.cameraPosition.setFromMatrixPosition(camera.matrixWorld)
    frame.cameraForward.set(0, 0, -1).transformDirection(camera.matrixWorld)
    frame.cameraUp.set(0, 1, 0).transformDirection(camera.matrixWorld)
    frame.widthPixels = earthCamera.viewportWidthPixels
    frame.heightPixels = earthCamera.viewportHeightPixels
    frame.onFlatMap = earthCamera.onFlatMap
    frame.timeMilliseconds = performance.now()

    return true
  }
}

/**
 * True when an item should read the terrain now: its last check is older than the scene and the interval, and
 * the frame's budget has a raycast left (taken). When the check is stale but must wait, asks for a follow-up
 * frame, so the answer settles after the camera stops even with on-demand rendering.
 *
 * @internal
 */
export const startTerrainCheck = (frame: ScreenOverlayFrame, state: TerrainCheckState, intervalMilliseconds = TERRAIN_CHECK_INTERVAL_MILLISECONDS): boolean => {
  if (state.lastCheckSceneVersion === frame.sceneVersion) return false

  const waitMilliseconds = intervalMilliseconds - (frame.timeMilliseconds - state.lastCheckMilliseconds)

  if (waitMilliseconds > 0) {
    frame.followUpDelayMilliseconds = Math.min(frame.followUpDelayMilliseconds, waitMilliseconds)

    return false
  }

  // Out of budget: the next frame serves the next items in turn, at once.
  if (!takeRaycast(frame)) {
    frame.followUpDelayMilliseconds = 0

    return false
  }

  state.lastCheckMilliseconds = frame.timeMilliseconds
  state.lastCheckSceneVersion = frame.sceneVersion

  return true
}

/** Takes one terrain raycast from the frame's budget. False when the budget is spent: try next frame. */
const takeRaycast = (frame: ScreenOverlayFrame): boolean => {
  if (frame.raycastsLeft <= 0) return false

  frame.raycastsLeft--

  return true
}

const viewPoint = new Vector3()

/**
 * Screen position of a scene point in CSS pixels (written to `target`, not rounded), and whether it is in
 * front of the camera.
 *
 * @internal
 */
export const sceneToScreen = (frame: ScreenOverlayFrame, point: Vector3, target: ScreenPosition): boolean => {
  const camera = frame.camera

  viewPoint.copy(point).applyMatrix4(camera.matrixWorldInverse)
  const inFront = viewPoint.z < 0

  viewPoint.applyMatrix4(camera.projectionMatrix)
  target.xPixels = ((viewPoint.x + 1) / 2) * frame.widthPixels
  target.yPixels = ((1 - viewPoint.y) / 2) * frame.heightPixels

  return inFront
}

/**
 * True when the globe hides a scene point: behind the horizon. Never on the flat map.
 * @internal
 */
export const isBehindHorizon = (frame: ScreenOverlayFrame, point: Vector3): boolean => {
  return !frame.onFlatMap && isOccludedByEllipsoid(frame.cameraPosition, point)
}

const raycaster = new Raycaster()
const hits: Intersection[] = []
const toPoint = new Vector3()

/**
 * True when loaded terrain lies between the camera and a scene point, more than `toleranceMeters` before it
 * (the point's own ground must not hide it), or a tileset that counts as ground does. The terrain only on the globe at
 * rest: on the flat map its tiles are moved on the GPU, so their meshes do not match what is drawn.
 *
 * @internal
 */
export const isBehindTerrain = (frame: ScreenOverlayFrame, point: Vector3, toleranceMeters: number): boolean => {
  const { terrain, tilesets, view } = frame.earth
  const hasTilesets = tilesets !== undefined && tilesets.size > 0

  // A tileset's tiles are drawn on the flat map where rays meet them.
  if ((terrain === null || view.morph !== 0) && (!hasTilesets || view.transitioning)) return false

  toPoint.subVectors(point, frame.cameraPosition)
  const distance = toPoint.length()

  if (distance <= toleranceMeters) return false

  raycaster.ray.set(frame.cameraPosition, toPoint.divideScalar(distance))
  raycaster.near = 0
  raycaster.far = distance - toleranceMeters
  if (hasTilesets && tilesets.raycastGround(raycaster) !== null) return true

  if (terrain === null || view.morph !== 0) return false

  hits.length = 0
  raycaster.intersectObject(terrain.object, true, hits)
  const hidden = hits.length > 0

  hits.length = 0

  return hidden
}

const east = new Vector3()
const north = new Vector3()
const up = new Vector3()
const localFrame: LocalFrame = { east, north, up }

/**
 * The camera's heading and pitch, in degrees, in the local frame at a position: on the globe its east-north-up
 * axes, on the flat map the map's own.
 *
 * @internal
 */
export const localHeadingAndPitch = (
  frame: ScreenOverlayFrame,
  longitudeDegrees: number,
  latitudeDegrees: number,
): { headingDegrees: number; pitchDegrees: number } => {
  const view = frame.earth.view

  if (frame.onFlatMap) {
    east.setFromMatrixColumn(view.anchorFrame, 0)
    north.setFromMatrixColumn(view.anchorFrame, 1)
    up.copy(view.anchorUp)
  } else {
    WGS84_ELLIPSOID.getEastNorthUpAxes(MathUtils.degToRad(latitudeDegrees), MathUtils.degToRad(longitudeDegrees), east, north, up)
  }

  const { headingRadians, pitchRadians } = headingAndPitch(frame.cameraForward, frame.cameraUp, localFrame)

  return { headingDegrees: MathUtils.radToDeg(headingRadians), pitchDegrees: MathUtils.radToDeg(pitchRadians) }
}

// The DOM layer over the canvas, shared by the anchored elements of a container.

const layers = new WeakMap<HTMLElement, { element: HTMLElement; users: number }>()

/**
 * The layer anchored elements go in, filling `container` above the canvas (and below the attribution). It only
 * places things, with inline styles: no stylesheet is injected and nothing is themed. Shared by everything in the
 * container; give it back with `releaseScreenLayer`. The container is made `position: relative` while it is static.
 *
 * @example
 * ```ts
 * import { acquireScreenLayer, releaseScreenLayer } from '@earthkit/globe'
 *
 * declare const container: HTMLElement
 *
 * const layer = acquireScreenLayer(container)
 * layer.append(document.createElement('div'))
 * releaseScreenLayer(container)
 * ```
 */
export const acquireScreenLayer = (container: HTMLElement): HTMLElement => {
  const existing = layers.get(container)

  if (existing !== undefined) {
    existing.users++

    return existing.element
  }

  holdContainerPosition(container)
  const element = container.ownerDocument.createElement('div')

  element.setAttribute('data-earthkit-anchors', '')
  Object.assign(element.style, { position: 'absolute', inset: '0', zIndex: '1', overflow: 'hidden', pointerEvents: 'none' })
  container.append(element)
  layers.set(container, { element, users: 1 })

  return element
}

/**
 * Gives back a layer from `acquireScreenLayer`; the last user removes it.
 *
 * @example
 * ```ts
 * import { acquireScreenLayer, releaseScreenLayer } from '@earthkit/globe'
 *
 * declare const container: HTMLElement
 *
 * acquireScreenLayer(container)
 * releaseScreenLayer(container) // the last user removes the layer
 * ```
 */
export const releaseScreenLayer = (container: HTMLElement): void => {
  const layer = layers.get(container)

  if (layer === undefined) return

  if (--layer.users > 0) return

  layer.element.remove()
  layers.delete(container)
  releaseContainerPosition(container)
}
