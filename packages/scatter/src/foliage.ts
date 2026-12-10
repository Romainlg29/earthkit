import { Color, type ColorRepresentation } from 'three'
import { attribute, clamp, float, fract, mix, positionGeometry, sin, smoothstep, vec3, vertexColor } from 'three/tsl'
import { MeshStandardNodeMaterial, type Node } from 'three/webgpu'

/** The per-object attribute every scatter mesh carries: the object's origin in its tile's frame (xyz) and its rank (w, 0 in impostor bakes). */
const INSTANCE_ATTRIBUTE = 'scatterInstance'

/**
 * A number from 0 to 1 of the object's own, the same for every vertex of it, under any tile and on every load,
 * for a material drawn by a `Scatter`; a different `salt` draws another. Exactly 0.5 when an impostor is baked, so
 * impostors take the middle of the variation. For a material used outside a scatter, it reads 0.5 too.
 * @example
 * import { scatterRandom } from '@earthkit/scatter'
 * import { mix, color } from 'three/tsl'
 * import { MeshStandardNodeMaterial } from 'three/webgpu'
 *
 * // Each object leans between two greens by its own random number.
 * const material = new MeshStandardNodeMaterial()
 * material.colorNode = mix(color('#3f6b2e'), color('#6f9a45'), scatterRandom(1))
 */
export const scatterRandom = (salt = 0): Node<'float'> => {
  // From the object's rank (its level and a random number of its cell): global, so the same under any tile, any
  // exaggeration, any load; scrambled, so not tied to the order distance thins objects in.
  const rank = attribute(INSTANCE_ATTRIBUTE, 'vec4').w

  return fract(
    sin(fract(rank).mul(12.9898 + salt * 78.233))
      .mul(43758.5453)
      .add(0.5),
  ) as Node<'float'>
}

/**
 * What `createFoliageMaterial` reads: the leaves' colour, how much each object differs from the next, and the shade at its base.
 */
export interface FoliageMaterialOptions {
  /** The leaves' colour, multiplied by the vertex colours with `vertexColors`. Default: `'#4f7a3a'`. */
  color?: ColorRepresentation
  /** Read the geometry's `color` attribute (low-poly trees painted per vertex). Default: false. */
  vertexColors?: boolean
  /** How much each object's brightness and hue differ from the next, from 0 to 1. Default: 0.18. */
  colorVariation?: number
  /** How dark the object is at its base, as a share of its colour (0 black, 1 none): light lost under the crown. Default: 0.55. */
  baseShade?: number
  /** Over how many metres above the base the shade lifts, in the geometry's units (at scale 1). Default: 4. */
  shadeHeightMeters?: number
  /** The surface's roughness. Default: 0.85. */
  roughness?: number
}

/**
 * A node material for leaves and grass drawn by a `Scatter`: matte, each object's colour a little off the next (brighter
 * or darker, warmer or cooler, from `scatterRandom`), and darker at its base, where the crown shades it. Lit by the
 * atmosphere like any `MeshStandardNodeMaterial`; pass it as `material` (the scatter clones it).
 * @example
 * import { createFoliageMaterial, Scatter } from '@earthkit/scatter'
 * import { ConeGeometry } from 'three'
 *
 * const leaves = createFoliageMaterial({ color: '#4f7a3a', colorVariation: 0.2 })
 * const trees = new Scatter({ geometry: new ConeGeometry(2, 9, 6).translate(0, 4.5, 0), material: leaves })
 * earth.addPlugin(trees)
 */
export const createFoliageMaterial = ({
  color: base = '#4f7a3a',
  vertexColors = false,
  colorVariation = 0.18,
  baseShade = 0.55,
  shadeHeightMeters = 4,
  roughness = 0.85,
}: FoliageMaterialOptions = {}): MeshStandardNodeMaterial => {
  if (!(colorVariation >= 0 && colorVariation <= 1)) throw new Error(`createFoliageMaterial: colorVariation must be between 0 and 1, got ${colorVariation}.`)

  if (!(baseShade >= 0 && baseShade <= 1)) throw new Error(`createFoliageMaterial: baseShade must be between 0 and 1, got ${baseShade}.`)

  if (!(shadeHeightMeters > 0)) throw new Error(`createFoliageMaterial: shadeHeightMeters must be above 0, got ${shadeHeightMeters}.`)

  // The vertex colours are read in the colour node, not by the material's own flag (which would apply them twice, and
  // which an impostor's bake does not copy).
  const material = new MeshStandardNodeMaterial({ roughness, metalness: 0 })
  const linear = new Color(base)
  const tint = vec3(linear.r, linear.g, linear.b)
  const albedo = vertexColors ? tint.mul(vertexColor().rgb) : tint
  // Brightness and warmth per object, centred on the colour itself.
  const brightness = scatterRandom(1)
    .sub(0.5)
    .mul(colorVariation * 2)
    .add(1)
  const warmth = scatterRandom(2).sub(0.5).mul(colorVariation)
  const varied = albedo.mul(brightness).mul(vec3(warmth.add(1), 1, warmth.negate().add(1)))
  const shade = mix(float(baseShade), float(1), smoothstep(0, shadeHeightMeters, positionGeometry.y))

  material.colorNode = clamp(varied.mul(shade), 0, 1)

  return material
}
