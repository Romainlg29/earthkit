import type { LocalPoint } from '../localFrame.js'

/** A longitude, latitude and height. */
export type GeographicPoint = [longitude: number, latitude: number, height: number]

/** A face ready to triangulate: its rings' positions (longitudes unwrapped near the frame's) and points in the frame. */
export interface PreparedFace {
  rings: GeographicPoint[][]
  local: LocalPoint[][]
  /** Newell's normal of its exterior ring: its length is twice the face's area. */
  normal: LocalPoint
}

/** A basis of a face's plane, (uAxis, vAxis, normal) right-handed: counter-clockwise in (u, v) is counter-clockwise seen from the normal. */
export interface PlaneBasis {
  normal: LocalPoint
  uAxis: LocalPoint
  vAxis: LocalPoint
}

/**
 * The points of a face being triangulated: each in the frame and in the plane's (u, v), with where its rings and holes start.
 *
 * @internal
 */
export class FacePoints {
  readonly positions: GeographicPoint[] = []
  readonly points: LocalPoint[] = []
  readonly flat: number[] = []
  readonly holes: number[] = []
  readonly ringStarts: number[] = []

  constructor(readonly basis: PlaneBasis) {}

  push(geographic: GeographicPoint, local: LocalPoint): void {
    const { uAxis, vAxis } = this.basis

    this.positions.push(geographic)
    this.points.push(local)
    this.flat.push(local[0] * uAxis[0] + local[1] * uAxis[1] + local[2] * uAxis[2], local[0] * vAxis[0] + local[1] * vAxis[1] + local[2] * vAxis[2])
  }

  /** An inner point: triangulated as a hole of its own. */
  pushHole(geographic: GeographicPoint, local: LocalPoint): void {
    this.holes.push(this.positions.length)
    this.push(geographic, local)
  }
}
