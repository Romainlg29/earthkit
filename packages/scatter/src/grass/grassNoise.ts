import { Data3DTexture, LinearFilter, RepeatWrapping, RGBAFormat, UnsignedByteType, Vector3 } from 'three'
import { float, texture3D, uniform, vec3 } from 'three/tsl'
import type { Node, UniformNode } from 'three/webgpu'

/** Texels along the noise's side. */
const NOISE_SIZE = 32
/** The side of a texel, metres, at the finest scale the meadow reads it: a tuft's patch. */
const NOISE_TEXEL_METERS = 3
/** How much wider the broad patches are than the fine ones: whole, so both repeat together. */
const BROAD_SCALE = 6

/** The noise repeats after this distance, metres, every scale together: positions are taken modulo it in 64-bit. */
export const GRASS_NOISE_PERIOD_METERS = NOISE_SIZE * NOISE_TEXEL_METERS * BROAD_SCALE

/** A small repeatable random sequence (mulberry32), 0 to 255. */
const createRandomByte = (seed: number): (() => number) => {
  let state = seed

  return () => {
    state = (state + 0x6d2b79f5) | 0
    let value = Math.imul(state ^ (state >>> 15), 1 | state)

    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value

    return ((value ^ (value >>> 14)) >>> 24) & 0xff
  }
}

/** Smooth random numbers on a repeating cube: three octaves of them, each spread to fill 0 to 255. */
const createNoiseTexture = (): Data3DTexture => {
  const size = NOISE_SIZE
  const data = new Uint8Array(size ** 3 * 4)
  const random = createRandomByte(0x51ed)

  for (let index = 0; index < data.length; index++) data[index] = random()

  // One box blur along each axis takes the edge off linear filtering's creases; the contrast is brought back below.
  for (const stride of [1, size, size * size]) {
    const source = data.slice()

    for (let texel = 0; texel < size ** 3; texel++) {
      const along = Math.floor(texel / stride) % size
      const next = texel + (along === size - 1 ? stride - stride * size : stride)

      for (let channel = 0; channel < 4; channel++) data[texel * 4 + channel] = (source[texel * 4 + channel]! + source[next * 4 + channel]!) / 2
    }
  }

  for (let index = 0; index < data.length; index++) data[index] = Math.min(Math.max((data[index]! - 127.5) * 2.2 + 127.5, 0), 255)

  const noise = new Data3DTexture(data, size, size, size)

  noise.name = 'GrassNoise'
  noise.format = RGBAFormat
  noise.type = UnsignedByteType
  noise.minFilter = LinearFilter
  noise.magFilter = LinearFilter
  noise.wrapS = RepeatWrapping
  noise.wrapT = RepeatWrapping
  noise.wrapR = RepeatWrapping
  noise.needsUpdate = true

  return noise
}

/** The remainder of a division, never negative. */
const modulo = (value: number, period: number): number => value - Math.floor(value / period) * period

/**
 * Internal: the meadow's patches and gusts, the same for the blades and for the ground seen from afar: noise fixed to the
 * Earth (read by ECEF position), so neither moves when the grass is laid from another place.
 * @internal
 */
export class GrassPattern {
  readonly texture = createNoiseTexture()
  /** The plane's anchor in ECEF, modulo the noise's period, metres. */
  protected readonly anchor: UniformNode<'vec3', Vector3> = uniform(new Vector3())
  protected readonly east: UniformNode<'vec3', Vector3> = uniform(new Vector3(1, 0, 0))
  protected readonly north: UniformNode<'vec3', Vector3> = uniform(new Vector3(0, 1, 0))
  /** How far the gusts have rolled upwind, ECEF metres modulo the period. */
  protected readonly gust: UniformNode<'vec3', Vector3> = uniform(new Vector3())

  /** Follows the plane the grass is laid on: its anchor and axes in ECEF. */
  lay(anchor: Vector3, east: Vector3, north: Vector3): void {
    const period = GRASS_NOISE_PERIOD_METERS

    this.anchor.value.set(modulo(anchor.x, period), modulo(anchor.y, period), modulo(anchor.z, period))
    this.east.value.copy(east)
    this.north.value.copy(north)
  }

  /** Rolls the gusts on by `meters` along (`east`, `north`), unit, on the plane. @hot */
  roll(meters: number, east: number, north: number): void {
    const period = GRASS_NOISE_PERIOD_METERS
    const { x, y, z } = this.gust.value
    const eastAxis = this.east.value
    const northAxis = this.north.value

    this.gust.value.set(
      modulo(x - (eastAxis.x * east + northAxis.x * north) * meters, period),
      modulo(y - (eastAxis.y * east + northAxis.y * north) * meters, period),
      modulo(z - (eastAxis.z * east + northAxis.z * north) * meters, period),
    )
  }

  /** The patches at a point of the plane (metres of the anchor): fine (x) and broad (y), 0 to 1. */
  patches(plane: Node<'vec2'>): Node<'vec2'> {
    const point = this.earthCentered(plane)
    const fine = this.sample(point.div(NOISE_SIZE * NOISE_TEXEL_METERS) as unknown as Node<'vec3'>).x
    const broad = this.sample(point.div(GRASS_NOISE_PERIOD_METERS) as unknown as Node<'vec3'>).y

    return vec3(fine, broad, 0).xy as unknown as Node<'vec2'>
  }

  /** How hard the wind gusts at a point of the plane now, 0 to 1: bands some twenty metres across, rolling downwind. */
  gusts(plane: Node<'vec2'>): Node<'float'> {
    const point = this.earthCentered(plane).add(this.gust)
    const bands = this.sample(point.div(GRASS_NOISE_PERIOD_METERS / 2) as unknown as Node<'vec3'>).z
    const ripples = this.sample(point.div(NOISE_SIZE * NOISE_TEXEL_METERS) as unknown as Node<'vec3'>).w

    return bands.mul(0.65).add(ripples.mul(0.35)) as unknown as Node<'float'>
  }

  dispose(): void {
    this.texture.dispose()
  }

  protected earthCentered(plane: Node<'vec2'>): Node<'vec3'> {
    return this.anchor.add(this.east.mul(plane.x)).add(this.north.mul(plane.y)) as unknown as Node<'vec3'>
  }

  /** Read at the one level it has: vertex shaders take no derivatives. */
  protected sample(coordinates: Node<'vec3'>): Node<'vec4'> {
    return texture3D(this.texture, coordinates).level(float(0)) as unknown as Node<'vec4'>
  }
}
