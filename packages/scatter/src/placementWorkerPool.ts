import { placementRequestTransferables, type PlacementRequest, type PlacementResponse } from './placementTask.js'

/** What a shared worker answers: a scatter, told its results and a failure of the worker. */
export interface PlacementUser {
  respond(response: PlacementResponse): void
  failWorker(reason: string): void
}

/** Request ids, unique across scatters, which share workers. */
let requestCount = 0

/**
 * Internal: a new request id, unique across scatters (they share workers).
 * @internal
 */
export const nextRequestId = (): number => requestCount++

/**
 * One placement worker shared by every scatter started with the same `createWorker`: a single extra thread however many
 * kinds of objects are scattered, so placing never crowds out the terrain's own workers. Ended when its last scatter is removed.
 * @internal
 */
export class SharedPlacementWorker {
  protected static readonly workers = new Map<() => Worker, SharedPlacementWorker>()
  protected readonly users = new Set<PlacementUser>()
  /** The scatter waiting for each request out. */
  protected readonly requests = new Map<number, PlacementUser>()
  /** Who posted each request, kept until the worker answers it even when the answer is no longer wanted. */
  protected readonly owners = new Map<number, PlacementUser>()
  /** Requests each scatter posted that the worker has not answered yet, wanted or not. */
  protected readonly posted = new Map<PlacementUser, number>()
  protected readonly worker: Worker

  static acquire(createWorker: () => Worker, user: PlacementUser): SharedPlacementWorker {
    let shared = SharedPlacementWorker.workers.get(createWorker)

    if (shared === undefined) {
      shared = new SharedPlacementWorker(createWorker)
      SharedPlacementWorker.workers.set(createWorker, shared)
    }

    shared.users.add(user)

    return shared
  }

  protected constructor(protected readonly createWorker: () => Worker) {
    this.worker = createWorker()
    this.worker.onmessage = ({ data }: MessageEvent<PlacementResponse>) => {
      const owner = this.owners.get(data.id)

      this.owners.delete(data.id)
      if (owner !== undefined) this.posted.set(owner, Math.max(0, (this.posted.get(owner) ?? 0) - 1))

      const user = this.requests.get(data.id)

      this.requests.delete(data.id)
      user?.respond(data)
    }
    // A module worker that cannot load (a bundler that does not follow `new URL(…, import.meta.url)`, a CSP) fails here.
    this.worker.onerror = event => {
      event.preventDefault?.()
      this.end()
      for (const user of [...this.users]) user.failWorker(event.message ?? 'it did not load')
    }
  }

  post(request: PlacementRequest, user: PlacementUser): void {
    this.requests.set(request.id, user)
    this.owners.set(request.id, user)
    this.posted.set(user, (this.posted.get(user) ?? 0) + 1)
    this.worker.postMessage(request, placementRequestTransferables(request))
  }

  /** Requests `user` posted that the worker is still working through. */
  outstanding(user: PlacementUser): number {
    return this.posted.get(user) ?? 0
  }

  release(user: PlacementUser): void {
    this.users.delete(user)
    this.posted.delete(user)
    for (const [id, waiting] of this.requests) if (waiting === user) this.requests.delete(id)

    if (this.users.size === 0) this.end()
  }

  protected end(): void {
    if (SharedPlacementWorker.workers.get(this.createWorker) === this) SharedPlacementWorker.workers.delete(this.createWorker)

    this.worker.terminate()
  }
}
