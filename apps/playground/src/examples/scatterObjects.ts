import type { BufferGeometry } from 'three'
import { BufferAttribute, Color, ConeGeometry, CylinderGeometry, IcosahedronGeometry } from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'

import { hashIntegers } from '@earthkit/scatter/placement'

/**
 * The example's own objects for `@earthkit/scatter` (which ships none): low-poly and flat-shaded, a few dozen triangles
 * each, standing on y = 0 with +y up and sized in metres, with their colours in a `color` attribute.
 */
export type ExampleObject = 'conifer' | 'conifer far' | 'broadleaf' | 'rock'

/** One of the example's objects, as a new geometry. */
export const createExampleGeometry = (kind: ExampleObject): BufferGeometry => {
  switch (kind) {
    case 'conifer':
      return createConiferGeometry()
    case 'conifer far':
      return createFarConiferGeometry()
    case 'broadleaf':
      return createBroadleafGeometry()
    case 'rock':
      return createRockGeometry()
  }
}

const TRUNK_COLOR = new Color(0x5a3d26)

/** A spruce about 9 m high: a trunk under two stacked cones. */
const createConiferGeometry = (): BufferGeometry => {
  const trunk = new CylinderGeometry(0.18, 0.3, 2.4, 5, 1).translate(0, 1.2, 0)
  const lower = new ConeGeometry(2.2, 4.6, 7, 1).translate(0, 4.1, 0)
  const upper = new ConeGeometry(1.5, 3.8, 7, 1).translate(0, 6.9, 0)

  return mergeColored([
    [trunk, TRUNK_COLOR],
    [lower, new Color(0x1f4a2a)],
    [upper, new Color(0x2a5a31)],
  ])
}

/** The spruce's level of detail for afar: one cone over a stub of trunk, 14 triangles instead of about 50. */
const createFarConiferGeometry = (): BufferGeometry => {
  const trunk = new CylinderGeometry(0.3, 0.3, 2.4, 3, 1, true).translate(0, 1.2, 0)
  const crown = new ConeGeometry(2.1, 7.6, 4, 1, true).translate(0, 5.6, 0)

  return mergeColored([
    [trunk, TRUNK_COLOR],
    [crown, new Color(0x244f2d)],
  ])
}

/** A broadleaf tree about 8 m high: a trunk under a lumpy crown. */
const createBroadleafGeometry = (): BufferGeometry => {
  const trunk = new CylinderGeometry(0.22, 0.35, 3.2, 5, 1).translate(0, 1.6, 0)
  const crown = new IcosahedronGeometry(2.6, 1)

  displace(crown, 0.35, 7)
  crown.scale(1, 0.85, 1).translate(0, 5.4, 0)

  return mergeColored([
    [trunk, TRUNK_COLOR],
    [crown, new Color(0x3d6b2a)],
  ])
}

/** A boulder about 1.5 m across, sunk a little into the ground so it sits on slopes. */
const createRockGeometry = (): BufferGeometry => {
  const rock = new IcosahedronGeometry(0.8, 1)

  displace(rock, 0.3, 3)
  rock.scale(1.1, 0.65, 0.9).translate(0, 0.2, 0)

  return mergeColored([[rock, new Color(0x77736b)]])
}

/** Moves each vertex along its direction from the centre by a hashed amount, the same for vertices at one place. */
const displace = (geometry: BufferGeometry, amount: number, seed: number): void => {
  const positions = geometry.getAttribute('position') as BufferAttribute

  for (let index = 0; index < positions.count; index++) {
    const x = positions.getX(index)
    const y = positions.getY(index)
    const z = positions.getZ(index)
    // Keyed on the rounded position, so the vertices a non-indexed polyhedron repeats move together and it stays closed.
    const random = hashIntegers(Math.round(x * 1000), Math.round(y * 1000), Math.round(z * 1000), seed) / 4_294_967_296
    const factor = 1 + (random - 0.5) * 2 * amount

    positions.setXYZ(index, x * factor, y * factor, z * factor)
  }
}

/** Merges parts, each painted one colour, into one non-indexed, flat-shaded geometry. */
const mergeColored = (parts: [BufferGeometry, Color][]): BufferGeometry => {
  const prepared = parts.map(([part, color]) => {
    const flat = part.index === null ? part : part.toNonIndexed()

    flat.deleteAttribute('uv')
    flat.deleteAttribute('normal')
    const count = flat.getAttribute('position').count
    const colors = new Float32Array(count * 3)

    for (let index = 0; index < count; index++) color.toArray(colors, index * 3)

    flat.setAttribute('color', new BufferAttribute(colors, 3))

    return flat
  })
  const merged = mergeGeometries(prepared)

  for (const [part] of parts) part.dispose()

  for (const part of prepared) part.dispose()

  if (merged === null) throw new Error('ScatterExample: could not merge the object parts.')

  merged.computeVertexNormals()
  merged.computeBoundingSphere()

  return merged
}
