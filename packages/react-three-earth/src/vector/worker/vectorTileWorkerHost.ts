// The vector tile worker's message protocol: one MapLibre style loaded, its tiles tessellated and its queries answered.
import { mapCommandGeoJsonData, mapStyleGeoJsonData, restoreTransferredFeatures } from '../featureTransfer.js'
import { MapStyleProcessor, type MapStyleProcessorHooks } from './MapStyleProcessor.js'
import {
  collectImageAtlasTransferables,
  collectTransferables,
  type ResourceAnswer,
  type ResourceRequest,
  type WorkerRequest,
  type WorkerResponse,
} from './types.js'

type RequestOf<Type extends WorkerRequest['type']> = Extract<WorkerRequest, { type: Type }>

/** The requests answered by one call of the processor. */
type QueryRequest = RequestOf<'style' | 'layerTypes' | 'sourceQuery' | 'featureState' | 'queryRendered' | 'querySource' | 'image'>

const QUERY_TYPES: ReadonlySet<WorkerRequest['type']> = new Set<QueryRequest['type']>([
  'style',
  'layerTypes',
  'sourceQuery',
  'featureState',
  'queryRendered',
  'querySource',
  'image',
])

const isQueryRequest = (data: WorkerRequest): data is QueryRequest => QUERY_TYPES.has(data.type)

/** Answers the messages the main thread's `MapStyleBackend` posts to the vector tile worker. */
export class VectorTileWorkerHost {
  protected processor: Promise<MapStyleProcessor> | null = null
  /** The last processor that loaded: a reload after a failed one still keeps its atlases and slots. */
  protected loaded: MapStyleProcessor | undefined
  protected readonly controllers = new Map<number, AbortController>()
  /** Requests waiting for the main thread's `resource` answer. */
  protected readonly resourceRequests = new Map<number, { resolve: (answer: ResourceAnswer) => void; reject: (reason: unknown) => void }>()
  protected nextResourceId = 1
  /** Pieces of large GeoJSON collections, by transfer, until the message that names them arrives. */
  protected readonly receivedFeatures = new Map<number, unknown[][]>()
  protected readonly hooks: MapStyleProcessorHooks = {
    resolveResource: (request, signal) => this.requestResource(request, signal),
  }

  constructor(protected readonly scope: DedicatedWorkerGlobalScope) {}

  receive(data: WorkerRequest): void {
    if (isQueryRequest(data)) this.answerQuery(data)
    else this.receiveControl(data)
  }

  /** The requests that load, invalidate, tile or carry data rather than ask the processor a question. */
  protected receiveControl(data: Exclude<WorkerRequest, QueryRequest>): void {
    switch (data.type) {
      case 'features':
        this.receiveFeatures(data)

        return
      case 'discardFeatures':
        for (const transfer of data.transfers) this.receivedFeatures.delete(transfer)

        return
      case 'init':
      case 'reload':
        this.load(data)

        return
      case 'invalidate':
        // Messages arrive in order: tile requests sent after this one fetch again.
        this.processor?.then(created => created.invalidate(data.rectangles)).catch(() => {})

        return
      case 'resource':
        this.answerResource(data)

        return
      case 'cancel':
        this.controllers.get(data.id)?.abort(new DOMException('cancelled', 'AbortError'))
        this.controllers.delete(data.id)

        return
      case 'tile':
        void this.processTile(data)
    }
  }

  protected answerQuery(data: QueryRequest): void {
    switch (data.type) {
      case 'style': {
        const commands = this.receivedFeatures.size > 0 ? mapCommandGeoJsonData(data.commands, value => this.restore(value)) : data.commands

        void this.answer(data.id, created => created.applyCommands(commands))

        return
      }
      case 'layerTypes':
        void this.answer(data.id, created => created.setLayerTypes(data.layerTypes))

        return
      case 'sourceQuery':
        void this.answer(data.id, created => created.querySource(data.sourceId, data.query))

        return
      case 'featureState':
        void this.answer(data.id, created => {
          created.applyFeatureStates(data.changes)

          return null
        })

        return
      case 'queryRendered':
        void this.answer(data.id, created => created.queryRenderedFeatures(data.query))

        return
      case 'querySource':
        void this.answer(data.id, created => created.querySourceFeatures(data.query))

        return
      case 'image':
        void this.answer(data.id, created => created.setImage(data.imageId, data.image))
    }
  }

  protected receiveFeatures(data: RequestOf<'features'>): void {
    let pieces = this.receivedFeatures.get(data.transfer)

    if (pieces === undefined) this.receivedFeatures.set(data.transfer, (pieces = []))

    pieces.push(data.features)
  }

  protected restore(data: unknown): unknown {
    return restoreTransferredFeatures(data, this.receivedFeatures)
  }

  protected load(data: RequestOf<'init' | 'reload'>): void {
    if (this.receivedFeatures.size > 0) data.options = { ...data.options, style: mapStyleGeoJsonData(data.options.style, value => this.restore(value)) }

    // A reload keeps the glyph atlas and colour slots of the processor it replaces: buckets still drawn use them.
    const next =
      data.type === 'reload'
        ? (this.processor?.catch(() => this.loaded) ?? Promise.resolve(this.loaded)).then(old => MapStyleProcessor.create(data.options, this.hooks, old))
        : Promise.resolve().then(() => MapStyleProcessor.create(data.options, this.hooks))

    this.processor = next
    next.then(
      created => {
        this.loaded = created
        this.post(created, { type: 'result', id: data.id, value: created.summary })
      },
      (error: unknown) => {
        // A failed reload leaves the last style drawing: later requests go to it.
        if (this.processor === next && this.loaded !== undefined) this.processor = Promise.resolve(this.loaded)

        this.fail(data.id, error)
      },
    )
  }

  /** Posts the processor's answer to a request, or the error it threw. */
  protected async answer(id: number, compute: (processor: MapStyleProcessor) => unknown): Promise<void> {
    try {
      const created = await this.requireProcessor()
      const value = compute(created)

      this.post(created, { type: 'result', id, value: value instanceof Promise ? ((await value) as unknown) : value })
    } catch (error) {
      this.fail(id, error)
    }
  }

  protected async processTile({ id, request }: RequestOf<'tile'>): Promise<void> {
    const controller = new AbortController()

    this.controllers.set(id, controller)
    try {
      const created = await this.requireProcessor()
      const bucket = await created.processTile(request, controller.signal)

      // Taken right before posting, so a bucket always arrives after the glyphs it uses.
      bucket.atlas = created.takeAtlasUpdate()
      this.post(created, { type: 'result', id, value: bucket }, collectTransferables(bucket))
    } catch (error) {
      this.fail(id, error)
    } finally {
      this.controllers.delete(id)
    }
  }

  protected requestResource(request: ResourceRequest, signal?: AbortSignal): Promise<ResourceAnswer> {
    return new Promise<ResourceAnswer>((resolve, reject) => {
      signal?.throwIfAborted()
      const id = this.nextResourceId++

      this.resourceRequests.set(id, { resolve, reject })
      this.scope.postMessage({ type: 'resource', id, request } satisfies WorkerResponse)
      signal?.addEventListener(
        'abort',
        () => {
          if (!this.resourceRequests.delete(id)) return

          this.scope.postMessage({ type: 'resource-cancel', id } satisfies WorkerResponse)
          reject(signal.reason as Error)
        },
        { once: true },
      )
    })
  }

  protected answerResource(data: RequestOf<'resource'>): void {
    const pending = this.resourceRequests.get(data.id)

    if (pending === undefined) return

    this.resourceRequests.delete(data.id)
    if (data.answer === null) pending.reject(new Error(data.error ?? 'MapStyleSource: the request was refused'))
    else pending.resolve(data.answer)
  }

  /**
   * Posts a result with the image atlas changes and colour slots made since the last post, so they always arrive
   * before what uses them.
   */
  protected post(created: MapStyleProcessor | null, response: WorkerResponse, transfer: Transferable[] = []): void {
    if (created !== null && response.type === 'result') {
      const imageAtlas = created.takeImageAtlasUpdate()

      if (imageAtlas !== null) {
        response.imageAtlas = imageAtlas
        transfer.push(...collectImageAtlasTransferables(imageAtlas))
      }
    }

    if (created !== null && (response.type === 'result' || response.type === 'error')) {
      const featureColors = created.takeFeatureColorUpdate()

      if (featureColors !== null) {
        response.featureColors = featureColors
        transfer.push(featureColors.slots.buffer as ArrayBuffer, featureColors.colors.buffer as ArrayBuffer)
      }
    }

    try {
      this.scope.postMessage(response, transfer)
    } catch (error) {
      // A buffer that cannot be transferred: post copies instead, so the atlas and colour updates taken above
      // are not lost.
      console.warn('vector tile worker: a result could not be transferred, so it was copied.', error)
      this.scope.postMessage(response)
    }
  }

  protected fail(id: number, error: unknown): void {
    const { name = 'Error', message = String(error) } = error instanceof Error || error instanceof DOMException ? error : {}

    this.post(null, { type: 'error', id, name, message })
  }

  protected requireProcessor(): Promise<MapStyleProcessor> {
    return this.processor ?? Promise.reject(new Error('MapStyleSource worker: request before init'))
  }
}
