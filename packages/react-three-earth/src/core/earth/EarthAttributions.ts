import type { AttributionProvider } from '../attribution.js'

/** Follows the credits of what stands on an `Earth`: `onChange` runs when a layer comes or goes, or changes its own. */
export class EarthAttributions {
  protected readonly subscriptions = new Map<AttributionProvider, () => void>()

  constructor(protected readonly onChange: () => void) {}

  /** Follows `next` in place of `previous`; null for none. */
  replace(previous: AttributionProvider | null, next: AttributionProvider | null): void {
    if (previous !== null) this.unsubscribe(previous)

    if (next !== null && !this.subscriptions.has(next)) {
      const remove = next.addAttributionListener?.(this.onChange)

      if (remove !== undefined) this.subscriptions.set(next, remove)
    }

    this.onChange()
  }

  protected unsubscribe(provider: AttributionProvider): void {
    this.subscriptions.get(provider)?.()
    this.subscriptions.delete(provider)
  }

  dispose(): void {
    for (const remove of this.subscriptions.values()) remove()

    this.subscriptions.clear()
  }
}
