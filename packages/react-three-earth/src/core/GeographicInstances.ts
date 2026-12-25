import {
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Mesh,
  Quaternion,
  Vector3,
  type BufferGeometry,
  type Camera,
  type Color,
  type Material,
  type Object3D,
} from 'three'

import type { ViewMorph } from '../view/ViewMorph.js'
import { GeographicRebase } from './geographicRebase.js'
import { placeOnMap, turnToHeading, type MapFrame } from './mapFrame.js'
import type { GeodeticPlace } from './placeOnGlobe.js'

const DEGREES = Math.PI / 180

/** Where an instance stands and how it is turned and sized. */
export interface GeographicInstance {
  longitudeDegrees: number
  latitudeDegrees: number
  /** Above the WGS84 ellipsoid. */
  heightMeters: number
  /** Clockwise from north. */
  headingDegrees: number
  /** Nose up. */
  pitchDegrees: number
  /** Right side down. */
  rollDegrees: number
  /** Times the model's size, along its x (right), y (forward) and z (up). */
  scaleX: number
  scaleY: number
  scaleZ: number
}

/** What a `GeographicInstances` is made from. */
export interface GeographicInstancesOptions {
  /**
   * What each instance draws: a mesh, or a group of them (a loaded glTF scene), with x to the right, y forward and z up, in
   * metres. Its geometries are copied; its materials are used as they are and stay yours to dispose.
   */
  model: Object3D
  /** Instances there is room for at first: it grows when more are placed. Default: 64. */
  capacity?: number
  /** Gives each instance a colour of its own, times the material's (`setColorAt`). Default: false. */
  colors?: boolean
}

const instanceMatrix = new Matrix4()
const place: GeodeticPlace = { longitudeRadians: 0, latitudeRadians: 0, heightMeters: 0 }
const frame: MapFrame = { position: new Vector3(), quaternion: new Quaternion(), scale: 1 }
/** About x, and about y: their other parts stay 0. */
const pitchTurn = new Quaternion()
const rollTurn = new Quaternion()
const origin = new Vector3()
const scale = new Vector3()

/** The meshes of a model, each with its geometry in the model's own frame. */
const modelParts = (model: Object3D): Array<{ geometry: BufferGeometry; material: Material | Material[] }> => {
  const parts: Array<{ geometry: BufferGeometry; material: Material | Material[] }> = []
  const toModel = new Matrix4()

  model.updateWorldMatrix(true, true)
  toModel.copy(model.matrixWorld).invert()
  model.traverse(object => {
    if (!(object instanceof Mesh)) return

    const mesh = object as Mesh

    parts.push({ geometry: mesh.geometry.clone().applyMatrix4(new Matrix4().multiplyMatrices(toModel, mesh.matrixWorld)), material: mesh.material })
  })

  return parts
}

/**
 * One model drawn many times on the Earth, one draw call per mesh in it: each instance stands east-north-up at its
 * longitude, latitude and height, turned to its heading, exact at any distance from the camera and through the
 * globe-to-map morph. A building block for plugins: fleets and columns are made of it.
 *
 * Each frame, `begin` tells whether every instance must be placed again (the camera went far, or the map is morphing);
 * place them, or those that moved, with `setAt`, then `commit`.
 *
 * @example
 * ```ts
 * import { BoxGeometry, Mesh, MeshStandardMaterial } from 'three'
 * import { GeographicInstances, type GeographicInstance } from '@earthkit/globe'
 * import { PLUGIN_API_VERSION, type EarthPlugin } from '@earthkit/globe/plugin'
 *
 * const buoys: GeographicInstance[] = [
 *   { longitudeDegrees: 2, latitudeDegrees: 43, heightMeters: 0, headingDegrees: 0, pitchDegrees: 0, rollDegrees: 0, scaleX: 1, scaleY: 1, scaleZ: 1 },
 * ]
 * const plugin: EarthPlugin = {
 *   name: 'buoys',
 *   apiVersion: PLUGIN_API_VERSION,
 *   install(context) {
 *     const instances = new GeographicInstances({ model: new Mesh(new BoxGeometry(5, 5, 10), new MeshStandardMaterial()) })
 *
 *     context.addObject(instances.object)
 *     context.onUpdate(({ camera, earth }) => {
 *       if (instances.begin(camera, earth.view)) for (const [index, buoy] of buoys.entries()) instances.setAt(index, buoy)
 *       instances.commit(buoys.length)
 *     })
 *     context.onDispose(() => instances.dispose())
 *   },
 * }
 * ```
 */
export class GeographicInstances {
  /** Add it under the earth (`context.addObject`). */
  readonly object = new Group()
  protected readonly parts: Array<{ geometry: BufferGeometry; material: Material | Material[] }>
  protected readonly rebase = new GeographicRebase()
  protected readonly withColors: boolean
  protected meshes: InstancedMesh[] = []
  protected matrices: InstancedBufferAttribute
  protected colors: InstancedBufferAttribute | null = null
  protected view: ViewMorph | null = null
  protected morph = 0
  /** The world copies' reference the instances were placed around, on the flat map. */
  protected referenceX = 0
  protected changed = false
  protected colorsChanged = false
  protected count = 0
  /** How many of them the GPU was sent. */
  protected sentCount = 0

  constructor({ model, capacity = 64, colors = false }: GeographicInstancesOptions) {
    this.parts = modelParts(model)
    if (this.parts.length === 0) throw new Error('GeographicInstances: the model holds no mesh; pass a Mesh, or a group with one in it.')

    this.object.name = 'GeographicInstances'
    this.object.matrixAutoUpdate = false
    this.withColors = colors
    this.matrices = this.createMatrices(Math.max(1, capacity))
    this.build()
  }

  /** Instances there is room for now. */
  get capacity(): number {
    return this.matrices.count
  }

  /** The instanced meshes drawing the model, to raycast against. They are replaced when the capacity grows. */
  getMeshes(): readonly InstancedMesh[] {
    return this.meshes
  }

  /**
   * Starts a frame. True when every instance must be placed again with `setAt`: the first time, when the camera has gone
   * far from where they were placed, and while the globe morphs into the map.
   *
   * @hot
   */
  begin(camera: Camera, view: ViewMorph): boolean {
    this.view = view
    const { morph, worldCopyReferenceXMeters } = view
    // Instances are drawn on the copy of the world nearest the camera: placed again once it went a tenth of the world on.
    const wrapped = morph > 0 && Math.abs(worldCopyReferenceXMeters - this.referenceX) > 4e6
    const moved = this.rebase.update(camera, view)

    if (!moved && !wrapped && morph === this.morph) return false

    this.morph = morph
    this.referenceX = worldCopyReferenceXMeters
    // The objects stand in the scene as the anchors do, so one origin serves the globe and the map: the camera's.
    origin.setFromMatrixPosition(camera.matrixWorld)
    this.object.matrix.makeTranslation(origin.x, origin.y, origin.z)
    this.object.position.copy(origin)
    this.object.matrixWorldNeedsUpdate = true

    return true
  }

  /**
   * Places instance `index`. Makes room when it is past the capacity.
   *
   * @hot
   */
  setAt(index: number, instance: Readonly<GeographicInstance>): void {
    if (index >= this.capacity) this.grow(index + 1)

    place.longitudeRadians = instance.longitudeDegrees * DEGREES
    place.latitudeRadians = instance.latitudeDegrees * DEGREES
    place.heightMeters = instance.heightMeters
    placeOnMap(place, this.view, this.view?.morph ?? 0, frame)
    const { position, quaternion: turn, scale: mapScale } = frame

    turnToHeading(turn, instance)
    if (instance.pitchDegrees !== 0) {
      pitchTurn.x = Math.sin((instance.pitchDegrees * DEGREES) / 2)
      pitchTurn.w = Math.cos((instance.pitchDegrees * DEGREES) / 2)
      turn.multiply(pitchTurn)
    }

    if (instance.rollDegrees !== 0) {
      rollTurn.y = Math.sin((instance.rollDegrees * DEGREES) / 2)
      rollTurn.w = Math.cos((instance.rollDegrees * DEGREES) / 2)
      turn.multiply(rollTurn)
    }

    scale.x = instance.scaleX * mapScale
    scale.y = instance.scaleY * mapScale
    scale.z = instance.scaleZ * mapScale
    position.sub(this.object.position)
    instanceMatrix.compose(position, turn, scale)
    instanceMatrix.toArray(this.matrices.array, index * 16)
    this.changed = true
  }

  /** Sets the colour of instance `index`. Needs `colors: true`. */
  setColorAt(index: number, color: Readonly<Color>): void {
    if (!this.withColors) throw new Error('GeographicInstances.setColorAt: pass `colors: true` to the constructor for a colour per instance.')

    if (index >= this.capacity) this.grow(index + 1)

    color.toArray(this.colors!.array, index * 3)
    this.colorsChanged = true
  }

  /**
   * Draws the first `count` instances, sending those placed since the last time to the GPU.
   *
   * @hot
   */
  commit(count: number): void {
    this.count = Math.min(count, this.capacity)
    for (const mesh of this.meshes) {
      mesh.count = this.count
      mesh.visible = this.count > 0
    }

    if (this.changed || this.count > this.sentCount) {
      this.matrices.clearUpdateRanges()
      this.matrices.addUpdateRange(0, this.count * 16)
      this.matrices.needsUpdate = true
      this.changed = false
      this.sentCount = this.count
    }

    if (this.colorsChanged) {
      this.colors!.needsUpdate = true
      this.colorsChanged = false
    }
  }

  /**
   * Frees the GPU memory, except the model's materials, which are yours. The instances stay: drawn again (a plugin
   * installed anew), they are sent again.
   */
  dispose(): void {
    this.object.removeFromParent()
    for (const mesh of this.meshes) mesh.dispose()

    for (const { geometry } of this.parts) geometry.dispose()
  }

  protected createMatrices(capacity: number): InstancedBufferAttribute {
    return new InstancedBufferAttribute(new Float32Array(capacity * 16), 16)
  }

  /** Makes the instanced meshes over the current buffers: three reads the buffers' size when it compiles them. */
  protected build(): void {
    if (this.withColors) {
      const colors = new InstancedBufferAttribute(new Float32Array(this.capacity * 3).fill(1), 3)

      if (this.colors !== null) colors.array.set(this.colors.array)

      this.colors = colors
      this.colorsChanged = true
    }

    this.meshes = this.parts.map(({ geometry, material }) => {
      const mesh = new InstancedMesh(geometry, material as Material, 0)

      mesh.instanceMatrix = this.matrices
      if (this.colors !== null) mesh.instanceColor = this.colors

      mesh.count = this.count
      mesh.visible = this.count > 0
      // The instances may lie anywhere on Earth.
      mesh.frustumCulled = false
      // Not in the way of raycasts through the scene (the controls'): its owner picks through `getMeshes`.
      mesh.raycast = () => {}
      this.object.add(mesh)

      return mesh
    })
  }

  protected grow(needed: number): void {
    const matrices = this.createMatrices(Math.max(needed, this.capacity * 2))

    matrices.array.set(this.matrices.array)
    this.removeMeshes()
    this.matrices = matrices
    this.build()
    this.changed = true
  }

  protected removeMeshes(): void {
    for (const mesh of this.meshes) {
      mesh.removeFromParent()
      mesh.dispose()
    }

    this.meshes = []
  }
}
