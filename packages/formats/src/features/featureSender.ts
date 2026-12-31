import type { CoordinateSystem } from '../crs/coordinateSystem.js'
import type { Project } from '../crs/project.js'
import { messageOf } from '../errors.js'
import type { GeoJsonFeature } from '../validate.js'
import { NotingSink, type FeatureNotes, type FeatureParser } from './sink.js'

/** @internal */
export interface FeatureRequest<Options, Input = Blob> {
  file: Input
  options: Options
  /** The app gave a `projection`, which stays on the page. */
  projects?: boolean
}

/** Positions for the page to convert.
 * @internal */
export interface ProjectRequest {
  project: Float64Array<ArrayBuffer>
  system: CoordinateSystem
}

/** @internal */
export interface ProjectReply {
  projected: Float64Array<ArrayBuffer>
}

/** One of a batch of features as a JSON array in UTF-8, the end of the file, or what went wrong.
 * @internal */
export interface FeatureReply extends Partial<ProjectRequest> {
  batch?: Uint8Array<ArrayBuffer>
  notes?: FeatureNotes
  error?: string
}

/** Characters of JSON per batch: about 1 ms of parsing on a desktop. */
const BATCH_CHARACTERS = 128 * 1024
/** Batches the page has not read yet, to bound the memory. */
const MOST_IN_FLIGHT = 4

type Post = (reply: FeatureReply, transfer: ArrayBuffer[]) => void

/**
 * The worker's side of the round trip to the app's projection.
 * @internal
 */
export class ProjectionPort {
  protected resolve: ((xy: Float64Array<ArrayBuffer>) => void) | undefined

  constructor(protected readonly post: (request: ProjectRequest, transfer: ArrayBuffer[]) => void) {}

  readonly project: Project = (xy, system) =>
    new Promise(resolve => {
      this.resolve = resolve
      this.post({ project: xy, system }, [xy.buffer])
    })

  answer(reply: ProjectReply): void {
    this.resolve?.(reply.projected)
    this.resolve = undefined
  }
}

class SendingSink extends NotingSink {
  protected pending: string[] = []
  protected characters = 0
  protected inFlight = 0
  protected resume: (() => void) | undefined
  protected readonly encoder = new TextEncoder()

  constructor(protected readonly post: Post) {
    super()
  }

  add(feature: GeoJsonFeature): Promise<void> | undefined {
    if (feature.geometry === null) {
      this.warn('no-geometry', count => `${count} ${count === 1 ? 'feature has' : 'features have'} no geometry and will not show on the map.`)
    }

    const text = JSON.stringify(feature)

    this.pending.push(text)
    this.characters += text.length

    return this.characters < BATCH_CHARACTERS ? undefined : this.flush()
  }

  flush(): Promise<void> | undefined {
    if (this.pending.length === 0) return undefined

    const batch = this.encoder.encode(`[${this.pending.join(',')}]`)

    this.pending = []
    this.characters = 0
    this.inFlight++
    this.post({ batch }, [batch.buffer])

    if (this.inFlight < MOST_IN_FLIGHT) return undefined

    return new Promise(resolve => {
      this.resume = resolve
    })
  }

  acknowledge(): void {
    this.inFlight--
    this.resume?.()
    this.resume = undefined
  }
}

/**
 * The worker's side of a read into objects. It takes the request, then null for each batch the page has read, and the
 * positions it asked the page to convert.
 * @internal
 */
export const createFeatureSender = <Options, Input = Blob>(
  parse: FeatureParser<Options, Input>,
  post: Post,
): ((message: FeatureRequest<Options, Input> | ProjectReply | null) => void) => {
  const sink = new SendingSink(post)
  const port = new ProjectionPort(post)

  const start = async ({ file, options, projects }: FeatureRequest<Options, Input>): Promise<void> => {
    try {
      if (projects === true) sink.project = port.project

      await parse(file, options, sink)
      await sink.flush()
      post({ notes: sink.notes() }, [])
    } catch (error) {
      post({ error: messageOf(error) }, [])
    }
  }

  return message => {
    if (message === null) sink.acknowledge()
    else if ('projected' in message) port.answer(message)
    else void start(message)
  }
}
