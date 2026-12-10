/**
 * Turns pointer travel into a look: a drag with the left button (or one finger) on the element adds to `yawPixels` and
 * `pitchPixels`, which a controller spends each frame (`take`). A drag that leaves the element goes on (the window's
 * moves). With `pointerLock`, a click locks the pointer instead, and every move looks until `Escape` (first-person
 * games).
 *
 * @example
 * ```ts
 * import { PointerLook } from '@earthkit/controls'
 * const canvas = document.createElement('canvas')
 * const look = new PointerLook()
 * look.attach(document.createElement('canvas'))
 * look.detach()
 * ```
 */
export class PointerLook {
  /** Lock the pointer on a click, so the mouse looks without a drag. Default: false. */
  pointerLock = false
  /** Called when a look begins: the press, or the lock. */
  onStart: (() => void) | null = null
  /** Travel since the last `take`, in pixels: right and down positive. */
  protected yawPixels = 0
  protected pitchPixels = 0
  protected pointerId: number | null = null
  protected lastX = 0
  protected lastY = 0
  protected element: HTMLElement | null = null
  protected savedTouchAction = ''
  protected enabledValue = true

  /** False to ignore the pointer: a drag in progress ends, the travel is dropped and a lock is released. Default: true. */
  get enabled(): boolean {
    return this.enabledValue
  }

  set enabled(value: boolean) {
    if (value === this.enabledValue) return

    this.enabledValue = value
    if (value) return

    this.pointerId = null
    this.yawPixels = 0
    this.pitchPixels = 0
    if (this.element !== null && document.pointerLockElement === this.element) document.exitPointerLock()
  }

  /** True while a drag looks, or the pointer is locked to the element. */
  get looking(): boolean {
    return this.pointerId !== null || (this.element !== null && document.pointerLockElement === this.element)
  }

  attach(element: HTMLElement): void {
    if (this.element !== null) this.detach()

    this.element = element
    this.savedTouchAction = element.style.touchAction
    element.style.touchAction = 'none'
    element.addEventListener('pointerdown', this.handlePointerDown)
    window.addEventListener('pointermove', this.handlePointerMove)
    window.addEventListener('pointerup', this.handlePointerUp)
    window.addEventListener('pointercancel', this.handlePointerUp)
  }

  detach(): void {
    const element = this.element

    if (element === null) return

    element.style.touchAction = this.savedTouchAction
    element.removeEventListener('pointerdown', this.handlePointerDown)
    window.removeEventListener('pointermove', this.handlePointerMove)
    window.removeEventListener('pointerup', this.handlePointerUp)
    window.removeEventListener('pointercancel', this.handlePointerUp)
    if (document.pointerLockElement === element) document.exitPointerLock()

    this.element = null
    this.pointerId = null
    this.yawPixels = 0
    this.pitchPixels = 0
  }

  /** The travel since the last call, in pixels (right and down positive), into `target`; then starts again from 0. */
  take(target: { xPixels: number; yPixels: number }): { xPixels: number; yPixels: number } {
    target.xPixels = this.yawPixels
    target.yPixels = this.pitchPixels
    this.yawPixels = 0
    this.pitchPixels = 0

    return target
  }

  protected readonly handlePointerDown = (event: PointerEvent): void => {
    if (!this.enabledValue || !event.isPrimary || event.button !== 0 || this.element === null) return

    // A press gives the map focus, so the keys move the camera: the default it prevents below would have.
    this.element.focus({ preventScroll: true })
    if (this.pointerLock && event.pointerType === 'mouse') {
      if (document.pointerLockElement !== this.element) {
        // Refused right after Escape, for example: the next click asks again.
        const request = this.element.requestPointerLock?.() as Promise<void> | undefined

        request?.catch?.(() => {})
        this.onStart?.()
      }

      return
    }

    event.preventDefault()
    this.pointerId = event.pointerId
    this.lastX = event.clientX
    this.lastY = event.clientY
    this.onStart?.()
  }

  protected readonly handlePointerMove = (event: PointerEvent): void => {
    if (!this.enabledValue) return

    if (this.element !== null && document.pointerLockElement === this.element) {
      this.yawPixels += event.movementX
      this.pitchPixels += event.movementY

      return
    }

    if (event.pointerId !== this.pointerId) return

    // A release the page never saw (over an iframe, outside the window).
    if (event.pointerType === 'mouse' && (event.buttons & 1) === 0) {
      this.pointerId = null

      return
    }

    this.yawPixels += event.clientX - this.lastX
    this.pitchPixels += event.clientY - this.lastY
    this.lastX = event.clientX
    this.lastY = event.clientY
  }

  protected readonly handlePointerUp = (event: PointerEvent): void => {
    if (event.pointerId === this.pointerId) this.pointerId = null
  }
}
