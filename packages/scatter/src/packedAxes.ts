import { abs, dot, float, floatBitsToUint, max, normalize, packSnorm2x16, select, uintBitsToFloat, unpackSnorm2x16, uvec4, vec2, vec3 } from 'three/tsl'
import type { Node } from 'three/webgpu'

// An impostor's axes per object, in 16 bytes: its +x, +y and +z axes (unit), each as octahedral coordinates in two
// signed 16-bit numbers (within 0.005 degrees), then its scale (its +y axis' length) as a 32-bit float.

const floatValue = new Float32Array(1)
const floatBits = new Uint32Array(floatValue.buffer)

const packSnorm = (value: number): number => Math.round(Math.min(1, Math.max(-1, value)) * 32767) & 0xffff

const signNotZero = (value: number): number => (value >= 0 ? 1 : -1)

/** A direction (of any length; zero reads back as +z) as octahedral coordinates in two signed 16-bit numbers. */
const packDirection = (x: number, y: number, z: number): number => {
  const sum = Math.abs(x) + Math.abs(y) + Math.abs(z) || 1
  const right = x / sum
  const upward = y / sum
  const across = z >= 0 ? right : (1 - Math.abs(upward)) * signNotZero(right)
  const down = z >= 0 ? upward : (1 - Math.abs(right)) * signNotZero(upward)

  return (packSnorm(across) | (packSnorm(down) << 16)) >>> 0
}

/**
 * Internal: per object, its axes and scale packed in four unsigned integers, from its matrix (16 numbers each).
 * @internal
 */
export const packObjectAxes = (matrices: Float32Array): Uint32Array => {
  const count = matrices.length / 16
  const packed = new Uint32Array(count * 4)

  for (let index = 0; index < count; index++) {
    const start = index * 16

    for (let axis = 0; axis < 3; axis++) {
      const column = start + axis * 4

      packed[index * 4 + axis] = packDirection(matrices[column]!, matrices[column + 1]!, matrices[column + 2]!)
    }

    floatValue[0] = Math.hypot(matrices[start + 4]!, matrices[start + 5]!, matrices[start + 6]!)
    packed[index * 4 + 3] = floatBits[0]!
  }

  return packed
}

const signs = (value: Node<'vec2'>): Node<'vec2'> =>
  vec2(select(value.x.greaterThanEqual(0), 1, -1), select(value.y.greaterThanEqual(0), 1, -1)) as Node<'vec2'>

const packDirectionNode = (direction: Node<'vec3'>): Node<'uint'> => {
  const sum = max(dot(abs(direction), vec3(1)), 1e-30)
  const flat = direction.xy.div(sum) as Node<'vec2'>
  const folded = vec2(1).sub(abs(flat.yx)).mul(signs(flat))

  return packSnorm2x16(select(direction.z.greaterThanEqual(0), flat, folded) as Node<'vec2'>) as unknown as Node<'uint'>
}

const unpackDirectionNode = (packed: Node<'uint'>): Node<'vec3'> => {
  const flat = unpackSnorm2x16(packed) as unknown as Node<'vec2'>
  const z = float(1).sub(abs(flat.x)).sub(abs(flat.y))
  const fold = max(z.negate(), 0)

  return normalize(vec3(flat.sub(signs(flat).mul(fold)), z)) as Node<'vec3'>
}

/**
 * Internal: `packObjectAxes` in a shader, from an object's three axes (its matrix's columns).
 * @internal
 */
export const packAxesNode = (x: Node<'vec3'>, y: Node<'vec3'>, z: Node<'vec3'>): Node<'uvec4'> => {
  return uvec4(
    packDirectionNode(x),
    packDirectionNode(y),
    packDirectionNode(z),
    floatBitsToUint(y.length() as Node<'float'>) as unknown as Node<'uint'>,
  ) as unknown as Node<'uvec4'>
}

/**
 * Internal: an object's axes (unit) and scale from the numbers `packObjectAxes` or `packAxesNode` wrote.
 * @internal
 */
export const unpackAxesNode = (packed: Node<'uvec4'>): { x: Node<'vec3'>; y: Node<'vec3'>; z: Node<'vec3'>; scale: Node<'float'> } => {
  return {
    x: unpackDirectionNode(packed.x),
    y: unpackDirectionNode(packed.y),
    z: unpackDirectionNode(packed.z),
    scale: uintBitsToFloat(packed.w) as unknown as Node<'float'>,
  }
}
