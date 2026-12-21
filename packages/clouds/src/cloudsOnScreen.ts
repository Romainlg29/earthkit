import type { Atmosphere } from '@earthkit/globe'
import { backgroundCompilationsPending } from '@earthkit/globe/rendering'
import type { Material } from 'three'

/**
 * Follows the clouds from a render pipeline's build to the screen: their low-resolution pass compiles in the background,
 * and so does the frame's output with the clouds in it, while the output from before still shows.
 *
 * @internal
 */
export class CloudsOnScreen {
  /** The low-resolution pass's material while it compiles in the background, null once it is ready. */
  protected compilingMaterial: Material | null = null
  /** The atmosphere of the last build since the pass was registered; undefined before one. */
  protected atmosphere: Atmosphere | null | undefined = undefined
  protected shown = false

  /** Whether the clouds' own pass is still compiling. */
  get compiling(): boolean {
    return this.compilingMaterial !== null
  }

  /** The pass is built for this atmosphere. A new atmosphere's output shows at once, before its clouds have compiled. */
  built(atmosphere: Atmosphere | null): void {
    if (atmosphere !== this.atmosphere) this.shown = false

    this.atmosphere = atmosphere
  }

  /** The material the build compiles in the background, null for none. */
  compile(material: Material | null): void {
    this.compilingMaterial = material
  }

  /** Returns false for a material a later build, or an uninstall, has replaced. */
  compiled(material: Material): boolean {
    if (this.compilingMaterial !== material) return false

    this.compilingMaterial = null

    return true
  }

  /**
   * Whether the clouds have reached the screen since they were registered; a later build of the same registration and
   * atmosphere keeps them there while it compiles. Read every frame.
   *
   * @hot
   */
  hasShown(): boolean {
    if (this.atmosphere !== undefined && !this.compiling && backgroundCompilationsPending() === 0) this.shown = true

    return this.shown
  }

  /** The clouds' pass leaves the screen: uninstalled, or registered again. */
  reset(): void {
    this.compilingMaterial = null
    this.atmosphere = undefined
    this.shown = false
  }
}
