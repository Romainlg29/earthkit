/** geojson-vt's Douglas-Peucker weights (ISC, Mapbox): see THIRD_PARTY_NOTICES.md. */

/** The weight of a position no zoom drops: a ring's ends and the points a clip adds. */
export const KEEP = 2147483647

const squaredSegmentDistance = (coordinates: Int32Array | Float64Array, at: number, first: number, last: number): number => {
  let x = coordinates[first]!
  let y = coordinates[first + 1]!
  let dx = coordinates[last]! - x
  let dy = coordinates[last + 1]! - y

  if (dx !== 0 || dy !== 0) {
    const along = ((coordinates[at]! - x) * dx + (coordinates[at + 1]! - y) * dy) / (dx * dx + dy * dy)

    if (along > 1) {
      x = coordinates[last]!
      y = coordinates[last + 1]!
    } else if (along > 0) {
      x += dx * along
      y += dy * along
    }
  }

  dx = coordinates[at]! - x
  dy = coordinates[at + 1]! - y

  return dx * dx + dy * dy
}

/** Writes each kept position's weight (its distance) into its third slot; `first` and `last` index triples. */
export const simplifyRing = (coordinates: Int32Array | Float64Array, first: number, last: number, squaredTolerance: number): void => {
  const middle = first + ((last - first) >> 1)
  let farthest = squaredTolerance
  let closestToMiddle = last - first
  let found = -1

  for (let at = first + 3; at < last; at += 3) {
    const distance = squaredSegmentDistance(coordinates, at, first, last)

    if (distance > farthest) {
      found = at
      farthest = distance
    } else if (distance === farthest) {
      // A pivot near the middle keeps the recursion shallow on degenerate lines
      const toMiddle = Math.abs(at - middle)

      if (toMiddle < closestToMiddle) {
        found = at
        closestToMiddle = toMiddle
      }
    }
  }

  if (farthest <= squaredTolerance) return

  if (found - first > 3) simplifyRing(coordinates, first, found, squaredTolerance)

  coordinates[found + 2] = Math.min(Math.sqrt(farthest), KEEP)

  if (last - found > 3) simplifyRing(coordinates, found, last, squaredTolerance)
}
