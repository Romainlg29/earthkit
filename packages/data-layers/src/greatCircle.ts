import type { LayerPosition } from './LineLayer.js'

const DEGREES = Math.PI / 180

/** A point on a great circle, written by `readGreatCircle`. */
export interface GreatCirclePoint {
  longitudeDegrees: number
  latitudeDegrees: number
}

/** The great circle through two positions, ready to be read many times. */
export interface GreatCircle {
  /** The angle between the ends, in radians. */
  readonly angle: number
  /** The first end's direction, and the direction along the circle there. */
  readonly start: readonly [number, number, number]
  readonly along: readonly [number, number, number]
}

const direction = (longitudeDegrees: number, latitudeDegrees: number): [number, number, number] => {
  const longitude = longitudeDegrees * DEGREES
  const latitude = latitudeDegrees * DEGREES

  return [Math.cos(latitude) * Math.cos(longitude), Math.cos(latitude) * Math.sin(longitude), Math.sin(latitude)]
}

const dot = (first: readonly number[], second: readonly number[]): number => first[0]! * second[0]! + first[1]! * second[1]! + first[2]! * second[2]!

/**
 * The shortest way round between two positions. Between opposite ends of the Earth, one of the many: over a pole.
 *
 * @internal
 */
export const createGreatCircle = (from: LayerPosition, to: LayerPosition): GreatCircle => {
  const start = direction(from[0], from[1])
  const end = direction(to[0], to[1])
  const cosine = Math.min(Math.max(dot(start, end), -1), 1)
  let along: [number, number, number] = [end[0] - start[0] * cosine, end[1] - start[1] * cosine, end[2] - start[2] * cosine]
  let length = Math.hypot(...along)

  if (length < 1e-9) {
    const longitude = from[0] * DEGREES
    const latitude = from[1] * DEGREES

    along = [-Math.sin(latitude) * Math.cos(longitude), -Math.sin(latitude) * Math.sin(longitude), Math.cos(latitude)]
    length = 1
  }

  return { angle: Math.acos(cosine), start, along: [along[0] / length, along[1] / length, along[2] / length] }
}

/**
 * The point a share (0 to 1) of the way along.
 *
 * @internal
 */
export const readGreatCircle = ({ angle, start, along }: GreatCircle, share: number, target: GreatCirclePoint): GreatCirclePoint => {
  const cosine = Math.cos(angle * share)
  const sine = Math.sin(angle * share)
  const x = start[0] * cosine + along[0] * sine
  const y = start[1] * cosine + along[1] * sine
  const z = start[2] * cosine + along[2] * sine

  target.longitudeDegrees = Math.atan2(y, x) / DEGREES
  target.latitudeDegrees = Math.atan2(z, Math.hypot(x, y)) / DEGREES

  return target
}
