import { sortInPlace } from './sortInPlace.js'

/**
 * Global label placement on the screen: one collision grid for every tile, duplicates across tiles and zooms
 * dropped, and opacity fades that follow a label from one tile to its replacement. Pure: no three.js, so it is
 * unit tested in Node.
 */

/** A label that could be drawn this frame, projected to the screen. Reused from frame to frame. */
export interface PlacementCandidate {
  /** Same text in the same style layer (`SymbolMesh.keys`). */
  key: string
  /** Anchor on the screen, in CSS pixels from the top-left corner. */
  xPixels: number
  yPixels: number
  /** Collision box on the screen, padding included. */
  minimumXPixels: number
  minimumYPixels: number
  maximumXPixels: number
  maximumYPixels: number
  /**
   * Several collision boxes instead (four numbers each: left, top, right, bottom), as a label along a line has one
   * per glyph; the box above then bounds them all. Null for one box.
   */
  boxes: number[] | null
  /**
   * `text-variable-anchor`: the label's shift for each anchor, (x, y) pairs in units of `anchorScale` pixels from
   * its box centred on the anchor point; null without. Placement tries the anchor it showed with first, then the
   * others in order, and moves the box (and `anchorIndex`) to the first that fits.
   */
  anchorShifts: Float32Array | null
  anchorScale: number
  /** The anchor the box above is shifted to (an index into `anchorShifts`). */
  anchorIndex: number
  /**
   * With `boxes`: the first of them (an index into the numbers) that moves with the anchor; those before stay (an
   * icon at the point while its text moves around it).
   */
  anchorBoxStart: number
  /** Placed nowhere this time, only kept so it fades out (a road name whose road on the screen no longer fits it). */
  hidden: boolean
  /** The style layer's index: higher places first. */
  layerIndex: number
  sortKey: number
  allowOverlap: boolean
  ignorePlacement: boolean
  /** Breaks ties: lower places first. Keep it stable between frames (tile, then label in the tile). */
  order: number
  /** Written by `place`: the label's fade state, or null when it duplicates a label placed before it. */
  fade: SymbolFade | null
  /** Written by `place`: whether it won its place on the screen this time. */
  placed: boolean
  /** Scratch: the fade state matched before sorting. */
  match: SymbolFade | null
}

/** The opacity of one label on the screen, carried across tiles and zooms. */
export interface SymbolFade {
  readonly key: string
  /** Last screen position of the label it belongs to: a label in a new tile picks up the fade state at its place. */
  xPixels: number
  yPixels: number
  /** 0 to 1, drawn. */
  opacity: number
  /** Where `opacity` heads: 1 once placed, 0 once it collides or leaves. */
  target: 0 | 1
  /** Placement that last matched it to a label; another label matching it in the same placement is a duplicate. */
  claimedBy: number
  /** `text-variable-anchor`: the anchor it was placed with, tried first next time so the label does not jump. */
  anchorIndex: number
}

export interface SymbolPlacementOptions {
  /** Seconds a label takes to fade in or out (MapLibre's `fadeDuration` is 0.3 s). 0 switches at once. Default: 0.3. */
  fadeDurationSeconds?: number
  /** A label in a new tile takes over the fade state of the same text within this distance. Default: 24. */
  matchTolerancePixels?: number
  /** Side of a collision grid cell, in pixels. Default: 64. */
  cellSizePixels?: number
}

/** Boxes placed on the screen, bucketed in a grid of cells (MapLibre's `GridIndex`). */
export class CollisionGrid {
  protected readonly cellSizePixels: number
  protected columns = 0
  protected rows = 0
  /**
   * Per cell, the indices of its boxes in `boxes`. Only the first `cellCounts[cell]` are live: emptying an array with
   * `length = 0` drops its storage, and the next `push` would allocate it again on every placement.
   */
  protected cells: number[][] = []
  protected cellCounts = new Int32Array(0)
  /** Four numbers per box; the first `boxCount * 4` are live. */
  protected readonly boxes: number[] = []
  protected boxCount = 0
  /**
   * The box `hits` and `insert` take: minimum x, minimum y, maximum x, maximum y, in pixels. Not arguments: V8 allocates
   * each fraction handed to a function it does not inline.
   */
  readonly box = new Float64Array(4)

  constructor(cellSizePixels = 64) {
    this.cellSizePixels = cellSizePixels
  }

  /** Empties the grid for a screen of this size. */
  reset(widthPixels: number, heightPixels: number): void {
    const columns = Math.max(1, Math.ceil(widthPixels / this.cellSizePixels))
    const rows = Math.max(1, Math.ceil(heightPixels / this.cellSizePixels))

    if (columns !== this.columns || rows !== this.rows) {
      this.columns = columns
      this.rows = rows
      this.cells = Array.from({ length: columns * rows }, () => [])
      this.cellCounts = new Int32Array(columns * rows)
    } else this.cellCounts.fill(0)

    this.boxCount = 0
  }

  /** True when `box` overlaps a box already inserted. @hot */
  hits(): boolean {
    const { box } = this
    const minimumX = box[0]!
    const minimumY = box[1]!
    const maximumX = box[2]!
    const maximumY = box[3]!
    const lastColumn = this.columns - 1
    const lastRow = this.rows - 1
    const cellSizePixels = this.cellSizePixels
    const fromColumn = Math.min(lastColumn, Math.max(0, Math.floor(minimumX / cellSizePixels)))
    const toColumn = Math.min(lastColumn, Math.max(0, Math.floor(maximumX / cellSizePixels)))
    const fromRow = Math.min(lastRow, Math.max(0, Math.floor(minimumY / cellSizePixels)))
    const toRow = Math.min(lastRow, Math.max(0, Math.floor(maximumY / cellSizePixels)))
    const boxes = this.boxes

    for (let row = fromRow; row <= toRow; row++) {
      for (let column = fromColumn; column <= toColumn; column++) {
        const cell = row * this.columns + column
        const indices = this.cells[cell]!
        const count = this.cellCounts[cell]!

        for (let slot = 0; slot < count; slot++) {
          const index = indices[slot]!

          if (minimumX < boxes[index + 2]! && boxes[index]! < maximumX && minimumY < boxes[index + 3]! && boxes[index + 1]! < maximumY) return true
        }
      }
    }

    return false
  }

  /** Inserts `box`. @hot */
  insert(): void {
    const { box } = this
    const minimumX = box[0]!
    const minimumY = box[1]!
    const maximumX = box[2]!
    const maximumY = box[3]!
    const index = this.boxCount * 4

    this.boxCount++
    const boxes = this.boxes

    boxes[index] = minimumX
    boxes[index + 1] = minimumY
    boxes[index + 2] = maximumX
    boxes[index + 3] = maximumY
    const lastColumn = this.columns - 1
    const lastRow = this.rows - 1
    const cellSizePixels = this.cellSizePixels
    const fromColumn = Math.min(lastColumn, Math.max(0, Math.floor(minimumX / cellSizePixels)))
    const toColumn = Math.min(lastColumn, Math.max(0, Math.floor(maximumX / cellSizePixels)))
    const fromRow = Math.min(lastRow, Math.max(0, Math.floor(minimumY / cellSizePixels)))
    const toRow = Math.min(lastRow, Math.max(0, Math.floor(maximumY / cellSizePixels)))

    for (let row = fromRow; row <= toRow; row++) {
      for (let column = fromColumn; column <= toColumn; column++) {
        const cell = row * this.columns + column

        this.cells[cell]![this.cellCounts[cell]!++] = index
      }
    }
  }
}

/**
 * Places labels on the whole screen and fades them. `place` decides which labels show (run it a few times a second
 * while the camera moves, and once after it stops); `fade` moves each label's opacity towards that decision every
 * frame.
 */
export class SymbolPlacement {
  readonly fadeDurationSeconds: number
  protected readonly matchTolerancePixels: number
  protected readonly grid: CollisionGrid
  /** Fade states by key. A key holds several when the same text shows at several places (road names). */
  protected readonly fades = new Map<string, SymbolFade[]>()
  protected placementCount = 0

  constructor({ fadeDurationSeconds = 0.3, matchTolerancePixels = 24, cellSizePixels = 64 }: SymbolPlacementOptions = {}) {
    this.fadeDurationSeconds = fadeDurationSeconds
    this.matchTolerancePixels = matchTolerancePixels
    this.grid = new CollisionGrid(cellSizePixels)
  }

  /** Fade states held, for inspection and tests. */
  get fadeCount(): number {
    let count = 0

    for (const list of this.fades.values()) count += list.length

    return count
  }

  /**
   * Decides which candidates show. Top style layers first, then by `symbol-sort-key`, then labels already showing
   * (so equal labels do not swap places as tiles change), then `order`. A candidate whose box hits a box placed
   * before it is hidden unless it allows overlap; one that ignores placement leaves no box. A candidate with the
   * same key as a label already matched within `matchTolerancePixels` is a duplicate (the same label from an
   * overlapping tile of another zoom) and gets no fade state. Labels outside the screen are not placed.
   */
  place(candidates: PlacementCandidate[], widthPixels: number, heightPixels: number): void {
    const placement = ++this.placementCount

    this.grid.reset(widthPixels, heightPixels)
    for (const candidate of candidates) candidate.match = this.findFade(candidate)

    sortInPlace(candidates, compareCandidates)
    this.fades.forEach(this.clearTargets)
    for (const candidate of candidates) {
      let fade = candidate.match

      // A match taken by a label placed earlier in this pass: look for a free one, else this label repeats it.
      if (fade?.claimedBy === placement) fade = this.findFade(candidate, placement)

      if (fade === null && this.hasClaimedMatch(candidate, placement)) {
        candidate.fade = null
        candidate.placed = false
        continue
      }

      fade ??= this.createFade(candidate)
      fade.claimedBy = placement
      fade.xPixels = candidate.xPixels
      fade.yPixels = candidate.yPixels
      candidate.fade = fade
      const placed =
        candidate.anchorShifts === null ? this.fits(candidate, widthPixels, heightPixels) : this.placeAnchors(candidate, fade, widthPixels, heightPixels)

      if (placed && !candidate.ignorePlacement) this.insertBoxes(candidate)

      candidate.placed = placed
      fade.target = placed ? 1 : 0
    }
  }

  /**
   * Moves every opacity towards its target. Fade states that are hidden and no longer matched by any label are
   * dropped. Returns true while any opacity is still changing.
   */
  fade(deltaSeconds: number): boolean {
    this.fadeStep[0] = this.fadeDurationSeconds > 0 ? Math.max(deltaSeconds, 0) / this.fadeDurationSeconds : Infinity
    this.fadeChanging = false
    this.fades.forEach(this.advanceFades)

    return this.fadeChanging
  }

  // `forEach` with callbacks made once, not `for…of` over the map: iterating a map allocates every call, and these run every frame.
  /** In a typed array: a number kept in an object's field is boxed on the heap again each time it changes. */
  protected readonly fadeStep = new Float64Array(1)
  protected fadeChanging = false

  protected readonly clearTargets = (list: SymbolFade[]): void => {
    for (let index = 0; index < list.length; index++) list[index]!.target = 0
  }

  protected readonly advanceFades = (list: SymbolFade[], key: string): void => {
    const step = this.fadeStep[0]!

    for (let index = list.length - 1; index >= 0; index--) {
      const fade = list[index]!

      if (fade.target === 1) fade.opacity = Math.min(1, fade.opacity + step)
      else fade.opacity = Math.max(0, fade.opacity - step)

      if (fade.opacity !== fade.target) this.fadeChanging = true
      else if (fade.opacity === 0 && fade.claimedBy !== this.placementCount) list.splice(index, 1)
    }

    if (list.length === 0) this.fades.delete(key)
  }

  /** Forgets every fade state: labels fade in from nothing. */
  clear(): void {
    this.fades.clear()
  }

  protected fits(candidate: PlacementCandidate, widthPixels: number, heightPixels: number): boolean {
    const onScreen =
      candidate.maximumXPixels > 0 && candidate.minimumXPixels < widthPixels && candidate.maximumYPixels > 0 && candidate.minimumYPixels < heightPixels

    return onScreen && !candidate.hidden && (candidate.allowOverlap || !this.hitsPlaced(candidate))
  }

  /** Tries the anchor the label showed with, then the others in order; stays at the first tried when none fits. */
  protected placeAnchors(candidate: PlacementCandidate, fade: SymbolFade, widthPixels: number, heightPixels: number): boolean {
    const count = candidate.anchorShifts!.length / 2
    const preferred = fade.opacity > 0 && fade.anchorIndex < count ? fade.anchorIndex : 0

    for (let attempt = -1; attempt < count; attempt++) {
      if (attempt === preferred) continue

      const anchor = attempt === -1 ? preferred : attempt

      moveToAnchor(candidate, anchor)
      if (this.fits(candidate, widthPixels, heightPixels)) {
        fade.anchorIndex = anchor

        return true
      }
    }

    moveToAnchor(candidate, preferred)

    return false
  }

  /** @hot */
  protected hitsPlaced(candidate: PlacementCandidate): boolean {
    const { boxes } = candidate

    if (boxes === null) {
      this.takeBounds(candidate)

      return this.grid.hits()
    }

    for (let index = 0; index < boxes.length; index += 4) {
      this.takeBox(boxes, index)
      if (this.grid.hits()) return true
    }

    return false
  }

  /** @hot */
  protected insertBoxes(candidate: PlacementCandidate): void {
    const { boxes } = candidate

    if (boxes === null) {
      this.takeBounds(candidate)
      this.grid.insert()

      return
    }

    for (let index = 0; index < boxes.length; index += 4) {
      this.takeBox(boxes, index)
      this.grid.insert()
    }
  }

  /** Hands a candidate's bounds to the grid. @hot */
  protected takeBounds(candidate: PlacementCandidate): void {
    const { box } = this.grid

    box[0] = candidate.minimumXPixels
    box[1] = candidate.minimumYPixels
    box[2] = candidate.maximumXPixels
    box[3] = candidate.maximumYPixels
  }

  /** Hands the box at `index` of a candidate's `boxes` to the grid. @hot */
  protected takeBox(boxes: ArrayLike<number>, index: number): void {
    const { box } = this.grid

    for (let side = 0; side < 4; side++) box[side] = boxes[index + side]!
  }

  /** The nearest fade state of the same key within the tolerance, skipping those claimed in `placement`. */
  protected findFade(candidate: PlacementCandidate, placement = -1): SymbolFade | null {
    const list = this.fades.get(candidate.key)

    if (list === undefined) return null

    let best: SymbolFade | null = null
    let bestDistance = this.matchTolerancePixels

    for (const fade of list) {
      if (fade.claimedBy === placement) continue

      const distance = distanceBetween(fade, candidate)

      if (distance <= bestDistance) {
        best = fade
        bestDistance = distance
      }
    }

    return best
  }

  protected hasClaimedMatch(candidate: PlacementCandidate, placement: number): boolean {
    const list = this.fades.get(candidate.key)

    if (list === undefined) return false

    for (let index = 0; index < list.length; index++) {
      const fade = list[index]!

      if (fade.claimedBy === placement && distanceBetween(fade, candidate) <= this.matchTolerancePixels) return true
    }

    return false
  }

  protected createFade(candidate: PlacementCandidate): SymbolFade {
    const fade: SymbolFade = {
      key: candidate.key,
      xPixels: candidate.xPixels,
      yPixels: candidate.yPixels,
      opacity: 0,
      target: 0,
      claimedBy: -1,
      anchorIndex: candidate.anchorIndex,
    }
    let list = this.fades.get(candidate.key)

    if (list === undefined) this.fades.set(candidate.key, (list = []))

    list.push(fade)

    return fade
  }
}

/** Shifts a candidate's box from its current anchor to `anchor`. */
export const moveToAnchor = (candidate: PlacementCandidate, anchor: number): void => {
  const shifts = candidate.anchorShifts!
  const from = candidate.anchorIndex

  if (anchor === from) return

  const dx = (shifts[anchor * 2]! - shifts[from * 2]!) * candidate.anchorScale
  const dy = (shifts[anchor * 2 + 1]! - shifts[from * 2 + 1]!) * candidate.anchorScale

  candidate.anchorIndex = anchor
  const boxes = candidate.boxes

  if (boxes === null) {
    candidate.minimumXPixels += dx
    candidate.minimumYPixels += dy
    candidate.maximumXPixels += dx
    candidate.maximumYPixels += dy

    return
  }

  for (let index = candidate.anchorBoxStart; index < boxes.length; index += 4) {
    boxes[index] = boxes[index]! + dx
    boxes[index + 1] = boxes[index + 1]! + dy
    boxes[index + 2] = boxes[index + 2]! + dx
    boxes[index + 3] = boxes[index + 3]! + dy
  }

  boundBoxes(candidate)
}

/** Sets a candidate's box to the bounds of its `boxes`. */
export const boundBoxes = (candidate: PlacementCandidate): void => {
  const boxes = candidate.boxes!
  let minimumX = Infinity
  let minimumY = Infinity
  let maximumX = -Infinity
  let maximumY = -Infinity

  for (let index = 0; index < boxes.length; index += 4) {
    minimumX = Math.min(minimumX, boxes[index]!)
    minimumY = Math.min(minimumY, boxes[index + 1]!)
    maximumX = Math.max(maximumX, boxes[index + 2]!)
    maximumY = Math.max(maximumY, boxes[index + 3]!)
  }

  candidate.minimumXPixels = minimumX
  candidate.minimumYPixels = minimumY
  candidate.maximumXPixels = maximumX
  candidate.maximumYPixels = maximumY
}

/** Pixels between two labels' anchors. Not `Math.hypot`: that allocates on every call. */
const distanceBetween = (first: { xPixels: number; yPixels: number }, second: { xPixels: number; yPixels: number }): number => {
  const dx = first.xPixels - second.xPixels
  const dy = first.yPixels - second.yPixels

  return Math.sqrt(dx * dx + dy * dy)
}

/** Placement order: see `place`. A hidden label (fading out) goes after the rest, so the same label from another tile that fits takes its fade. */
const compareCandidates = (left: PlacementCandidate, right: PlacementCandidate): number => {
  return (
    right.layerIndex - left.layerIndex ||
    left.sortKey - right.sortKey ||
    Number(left.hidden) - Number(right.hidden) ||
    visibleRank(right.match) - visibleRank(left.match) ||
    left.order - right.order ||
    left.xPixels - right.xPixels ||
    left.yPixels - right.yPixels ||
    compareKeys(left.key, right.key)
  )
}

/** Last tie-break: `order` repeats for a tile with 1,024 labels or more, and a heapsort, unlike `Array.sort`, does not keep ties in input order. */
const compareKeys = (left: string, right: string): number => {
  return left < right ? -1 : left > right ? 1 : 0
}

const visibleRank = (fade: SymbolFade | null): number => {
  return fade !== null && fade.opacity > 0 ? 1 : 0
}
