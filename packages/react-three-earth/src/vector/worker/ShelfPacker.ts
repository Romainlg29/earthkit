/** The width of the glyph and image atlases, in pixels. */
export const ATLAS_WIDTH = 1024
/** The height an atlas grows to at most, in pixels. */
export const ATLAS_MAXIMUM_HEIGHT = 4096

/**
 * Packs rectangles into an atlas in shelves, for the glyph and image atlases. The atlas only grows (in height): placed
 * rectangles never move, so meshes made earlier stay valid.
 */
export abstract class ShelfPacker {
  readonly width = ATLAS_WIDTH
  height: number
  protected readonly shelves: Array<{ y: number; height: number; x: number }> = []
  /** The atlas grew since its last update was taken (or none was). */
  protected sizeChanged = true
  protected warnedFull = false

  constructor(height: number) {
    this.height = height
  }

  /** The top-left of a free rectangle, on the lowest shelf that fits it or a new one; null when the atlas is full. */
  protected allocate(width: number, height: number): { x: number; y: number } | null {
    if (width > this.width) return null

    let best: (typeof this.shelves)[number] | null = null

    for (const shelf of this.shelves) {
      const fits = shelf.height >= height && shelf.height <= height * 1.5 && this.width - shelf.x >= width

      if (fits && (best === null || shelf.height < best.height)) best = shelf
    }

    best ??= this.addShelf(height)
    if (best === null) return null

    const position = { x: best.x, y: best.y }

    best.x += width

    return position
  }

  /** A new shelf under the last one, the atlas made higher for it; null when it cannot be. */
  protected addShelf(height: number): (typeof this.shelves)[number] | null {
    const last = this.shelves.at(-1)
    const top = last === undefined ? 0 : last.y + last.height

    if (top + height > ATLAS_MAXIMUM_HEIGHT) return null

    while (top + height > this.height) {
      this.height *= 2
      this.sizeChanged = true
    }

    const shelf = { y: top, height, x: 0 }

    this.shelves.push(shelf)

    return shelf
  }
}
