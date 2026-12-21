import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DepthTexture,
  InstancedMesh,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix4,
  OrthographicCamera,
  RenderTarget,
  Scene,
  SRGBColorSpace,
  UnsignedByteType,
  Vector3,
  type Material,
  type Texture,
} from 'three'
import { abs, cross, dFdx, dFdy, float, length, log2, max, min, normalGeometry, normalize, select, texture, vec2, vec3, vec4 } from 'three/tsl'
import { MeshBasicNodeMaterial, type Node, type NodeMaterial, type WebGPURenderer } from 'three/webgpu'

import { compileInBackground, enableBackgroundCompilation } from '@earthkit/globe/rendering'

import { scatterAttributeName } from './attributeName.js'

/** How a `ScatterImpostor` is baked: its views and their size. */
export interface ScatterImpostorOptions {
  /**
   * The object to bake, standing on y = 0 with +y up, in metres. Default (in `levelsOfDetail`): the geometry the level
   * simplifies.
   */
  geometry?: BufferGeometry
  /** The node material whose colour is baked (its `colorNode`, `map`, `color` and vertex colours). Default: the geometry's. */
  material?: Material
  /**
   * The views baked per side of the hemi-octahedral grid: `framesPerSide`² views over the upper half of the sphere of
   * directions. More turn more smoothly, at the cost of a smaller view each. Default: 8.
   */
  framesPerSide?: number
  /** Each view's size in pixels: the atlas is `framesPerSide · frameSizePixels` square. Default: 128. */
  frameSizePixels?: number
  /**
   * The values the material's per-object numbers (`scatterAttribute(name)`) read while baking, by name: the impostor
   * keeps those colours for every object. Give one for each number the material reads (a missing one reads 0).
   */
  attributeValues?: Readonly<Record<string, number>>
}

/** What a bake draws, kept while its shaders compile. */
interface BakeScene {
  scene: Scene
  camera: OrthographicCamera
  views: InstancedMesh
  colorMaterial: NodeMaterial
  normalMaterial: NodeMaterial
  colorReady: boolean
  normalReady: boolean
  /** When it started (`performance.now()`, milliseconds). */
  startedAt: number
}

/** How long a bake waits for its shaders before giving up, in milliseconds (a CPU rasteriser can take most of it). */
const BAKE_TIMEOUT_MILLISECONDS = 120_000

/** The object's share of each view: the rest is a margin, so the mipmaps read (`sampleView`) do not bleed between views. */
const VIEW_MARGIN = 0.86

/**
 * An object baked into views from every direction above the ground (a hemi-octahedral impostor, after Ryan Brucks):
 * an atlas of its colour and one of its normals, drawn from afar as one camera-facing quad per object, blended between
 * the four views nearest the direction it is seen from and lit like the object. `Scatter` bakes one for a level of
 * detail given `impostor`; create one yourself to share it between scatters.
 *
 * Both atlases are 8-bit (the colour in sRGB) with mipmaps: about 11 MB at the defaults.
 * @example
 * import { Scatter, ScatterImpostor } from '@earthkit/scatter'
 * import { ConeGeometry } from 'three'
 * import { MeshStandardNodeMaterial } from 'three/webgpu'
 *
 * const geometry = new ConeGeometry(2, 9, 12, 3).translate(0, 4.5, 0)
 * const material = new MeshStandardNodeMaterial({ color: '#2d5a32' })
 * // Baked once, shared by scatters; none disposes it.
 * const impostor = new ScatterImpostor({ geometry, material, framesPerSide: 8, frameSizePixels: 128 })
 * const trees = new Scatter({ name: 'trees', geometry, material, levelsOfDetail: [{ distanceMeters: 600, impostor }] })
 * earth.addPlugin(trees)
 */
export class ScatterImpostor {
  readonly geometry: BufferGeometry
  readonly material: Material | undefined
  readonly framesPerSide: number
  readonly frameSizePixels: number
  readonly attributeValues: Readonly<Record<string, number>>
  /** The centre of the object's bounding sphere, in its own frame (metres). */
  readonly center = new Vector3()
  /** The half size of each view, in metres: the bounding sphere's radius with the margin. */
  readonly viewRadius: number
  /** The colour per view, premultiplied by its coverage (alpha). */
  readonly colorTarget: RenderTarget
  /** The object-space normal per view, packed in 0 to 1, premultiplied by its coverage. */
  readonly normalTarget: RenderTarget
  protected bakeState: 'waiting' | 'baking' | 'baked' | 'failed' = 'waiting'
  protected bakeScene: BakeScene | null = null
  protected readonly listeners = new Set<() => void>()

  constructor({ geometry, material, framesPerSide = 8, frameSizePixels = 128, attributeValues = {} }: ScatterImpostorOptions & { geometry: BufferGeometry }) {
    if ((geometry as Partial<BufferGeometry> | undefined)?.isBufferGeometry !== true) {
      throw new Error('ScatterImpostor: geometry is required: the BufferGeometry to bake, standing on y = 0 with +y up, in metres.')
    }

    if (!(Number.isInteger(framesPerSide) && framesPerSide >= 2 && framesPerSide <= 32)) {
      throw new Error(`ScatterImpostor: framesPerSide must be an integer from 2 to 32, got ${framesPerSide}.`)
    }

    if (!(Number.isInteger(frameSizePixels) && frameSizePixels >= 16 && framesPerSide * frameSizePixels <= 4096)) {
      throw new Error(
        `ScatterImpostor: frameSizePixels must be an integer of 16 or more, with framesPerSide · frameSizePixels at most 4096; got ${frameSizePixels} for ${framesPerSide} frames per side.`,
      )
    }

    if (material !== undefined && (material as Partial<NodeMaterial>).isNodeMaterial !== true) {
      throw new Error('ScatterImpostor: material must be a node material (from three/webgpu), not a classic one.')
    }

    this.geometry = geometry
    this.material = material
    this.framesPerSide = framesPerSide
    this.frameSizePixels = frameSizePixels
    this.attributeValues = attributeValues
    if (geometry.boundingSphere === null) geometry.computeBoundingSphere()

    this.center.copy(geometry.boundingSphere!.center)
    this.viewRadius = Math.max(1e-3, geometry.boundingSphere!.radius) / VIEW_MARGIN
    const size = framesPerSide * frameSizePixels
    const options = { depthBuffer: false, generateMipmaps: true, minFilter: LinearMipmapLinearFilter, magFilter: LinearFilter, type: UnsignedByteType }

    // sRGB: the GPU encodes on write and decodes on read, so 8 bits hold dark bark and leaves without banding.
    this.colorTarget = new RenderTarget(size, size, { ...options, colorSpace: SRGBColorSpace })
    this.normalTarget = new RenderTarget(size, size, options)
  }

  /** Whether the views are baked and the impostor can be drawn. */
  get baked(): boolean {
    return this.bakeState === 'baked'
  }

  get colorTexture(): Texture {
    return this.colorTarget.texture
  }

  get normalTexture(): Texture {
    return this.normalTarget.texture
  }

  /** Whether the bake failed (an error, or shaders not ready in time): it is not drawn, and is not baked again. */
  get failed(): boolean {
    return this.bakeState === 'failed'
  }

  /** Calls `listener` once baked (at once if it is). Returns the function that stops waiting. */
  onBaked(listener: () => void): () => void {
    if (this.baked) {
      listener()

      return () => {}
    }

    this.listeners.add(listener)

    return () => void this.listeners.delete(listener)
  }

  /**
   * Bakes the views with `renderer`: call it each frame until `baked` (later calls do nothing). Its two shaders compile
   * in the background (`compileInBackground`) without stalling a frame; once both are ready, both atlases are drawn,
   * in one draw call each.
   */
  bake(renderer: WebGPURenderer): void {
    if (this.bakeState === 'baked' || this.bakeState === 'failed') return

    // Not before the renderer is initialised (it draws nothing until then); this also makes its pipelines compile in
    // the background, as the earth does for its own renderer.
    if (!enableBackgroundCompilation(renderer)) return

    if (this.bakeState === 'waiting') {
      this.bakeState = 'baking'
      this.bakeScene = this.createBakeScene()
    }

    const scene = this.bakeScene!

    // Shader errors are reported asynchronously and never make a pipeline ready: give up after a while.
    if (performance.now() - scene.startedAt > BAKE_TIMEOUT_MILLISECONDS) {
      this.fail(`its shaders were not ready after ${BAKE_TIMEOUT_MILLISECONDS / 1000} s`)

      return
    }

    try {
      // While compiling, the draws are skipped (and ask for the pipelines); once both are ready, they draw.
      const ready = scene.colorReady && scene.normalReady

      this.draw(renderer, scene)
      if (!ready) return
    } catch (error) {
      this.fail(error instanceof Error ? error.message : String(error))

      return
    }

    this.disposeBakeScene()
    this.bakeState = 'baked'
    for (const listener of this.listeners) listener()

    this.listeners.clear()
  }

  protected draw(renderer: WebGPURenderer, { scene, camera, views, colorMaterial, normalMaterial }: BakeScene): void {
    const previousTarget = renderer.getRenderTarget()
    const previousColor = renderer.getClearColor(new Color())
    const previousAlpha = renderer.getClearAlpha()
    const previousAutoClear = renderer.autoClear

    try {
      renderer.autoClear = true
      renderer.setClearColor(0x000000, 0)
      views.material = colorMaterial
      renderer.setRenderTarget(this.colorTarget)
      renderer.render(scene, camera)
      views.material = normalMaterial
      renderer.setRenderTarget(this.normalTarget)
      renderer.render(scene, camera)
    } finally {
      renderer.setRenderTarget(previousTarget)
      renderer.setClearColor(previousColor, previousAlpha)
      renderer.autoClear = previousAutoClear
    }
  }

  /** Every view of the object in one instanced mesh, each turned to face the camera in its own cell of the atlas. */
  protected createBakeScene(): BakeScene {
    const geometry = this.bakeGeometry()
    const colorMaterial = this.colorMaterial()
    const normalMaterial = this.normalMaterial()
    const views = new InstancedMesh(geometry, colorMaterial, this.framesPerSide * this.framesPerSide)
    const matrix = new Matrix4()
    const basis = new Matrix4()
    const right = new Vector3()
    const up = new Vector3()
    const direction = new Vector3()
    const viewSize = this.viewRadius * 2

    for (let row = 0; row < this.framesPerSide; row++) {
      for (let column = 0; column < this.framesPerSide; column++) {
        viewDirection(column, row, this.framesPerSide, direction)
        viewBasis(direction, right, up)
        // Turns the object so that its view from `direction` faces the camera (+z), centred on its view's cell.
        basis.makeBasis(right, up, direction).transpose()
        matrix.makeTranslation(-this.center.x, -this.center.y, -this.center.z).premultiply(basis)
        matrix.premultiply(basis.makeTranslation((column + 0.5) * viewSize, (row + 0.5) * viewSize, 0))
        views.setMatrixAt(row * this.framesPerSide + column, matrix)
      }
    }

    views.frustumCulled = false
    const scene = new Scene()

    scene.add(views)
    const extent = viewSize * this.framesPerSide
    const camera = new OrthographicCamera(0, extent, extent, 0, 0, this.viewRadius * 4)

    camera.position.set(0, 0, this.viewRadius * 2)
    camera.updateMatrixWorld(true)
    this.attachDepth(this.colorTarget)
    this.attachDepth(this.normalTarget)
    const state: BakeScene = { scene, camera, views, colorMaterial, normalMaterial, colorReady: false, normalReady: false, startedAt: performance.now() }

    compileInBackground(colorMaterial, { onReady: () => void (state.colorReady = true) })
    compileInBackground(normalMaterial, { onReady: () => void (state.normalReady = true) })

    return state
  }

  /** Frees the atlases (and a bake under way): the next `bake` starts again. Who waits for it (`onBaked`) still does. */
  dispose(): void {
    this.disposeBakeScene()
    this.colorTarget.dispose()
    this.normalTarget.dispose()
    if (this.bakeState !== 'failed') this.bakeState = 'waiting'
  }

  protected fail(reason: string): void {
    this.disposeBakeScene()
    this.bakeState = 'failed'
    console.warn(`ScatterImpostor: baking failed (${reason}); objects past it keep their nearer level.`)
  }

  protected disposeBakeScene(): void {
    const scene = this.bakeScene

    if (scene === null) return

    this.bakeScene = null
    scene.colorMaterial.dispose()
    scene.normalMaterial.dispose()
    scene.views.dispose()
    this.detachDepth(this.colorTarget)
    this.detachDepth(this.normalTarget)
  }

  /** Gives an atlas a depth texture while it is baked: the impostor keeps its colours only. */
  protected attachDepth(target: RenderTarget): void {
    target.depthBuffer = true
    target.depthTexture = new DepthTexture(target.width, target.height)
  }

  protected detachDepth(target: RenderTarget): void {
    target.depthTexture?.dispose()
    target.depthTexture = null
    target.depthBuffer = false
  }

  /** The geometry baked: the object's attributes, with normals (flat ones when it has none) and the per-object numbers. */
  protected bakeGeometry(): BufferGeometry {
    const geometry = new BufferGeometry()

    geometry.setIndex(this.geometry.index)
    for (const [name, value] of Object.entries(this.geometry.attributes)) geometry.setAttribute(name, value)

    if (!geometry.hasAttribute('normal')) geometry.computeVertexNormals()

    const count = this.geometry.getAttribute('position').count

    for (const [name, value] of Object.entries(this.attributeValues)) {
      geometry.setAttribute(scatterAttributeName(name), new BufferAttribute(new Float32Array(count).fill(value), 1))
    }

    // The per-object origin a material may read (`scatterRandom`): 0, the middle of its variation.
    if (!geometry.hasAttribute('scatterInstance')) geometry.setAttribute('scatterInstance', new BufferAttribute(new Float32Array(count * 4), 4))

    return geometry
  }

  /** Unlit: the material's colour, with coverage in alpha. */
  protected colorMaterial(): NodeMaterial {
    const source = this.material as (NodeMaterial & { color?: Color; map?: Texture | null }) | undefined
    const material = new MeshBasicNodeMaterial()

    if (source?.colorNode != null) material.colorNode = source.colorNode
    else {
      material.color.copy(source?.color ?? new Color(0xffffff))
      material.map = source?.map ?? null
      material.vertexColors = source?.vertexColors ?? this.geometry.hasAttribute('color')
    }

    material.alphaTest = Math.max(source?.alphaTest ?? 0, 0)
    material.alphaMap = (source as { alphaMap?: Texture | null } | undefined)?.alphaMap ?? null
    material.side = source?.side ?? material.side

    return material
  }

  /** The object-space normal, packed in 0 to 1. */
  protected normalMaterial(): NodeMaterial {
    const material = new MeshBasicNodeMaterial()

    material.colorNode = vec4(normalize(normalGeometry).mul(0.5).add(0.5), 1)
    material.alphaTest = Math.max(this.material?.alphaTest ?? 0, 0)
    material.side = this.material?.side ?? material.side

    return material
  }
}

/**
 * The direction (unit, y ≥ 0, in the object's frame) a view of the hemi-octahedral grid looks at the object from:
 * the grid's corners lie on the horizon, its centre straight above.
 * @example
 * import { viewDirection } from '@earthkit/scatter'
 * import { Vector3 } from 'three'
 *
 * // The view at the centre of an 8 x 8 grid looks from almost straight above.
 * const direction = viewDirection(3.5, 3.5, 8, new Vector3())
 */
export const viewDirection = (column: number, row: number, framesPerSide: number, target: Vector3): Vector3 => {
  const across = (column / (framesPerSide - 1)) * 2 - 1
  const down = (row / (framesPerSide - 1)) * 2 - 1
  const x = (across + down) / 2
  const z = (across - down) / 2

  return target.set(x, 1 - Math.abs(x) - Math.abs(z), z).normalize()
}

/**
 * The grid position (0 to framesPerSide - 1 on each axis) of a direction (y ≥ 0): the inverse of `viewDirection`.
 * @example
 * import { gridPosition, viewDirection } from '@earthkit/scatter'
 * import { Vector3 } from 'three'
 *
 * const position = gridPosition(viewDirection(2, 5, 8, new Vector3()), 8, { x: 0, y: 0 }) // { x: 2, y: 5 }
 */
export const gridPosition = (direction: Vector3, framesPerSide: number, target: { x: number; y: number }): { x: number; y: number } => {
  const sum = Math.abs(direction.x) + Math.abs(Math.max(direction.y, 0)) + Math.abs(direction.z)
  const x = direction.x / sum
  const z = direction.z / sum

  target.x = ((x + z + 1) / 2) * (framesPerSide - 1)
  target.y = ((x - z + 1) / 2) * (framesPerSide - 1)

  return target
}

/**
 * The axes of a view's image: right and up, with `direction` towards the viewer.
 * @example
 * import { viewBasis, viewDirection } from '@earthkit/scatter'
 * import { Vector3 } from 'three'
 *
 * const direction = viewDirection(2, 5, 8, new Vector3())
 * const right = new Vector3()
 * const up = new Vector3()
 * viewBasis(direction, right, up)
 */
export const viewBasis = (direction: Vector3, right: Vector3, up: Vector3): void => {
  if (direction.y > 0.9999) up.set(0, 0, -1)
  else up.set(0, 1, 0).addScaledVector(direction, -direction.y).normalize()

  right.crossVectors(up, direction).normalize()
}

/**
 * Internal: `viewDirection` in TSL.
 * @example
 * // no-check
 * const direction = viewDirectionNode(cell, impostor.framesPerSide)
 */
export const viewDirectionNode = (cell: Node<'vec2'>, framesPerSide: number): Node<'vec3'> => {
  const uv = cell
    .div(framesPerSide - 1)
    .mul(2)
    .sub(1)
  const x = uv.x.add(uv.y).mul(0.5)
  const z = uv.x.sub(uv.y).mul(0.5)

  return normalize(vec3(x, float(1).sub(abs(x)).sub(abs(z)), z)) as Node<'vec3'>
}

/**
 * Internal: `gridPosition` in TSL.
 * @example
 * // no-check
 * const cell = gridPositionNode(directionInObjectFrame, impostor.framesPerSide)
 */
export const gridPositionNode = (direction: Node<'vec3'>, framesPerSide: number): Node<'vec2'> => {
  const sum = max(abs(direction.x).add(max(direction.y, 0)).add(abs(direction.z)), 1e-6)
  const x = direction.x.div(sum)
  const z = direction.z.div(sum)

  return vec2(x.add(z).add(1), x.sub(z).add(1)).mul(0.5 * (framesPerSide - 1)) as Node<'vec2'>
}

/**
 * Internal: `viewBasis` in TSL: [right, up].
 * @example
 * // no-check
 * const [right, up] = viewBasisNode(direction)
 */
export const viewBasisNode = (direction: Node<'vec3'>): [Node<'vec3'>, Node<'vec3'>] => {
  const tilted = normalize(vec3(0, 1, 0).sub(direction.mul(direction.y)))
  const up = select(direction.y.greaterThan(0.9999), vec3(0, 0, -1), tilted) as Node<'vec3'>
  const right = normalize(cross(up, direction)) as Node<'vec3'>

  return [right, up]
}

/**
 * Internal: samples a view's atlas at `local` (0 to 1 across the view, up the image) of view `cell`. A render target's texture
 * starts at its top row on both backends (three flips WebGL 2's), so rows are read from the top.
 * @example
 * // no-check
 * const color = sampleView(impostor, impostor.colorTarget.texture, cell, local)
 */
export const sampleView = (impostor: ScatterImpostor, atlas: Texture, cell: Node<'vec2'>, local: Node<'vec2'>): Node<'vec4'> => {
  const atlasUv = cell.add(local).div(impostor.framesPerSide)
  const uv = vec2(atlasUv.x, float(1).sub(atlasUv.y))
  // The mipmap level the footprint calls for, capped where a texel would reach past the view's margin into the next.
  const atlasSize = impostor.framesPerSide * impostor.frameSizePixels
  const footprint = max(length(dFdx(uv)), length(dFdy(uv))).mul(atlasSize)
  const marginPixels = (impostor.frameSizePixels * (1 - VIEW_MARGIN)) / 2
  const level = min(log2(max(footprint, 1)), Math.max(0, Math.floor(Math.log2(marginPixels))))

  return texture(atlas, uv).level(level) as unknown as Node<'vec4'>
}
