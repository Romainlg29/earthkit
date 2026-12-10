import type { LocalFrame, LocalPoint } from '../localFrame.js'
import type { FacePoints, GeographicPoint, PlaneBasis, PreparedFace } from './solidTypes.js'

interface PlaneExtent {
  minimumU: number
  maximumU: number
  minimumV: number
  maximumV: number
}

const exteriorExtent = (flat: readonly number[], exteriorEnd: number): PlaneExtent => {
  const extent = { minimumU: Infinity, maximumU: -Infinity, minimumV: Infinity, maximumV: -Infinity }

  for (let index = 0; index < exteriorEnd; index++) {
    extent.minimumU = Math.min(extent.minimumU, flat[index * 2]!)
    extent.maximumU = Math.max(extent.maximumU, flat[index * 2]!)
    extent.minimumV = Math.min(extent.minimumV, flat[index * 2 + 1]!)
    extent.maximumV = Math.max(extent.maximumV, flat[index * 2 + 1]!)
  }

  return extent
}

/** The mean distance of the face's points along its normal from the frame's origin. */
const meanNormalOffset = (face: PreparedFace, normal: LocalPoint): number => {
  let offset = 0

  for (const ring of face.local) for (const point of ring) offset += point[0] * normal[0] + point[1] * normal[1] + point[2] * normal[2]

  return offset / face.local.reduce((count, ring) => count + ring.length, 0)
}

/** Whether a point of the plane is inside the rings (even-odd) and at least √`marginSquared` from all their edges. */
const insideRings = (x: number, y: number, { flat, ringStarts }: FacePoints, marginSquared: number): boolean => {
  let inside = false

  for (let ring = 0; ring + 1 < ringStarts.length; ring++) {
    const start = ringStarts[ring]!
    const end = ringStarts[ring + 1]!

    for (let index = start, previous = end - 1; index < end; previous = index++) {
      const ax = flat[index * 2]!
      const ay = flat[index * 2 + 1]!
      const bx = flat[previous * 2]!
      const by = flat[previous * 2 + 1]!

      if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside

      const dx = bx - ax
      const dy = by - ay
      const along = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)))

      if ((x - ax - along * dx) ** 2 + (y - ay - along * dy) ** 2 < marginSquared) return false
    }
  }

  return inside
}

/** Sums for the normal equations of altitude = a + b·u + c·v, over the face's vertices. */
interface FitSums {
  count: number
  su: number
  sv: number
  suu: number
  suv: number
  svv: number
  sh: number
  suh: number
  svh: number
}

const fitSums = (face: PreparedFace, { uAxis, vAxis }: PlaneBasis): FitSums => {
  const sums: FitSums = { count: 0, su: 0, sv: 0, suu: 0, suv: 0, svv: 0, sh: 0, suh: 0, svh: 0 }

  for (let ringIndex = 0; ringIndex < face.rings.length; ringIndex++) {
    const ring = face.rings[ringIndex]!

    for (let index = 0; index < ring.length; index++) {
      const local = face.local[ringIndex]![index]!
      const pointU = local[0] * uAxis[0] + local[1] * uAxis[1] + local[2] * uAxis[2]
      const pointV = local[0] * vAxis[0] + local[1] * vAxis[1] + local[2] * vAxis[2]
      const height = ring[index]![2]

      sums.count++
      sums.su += pointU
      sums.sv += pointV
      sums.suu += pointU * pointU
      sums.suv += pointU * pointV
      sums.svv += pointV * pointV
      sums.sh += height
      sums.suh += pointU * height
      sums.svh += pointV * height
    }
  }

  return sums
}

/** The altitude over a face's plane that best fits its vertices (least squares), as a function of (u, v). */
const altitudeFit = (face: PreparedFace, basis: PlaneBasis): ((pointU: number, pointV: number) => number) => {
  const { count, su, sv, suu, suv, svv, sh, suh, svh } = fitSums(face, basis)
  const mean = sh / count
  // Centred, so the system stays well conditioned far from the frame's origin.
  const meanU = su / count
  const meanV = sv / count
  const cuu = suu / count - meanU * meanU
  const cuv = suv / count - meanU * meanV
  const cvv = svv / count - meanV * meanV
  const cuh = suh / count - meanU * mean
  const cvh = svh / count - meanV * mean
  const determinant = cuu * cvv - cuv * cuv

  if (!(Math.abs(determinant) > 1e-12 * (cuu * cvv + 1e-30))) return () => mean

  const slopeU = (cuh * cvv - cvh * cuv) / determinant
  const slopeV = (cvh * cuu - cuh * cuv) / determinant

  return (pointU, pointV) => mean + slopeU * (pointU - meanU) + slopeV * (pointV - meanV)
}

/**
 * Adds points inside a face, on a grid `spacing` wide in its plane, at least half that from its edges: each where the
 * plane meets the grid, at the altitude that best fits the face's vertices (exact for a level face).
 *
 * @internal
 */
export const addInnerPoints = (face: PreparedFace, facePoints: FacePoints, frame: LocalFrame, spacing: number): void => {
  const { basis, flat, ringStarts } = facePoints
  const { normal, uAxis, vAxis } = basis
  const { minimumU, maximumU, minimumV, maximumV } = exteriorExtent(flat, ringStarts[1]!)
  const columns = Math.floor((maximumU - minimumU) / spacing)
  const rows = Math.floor((maximumV - minimumV) / spacing)

  if (columns < 1 || rows < 1) return

  const altitude = altitudeFit(face, basis)
  const offset = meanNormalOffset(face, normal)
  const margin = (spacing / 2) ** 2
  const middleU = (minimumU + maximumU) / 2
  const middleV = (minimumV + maximumV) / 2

  for (let column = 0; column < columns; column++) {
    const pointU = middleU + (column - (columns - 1) / 2) * spacing

    for (let row = 0; row < rows; row++) {
      const pointV = middleV + (row - (rows - 1) / 2) * spacing

      if (!insideRings(pointU, pointV, facePoints, margin)) continue

      const [longitude, latitude] = frame.toGeographic(
        pointU * uAxis[0] + pointV * vAxis[0] + offset * normal[0],
        pointU * uAxis[1] + pointV * vAxis[1] + offset * normal[1],
        pointU * uAxis[2] + pointV * vAxis[2] + offset * normal[2],
      )
      const geographic: GeographicPoint = [longitude, latitude, altitude(pointU, pointV)]

      facePoints.pushHole(geographic, frame.toLocal(...geographic))
    }
  }
}
