import { Color } from 'three'
import {
  attribute,
  dot,
  exp2,
  float,
  floor,
  Fn,
  fract,
  fwidth,
  hash,
  log2,
  max,
  mix,
  normalGeometry,
  normalize,
  positionGeometry,
  smoothstep,
  step,
  uint,
  uniform,
  varying,
  vec2,
  vec3,
} from 'three/tsl'
import type { Node } from 'three/webgpu'

import { flatMorphFactor } from '../../tiles/FlatMapPlugin.js'
import { extrusionZoomFactor, userDataOf } from './extrusionMaterial.js'

/**
 * The lit windows of 3D buildings at night (`MapStyleSource.windowLights`).
 */
export interface WindowLights {
  /** The share of windows lit once it is dark, 0 to 1. Default: 0.4. */
  litShare: number
  /** The windows' colour, a CSS colour: most are near it, some cooler and some warmer. Default: `'#ffc98a'`. */
  color: string
  /** How bright the windows are: 1 as rooms seen from the street at night. Default: 1. */
  intensity: number
  /** The height of a floor, metres. Default: 3.2. */
  floorHeightMeters: number
  /** From one window to the next along a wall, metres. Default: 2.8. */
  spacingMeters: number
}

/** Every window light setting's default. */
export const DEFAULT_WINDOW_LIGHTS: Readonly<WindowLights> = { litShare: 0.4, color: '#ffc98a', intensity: 1, floorHeightMeters: 3.2, spacingMeters: 2.8 }

/** Radiance of a lit window at intensity 1, in the scene's units (sunlight at the ground is about 1). */
const WINDOW_RADIANCE = 0.14
/** The window's opening in its cell, from its left, right, bottom and top edges: 0 to 1. */
const OPENING = { left: 0.2, right: 0.8, bottom: 0.28, top: 0.82 }
const OPENING_SHARE = (OPENING.right - OPENING.left) * (OPENING.top - OPENING.bottom)
/** How bright lit windows are on average, against the brightest. */
const MEAN_BRIGHTNESS = 0.65

/**
 * The settings with their defaults, checked: errors state the fix.
 *
 * @internal
 */
export const resolveWindowLights = (lights: Partial<WindowLights>): WindowLights => {
  const given = Object.fromEntries(Object.entries(lights).filter(([, value]) => value !== undefined)) as Partial<WindowLights>
  const resolved: WindowLights = { ...DEFAULT_WINDOW_LIGHTS, ...given }
  const { litShare, intensity, floorHeightMeters, spacingMeters } = resolved

  if (!(litShare >= 0 && litShare <= 1)) throw new Error(`MapStyleSource: windowLights.litShare must be from 0 to 1, got ${String(litShare)}.`)

  if (!(intensity >= 0)) throw new Error(`MapStyleSource: windowLights.intensity must be 0 or more, got ${String(intensity)}.`)

  if (!(floorHeightMeters > 0.5) || !(spacingMeters > 0.5)) {
    throw new Error(
      `MapStyleSource: windowLights.floorHeightMeters and spacingMeters must be more than half a metre, got ${floorHeightMeters} and ${spacingMeters}.`,
    )
  }

  return resolved
}

/** Random numbers of a cell of a wall, from 0 to 1, by whole-number arithmetic: sums of floats this large would round together. */
const cellHash = (cell: Node<'vec2'>, wall: Node<'float'>, salt: Node<'float'>): Node<'float'> => {
  const seed = uint(cell.x)
    .mul(uint(0x9e3779b1))
    .bitXor(uint(cell.y).mul(uint(0x85ebca77)))
    .bitXor(uint(wall).add(uint(salt)).mul(uint(0xc2b2ae3d)))

  return hash(seed) as unknown as Node<'float'>
}

/** How much of a band from `low` to `high` a footprint as wide as `width` round `value` covers: a box filter of the band. */
const bandCoverage = (value: Node<'float'>, width: Node<'float'>, low: number, high: number): Node<'float'> => {
  const half = max(width.mul(0.5), 1e-3)

  return smoothstep(float(low).sub(half), float(low).add(half), value).mul(
    float(1).sub(smoothstep(float(high).sub(half), float(high).add(half), value)),
  ) as unknown as Node<'float'>
}

/**
 * How much brighter than the mean a group of windows about a pixel wide is, for walls whose windows are finer than a
 * pixel: some floors and flats stay darker than others however far away, instead of an even glow. Groups double with the
 * footprint, one size blending into the next.
 */
const farVariation = (place: Node<'vec2'>, footprint: Node<'float'>, wall: Node<'float'>): Node<'float'> => {
  const level = max(log2(footprint.mul(1.5)), 0)
  const variationAt = (whole: Node<'float'>) => {
    const group = floor(place.div(exp2(whole))).add(4096)
    const share = cellHash(group as unknown as Node<'vec2'>, wall, whole.add(7).mul(131_072) as unknown as Node<'float'>)

    // Its mean is 1.
    return share.mul(0.8).add(0.6)
  }
  const whole = floor(level) as unknown as Node<'float'>

  return mix(variationAt(whole), variationAt(whole.add(1) as unknown as Node<'float'>), fract(level)) as unknown as Node<'float'>
}

/**
 * Internal: the windows' light as an emissive node of the building materials, made from the walls alone (no texture, no
 * more vertex data): a grid of floors and of windows along each wall, each lit by a hash of its place, melting into its
 * mean where windows are finer than a pixel, so a far city glows evenly instead of shimmering.
 * @internal
 */
export class WindowLightNodes {
  readonly litShare = uniform(0)
  readonly color = uniform(new Color())
  readonly intensity = uniform(0)
  /** A cell's width along the wall and height, metres. */
  readonly spacing = uniform(1)
  readonly floorHeight = uniform(1)
  readonly emission: Node<'vec3'> = this.create()

  apply({ litShare, color, intensity, floorHeightMeters, spacingMeters }: Readonly<WindowLights>): void {
    this.litShare.value = litShare
    this.color.value.set(color)
    this.intensity.value = intensity * WINDOW_RADIANCE
    this.floorHeight.value = floorHeightMeters
    this.spacing.value = spacingMeters
  }

  protected create(): Node<'vec3'> {
    const night = uniform(0).onObjectUpdate(({ object }) => userDataOf(object)?.extrusionNight ?? 0)
    // Metres over the building's ground, and along its wall: positions are in the tile centre's east-north-up frame.
    const height = varying(positionGeometry.z.add(attribute<'float'>('heightDelta', 'float').mul(extrusionZoomFactor)))
    const outward = normalize(normalGeometry.xy.add(vec2(1e-5, 0)))
    const along = varying(dot(positionGeometry.xy, vec2(outward.y.negate(), outward.x)))
    const isWall = varying(step(normalGeometry.z.abs(), 0.5))
    // The wall's direction in whole steps, so that a building's walls do not light alike.
    const wallVarying = varying(floor(outward.x.mul(63).add(64)).add(floor(outward.y.mul(63).add(64)).mul(131)))

    return Fn(() => {
      const place = vec2(along.div(this.spacing), height.div(this.floorHeight)).toVar()
      const footprint = max(fwidth(place.x), fwidth(place.y)).toVar()
      const cell = floor(place).add(4096).toVar()
      const inCell = fract(place).toVar()
      // Rounded: interpolated, the wall's number comes a hair off.
      const wall = floor(wallVarying.add(0.5)).toVar() as unknown as Node<'float'>
      const first = cellHash(cell as unknown as Node<'vec2'>, wall, float(0))
      const second = cellHash(cell as unknown as Node<'vec2'>, wall, float(65_536))
      // As night falls windows light one after another.
      const lit = step(first, this.litShare.mul(night))
      const opening = bandCoverage(inCell.x, fwidth(place.x), OPENING.left, OPENING.right).mul(
        bandCoverage(inCell.y, fwidth(place.y), OPENING.bottom, OPENING.top),
      )
      const brightness = second.mul(0.7).add(0.3)
      const detail = lit.mul(opening).mul(brightness)
      const mean = this.litShare.mul(night).mul(OPENING_SHARE * MEAN_BRIGHTNESS)
      const far = smoothstep(0.35, 1.1, footprint)
      const amount = mix(detail, mean.mul(farVariation(place, footprint, wall)), far)
      // Lamps differ: from warmer to nearly white.
      const tint = mix(vec3(1.08, 0.92, 0.72), vec3(0.88, 1, 1.25), fract(second.mul(7.13)).mul(float(1).sub(far)).mul(0.8))

      return (this.color as unknown as Node<'vec3'>)
        .mul(tint)
        .mul(amount)
        .mul(this.intensity)
        .mul(isWall)
        .mul(step(0, height))
        .mul(float(1).sub(flatMorphFactor))
    })() as unknown as Node<'vec3'>
  }
}
