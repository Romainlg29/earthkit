import type { Matrix4 } from 'three'

import type { ViewMorph } from '../../view/ViewMorph.js'
import { SYMBOL_KEEP_UPRIGHT } from '../worker/symbols.js'
import type { SymbolMesh } from '../worker/types.js'
import { pathPosition, type PathAnchor } from './labelPosition.js'
import { ScreenProjection } from './ScreenProjection.js'
import type { SymbolTile } from './symbolTiles.js'

const PATH_UNKNOWN = 0
const PATH_IN_FRONT = 1
const PATH_BEHIND = 2
/** A road name turns to read left to right only once it runs this far (a fraction of its length) right to left. */
const UPRIGHT_SLACK = 0.1
/** Slots of `LineGlyphLayout.walkState`: the segment's length (-1: not measured), the path walked, the next glyph's distance, the label's scale. */
const SEGMENT_LENGTH = 0
const TRAVELLED = 1
const DISTANCE = 2
const SCALE = 3

/**
 * Lays line labels' glyphs (road names) along their projected lines each frame, for `ScreenSymbols`. The path is
 * projected only as far as the glyphs reach it, and nothing is allocated once the scratch arrays are large enough.
 *
 * @internal
 */
export class LineGlyphLayout {
  /** The frame's projection, for path points. */
  protected readonly projection = new ScreenProjection()
  /** The flat map's view, or null on the globe. */
  protected flatView: ViewMorph | null = null
  /** The label being laid out: its tile, first path point, path length and anchor point along it. */
  protected tile: SymbolTile | null = null
  protected start = 0
  protected count = 0
  protected anchor = 0
  /** Where the label's path points stand (its anchor's height and longitude). */
  protected readonly pathAnchor: PathAnchor = { heightMeters: 0, referenceLongitudeRadians: 0 }
  /** The label's path on the screen this frame, two numbers per point, projected as the walk reaches them. */
  protected pathScreen = new Float64Array(64)
  protected pathProjected = new Uint8Array(32)
  /** The label's glyphs as `walk` lays them out (x, y, angle each), copied to the tile once they fit. */
  protected glyphScratch = new Float32Array(96)
  /** The walk under way: the label's glyphs, its direction, and the path point it has come to. */
  protected glyphOffsets: Float32Array = new Float32Array(0)
  protected glyphStart = 0
  protected glyphCount = 0
  protected beforeMiddle = 0
  /** The walk's numbers (slots above), in a typed array: as number fields they allocated per label (measured). */
  protected readonly walkState = new Float64Array(4)
  protected flip = false
  protected from = 0

  /** Takes the frame's projection and view (`flatView` null on the globe). */
  setFrame(viewProjection: Matrix4, widthPixels: number, heightPixels: number, flatView: ViewMorph | null): void {
    this.projection.setFrame(viewProjection, widthPixels, heightPixels)
    this.flatView = flatView
  }

  /**
   * Lays a line label's glyphs along its projected line, from its anchor: each glyph at its distance from the
   * label's middle (times `scale`), turned to the line's direction there, the label read left to right when it
   * keeps upright. Writes `glyphScreen` and the candidate's per-glyph boxes. False when a glyph falls off the kept
   * stretch, the stretch it needs reaches behind the camera, or the line turns more than `text-max-angle`.
   *
   * @hot
   */
  layout(tile: SymbolTile, index: number, scale: number, heightMeters: number): boolean {
    const symbols = tile.symbols!
    const count = symbols.lineLengths[index]!
    const glyphCount = symbols.glyphCounts[index]!

    if (glyphCount === 0) return false

    if (this.pathScreen.length < count * 2) {
      this.pathScreen = new Float64Array(count * 4)
      this.pathProjected = new Uint8Array(count * 2)
    }

    // Points are projected only as the walk reaches them: a far end behind the camera does not hide the label.
    this.pathProjected.fill(PATH_UNKNOWN, 0, count)
    this.tile = tile
    this.start = symbols.lineStarts[index]!
    this.count = count
    this.anchor = symbols.lineAnchors[index]!
    this.pathAnchor.heightMeters = heightMeters
    this.pathAnchor.referenceLongitudeRadians = tile.longitudes[index]!
    if (!this.projectPathPoint(this.anchor)) return false

    if (!this.fitUpright(tile, index, scale)) return false

    const glyphScreenStart = symbols.glyphStarts[index]! * 3

    // Copied by index: a `subarray` view would allocate every frame.
    for (let value = 0; value < glyphCount * 3; value++) tile.glyphScreen[glyphScreenStart + value] = this.glyphScratch[value]!

    this.boxes(tile, index, scale)

    return true
  }

  /**
   * Moves a road name's glyphs and boxes by (dx, dy) pixels as they are: it follows its anchor while it fades out.
   *
   * @hot
   */
  shift(tile: SymbolTile, index: number, dx: number, dy: number): void {
    const symbols = tile.symbols!
    const glyphStart = symbols.glyphStarts[index]!
    const glyphCount = symbols.glyphCounts[index]!

    for (let glyph = glyphStart; glyph < glyphStart + glyphCount; glyph++) {
      tile.glyphScreen[glyph * 3] = tile.glyphScreen[glyph * 3]! + dx
      tile.glyphScreen[glyph * 3 + 1] = tile.glyphScreen[glyph * 3 + 1]! + dy
    }

    const candidate = tile.candidates[index]!
    const boxes = candidate.boxes!

    for (let box = 0; box < boxes.length; box += 4) {
      boxes[box] = boxes[box]! + dx
      boxes[box + 1] = boxes[box + 1]! + dy
      boxes[box + 2] = boxes[box + 2]! + dx
      boxes[box + 3] = boxes[box + 3]! + dy
    }

    candidate.minimumXPixels += dx
    candidate.minimumYPixels += dy
    candidate.maximumXPixels += dx
    candidate.maximumYPixels += dy
  }

  /**
   * Upright: turned around when the first glyph would come out right of the last, with some slack around vertical
   * so a label on a road running up the screen does not turn back and forth as the camera rotates. Laid out in
   * `glyphScratch`: the label's glyphs change only once it fits.
   *
   * @hot
   */
  protected fitUpright(tile: SymbolTile, index: number, scale: number): boolean {
    const symbols = tile.symbols!
    const keepUpright = (symbols.flags[index]! & SYMBOL_KEEP_UPRIGHT) !== 0
    let flip = keepUpright && tile.lineFlipped[index] === 1
    let fits = this.walk(tile, index, scale, flip)

    // The other way round where it reads right to left, or does not fit this way.
    if (keepUpright && (!fits || this.readsBackwards())) {
      fits = this.walk(tile, index, scale, !flip) && !this.readsBackwards()
      flip = !flip
    }

    if (!fits) return false

    tile.lineFlipped[index] = flip ? 1 : 0

    return true
  }

  /**
   * Whether the glyphs in `glyphScratch` run right to left, past the slack.
   *
   * @hot
   */
  protected readsBackwards(): boolean {
    const glyphScratch = this.glyphScratch
    const last = (this.glyphCount - 1) * 3
    const dx = glyphScratch[last]! - glyphScratch[0]!
    const dy = glyphScratch[last + 1]! - glyphScratch[1]!

    return dx < -UPRIGHT_SLACK * Math.sqrt(dx * dx + dy * dy)
  }

  /**
   * Places every glyph of a line label along the projected path, one incremental walk each way from the anchor
   * (glyph offsets are sorted along the label). Writes `glyphScratch`; false where the label does not fit.
   *
   * @hot
   */
  protected walk(tile: SymbolTile, index: number, scale: number, flip: boolean): boolean {
    const symbols = tile.symbols!

    this.walkState[SCALE] = scale
    this.beginWalk(symbols, index, flip)

    if (!this.walkSide(1) || !this.walkSide(-1)) return false

    return this.turnsWithin(symbols, index)
  }

  /** @hot */
  protected beginWalk(symbols: SymbolMesh, index: number, flip: boolean): void {
    const glyphStart = symbols.glyphStarts[index]!
    const glyphCount = symbols.glyphCounts[index]!
    // Glyphs before the label's middle (offsets are sorted): those behind the anchor along the path, unless flipped.
    let beforeMiddle = 0

    while (beforeMiddle < glyphCount && symbols.glyphOffsets[glyphStart + beforeMiddle]! < 0) beforeMiddle++

    if (this.glyphScratch.length < glyphCount * 3) this.glyphScratch = new Float32Array(glyphCount * 6)

    this.glyphOffsets = symbols.glyphOffsets
    this.glyphStart = glyphStart
    this.glyphCount = glyphCount
    this.beforeMiddle = beforeMiddle
    this.flip = flip
  }

  /**
   * Places the glyphs on one side of the anchor, walking the path forward (`step` 1) or back (-1) from it.
   *
   * @hot
   */
  protected walkSide(step: number): boolean {
    const { beforeMiddle, flip, glyphCount } = this

    this.from = this.anchor
    this.walkState[TRAVELLED] = 0
    this.walkState[SEGMENT_LENGTH] = -1
    // Glyph order along this side, nearest the anchor first.
    const nearest = flip ? (step > 0 ? beforeMiddle - 1 : beforeMiddle) : step > 0 ? beforeMiddle : beforeMiddle - 1
    const direction = flip ? -step : step

    for (let glyph = nearest; glyph >= 0 && glyph < glyphCount; glyph += direction) {
      this.walkState[DISTANCE] = Math.abs(this.glyphOffsets[this.glyphStart + glyph]! * this.walkState[SCALE]!)
      if (!this.advance(step)) return false

      this.placeGlyph(glyph, step)
    }

    return true
  }

  /**
   * Walks the path until the segment from `from` reaches `distance`; false when the path ends or goes behind the camera.
   *
   * @hot
   */
  protected advance(step: number): boolean {
    const pathScreen = this.pathScreen

    for (;;) {
      if (this.walkState[SEGMENT_LENGTH]! < 0) {
        const from = this.from
        const to = from + step

        if (to < 0 || to >= this.count || !this.projectPathPoint(to)) return false

        const dx = pathScreen[to * 2]! - pathScreen[from * 2]!
        const dy = pathScreen[to * 2 + 1]! - pathScreen[from * 2 + 1]!

        this.walkState[SEGMENT_LENGTH] = Math.sqrt(dx * dx + dy * dy)
      }

      if (this.walkState[DISTANCE]! <= this.walkState[TRAVELLED]! + this.walkState[SEGMENT_LENGTH]!) return true

      this.walkState[TRAVELLED] = this.walkState[TRAVELLED]! + this.walkState[SEGMENT_LENGTH]!
      this.from += step
      this.walkState[SEGMENT_LENGTH] = -1
    }
  }

  /**
   * Writes glyph `glyph` at `distance` along the current segment, turned to its direction.
   *
   * @hot
   */
  protected placeGlyph(glyph: number, step: number): void {
    const pathScreen = this.pathScreen
    const glyphScratch = this.glyphScratch
    const from = this.from
    const to = from + step
    const fraction = this.walkState[SEGMENT_LENGTH]! > 0 ? (this.walkState[DISTANCE]! - this.walkState[TRAVELLED]!) / this.walkState[SEGMENT_LENGTH]! : 0
    const dx = pathScreen[to * 2]! - pathScreen[from * 2]!
    const dy = pathScreen[to * 2 + 1]! - pathScreen[from * 2 + 1]!

    glyphScratch[glyph * 3] = pathScreen[from * 2]! + dx * fraction
    glyphScratch[glyph * 3 + 1] = pathScreen[from * 2 + 1]! + dy * fraction
    // The forward direction of the path, turned around when the label reads the other way.
    glyphScratch[glyph * 3 + 2] = (step > 0 ? Math.atan2(dy, dx) : Math.atan2(-dy, -dx)) + (this.flip ? Math.PI : 0)
  }

  /**
   * text-max-angle over the whole label (MapLibre sums the turns over about a label length).
   *
   * @hot
   */
  protected turnsWithin(symbols: SymbolMesh, index: number): boolean {
    const maximumAngle = symbols.maximumAngles[index]!
    const glyphScratch = this.glyphScratch
    let turned = 0

    for (let glyph = 1; glyph < this.glyphCount; glyph++) {
      let turn = Math.abs(glyphScratch[glyph * 3 + 2]! - glyphScratch[(glyph - 1) * 3 + 2]!) % (2 * Math.PI)

      if (turn > Math.PI) turn = 2 * Math.PI - turn

      turned += turn
      if (turned > maximumAngle) return false
    }

    return true
  }

  /**
   * The candidate's boxes: one per glyph, its rotated advance and the text height, centred on the text row.
   *
   * @hot
   */
  protected boxes(tile: SymbolTile, index: number, scale: number): void {
    const symbols = tile.symbols!
    const glyphStart = symbols.glyphStarts[index]!
    const glyphCount = symbols.glyphCounts[index]!
    const padding = symbols.paddings[index]!
    const halfHeight = ((symbols.boxes[index * 4 + 3]! - symbols.boxes[index * 4 + 1]!) / 2) * scale
    const middleOffset = ((symbols.boxes[index * 4 + 3]! + symbols.boxes[index * 4 + 1]!) / 2) * scale
    const candidate = tile.candidates[index]!
    const boxes = candidate.boxes!
    let minimumX = Infinity
    let minimumY = Infinity
    let maximumX = -Infinity
    let maximumY = -Infinity

    for (let glyph = 0; glyph < glyphCount; glyph++) {
      const glyphIndex = glyphStart + glyph
      const x = tile.glyphScreen[glyphIndex * 3]!
      const y = tile.glyphScreen[glyphIndex * 3 + 1]!
      const angle = tile.glyphScreen[glyphIndex * 3 + 2]!
      const cosine = Math.cos(angle)
      const sine = Math.sin(angle)
      const centerX = x - middleOffset * sine
      const centerY = y + middleOffset * cosine
      const halfWidth = symbols.glyphHalfWidths[glyphIndex]! * scale
      const extentX = Math.abs(halfWidth * cosine) + Math.abs(halfHeight * sine) + padding
      const extentY = Math.abs(halfWidth * sine) + Math.abs(halfHeight * cosine) + padding

      // Written in place, appended in order where the array is shorter: emptying it would free its storage.
      boxes[glyph * 4] = centerX - extentX
      boxes[glyph * 4 + 1] = centerY - extentY
      boxes[glyph * 4 + 2] = centerX + extentX
      boxes[glyph * 4 + 3] = centerY + extentY
      minimumX = Math.min(minimumX, centerX - extentX)
      minimumY = Math.min(minimumY, centerY - extentY)
      maximumX = Math.max(maximumX, centerX + extentX)
      maximumY = Math.max(maximumY, centerY + extentY)
    }

    boxes.length = glyphCount * 4
    candidate.minimumXPixels = minimumX
    candidate.minimumYPixels = minimumY
    candidate.maximumXPixels = maximumX
    candidate.maximumYPixels = maximumY
  }

  /**
   * Projects point `pathPoint` of the label being laid out into `pathScreen` once; false when behind the camera.
   *
   * @hot
   */
  protected projectPathPoint(pathPoint: number): boolean {
    const known = this.pathProjected[pathPoint]!

    if (known !== PATH_UNKNOWN) return known === PATH_IN_FRONT

    const projection = this.projection

    if (!projection.project(pathPosition(this.tile!, this.start + pathPoint, this.flatView, this.pathAnchor))) {
      this.pathProjected[pathPoint] = PATH_BEHIND

      return false
    }

    this.pathScreen[pathPoint * 2] = projection.xPixels
    this.pathScreen[pathPoint * 2 + 1] = projection.yPixels
    this.pathProjected[pathPoint] = PATH_IN_FRONT

    return true
  }
}
