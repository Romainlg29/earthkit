import { Group, type Object3D } from 'three'
import type { GLTFLoaderPlugin, GLTFParser } from 'three/addons/loaders/GLTFLoader.js'

import type { SplatDecoder } from './SplatDecoder.js'

const SPLATS = 'KHR_gaussian_splatting'
/** The names the draft extension for SPZ-compressed splats has had, newest first. */
const COMPRESSIONS = ['KHR_gaussian_splatting_compression_spz_2', 'KHR_gaussian_splatting_compression_spz'] as const

interface SplatDefinition {
  kernel?: string
  colorSpace?: string
  extensions?: Record<string, { bufferView: number } | undefined>
}

interface PrimitiveDefinition {
  extensions?: Record<string, SplatDefinition | undefined>
}

const splatsOf = (primitive: PrimitiveDefinition): SplatDefinition | undefined => primitive.extensions?.[SPLATS]

/** Loads the Gaussian splats of a glTF (`KHR_gaussian_splatting`), plain or compressed as SPZ. */
class SplatLoaderExtension implements GLTFLoaderPlugin {
  readonly name = SPLATS

  constructor(
    protected readonly parser: GLTFParser,
    protected readonly decoder: SplatDecoder,
  ) {}

  loadMesh(meshIndex: number): Promise<never> | null {
    const { primitives, name } = (this.parser.json as { meshes: { primitives: PrimitiveDefinition[]; name?: string }[] }).meshes[meshIndex]!
    const definitions = primitives.map(primitive => splatsOf(primitive))

    if (!definitions.some(definition => definition !== undefined)) return null

    return this.load(meshIndex, definitions).then(object => {
      object.name = name ?? 'Gaussian splats'

      return object as never
    })
  }

  protected async load(meshIndex: number, definitions: readonly (SplatDefinition | undefined)[]): Promise<Object3D> {
    const module = await import('./splatMesh.js')
    const compressed = definitions.map(definition => COMPRESSIONS.map(name => definition?.extensions?.[name]).find(entry => entry !== undefined))

    if (compressed.some(entry => entry === undefined)) return this.loadPlain(module, meshIndex, definitions)

    const meshes = await Promise.all(
      compressed.map(async entry => {
        const bytes = (await this.parser.getDependency('bufferView', entry!.bufferView)) as ArrayBuffer

        return module.createSplatMesh(await this.decoder.decode(bytes))
      }),
    )

    return meshes.length === 1 ? meshes[0]! : new Group().add(...meshes)
  }

  /** Splats in plain accessors: three's own loader reads them. */
  protected async loadPlain(
    module: typeof import('./splatMesh.js'),
    meshIndex: number,
    definitions: readonly (SplatDefinition | undefined)[],
  ): Promise<Object3D> {
    // Required by the final extension, which three follows; files written to its drafts leave them out.
    for (const definition of definitions) {
      if (definition === undefined) continue

      definition.kernel ??= 'ellipse'
      definition.colorSpace ??= 'srgb_rec709_display'
    }

    const object = (await new module.GLTFGaussianSplatLoaderExtension(this.parser).loadMesh(meshIndex)) as Object3D

    // Listed first: preparing a mesh adds a child to it.
    const splats: Object3D[] = []

    object.traverse(child => {
      if ((child as { isGaussianSplat?: boolean }).isGaussianSplat === true) splats.push(child)
    })
    for (const splat of splats) module.prepareSplats(splat as Parameters<typeof module.prepareSplats>[0])

    return object
  }
}

/** The glTF loader plugins a tileset needs for splats, for `GLTFExtensionsPlugin`. */
export const splatLoaderExtensions = (decoder: SplatDecoder): ((parser: GLTFParser) => GLTFLoaderPlugin)[] => [
  parser => new SplatLoaderExtension(parser, decoder),
  // Named only so that GLTFLoader knows them: it warns of a required extension without a plugin.
  ...COMPRESSIONS.map(name => () => ({ name })),
]
