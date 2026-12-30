/**
 * Boxes over runs of a long ring's positions, so cutting a tile passes over the runs that cannot touch it instead of
 * reading every position of a coastline, or of one in view whose detail the zoom drops. Costs five values per run.
 */

/** Segments per run. */
const RUN_SEGMENTS = 64

/** A run's segments, in values of the projected coordinates (three per position). */
export const RUN_VALUES = RUN_SEGMENTS * 3

/** Per run: minimum x, minimum y, maximum x, maximum y, and the largest weight of the positions between its ends. */
const BOX_VALUES = 5

/** Shorter rings are read whole. */
export const LONG_RING_POSITIONS = RUN_SEGMENTS * 4

/** A ring's run boxes, and the tile and zoom tolerance they are tested against (minimum x, minimum y, maximum x, maximum y). */
export interface Runs {
  boxes: Int32Array | Float64Array
  window: readonly [number, number, number, number]
  tolerance: number
}

/** The box of each run of the positions `start` to `end`, the first position of the next run included. */
export const boxRuns = (
  coordinates: Int32Array | Float64Array,
  start: number,
  end: number,
  Values: Int32ArrayConstructor | Float64ArrayConstructor,
): Int32Array | Float64Array => {
  const count = Math.ceil((end - start - 1) / RUN_SEGMENTS)
  const boxes = new Values(count * BOX_VALUES)

  for (let run = 0; run < count; run++) {
    const first = start + run * RUN_SEGMENTS

    boxRun(coordinates, first * 3, Math.min(first + RUN_SEGMENTS, end - 1) * 3, boxes.subarray(run * BOX_VALUES, (run + 1) * BOX_VALUES))
  }

  return boxes
}

const boxRun = (coordinates: Int32Array | Float64Array, first: number, last: number, box: Int32Array | Float64Array): void => {
  box[0] = box[2] = coordinates[first]!
  box[1] = box[3] = coordinates[first + 1]!

  for (let at = first + 3; at <= last; at += 3) {
    box[0] = Math.min(box[0]!, coordinates[at]!)
    box[1] = Math.min(box[1]!, coordinates[at + 1]!)
    box[2] = Math.max(box[2]!, coordinates[at]!)
    box[3] = Math.max(box[3]!, coordinates[at + 1]!)

    if (at < last) box[4] = Math.max(box[4]!, coordinates[at + 2]!)
  }
}

/**
 * Whether a run's chord gives the same tile as the run: the run lies wholly beyond one side of the window, or wholly
 * inside it with no position between its ends heavy enough for the zoom to keep.
 *
 * @hot
 */
export const isChordEnough = ({ boxes, window, tolerance }: Runs, run: number): boolean => {
  const at = run * BOX_VALUES
  const minimumX = boxes[at]!
  const minimumY = boxes[at + 1]!
  const maximumX = boxes[at + 2]!
  const maximumY = boxes[at + 3]!

  if (maximumX < window[0] || minimumX > window[2] || maximumY < window[1] || minimumY > window[3]) return true

  // Without a tolerance every position is kept, whatever its weight
  if (tolerance === 0 || boxes[at + 4]! > tolerance) return false

  return minimumX >= window[0] && minimumY >= window[1] && maximumX <= window[2] && maximumY <= window[3]
}
