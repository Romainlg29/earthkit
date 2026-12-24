import {
  Mesh,
  Sphere,
  Vector3,
  type BatchedMesh,
  type Box3,
  type BufferGeometry,
  type Camera,
  type InstancedMesh,
  type Material,
  type Matrix4,
  type MeshStandardMaterial,
  type Texture,
  type Object3D,
  type SkinnedMesh,
} from 'three'

import type { DrawnValues } from './DrawnValues.js'

/** Bounds an owner gives for a mesh whose vertices move in its shader (`setShadowCasterBounds`). */
export interface ShadowCasterBounds {
  /** Around every vertex as drawn, in the mesh's frame, metres. */
  readonly box: Box3
  /** Goes up when the vertices move other than by the mesh's matrix: its shadow is then drawn again. */
  revision: number
}

interface BoundedObject extends Object3D {
  objectShadowBounds?: ShadowCasterBounds
}

/**
 * Makes a mesh whose shader moves its vertices cast object shadows, by telling where they really are and when they moved.
 * It leaves three's `castShadow` alone: an app's own shadow-casting light does not start drawing the mesh too.
 *
 * @internal
 */
export const setShadowCasterBounds = (object: Object3D, bounds: ShadowCasterBounds): void => {
  ;(object as BoundedObject).objectShadowBounds = bounds
}

/** Whether the object itself casts: three's flag, or bounds given to `setShadowCasterBounds`. @internal @hot */
export const castsObjectShadow = (object: Object3D): boolean => object.castShadow || (object as BoundedObject).objectShadowBounds !== undefined

/** One casting mesh, as found this frame. */
export interface ShadowCaster {
  mesh: Mesh
  /** The outermost caster it sits under (itself when none): rendering that one draws this one too. */
  root: Object3D
  /** World bounds, metres. */
  sphere: Sphere
  /** Distance from the camera to its bounds, metres. */
  distanceMeters: number
  /** Drawn whatever its bounds say: the app turned its frustum culling off. */
  unbounded: boolean
  /** Its vertices may move at any time (skinning, morph targets, batching, a position node): its shadow is never kept. */
  animated: boolean
  /** `ShadowCasterBounds.revision`, 0 without. */
  revision: number
}

const noMesh = /*#__PURE__*/ new Mesh()
const cameraScratch = /*#__PURE__*/ new Vector3()
const closestScratch = /*#__PURE__*/ new Vector3()

/** The longest of a matrix's axes: how much it scales lengths at most. @hot */
const maximumScale = (matrix: Matrix4): number => matrix.getMaxScaleOnAxis()

/** Whether the material moves vertices in its shader. @hot */
const movesVertices = (material: Material | Material[]): boolean => {
  if (Array.isArray(material)) {
    for (const part of material) if (movesVertices(part)) return true

    return false
  }

  const nodes = material as { positionNode?: unknown; castShadowPositionNode?: unknown }

  return (nodes.positionNode ?? nodes.castShadowPositionNode ?? null) !== null
}

/** A mesh's own bounds: an instanced or skinned mesh keeps one over all it draws, others their geometry's. @hot */
const localSphere = (mesh: Mesh): Sphere => {
  const own = mesh as unknown as { boundingSphere?: Sphere | null; computeBoundingSphere?: () => void }

  if (own.boundingSphere !== undefined && own.computeBoundingSphere !== undefined) {
    if (own.boundingSphere === null) own.computeBoundingSphere()

    if (own.boundingSphere !== null) return own.boundingSphere
  }

  const geometry: BufferGeometry = mesh.geometry

  if (geometry.boundingSphere === null) geometry.computeBoundingSphere()

  return geometry.boundingSphere!
}

/**
 * The visible casting meshes under a scene, collected again each frame without allocating once warm.
 *
 * @internal
 */
export class ShadowCasterList {
  protected readonly pool: ShadowCaster[] = []
  /** How many entries of the pool this frame filled. */
  length = 0

  /** The caster at `index`, below `length`. @hot */
  at(index: number): ShadowCaster {
    return this.pool[index]!
  }

  /** Finds the casters `camera` could see were they in view (its layers), with their distance from it. @hot */
  collect(scene: Object3D, camera: Camera): void {
    const before = this.length

    this.length = 0
    cameraScratch.setFromMatrixPosition(camera.matrixWorld)
    this.visit(scene, camera, null)
    // The rest of the pool would keep unloaded tiles in memory.
    for (let index = this.length; index < before; index++) this.pool[index]!.mesh = this.pool[index]!.root = noMesh
  }

  /** Lets go of the scene's objects. */
  clear(): void {
    this.pool.length = 0
    this.length = 0
  }

  /** @hot */
  protected visit(object: Object3D, camera: Camera, root: Object3D | null): void {
    if (!object.visible) return

    let casterRoot = root

    if (castsObjectShadow(object) && (object as Mesh).isMesh && object.layers.test(camera.layers)) {
      casterRoot ??= object
      this.add(object as Mesh, casterRoot)
    }

    for (const child of object.children) this.visit(child, camera, casterRoot)
  }

  /** @hot */
  protected add(mesh: Mesh, root: Object3D): void {
    const caster = (this.pool[this.length] ??= createCaster(mesh))
    const bounds = (mesh as BoundedObject).objectShadowBounds
    const { sphere } = caster

    this.length++
    caster.mesh = mesh
    caster.root = root
    caster.revision = bounds?.revision ?? 0

    if (bounds !== undefined) {
      caster.unbounded = false
      caster.animated = false
      bounds.box.getBoundingSphere(sphere)
      sphere.applyMatrix4(mesh.matrixWorld)
      // From the box, not the sphere around it: a city's tile is wide and flat, and the camera is often over it.
      closestScratch.copy(cameraScratch)
      mesh.worldToLocal(closestScratch)
      caster.distanceMeters = bounds.box.distanceToPoint(closestScratch) * maximumScale(mesh.matrixWorld)

      return
    }

    caster.unbounded = !mesh.frustumCulled
    caster.animated =
      (mesh as Partial<SkinnedMesh>).isSkinnedMesh === true ||
      (mesh as Partial<BatchedMesh>).isBatchedMesh === true ||
      (mesh.morphTargetInfluences?.length ?? 0) > 0 ||
      movesVertices(mesh.material)
    sphere.copy(localSphere(mesh)).applyMatrix4(mesh.matrixWorld)
    caster.distanceMeters = Math.max(sphere.center.distanceTo(cameraScratch) - sphere.radius, 0)
  }
}

const createCaster = (mesh: Mesh): ShadowCaster => {
  return { mesh, root: mesh, sphere: new Sphere(), distanceMeters: 0, unbounded: false, animated: false, revision: 0 }
}

/** A texture's version goes up when its image loads. @hot */
const followTexture = (texture: Texture | null | undefined, values: DrawnValues): void => {
  values.follow(texture?.id ?? -1)
  values.follow(texture?.version ?? 0)
}

/** What draws a material differently in a depth map: three raises `version` for few of them. @hot */
const followMaterial = (material: Material, values: DrawnValues): void => {
  values.follow(material.id)
  values.follow(material.version)
  values.follow(material.visible ? 1 : 0)
  values.follow(material.alphaTest)
  const { map, alphaMap, displacementMap, displacementScale, displacementBias } = material as Partial<MeshStandardMaterial>

  // Only where their alpha cuts holes: a video on an opaque screen would have its shadow drawn again for every picture.
  const cutOut = material.alphaTest > 0 || material.alphaHash

  followTexture(cutOut ? map : null, values)
  followTexture(cutOut ? alphaMap : null, values)
  followTexture(displacementMap, values)
  values.follow(displacementScale ?? 1)
  values.follow(displacementBias ?? 0)
}

/** A caster's centre, and how far each of its axes reaches: scratch. */
const casterPlace = new Float64Array(12)

/**
 * Follows where a caster stands, by its centre and how far each of its axes reaches: a move that takes none of them
 * farther than the tolerance does not count, so a crane turning far away does not have a city's shadows drawn every frame.
 *
 * @hot
 */
const followPlace = ({ mesh, sphere, unbounded }: ShadowCaster, values: DrawnValues): void => {
  const { elements } = mesh.matrixWorld
  // `maximumScale`, whose result V8 would allocate for each caster.
  const reach =
    sphere.radius /
    Math.sqrt(
      Math.max(
        elements[0] * elements[0] + elements[1] * elements[1] + elements[2] * elements[2],
        elements[4] * elements[4] + elements[5] * elements[5] + elements[6] * elements[6],
        elements[8] * elements[8] + elements[9] * elements[9] + elements[10] * elements[10],
      ),
    )

  // Its bounds do not tell how far its vertices are.
  if (unbounded || !(reach > 0 && reach < Infinity)) {
    for (const element of elements) values.follow(element)

    return
  }

  casterPlace[0] = sphere.center.x
  casterPlace[1] = sphere.center.y
  casterPlace[2] = sphere.center.z
  for (let axis = 0; axis < 3; axis++) {
    for (let component = 0; component < 3; component++) casterPlace[3 + axis * 3 + component] = elements[axis * 4 + component]! * reach
  }

  values.followPlace(casterPlace)
}

/**
 * Follows everything of a caster that its shadow shows, but for what `animated` stands for, and for moves of less than
 * `values.placeToleranceMeters`.
 *
 * @internal
 * @hot
 */
export const followCaster = (caster: ShadowCaster, values: DrawnValues): void => {
  const { mesh, revision } = caster
  const { geometry, material } = mesh
  const position = geometry.attributes.position as { version?: number; data?: { version: number } } | undefined
  const { instanceMatrix, count } = mesh as Partial<InstancedMesh>

  values.follow(mesh.id)
  values.follow(revision)
  values.follow(geometry.id)
  values.follow(position?.version ?? position?.data?.version ?? 0)
  values.follow(geometry.index?.version ?? 0)
  values.follow(geometry.drawRange.start)
  // Infinity, its default, is never near itself; a small whole number, unlike a large one, V8 passes without allocating.
  values.follow(geometry.drawRange.count === Infinity ? -1 : geometry.drawRange.count)
  values.follow(instanceMatrix?.version ?? 0)
  values.follow(count ?? 1)
  if (Array.isArray(material)) for (const part of material) followMaterial(part, values)
  else followMaterial(material, values)

  followPlace(caster, values)
}
