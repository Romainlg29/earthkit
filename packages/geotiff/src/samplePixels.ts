import type { TilePlan } from './tilePlan.js'

/** A window of one of the file's images, as colours. */
export interface PixelWindow {
  /** RGBA bytes, not premultiplied, row by row from the top. */
  colors: Uint8ClampedArray
  /** The window's first column and row, and its size, in pixels of its image. */
  left: number
  top: number
  width: number
  height: number
  /** Size of the image the window is from, and pixels of it per pixel of the full-size one. */
  imageWidth: number
  imageHeight: number
  scaleX: number
  scaleY: number
  resampling: 'linear' | 'nearest'
}

/** What `samplePixels` last read, so it returns nothing: red, green and blue weighted by alpha, then alpha, all summed. */
const sums = new Float64Array(4)

/** Adds the colour at a column and row, by its weight. @hot */
const accumulate = (window: PixelWindow, column: number, row: number, weight: number): void => {
  const x = Math.min(Math.max(column, 0), window.width - 1)
  const y = Math.min(Math.max(row, 0), window.height - 1)
  const index = (y * window.width + x) * 4
  const alpha = window.colors[index + 3]! * weight

  sums[0] = sums[0]! + window.colors[index]! * alpha
  sums[1] = sums[1]! + window.colors[index + 1]! * alpha
  sums[2] = sums[2]! + window.colors[index + 2]! * alpha
  sums[3] = sums[3]! + alpha
}

/** Reads the window at a position in pixels of its image into `sums`. @hot */
const readAt = (window: PixelWindow, x: number, y: number): void => {
  sums.fill(0)
  if (window.resampling === 'nearest') {
    accumulate(window, Math.floor(x) - window.left, Math.floor(y) - window.top, 1)

    return
  }

  // A pixel's colour is the one at its centre.
  const column = Math.floor(x - 0.5)
  const row = Math.floor(y - 0.5)
  const right = x - 0.5 - column
  const down = y - 0.5 - row

  accumulate(window, column - window.left, row - window.top, (1 - right) * (1 - down))
  accumulate(window, column + 1 - window.left, row - window.top, right * (1 - down))
  accumulate(window, column - window.left, row + 1 - window.top, (1 - right) * down)
  accumulate(window, column + 1 - window.left, row + 1 - window.top, right * down)
}

/** A column of the file, taken from its other end when it lies a turn of the Earth away. @hot */
const turnIntoFile = (x: number, imageWidth: number, turn: number): number => {
  if (turn === 0) return x

  if (x < 0) return x + turn

  return x > imageWidth ? x - turn : x
}

/** Writes one row of the square tile: `fromX`… walk the grid's row, interpolated between the two lines of points around it. @hot */
const sampleRow = (window: PixelWindow, plan: TilePlan, target: Uint8ClampedArray, row: number): void => {
  const size = Math.sqrt(target.length / 4)
  const { gridSize, positions } = plan
  const cells = gridSize - 1
  const alongY = ((row + 0.5) / size) * cells
  const cellY = Math.min(Math.floor(alongY), cells - 1)
  const down = alongY - cellY
  // Bottom row first: textures are not flipped at upload.
  let output = (size - 1 - row) * size * 4

  for (let column = 0; column < size; column++, output += 4) {
    const alongX = ((column + 0.5) / size) * cells
    const cellX = Math.min(Math.floor(alongX), cells - 1)
    const right = alongX - cellX
    const upper = (cellY * gridSize + cellX) * 2
    const lower = upper + gridSize * 2
    const turned =
      ((positions[upper]! * (1 - right) + positions[upper + 2]! * right) * (1 - down) +
        (positions[lower]! * (1 - right) + positions[lower + 2]! * right) * down) *
      window.scaleX
    const y =
      ((positions[upper + 1]! * (1 - right) + positions[upper + 3]! * right) * (1 - down) +
        (positions[lower + 1]! * (1 - right) + positions[lower + 3]! * right) * down) *
      window.scaleY

    const x = turnIntoFile(turned, window.imageWidth, plan.turnColumns * window.scaleX)

    // Written so that NaN, a point the projection does not reach, is outside.
    if (!(x >= 0 && y >= 0 && x <= window.imageWidth && y <= window.imageHeight)) continue

    readAt(window, x, y)

    const alpha = sums[3]!

    if (alpha <= 0) continue

    target[output] = sums[0]! / alpha
    target[output + 1] = sums[1]! / alpha
    target[output + 2] = sums[2]! / alpha
    target[output + 3] = alpha
  }
}

/**
 * The tile's RGBA bytes, southern row first; clear where the file has nothing.
 *
 * @internal
 */
export const samplePixels = (window: PixelWindow, plan: TilePlan, size: number): Uint8ClampedArray<ArrayBuffer> => {
  const target = new Uint8ClampedArray(size * size * 4)

  for (let row = 0; row < size; row++) sampleRow(window, plan, target, row)

  return target
}
