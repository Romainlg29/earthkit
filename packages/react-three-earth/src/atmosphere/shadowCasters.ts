import { Sphere, Vector3, type Box3, type BufferGeometry, type Camera, type InstancedMesh, type Material, type Matrix4, type Mesh, type Object3D } from 'three'

/** Bounds an owner gives for a mesh whose vertices move in its shader (`setShadowCasterBounds`). */
export interface ShadowCasterBounds {
  /** Around every vertex as drawn, in the mesh's frame, metres. */
  readonly box: Box3
  /** Goes up when the vertices move other than by the mesh's matrix: its shadow is then drawn again. */
  revision: number
}

const registeredBounds = new WeakMap<Object3D, ShadowCasterBounds>()

/**
 * Tells the object shadows where a mesh really is when its shader moves its vertices, and when they moved. Without it such
 * a mesh counts as moving, and its shadow is drawn every frame.
 *
 * @internal
 */
export const setShadowCasterBounds = (object: Object3D, bounds: ShadowCasterBounds): void => {
  registeredBounds.set(object, bounds)
}

/** One mesh with `castShadow`, as found this frame. */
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
  /** Its vertices may move at any time (skinning, morph targets, a position node): its shadow is never kept. */
  animated: boolean
  /** `ShadowCasterBounds.revision`, 0 without. */
  revision: number
}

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
 * The visible meshes with `castShadow` under a scene, collected again each frame without allocating once warm.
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
    this.length = 0
    cameraScratch.setFromMatrixPosition(camera.matrixWorld)
    this.visit(scene, camera, null)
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

    if (object.castShadow && (object as Mesh).isMesh && object.layers.test(camera.layers)) {
      casterRoot ??= object
      this.add(object as Mesh, casterRoot)
    }

    for (const child of object.children) this.visit(child, camera, casterRoot)
  }

  /** @hot */
  protected add(mesh: Mesh, root: Object3D): void {
    const caster = (this.pool[this.length] ??= createCaster(mesh))
    const bounds = registeredBounds.get(mesh)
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
      (mesh as unknown as { isSkinnedMesh?: boolean }).isSkinnedMesh === true || (mesh.morphTargetInfluences?.length ?? 0) > 0 || movesVertices(mesh.material)
    sphere.copy(localSphere(mesh)).applyMatrix4(mesh.matrixWorld)
    caster.distanceMeters = caster.unbounded ? 0 : Math.max(sphere.center.distanceTo(cameraScratch) - sphere.radius, 0)
  }
}

const createCaster = (mesh: Mesh): ShadowCaster => {
  return { mesh, root: mesh, sphere: new Sphere(), distanceMeters: 0, unbounded: false, animated: false, revision: 0 }
}

/** What an instanced mesh's shadow follows besides its matrix: the version of its instances' matrices. @internal @hot */
export const instanceVersion = (mesh: Mesh): number => (mesh as InstancedMesh).instanceMatrix?.version ?? 0

/** The version of a mesh's vertex positions, whichever kind of buffer holds them. @internal @hot */
export const positionVersion = (mesh: Mesh): number => {
  const position = mesh.geometry.attributes.position as { version?: number; data?: { version: number } } | undefined

  return position?.version ?? position?.data?.version ?? 0
}
