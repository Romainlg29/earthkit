import { Ellipsoid } from '3d-tiles-renderer'
import { Box3, BufferAttribute, BufferGeometry, InterleavedBufferAttribute, Vector3, type Mesh, type Object3D, type TypedArray } from 'three'

import { setFlatAttributesAside } from '../flatPositions.js'
import { canClip, keptAttributes } from './clippedVertices.js'
import {
  applySplit,
  planHolds,
  planSplit,
  reportFailedSplit,
  splitForImagery,
  splitKeysOf,
  splitTileForImagery,
  type ForEachClippedChild,
  type PlannedSplit,
  type SplitHost,
  type SplitKeys,
  type SplitTile,
} from './splitTileForImagery.js'
import type { ClippedSplit, SplitAttributeData, SplitMeshData, TileSplitRequest } from './tileSplitClipping.js'
import type { TileSplitResponse } from './tileSplitTasks.js'
import { keepsSplitAttribute } from './TileSplitClipper.js'

/** Splits the worker holds at once: one clipping, the next waiting, so it never idles and an unloaded tile wastes one at most. */
const MAXIMUM_SPLITS_IN_FLIGHT = 2

/** Starts the split worker shipped with the library. */
const createTileSplitWorker = (): Worker => {
  // The build rewrites this path to the bundled worker (dist/split-worker.js).
  return new Worker(new URL('./tileSplitWorker.ts', import.meta.url), { type: 'module', name: 'earthkit tile splits' })
}

type SourceAttribute = BufferAttribute | InterleavedBufferAttribute

/** What a mesh's geometry was when its copy was sent: the clip read these, so they must not have changed when it lands. */
interface MeshSource {
  geometry: BufferGeometry
  index: BufferAttribute | null
  /** The kept attributes, in the geometry's order: their names. */
  names: string[]
  attributes: SourceAttribute[]
  /** The index's version, then each kept attribute's. */
  versions: number[]
}

/** A split in the worker. */
interface SplitJob extends PlannedSplit {
  id: number
  scene: Object3D
  sources: MeshSource[]
  /** The tile was unloaded or split again since: the answer is dropped. */
  cancelled: boolean
}

/** What `ImagerySplitter` reports to its plugin. */
export interface ImagerySplitterOptions {
  /** Runs main-thread split work, to count its time. */
  measure: (work: () => void) => void
  /** A split the worker made was given to its tile (or dropped): the plugin may start the next and draw a frame. */
  onSettled: () => void
  /** Upstream's `expandVirtualChildren`, whose private keys a split sets (`findSplitKeys`), and which splits without them. */
  expandVirtualChildren: (scene: Object3D, tile: object) => Promise<void>
  /** Starts the worker; null splits on the main thread. Default: the shipped worker where workers exist. */
  createWorker?: (() => Worker) | null
}

const versionOf = (attribute: SourceAttribute | BufferAttribute): number =>
  attribute instanceof InterleavedBufferAttribute ? attribute.data.version : attribute.version

const meshesOf = (object: Object3D): Mesh[] => {
  const meshes: Mesh[] = []

  object.traverse(child => {
    if ((child as { isMesh?: boolean }).isMesh === true) meshes.push(child as Mesh)
  })

  return meshes
}

/** A copy of the geometry's attributes for the worker (each interleaved buffer once), its buffers listed in `transfer`. */
const meshData = (mesh: Mesh, transfer: ArrayBuffer[]): SplitMeshData => {
  const geometry = mesh.geometry
  const attributes: SplitAttributeData[] = []
  const buffers: TypedArray[] = []
  const strides: number[] = []
  const bufferIndices = new Map<object, number>()
  const copy = (array: TypedArray): TypedArray => {
    const copied = array.slice()

    transfer.push(copied.buffer as ArrayBuffer)

    return copied
  }

  for (const name in geometry.attributes) {
    const attribute = geometry.attributes[name] as SourceAttribute
    const { itemSize, normalized } = attribute

    if (attribute instanceof InterleavedBufferAttribute) {
      let buffer = bufferIndices.get(attribute.data)

      if (buffer === undefined) {
        buffer = buffers.length
        bufferIndices.set(attribute.data, buffer)
        buffers.push(copy(attribute.data.array))
        strides.push(attribute.data.stride)
      }

      attributes.push({ name, itemSize, normalized, array: null, buffer, offset: attribute.offset })
    } else {
      attributes.push({ name, itemSize, normalized, array: copy(attribute.array), buffer: 0, offset: 0 })
    }
  }

  const index = geometry.index === null ? null : copy(geometry.index.array)

  return { matrixWorld: new Float64Array(mesh.matrixWorld.elements), index, attributes, buffers, strides }
}

/** What the clip reads of the mesh's geometry, to check when it lands. */
const sourceOf = (geometry: BufferGeometry, names: string[]): MeshSource => {
  const attributes = names.map(name => geometry.getAttribute(name))
  const index = geometry.index

  return { geometry, index, names, attributes, versions: [index === null ? 0 : index.version, ...attributes.map(attribute => versionOf(attribute))] }
}

/** Whether the scene's meshes are still those the worker got, with the same values: then the worker's clip is the one now. */
const sourcesHold = (scene: Object3D, sources: MeshSource[]): boolean => {
  const meshes = meshesOf(scene)

  if (meshes.length !== sources.length) return false

  return sources.every(({ geometry, index, names, attributes, versions }, mesh) => {
    if (meshes[mesh]!.geometry !== geometry || geometry.index !== index || (index !== null && index.version !== versions[0])) return false

    return names.every(
      (name, attribute) => geometry.getAttribute(name) === attributes[attribute] && versionOf(attributes[attribute]!) === versions[attribute + 1],
    )
  })
}

/** The worker's piece of a mesh, built as `TileSplitClipper`'s `finishClip` builds it, with the box the region's reading left. */
const pieceOf = (source: MeshSource, split: ClippedSplit, slot: number, firstAttribute: number): BufferGeometry => {
  const geometry = new BufferGeometry()

  geometry.setIndex(new BufferAttribute(split.indices[slot]!, 1, false))

  source.names.forEach((name, offset) => {
    const attribute = source.attributes[offset]!
    const piece = new BufferAttribute(split.attributes[firstAttribute + offset]!, attribute.itemSize, attribute.normalized)

    piece.gpuType = (attribute as BufferAttribute).gpuType
    geometry.setAttribute(name, piece)
  })

  const box = split.boxes.subarray(slot * 6, slot * 6 + 6)

  if (!Number.isNaN(box[0]!)) geometry.boundingBox = new Box3(new Vector3(box[0], box[1], box[2]), new Vector3(box[3], box[4], box[5]))

  return geometry
}

/** The worker's children as upstream's `clipObject` makes them: copies of the clone, each mesh's geometry its piece. */
const workerChildren =
  ({ plan, sources }: SplitJob, split: ClippedSplit): ForEachClippedChild =>
  visit => {
    const attributesPerChild = sources.reduce((sum, source) => sum + source.names.length, 0)
    const children = split.indices.length / sources.length

    for (let child = 0; child < children; child++) {
      const result = plan.clone.clone()
      const empty: Object3D[] = []
      let mesh = 0
      let firstAttribute = child * attributesPerChild

      result.traverse(object => {
        if ((object as { isMesh?: boolean }).isMesh !== true) return

        const source = sources[mesh]!
        const geometry = pieceOf(source, split, child * sources.length + mesh, firstAttribute)

        ;(object as Mesh).geometry = geometry
        if (geometry.index!.count === 0) empty.push(object)

        firstAttribute += source.names.length
        mesh++
      })

      for (const object of empty) object.removeFromParent()

      const region = split.regions.subarray(child * 6, child * 6 + 6)

      visit(result, Number.isNaN(region[0]!) ? null : Array.from(region))
    }
  }

/**
 * Splits terrain tiles for their imagery in a worker once the first view has loaded (the tile is drawn whole meanwhile),
 * with the same children as on the main thread; on the main thread before, and where no worker starts. One per plugin.
 *
 * @internal
 */
export class ImagerySplitter {
  protected worker: Worker | null = null
  /** False once the worker failed: splits stay on the main thread. */
  protected canUseWorker: boolean
  protected readonly createWorker: (() => Worker) | null
  protected readonly measure: (work: () => void) => void
  protected readonly onSettled: () => void
  protected readonly expandVirtualChildren: (scene: Object3D, tile: object) => Promise<void>
  /** Splits in the worker, by id, cancelled ones included until they come back. */
  protected readonly jobs = new Map<number, SplitJob>()
  /** The live split of each tile in the worker. */
  protected readonly tileJobs = new Map<object, SplitJob>()
  protected nextId = 0

  constructor({
    measure,
    onSettled,
    expandVirtualChildren,
    createWorker = typeof Worker === 'undefined' ? null : createTileSplitWorker,
  }: ImagerySplitterOptions) {
    this.measure = measure
    this.expandVirtualChildren = expandVirtualChildren
    this.onSettled = onSettled
    this.createWorker = createWorker
    this.canUseWorker = createWorker !== null
  }

  /** Tiles whose split is in the worker. */
  get pendingCount(): number {
    return this.tileJobs.size
  }

  /** Whether another split may start now: the worker has room, or splits run here. */
  get canStart(): boolean {
    return this.worker === null || this.jobs.size < MAXIMUM_SPLITS_IN_FLIGHT
  }

  /** Splits the tile as upstream's `expandVirtualChildren` would: in the worker when `offThread`, else now. */
  split(host: SplitHost, scene: Object3D, tile: object, offThread: boolean): void {
    const { expandVirtualChildren } = this

    this.cancel(tile)
    const keys = splitKeysOf(expandVirtualChildren)

    if (keys !== null && offThread && this.startWorker()) {
      this.measure(() => this.start(host, scene, tile as SplitTile, keys))

      return
    }

    this.measure(() => {
      const putBack = setFlatAttributesAside(scene)

      splitForImagery(host, scene, tile, expandVirtualChildren)
      putBack()
    })
  }

  /** Forgets a tile's split in the worker: it was unloaded. */
  cancel(tile: object): void {
    const job = this.tileJobs.get(tile)

    if (job === undefined) return

    job.cancelled = true
    this.tileJobs.delete(tile)
  }

  dispose(): void {
    this.worker?.terminate()
    this.worker = null
    this.canUseWorker = false
    this.jobs.clear()
    this.tileJobs.clear()
  }

  /** Whether the worker runs, starting it the first time. */
  protected startWorker(): boolean {
    if (this.worker !== null || !this.canUseWorker) return this.worker !== null

    try {
      this.worker = this.createWorker!()
    } catch (error) {
      this.loseWorker(`it did not start (${(error as Error).message})`)

      return false
    }

    this.worker.onmessage = ({ data }: MessageEvent<TileSplitResponse>) => this.finish(data)
    // A module worker that cannot load (a bundler that does not follow `new URL(…, import.meta.url)`, a CSP) fails here.
    this.worker.onerror = event => this.loseWorker(event.message ?? 'it did not load')

    return true
  }

  /** Plans the tile's split and sends it to the worker; splits it here when its geometry is not one the worker reproduces. */
  protected start(host: SplitHost, scene: Object3D, tile: SplitTile, keys: SplitKeys): void {
    const putBack = setFlatAttributesAside(scene)

    try {
      const plan = planSplit(host, scene, tile)

      if (plan === null) return

      const meshes = meshesOf(plan.clone)
      const names = meshes.map(mesh => keptAttributes(keepsSplitAttribute, mesh.geometry))

      if (!meshes.every((mesh, index) => canClip(mesh.geometry, names[index]!))) {
        splitTileForImagery(host, scene, tile, keys)

        return
      }

      const transfer: ArrayBuffer[] = []
      const surface = host.tiles?.surface
      const findsRegion = tile.boundingVolume.region !== undefined && surface !== undefined && Object.getPrototypeOf(surface) === Ellipsoid.prototype
      const request: TileSplitRequest = {
        id: this.nextId++,
        planes: new Float64Array(plan.directions.flatMap(direction => [direction.x, direction.y, direction.z, plan.center.x, plan.center.y, plan.center.z])),
        radii: findsRegion ? new Float64Array((surface as Ellipsoid).radius.toArray()) : null,
        meshes: meshes.map(mesh => meshData(mesh, transfer)),
      }
      const job: SplitJob = {
        id: request.id,
        host,
        scene,
        tile,
        keys,
        plan,
        sources: meshes.map((mesh, index) => sourceOf(mesh.geometry, names[index]!)),
        cancelled: false,
      }

      // Listed once posted: a request that cannot be posted leaves nothing pending.
      this.worker!.postMessage(request, transfer)
      this.jobs.set(job.id, job)
      this.tileJobs.set(tile, job)
    } catch (error) {
      reportFailedSplit(error)
    } finally {
      putBack()
    }
  }

  /** Gives the tile the worker's children, unless it was unloaded, or changed so that a split now would cut it otherwise. */
  protected finish(response: TileSplitResponse): void {
    const job = this.jobs.get(response.id)

    if (job === undefined) return

    this.jobs.delete(job.id)

    if (!job.cancelled) {
      this.tileJobs.delete(job.tile)
      this.measure(() => this.give(job, response))
    }

    this.onSettled()
  }

  protected give(job: SplitJob, { split, error }: TileSplitResponse): void {
    const { host, scene, tile, keys, plan } = job

    try {
      if (split === undefined) throw new Error(error)

      if (!sourcesHold(scene, job.sources) || !planHolds(host, tile, plan)) return void this.start(host, scene, tile, keys)

      applySplit(job, workerChildren(job, split))
    } catch (caught) {
      reportFailedSplit(caught)
    }
  }

  /** The worker failed: its splits, and every split from now on, run on the main thread. */
  protected loseWorker(reason: string): void {
    console.warn(
      `ImageOverlayPlugin: the tile split worker failed (${reason}); splitting terrain tiles for their imagery on the main thread from now on. ` +
        "Let the page start the library's module workers: a bundler that follows `new Worker(new URL(…, import.meta.url))`, and a Content-Security-Policy whose worker-src allows them.",
    )

    const jobs = [...this.tileJobs.values()]

    this.dispose()

    for (const { host, scene, tile, keys } of jobs) {
      this.measure(() => {
        const putBack = setFlatAttributesAside(scene)

        try {
          splitTileForImagery(host, scene, tile, keys)
        } catch (error) {
          reportFailedSplit(error)
        } finally {
          putBack()
        }
      })
    }

    if (jobs.length > 0) this.onSettled()
  }
}
