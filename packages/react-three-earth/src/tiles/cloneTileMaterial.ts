import type { NodeMaterial } from 'three/webgpu'

/**
 * A copy of a tile's material that three builds and compiles as the material itself, for a stand-in compiled ahead of it.
 * `prepare` makes the copy's own changes, before its properties take the material's order.
 */
export const cloneTileMaterial = (material: NodeMaterial, prepare: (copy: NodeMaterial) => void): NodeMaterial => {
  const copy = material.clone()
  // What the plugins hang on the material (the imagery's layer parameters, the fade's) and its defines, as they are.
  const source = material as unknown as Record<symbol, unknown>

  for (const key of Object.getOwnPropertySymbols(material)) (copy as unknown as Record<symbol, unknown>)[key] = source[key]

  copy.defines = Object.defineProperties({}, Object.getOwnPropertyDescriptors(material.defines ?? {}))
  prepare(copy)
  // Three's material cache key hashes a material's own properties in their order, and those the plugins set on this one
  // (slots, defines, program key) were added in another order than here.
  const values = copy as unknown as Record<string, unknown>
  const copied = new Map(Object.keys(copy).map(key => [key, values[key]]))

  for (const key of Object.keys(material)) {
    const value = copied.has(key) ? copied.get(key) : (material as unknown as Record<string, unknown>)[key]

    delete values[key]
    values[key] = value
  }

  return copy
}
