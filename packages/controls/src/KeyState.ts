/**
 * The keys held down on an element, by `KeyboardEvent.code` (`KeyW`, `ShiftLeft`, `Space`: where the key sits, whatever
 * the layout), for controllers that move while a key is held. It listens on the element (focused, as the map is once
 * clicked or tabbed to), and lets every key go when the element loses focus, so none stays held.
 */
export class KeyState {
  /** Called on the first key down of a press, the moment input begins. */
  onKeyDown: ((code: string) => void) | null = null
  protected readonly held = new Set<string>()
  protected element: HTMLElement | null = null

  /** True while the key (`KeyboardEvent.code`) is held. */
  isHeld(code: string): boolean {
    return this.held.has(code)
  }

  /** 1 while `positive` is held, -1 while `negative` is, 0 with both or neither: an axis from two keys. */
  axis(positive: string, negative: string): number {
    return (this.held.has(positive) ? 1 : 0) - (this.held.has(negative) ? 1 : 0)
  }

  /** True while any key is held. */
  get active(): boolean {
    return this.held.size > 0
  }

  attach(element: HTMLElement): void {
    if (this.element !== null) this.detach()
    this.element = element
    element.addEventListener('keydown', this.handleKeyDown)
    element.addEventListener('keyup', this.handleKeyUp)
    element.addEventListener('blur', this.release)
    window.addEventListener('blur', this.release)
  }

  detach(): void {
    const element = this.element
    if (element === null) return
    element.removeEventListener('keydown', this.handleKeyDown)
    element.removeEventListener('keyup', this.handleKeyUp)
    element.removeEventListener('blur', this.release)
    window.removeEventListener('blur', this.release)
    this.element = null
    this.held.clear()
  }

  /** Lets every key go. */
  readonly release = (): void => {
    this.held.clear()
  }

  protected readonly handleKeyDown = (event: KeyboardEvent): void => {
    // Shortcuts belong to the page and the browser.
    if (event.ctrlKey || event.metaKey || event.altKey) return
    if (event.repeat || this.held.has(event.code)) return
    this.held.add(event.code)
    this.onKeyDown?.(event.code)
  }

  protected readonly handleKeyUp = (event: KeyboardEvent): void => {
    this.held.delete(event.code)
  }
}
