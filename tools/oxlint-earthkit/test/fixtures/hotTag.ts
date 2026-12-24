import { useFrame } from '@react-three/fiber'

/** @hot */
export const tagged = (values: number[]): number[] => [values[0]]

export const untagged = (values: number[]): number[] => [values[0]]

/**
 * Describes a method.
 *
 * @hot
 */
export class Mover {
  /** @hot */
  update(values: Float32Array): void {
    const pair = { a: values[0] }
    values[1] = pair.a
  }

  cold(): number[] {
    return [1]
  }
}

export const Component = () => {
  useFrame(() => {
    const point = [1, 2]
    return point
  })
  const notHot = [1]
  return notHot
}

/** @hot */
export const slow = (x: number, y: number): number => Math.hypot(x, y)
