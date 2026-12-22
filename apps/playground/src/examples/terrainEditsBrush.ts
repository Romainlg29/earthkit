import type { LocalPointMeters, TerrainHeightDeltaEdit } from '@earthkit/globe'

export const BRUSH_RADIUS_METERS = 150
export const BRUSH_HEIGHT_METERS = 25
/** Half the side of the square the brush works in, around the site: one delta grid holds every stroke. */
export const WORK_AREA_HALF_SIDE_METERS = 2000

const BRUSH_SPACING_METERS = 15
const WORK_AREA_SIDE = Math.ceil((2 * WORK_AREA_HALF_SIDE_METERS) / BRUSH_SPACING_METERS) + 1

/** The grid lines a stroke centred at `centerMeters` reaches along one axis, short of the outer ring, which stays 0. */
const linesReached = (centerMeters: number): [first: number, last: number] => [
  Math.max(1, Math.floor((centerMeters - BRUSH_RADIUS_METERS + WORK_AREA_HALF_SIDE_METERS) / BRUSH_SPACING_METERS)),
  Math.min(WORK_AREA_SIDE - 2, Math.ceil((centerMeters + BRUSH_RADIUS_METERS + WORK_AREA_HALF_SIDE_METERS) / BRUSH_SPACING_METERS)),
]

/** Adds a round stroke, `(1 − r²)²` over the brush radius, to the work area's deltas and returns them as a new array. */
export const addBrushStroke = (deltasMeters: Float32Array | null, { eastMeters, northMeters }: LocalPointMeters, heightMeters: number): Float32Array => {
  const next = deltasMeters === null ? new Float32Array(WORK_AREA_SIDE * WORK_AREA_SIDE) : Float32Array.from(deltasMeters)
  const [firstColumn, lastColumn] = linesReached(eastMeters)
  const [firstRow, lastRow] = linesReached(northMeters)

  for (let row = firstRow; row <= lastRow; row++) {
    for (let column = firstColumn; column <= lastColumn; column++) {
      const east = column * BRUSH_SPACING_METERS - WORK_AREA_HALF_SIDE_METERS - eastMeters
      const north = row * BRUSH_SPACING_METERS - WORK_AREA_HALF_SIDE_METERS - northMeters
      const radiusSquared = (east * east + north * north) / (BRUSH_RADIUS_METERS * BRUSH_RADIUS_METERS)

      if (radiusSquared < 1) next[row * WORK_AREA_SIDE + column]! += heightMeters * (1 - radiusSquared) ** 2
    }
  }

  return next
}

/** The strokes as one terrain edit: its cost stays flat however many strokes there are. */
export const brushEdit = (deltasMeters: Float32Array): TerrainHeightDeltaEdit => ({
  type: 'heightDeltas',
  southWest: [-WORK_AREA_HALF_SIDE_METERS, -WORK_AREA_HALF_SIDE_METERS],
  spacingMeters: BRUSH_SPACING_METERS,
  columns: WORK_AREA_SIDE,
  rows: WORK_AREA_SIDE,
  deltasMeters,
})
