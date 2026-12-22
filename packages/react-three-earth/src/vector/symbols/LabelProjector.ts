import { Matrix4, Vector3, type Camera } from 'three'

import { isOccludedByEllipsoid } from '../../core/horizon.js'
import type { ViewMorph } from '../../view/ViewMorph.js'
import { SYMBOL_ABSOLUTE_HEIGHT, SYMBOL_LINE } from '../worker/symbols.js'
import { labelPosition } from './labelPosition.js'
import { LineGlyphLayout } from './LineGlyphLayout.js'
import { ScreenProjection } from './ScreenProjection.js'
import { boundBoxes } from './SymbolPlacement.js'
import type { LabelCandidate, SymbolTile } from './symbolTiles.js'

/** Terrain heights under labels are read again this often, as finer terrain loads. */
const ELEVATION_REFRESH_MILLISECONDS = 3000
/** A label whose terrain had no tile loaded is tried again after this long. */
const ELEVATION_RETRY_MILLISECONDS = 500
/**
 * Lowest height a label stands at. Coarse terrain tiles sag kilometres below the ellipsoid between their vertices
 * (a chord of the curved Earth); the lowest dry land is 430 m below sea level.
 */
const MINIMUM_LABEL_HEIGHT_METERS = -500
/** Labels whose anchor is this far outside the screen still project (their text may reach in). */
const SCREEN_MARGIN_PIXELS = 256
/** Slots of `LabelProjector.labelState`: the ground's height (NaN until read), the height it is culled at (raised), its scale and its icon's, and the tile's size between two zooms. */
const HEIGHT_METERS = 0
const GROUND_METERS = 1
const SCALE = 2
const ICON_SCALE = 3
const SIZE_FRACTION = 4

/** What a projection pass reads from the frame (`SymbolFrame`). */
interface ProjectionFrame {
  camera: Camera
  widthPixels: number
  heightPixels: number
  zoom: number
  centerDistanceMeters: number
  view: ViewMorph
  sampleTerrainElevation: ((longitudeRadians: number, latitudeRadians: number) => number | null) | null
  elevationBudget: { remaining: number; milliseconds: number }
  timeMilliseconds: number
}

const viewProjection = new Matrix4()
/** The camera's position while labels project (read in place; nothing keeps it). */
const cameraPosition = new Vector3()

/**
 * Lifts the labels of `ScreenSymbols`' drawn tiles onto the terrain each frame, projects them, culls those behind
 * the camera, the horizon or far off the screen, lays road names along their lines, and sizes their collision boxes.
 *
 * @internal
 */
export class LabelProjector {
  /** Road names along their projected lines. */
  readonly lineGlyphs = new LineGlyphLayout()
  /** Set when a pass changed something placement must see (a height moved, a shown road name lost its layout). */
  placementDue = false
  /** Labels in drawn tiles, and terrain reads waiting for the budget, at the last pass. */
  labels = 0
  elevationsPending = 0
  /** Labels on the screen still without a first height, since `project` began. */
  protected heightsMissing = 0
  protected readonly projection = new ScreenProjection()
  /** The pass under way: the frame, and the flat map's view (null on the globe). */
  protected frame: ProjectionFrame | null = null
  protected flatView: ViewMorph | null = null
  /** The label under way (slots above), in a typed array: as number fields they allocated per label (measured). */
  protected readonly labelState = new Float64Array(5)

  /**
   * Fills `candidates` with the labels of the drawn `tiles` in front of the camera, above the horizon and near the
   * screen. Returns true when terrain reads had to wait.
   *
   * @hot
   */
  project(frame: ProjectionFrame, tiles: Iterable<SymbolTile>, candidates: LabelCandidate[]): boolean {
    const { camera, view, widthPixels, heightPixels } = frame

    this.frame = frame
    this.flatView = view.morph === 1 ? view : null
    viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    this.projection.setFrame(viewProjection, widthPixels, heightPixels)
    this.lineGlyphs.setFrame(viewProjection, widthPixels, heightPixels, this.flatView)
    cameraPosition.setFromMatrixPosition(camera.matrixWorld)
    this.placementDue = false
    this.labels = 0
    this.elevationsPending = 0
    this.heightsMissing = 0
    let count = 0

    for (const tile of tiles) count = this.projectTile(tile, candidates, count)

    candidates.length = count

    return this.elevationsPending > 0
  }

  /**
   * Projects one tile's labels, appending those shown at `count` in `candidates`; returns the new count.
   *
   * @hot
   */
  protected projectTile(tile: SymbolTile, candidates: LabelCandidate[], count: number): number {
    const symbols = tile.symbols

    tile.projectedBefore.set(tile.projected)
    tile.projected.fill(0)
    if (symbols === null || (!tile.drawn && !tile.arriving)) return count

    if (tile.arriving) {
      this.readArrivingHeights(tile, symbols.keys.length)

      return count
    }

    const labelCount = symbols.keys.length
    let candidateCount = count

    this.labels += labelCount
    this.labelState[SIZE_FRACTION] = Math.min(1, Math.max(0, this.frame!.zoom - tile.request.zoom))
    for (let index = 0; index < labelCount; index++) {
      // Index writes: no `push` in hot code.
      if (this.projectLabel(tile, index)) candidates[candidateCount++] = tile.candidates[index]!
    }

    return candidateCount
  }

  /**
   * Reads the terrain under the labels a tile about to be drawn has on the screen, so that they all show at once.
   *
   * @hot
   */
  protected readArrivingHeights(tile: SymbolTile, labelCount: number): void {
    const missingBefore = this.heightsMissing

    this.labelState[SIZE_FRACTION] = Math.min(1, Math.max(0, this.frame!.zoom - tile.request.zoom))
    for (let index = 0; index < labelCount; index++) this.projectLabel(tile, index)

    tile.projected.fill(0)
    tile.arrived = this.heightsMissing === missingBefore
  }

  /**
   * Lifts, projects and lays out one label; false when it is culled this frame.
   *
   * @hot
   */
  protected projectLabel(tile: SymbolTile, index: number): boolean {
    const frame = this.frame!
    let height = tile.heights[index]!
    const known = !Number.isNaN(height)

    if (frame.sampleTerrainElevation === null && !known) tile.heights[index] = height = 0

    this.labelState[HEIGHT_METERS] = height
    this.labelState[GROUND_METERS] = (known ? height : 0) + this.raise(tile, index, known ? height : 0)
    if (!this.projectAnchor(tile, index)) return false

    if (frame.sampleTerrainElevation !== null && !this.liftOntoTerrain(tile, index, known)) return false

    this.computeScales(tile, index)
    const candidate = tile.candidates[index]!
    const alongLine = (tile.symbols!.flags[index]! & SYMBOL_LINE) !== 0

    if (alongLine && !this.layoutAlongLine(tile, index, candidate)) return false

    this.writeScreen(tile, index, candidate)
    if (!alongLine) this.fitPointBoxes(tile, index, candidate)

    return true
  }

  /**
   * How far above the ground a label stands (`symbol-height-offset` at the camera's zoom), in metres: 0 for most. Kept
   * in the tile for the occlusion.
   *
   * @hot
   */
  protected raise(tile: SymbolTile, index: number, groundHeightMeters: number): number {
    const symbols = tile.symbols!
    const offset = symbols.heightOffsets[index * 2]!
    const offsetMeters = offset + (symbols.heightOffsets[index * 2 + 1]! - offset) * this.labelState[SIZE_FRACTION]!
    const raise = (symbols.flags[index]! & SYMBOL_ABSOLUTE_HEIGHT) === 0 ? offsetMeters : offsetMeters - groundHeightMeters

    tile.raises[index] = raise

    return raise
  }

  /**
   * Projects the anchor at the ground height in `labelState`; false behind the globe, behind the camera or far off the screen.
   *
   * @hot
   */
  protected projectAnchor(tile: SymbolTile, index: number): boolean {
    const groundHeight = this.labelState[GROUND_METERS]!
    const flatView = this.flatView
    const projection = this.projection
    // Behind the globe (tested on the ellipsoid or above: coarse terrain sags below it between its vertices).
    // The same point on the globe unless the ground sags below the ellipsoid (then it is lifted for the test only).
    let scenePoint: Vector3

    if (flatView !== null) scenePoint = labelPosition(tile, index, flatView, groundHeight)
    else {
      scenePoint = labelPosition(tile, index, null, Math.max(0, groundHeight))
      if (isOccludedByEllipsoid(cameraPosition, scenePoint)) return false

      if (groundHeight < 0) scenePoint = labelPosition(tile, index, null, groundHeight)
    }

    if (!projection.project(scenePoint)) return false

    const { xPixels, yPixels, widthPixels, heightPixels } = projection

    return !(
      xPixels < -SCREEN_MARGIN_PIXELS ||
      xPixels > widthPixels + SCREEN_MARGIN_PIXELS ||
      yPixels < -SCREEN_MARGIN_PIXELS ||
      yPixels > heightPixels + SCREEN_MARGIN_PIXELS
    )
  }

  /**
   * Reads the terrain height under a label when it has none or an old one, and projects it there; false when it is
   * behind the camera there, or has no height yet and the frame's reads ran out.
   *
   * @hot
   */
  protected liftOntoTerrain(tile: SymbolTile, index: number, known: boolean): boolean {
    const frame = this.frame!
    const budget = frame.elevationBudget
    const stale = known && frame.timeMilliseconds - tile.heightReadAt[index]! > ELEVATION_REFRESH_MILLISECONDS

    if (known && !stale) return true

    if (budget.remaining > 0 && budget.milliseconds > 0) this.readHeight(tile, index, known)
    else {
      this.elevationsPending++
      // Not placed before its first height: it would jump once read.
      if (!known) {
        this.heightsMissing++

        return false
      }
    }

    const groundHeight = this.labelState[HEIGHT_METERS]!

    return this.projection.project(labelPosition(tile, index, this.flatView, groundHeight + this.raise(tile, index, groundHeight)))
  }

  /**
   * Reads the terrain height under a label within the frame's budget.
   *
   * @hot
   */
  protected readHeight(tile: SymbolTile, index: number, known: boolean): void {
    const frame = this.frame!
    const budget = frame.elevationBudget
    const timeMilliseconds = frame.timeMilliseconds
    const height = this.labelState[HEIGHT_METERS]!

    budget.remaining--
    const readStart = performance.now()
    const read = frame.sampleTerrainElevation!(tile.longitudes[index]!, tile.latitudes[index]!)

    budget.milliseconds -= performance.now() - readStart
    // No terrain tile there yet: stand on the ellipsoid for now and try again soon.
    const next = read === null ? (known ? height : 0) : Math.max(MINIMUM_LABEL_HEIGHT_METERS, read)

    tile.heightReadAt[index] = read === null ? timeMilliseconds - ELEVATION_REFRESH_MILLISECONDS + ELEVATION_RETRY_MILLISECONDS : timeMilliseconds
    if (next !== height || !known) {
      if (Math.abs(next - (known ? height : 0)) > 1) this.placementDue = true

      tile.heights[index] = this.labelState[HEIGHT_METERS] = next
    }
  }

  /**
   * The label's scale at the camera's zoom and distance, and its icon's relative to it.
   *
   * @hot
   */
  protected computeScales(tile: SymbolTile, index: number): void {
    const symbols = tile.symbols!
    const sizeFraction = this.labelState[SIZE_FRACTION]!
    // Further than the centre: a little smaller; nearer: a little larger (MapLibre's perspective ratio).
    const perspectiveRatio = Math.min(4, Math.max(0, 0.5 + (0.5 * this.frame!.centerDistanceMeters) / this.projection.clipW))
    const sizePixels = symbols.sizes[index * 2]! + (symbols.sizes[index * 2 + 1]! - symbols.sizes[index * 2]!) * sizeFraction
    const iconSizePixels = symbols.iconSizes[index * 2]! + (symbols.iconSizes[index * 2 + 1]! - symbols.iconSizes[index * 2]!) * sizeFraction

    this.labelState[SCALE] = (sizePixels / 24) * perspectiveRatio
    // An icon follows icon-size, its text text-size: the icon's scale relative to the label's.
    this.labelState[ICON_SCALE] = iconSizePixels > 0 && sizePixels > 0 ? iconSizePixels / sizePixels : 1
    tile.iconScales[index] = this.labelState[ICON_SCALE]!
  }

  /**
   * Along a line: glyphs follow the projected line, or the label waits where the line turns too sharply on the
   * screen or leaves the stretch the worker kept. One shown keeps its last glyphs and fades out from there at the
   * next placement, instead of blinking off for the frames its layout fails. False when it is not shown.
   *
   * @hot
   */
  protected layoutAlongLine(tile: SymbolTile, index: number, candidate: LabelCandidate): boolean {
    const height = this.labelState[HEIGHT_METERS]!
    const laidOut = this.lineGlyphs.layout(tile, index, this.labelState[SCALE]!, Number.isNaN(height) ? 0 : height)

    tile.layoutFailed[index] = laidOut ? 0 : 1
    if (laidOut) return true

    const fade = tile.fades[index]

    if (tile.projectedBefore[index] === 0 || fade == null || fade.opacity <= 0) return false

    // Fades out where it was, following its anchor; the next placement hides it.
    this.lineGlyphs.shift(tile, index, this.projection.xPixels - candidate.xPixels, this.projection.yPixels - candidate.yPixels)
    if (fade.target !== 0) this.placementDue = true

    return true
  }

  /**
   * Records where the label is this frame: the tile's screen state, its fade and its candidate.
   *
   * @hot
   */
  protected writeScreen(tile: SymbolTile, index: number, candidate: LabelCandidate): void {
    const { xPixels, yPixels } = this.projection
    const fade = tile.fades[index]

    candidate.hidden = tile.layoutFailed[index] === 1 || tile.occluded[index] === 1
    tile.projected[index] = 1
    tile.screen[index * 3] = xPixels
    tile.screen[index * 3 + 1] = yPixels
    tile.screen[index * 3 + 2] = this.labelState[SCALE]!
    if (fade != null) {
      fade.xPixels = xPixels
      fade.yPixels = yPixels
    }

    candidate.xPixels = xPixels
    candidate.yPixels = yPixels
  }

  /**
   * A point label's collision box (and its icon's), at the anchor placement last chose (it may move it).
   *
   * @hot
   */
  protected fitPointBoxes(tile: SymbolTile, index: number, candidate: LabelCandidate): void {
    const symbols = tile.symbols!
    const { xPixels, yPixels } = this.projection
    const scale = this.labelState[SCALE]!
    const padding = symbols.paddings[index]!
    const shifts = candidate.anchorShifts
    const shiftX = shifts === null ? 0 : shifts[candidate.anchorIndex * 2]!
    const shiftY = shifts === null ? 0 : shifts[candidate.anchorIndex * 2 + 1]!

    candidate.anchorScale = scale
    const left = xPixels + (symbols.boxes[index * 4]! + shiftX) * scale - padding
    const top = yPixels + (symbols.boxes[index * 4 + 1]! + shiftY) * scale - padding
    const right = xPixels + (symbols.boxes[index * 4 + 2]! + shiftX) * scale + padding
    const bottom = yPixels + (symbols.boxes[index * 4 + 3]! + shiftY) * scale + padding
    const boxes = candidate.boxes

    if (boxes === null) {
      candidate.minimumXPixels = left
      candidate.minimumYPixels = top
      candidate.maximumXPixels = right
      candidate.maximumYPixels = bottom

      return
    }

    // An icon beside its text: the icon stays at the point, the text box (after it) moves with the anchor. Written
    // in place, appended in order the first time: emptying the array would free its storage every frame.
    const iconScale = this.labelState[ICON_SCALE]!

    boxes[0] = xPixels + symbols.iconBoxes[index * 4]! * scale * iconScale - padding
    boxes[1] = yPixels + symbols.iconBoxes[index * 4 + 1]! * scale * iconScale - padding
    boxes[2] = xPixels + symbols.iconBoxes[index * 4 + 2]! * scale * iconScale + padding
    boxes[3] = yPixels + symbols.iconBoxes[index * 4 + 3]! * scale * iconScale + padding
    boxes[4] = left
    boxes[5] = top
    boxes[6] = right
    boxes[7] = bottom
    boxes.length = 8
    boundBoxes(candidate)
  }
}
