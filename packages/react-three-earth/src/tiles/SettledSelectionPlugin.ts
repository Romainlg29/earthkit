import type { TilesRenderer } from '3d-tiles-renderer'
import { type Matrix4, type Camera } from 'three'

import type { EarthTilesRenderer } from './EarthTilesRenderer.js'

/** Events of the tiles after which their selection may come out different with the same camera. */
const SELECTION_EVENTS = [
  'needs-update',
  'add-camera',
  'delete-camera',
  'camera-resolution-change',
  'load-tileset',
  'load-model',
  'load-error',
  'dispose-model',
  'tile-visibility-change',
] as const
/** Selections still run after the last change: one selection's visibility changes and requests feed the next. */
const SETTLING_UPDATES = 3
/** A selection runs at least this often, in updates, for what changes with no event (a field an app sets on `tiles`). */
const LONGEST_REST_UPDATES = 30
/** The numbers the selection reads: the flat map's view (`readView`) and the error target. */
const VIEW_VALUES = 7

interface SelectionTiles {
  addEventListener(type: string, listener: () => void): void
  removeEventListener(type: string, listener: () => void): void
  cameras: Camera[]
  stats: { queued: number; downloading: number; parsing: number }
  isLoading: boolean
}

/**
 * Skips the tile selection while its result cannot change: the camera, the view and the tiles are as they were. The walk
 * over the tile tree is the terrain's largest cost of a frame on the main thread, and an animated sea or sky draws many
 * frames with the camera at rest. 3DTilesRenderer's `UpdateOnChangePlugin` does not follow the flat map's view.
 *
 * @internal
 */
export class SettledSelectionPlugin {
  readonly name = 'SETTLED_SELECTION_PLUGIN'
  protected tiles: EarthTilesRenderer | null = null
  protected updatesLeft = SETTLING_UPDATES
  protected restedUpdates = 0
  /** Of the last update: each camera's world and projection matrices, the group's matrix and the view's numbers. */
  protected readonly matrices: Matrix4[] = []
  protected readonly view = new Float64Array(VIEW_VALUES)

  init(tiles: TilesRenderer): void {
    this.tiles = tiles as unknown as EarthTilesRenderer
    for (const type of SELECTION_EVENTS) this.events.addEventListener(type, this.markChanged)
  }

  dispose(): void {
    if (this.tiles === null) return

    for (const type of SELECTION_EVENTS) this.events.removeEventListener(type, this.markChanged)

    this.tiles = null
  }

  /**
   * 3DTilesRenderer asks before each selection: false skips it.
   *
   * @hot
   */
  doTilesNeedUpdate(): boolean {
    const { stats, isLoading } = this.events
    const moved = this.followView()

    // `isLoading` too: only a selection clears it, once queues shared with other tilesets are idle.
    if (moved || isLoading || stats.queued + stats.downloading + stats.parsing > 0) this.updatesLeft = SETTLING_UPDATES

    if (this.updatesLeft > 0) this.updatesLeft--
    else if (++this.restedUpdates < LONGEST_REST_UPDATES) return false

    this.restedUpdates = 0

    return true
  }

  protected get events(): SelectionTiles {
    return this.tiles as unknown as SelectionTiles
  }

  protected readonly markChanged = (): void => {
    this.updatesLeft = SETTLING_UPDATES
  }

  /**
   * Whether a camera, the tiles' frame or the flat map's view differ from the last call, which it keeps.
   *
   * @hot
   */
  protected followView(): boolean {
    const { cameras } = this.events
    const tiles = this.tiles!
    const sharpened = this.followNumber(6, tiles.errorTarget)
    let changed = this.follow(0, tiles.group.matrixWorld) || sharpened

    for (let index = 0; index < cameras.length; index++) {
      const camera = cameras[index]!

      // Both first: a change in one must not leave the other's copy behind.
      const turned = this.follow(index * 2 + 1, camera.matrixWorld)
      const zoomed = this.follow(index * 2 + 2, camera.projectionMatrix)

      changed ||= turned || zoomed
    }

    const { view } = tiles

    if (view === null) return changed

    const morphed = this.followNumber(0, view.morph)

    if (view.morph === 0) return changed || morphed

    const longitude = this.followNumber(1, view.anchorMercatorXMeters)
    const latitude = this.followNumber(2, view.anchorLatitudeRadians)
    const scaled = this.followNumber(3, view.scale)
    const firstCopy = this.followNumber(4, view.firstWorldCopy)
    const copyCount = this.followNumber(5, view.worldCopyCount)

    return changed || morphed || longitude || latitude || scaled || firstCopy || copyCount
  }

  /** @hot */
  protected follow(index: number, matrix: Matrix4): boolean {
    const last = this.matrices[index]

    if (last === undefined) {
      this.matrices[index] = matrix.clone()

      return true
    }

    if (last.equals(matrix)) return false

    last.copy(matrix)

    return true
  }

  /** @hot */
  protected followNumber(index: number, value: number): boolean {
    if (this.view[index] === value) return false

    this.view[index] = value

    return true
  }
}
