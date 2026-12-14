import type { EventDispatcher } from 'three'

import type { MapStyleChange, MapStyleEventMap, SequencedStyleChange } from './mapStyleTypes.js'

/** The change stream and events of a `MapStyle`: changes and events queued, then handed over once per microtask. */
export class MapStyleChangeStream {
  protected readonly listeners = new Set<(changes: SequencedStyleChange[]) => void>()
  protected pending: SequencedStyleChange[] = []
  protected pendingEvents: Array<{ type: keyof MapStyleEventMap; event: MapStyleEventMap[keyof MapStyleEventMap] }> = []
  protected flushScheduled = false
  protected currentSequence = 0
  /** The style whose events this stream dispatches. */
  protected readonly target: EventDispatcher<MapStyleEventMap>

  constructor(target: EventDispatcher<MapStyleEventMap>) {
    this.target = target
  }

  /** The number of the latest change. */
  get sequence(): number {
    return this.currentSequence
  }

  /** Receives every change from now on, batched per microtask. Returns a function that stops it. */
  subscribe(listener: (changes: SequencedStyleChange[]) => void): () => void {
    this.listeners.add(listener)

    return () => this.listeners.delete(listener)
  }

  emit(change: MapStyleChange): void {
    this.currentSequence++
    this.pending.push({ sequence: this.currentSequence, change })
    this.scheduleFlush()
  }

  queueEvent<Type extends keyof MapStyleEventMap>(type: Type, event: MapStyleEventMap[Type]): void {
    if (type === 'styledata' && this.pendingEvents.some(pending => pending.type === 'styledata')) return

    this.pendingEvents.push({ type, event })
    this.scheduleFlush()
  }

  protected scheduleFlush(): void {
    if (this.flushScheduled) return

    this.flushScheduled = true
    queueMicrotask(() => this.flush())
  }

  protected flush(): void {
    this.flushScheduled = false
    const changes = this.pending
    const events = this.pendingEvents

    this.pending = []
    this.pendingEvents = []
    if (changes.length > 0) for (const listener of [...this.listeners]) listener(changes)

    for (const { type, event } of events) {
      if (type === 'error' && !this.hasListeners('error')) console.warn((event as MapStyleEventMap['error']).error.message)

      this.target.dispatchEvent({ type, ...event } as never)
    }
  }

  protected hasListeners(type: keyof MapStyleEventMap): boolean {
    const listeners = (this.target as unknown as { _listeners?: Record<string, unknown[]> })._listeners

    return (listeners?.[type]?.length ?? 0) > 0
  }
}
