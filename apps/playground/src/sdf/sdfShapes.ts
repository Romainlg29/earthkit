// An example earthkit plugin: raymarched signed-distance shapes on the globe. Each shape is a box mesh whose fragment
// shader sphere-traces a distance function and writes the hit's true depth, lit by the scene and in a geographic anchor.
import { compileInBackground } from '@earthkit/globe/rendering'
import { createFlatMapEmissionNode, createLocalCameraPositionNode, depthFromViewZ } from '@earthkit/globe/nodes'
import { PLUGIN_API_VERSION, type EarthPlugin, type PluginContext } from '@earthkit/globe/plugin'
import { type Anchor, type ElevatedTuple } from '@earthkit/globe'
import { BackSide, BoxGeometry, Color, MathUtils, Mesh, Vector2, Vector3, type PerspectiveCamera } from 'three'
import {
  Break,
  Discard,
  float,
  Fn,
  If,
  Loop,
  max,
  min,
  modelViewMatrix,
  normalize,
  positionLocal,
  positionView,
  transformNormalToView,
  uniform,
  vec3,
  vec4,
} from 'three/tsl'
import { MeshStandardNodeMaterial, type Node } from 'three/webgpu'

import type { DistanceFunction } from './distance'

export interface SdfShapeOptions {
  position: ElevatedTuple
  /** Turns the shape clockwise from north. Default: 0. */
  headingDegrees?: number
  /** Half extents of the box the shape is traced in, in metres. Keep it tight: cost grows with its pixels. */
  halfSizeMeters: readonly [number, number, number]
  distanceFunction: DistanceFunction
  /** Default: '#ffffff'. */
  color?: string
  /** Most sphere-tracing steps per pixel. Default: 64, at most 128. */
  maximumMarchSteps?: number
}

const STEP_LIMIT = 128
const drawingBufferSize = new Vector2()

/** A shape traced in its box. Add it with `plugin.add(shape)` (or `<SdfShape>`), which gives it its material. */
export class SdfShape extends Mesh<BoxGeometry, MeshStandardNodeMaterial> {
  readonly options: SdfShapeOptions
  readonly halfSize: Vector3
  readonly baseColor: Color
  maximumMarchSteps: number

  constructor(options: SdfShapeOptions) {
    super(new BoxGeometry(2, 2, 2))
    this.options = options
    this.name = 'SdfShape'
    this.halfSize = new Vector3(...options.halfSizeMeters)
    // The unit box becomes the shape's box; the shader works in metres from this.
    this.scale.copy(this.halfSize)
    this.baseColor = new Color(options.color ?? '#ffffff')
    this.maximumMarchSteps = Math.min(options.maximumMarchSteps ?? 64, STEP_LIMIT)
    this.frustumCulled = true
    this.visible = false // until the plugin gives it a material
  }
}

interface MarchFrame {
  halfSize: Node<'vec3'>
  exitPoint: Node<'vec3'>
  direction: Node<'vec3'>
  cameraToExitMeters: Node<'float'>
  maximumSteps: Node<'float'>
  pixelAngleRadians: Node<'float'>
}

/** Sphere-traces the distance function backwards from where the view ray leaves the box; the hit, in the box's frame. */
const marchToSurface = (distanceFunction: DistanceFunction, frame: MarchFrame) => {
  const { halfSize, exitPoint, direction, cameraToExitMeters, maximumSteps, pixelAngleRadians } = frame

  return Fn(() => {
    // Slab method, backwards from the exit point: how far back along the ray the box begins.
    const backwards = direction.negate()
    const safeBackwards = vec3(
      backwards.x.abs().max(1e-6).mul(backwards.x.sign().add(0.5).sign()),
      backwards.y.abs().max(1e-6).mul(backwards.y.sign().add(0.5).sign()),
      backwards.z.abs().max(1e-6).mul(backwards.z.sign().add(0.5).sign()),
    )
    const first = halfSize.negate().sub(exitPoint).div(safeBackwards)
    const second = halfSize.sub(exitPoint).div(safeBackwards)
    const far = max(first, second)
    // The camera may be inside the box: then the march starts at the camera.
    const entryDistance = min(min(far.x, min(far.y, far.z)), cameraToExitMeters)
      .max(0)
      .toVar()
    const travelled = float(0).toVar()
    const hit = float(0).toVar()
    const range = cameraToExitMeters.sub(entryDistance).toVar() // camera to the march start

    Loop(STEP_LIMIT, ({ i }: { i: Node<'int'> }) => {
      If(float(i).greaterThanEqual(maximumSteps), () => Break())
      const point = exitPoint.sub(direction.mul(entryDistance.sub(travelled)))
      const step = distanceFunction(point)

      If(step.lessThan(pixelAngleRadians.mul(range.add(travelled)).max(1e-3)), () => {
        hit.assign(1)
        Break()
      })
      travelled.addAssign(step)
      If(travelled.greaterThan(entryDistance), () => Break())
    })
    // The camera inside the solid: nothing sensible to draw.
    If(hit.equal(1).and(travelled.lessThanEqual(0)).and(entryDistance.greaterThanEqual(cameraToExitMeters)), () => Discard())
    If(hit.equal(0), () => Discard())

    return exitPoint.sub(direction.mul(entryDistance.sub(travelled)))
  })().toVar()
}

/** The tetrahedron gradient of the distance function at the surface, in metres. */
const tetrahedronGradient = (distanceFunction: DistanceFunction, surface: Node<'vec3'>, epsilon: Node<'float'>) => {
  const firstVertex = vec3(1, -1, -1)
  const secondVertex = vec3(-1, -1, 1)
  const thirdVertex = vec3(-1, 1, -1)
  const fourthVertex = vec3(1, 1, 1)

  return firstVertex
    .mul(distanceFunction(surface.add(firstVertex.mul(epsilon))))
    .add(secondVertex.mul(distanceFunction(surface.add(secondVertex.mul(epsilon)))))
    .add(thirdVertex.mul(distanceFunction(surface.add(thirdVertex.mul(epsilon)))))
    .add(fourthVertex.mul(distanceFunction(surface.add(fourthVertex.mul(epsilon)))))
}

/**
 * Builds the material for one distance function. Size, colour and step count are per-object uniforms, so
 * every shape using the same function shares one pipeline.
 */
const createSdfMaterial = (
  distanceFunction: DistanceFunction,
  { view }: { view: Parameters<typeof createFlatMapEmissionNode>[1] },
): MeshStandardNodeMaterial => {
  const material = new MeshStandardNodeMaterial({ side: BackSide, roughness: 0.6, metalness: 0 })
  const halfSize = uniform(new Vector3()).onObjectUpdate(({ object }) => (object as SdfShape).halfSize)
  const maximumSteps = uniform(64).onObjectUpdate(({ object }) => (object as SdfShape).maximumMarchSteps)
  // The angle one pixel covers: the hit tolerance grows with range, so far shapes converge in a few steps.
  const pixelAngleRadians = uniform(0).onRenderUpdate(({ renderer, camera }) => {
    const fov = (camera as PerspectiveCamera | undefined)?.fov ?? 60
    const height = renderer === null || renderer === undefined ? 1 : renderer.getDrawingBufferSize(drawingBufferSize).y

    return MathUtils.degToRad(fov) / Math.max(height, 1)
  })
  // The camera in the unit box's frame, computed in 64-bit on the CPU; in metres below.
  const cameraPosition = createLocalCameraPositionNode().mul(halfSize)
  // Back faces: positionLocal is where the view ray leaves the box. Everything here stays small.
  const exitPoint = positionLocal.mul(halfSize)
  const towardsExit = exitPoint.sub(cameraPosition)
  const cameraToExitMeters = towardsExit.length()
  const direction = towardsExit.div(cameraToExitMeters)

  const surface = marchToSurface(distanceFunction, { halfSize, exitPoint, direction, cameraToExitMeters, maximumSteps, pixelAngleRadians })

  // View-space hit from small numbers only: the box fragment plus the local offset, through the model-view rotation.
  const viewHit = positionView.add(modelViewMatrix.mul(vec4(surface.sub(exitPoint).div(halfSize), 0)).xyz)

  material.depthNode = depthFromViewZ(viewHit.z)
  // Tetrahedron gradient, in metres; into the unit box's frame (times the half size), then view space.
  const epsilon = float(0.01).max(pixelAngleRadians.mul(viewHit.z.negate()))
  const gradient = tetrahedronGradient(distanceFunction, surface, epsilon)

  material.normalNode = normalize(transformNormalToView(normalize(gradient.mul(halfSize))))
  const color = uniform(new Color()).onObjectUpdate(({ object }) => (object as SdfShape).baseColor)

  material.colorNode = color
  // On the flat map the sun fades out: emit the colour there, as flat terrain does.
  material.emissiveNode = createFlatMapEmissionNode(color, view)

  return material
}

type MaterialView = Parameters<typeof createFlatMapEmissionNode>[1]

/** One material per distance function, compiled in the background and kept until uninstall: a shape built again draws at once. */
const createMaterialRegistry = () => {
  const materials = new Map<DistanceFunction, { material: MeshStandardNodeMaterial; users: number }>()

  return {
    acquire(distanceFunction: DistanceFunction, view: MaterialView): MeshStandardNodeMaterial {
      let entry = materials.get(distanceFunction)

      if (entry === undefined) {
        entry = { material: createSdfMaterial(distanceFunction, { view }), users: 0 }
        // A new shape shows once its shader has compiled, rather than stall the frame it appears in.
        compileInBackground(entry.material, { onlyBeforeFirstDraw: true })
        materials.set(distanceFunction, entry)
      }

      entry.users++

      return entry.material
    },
    release(distanceFunction: DistanceFunction): void {
      const entry = materials.get(distanceFunction)

      if (entry !== undefined) entry.users--
    },
    disposeAll(): void {
      for (const { material } of materials.values()) material.dispose()

      materials.clear()
    },
    size: () => materials.size,
  }
}

export interface SdfShapesPlugin extends EarthPlugin {
  /** Shows a shape. Shapes added before the plugin is installed wait for it. */
  add(shape: SdfShape): void
  /** Hides a shape. Its material stays, compiled, until the plugin is uninstalled: one per distance function. */
  remove(shape: SdfShape): void
}

/** The `sdf-shapes` plugin. One instance per earth. */
export const sdfShapes = (): SdfShapesPlugin => {
  let context: PluginContext | null = null
  const shapes = new Map<SdfShape, { anchor: Anchor; removeObject: () => void } | null>()
  const materials = createMaterialRegistry()

  const attach = (shape: SdfShape, active: PluginContext) => {
    const { position, headingDegrees } = shape.options
    const anchor = active.earth.createAnchor(position, { headingDegrees })

    anchor.add(shape)
    shape.material = materials.acquire(shape.options.distanceFunction, active.earth.view)
    shape.visible = true
    shapes.set(shape, { anchor, removeObject: active.addObject(anchor) })
  }
  const detach = (shape: SdfShape) => {
    const entry = shapes.get(shape)

    if (entry === null || entry === undefined) return

    entry.removeObject()
    entry.anchor.dispose()
    entry.anchor.remove(shape)
    shape.visible = false
    materials.release(shape.options.distanceFunction)
    shapes.set(shape, null)
  }

  return {
    name: 'sdf-shapes',
    apiVersion: PLUGIN_API_VERSION,
    install(installed) {
      context = installed
      for (const shape of shapes.keys()) attach(shape, installed)

      installed.earth.requestFrame()
    },
    uninstall() {
      for (const shape of shapes.keys()) detach(shape)

      materials.disposeAll()
      context = null
    },
    add(shape) {
      if (shapes.has(shape)) return

      shapes.set(shape, null)
      if (context !== null) {
        attach(shape, context)
        context.earth.requestFrame()
      }
    },
    remove(shape) {
      detach(shape)
      shapes.delete(shape)
      shape.geometry.dispose()
      context?.earth.requestFrame()
    },
    inspect: () => ({ shapes: shapes.size, shown: [...shapes.values()].filter(entry => entry !== null).length, pipelines: materials.size() }),
  }
}
