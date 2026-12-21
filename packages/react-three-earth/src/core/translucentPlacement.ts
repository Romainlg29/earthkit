import type { Object3D } from 'three'

import type { Earth } from './Earth.js'
import { TRANSLUCENT_LAYER, TRANSLUCENT_RENDER_PASS_NAME } from './TranslucentPass.js'

/**
 * Keeps a see-through object on the layer that is drawn after the atmosphere and hazed at its own distance, while a
 * pipeline runs that pass; on the scene's layer otherwise, so it always shows. Holds the pass only while `needed`.
 *
 * @internal
 */
export class TranslucentPlacement {
  protected release: (() => void) | null = null
  protected translucent = false

  constructor(protected readonly object: Object3D) {}

  /** @hot */
  update(earth: Earth, needed: boolean): void {
    const wanted = needed && earth.atmosphere !== null

    if (wanted && this.release === null) this.release = earth.renderPasses.retainTranslucentPass()
    else if (!wanted) this.dispose()

    const translucent = wanted && earth.renderPasses.isBuilt(TRANSLUCENT_RENDER_PASS_NAME)

    if (translucent === this.translucent) return

    this.translucent = translucent
    this.object.layers.set(translucent ? TRANSLUCENT_LAYER : 0)
    earth.requestFrame()
  }

  /** Lets the pass go. */
  dispose(): void {
    this.release?.()
    this.release = null
  }
}
