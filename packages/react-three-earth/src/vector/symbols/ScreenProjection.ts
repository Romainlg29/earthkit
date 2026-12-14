import type { Matrix4, Vector3 } from 'three'

/**
 * Projects scene points to CSS pixels with one frame's view-projection matrix; the last point's pixels and clip w
 * stay in its fields.
 *
 * @internal
 */
export class ScreenProjection {
  /** The view-projection matrix's elements (column-major). */
  matrix: number[] = []
  widthPixels = 0
  heightPixels = 0
  /** The last point projected: where on the screen, and its clip w (its depth from the camera). */
  xPixels = 0
  yPixels = 0
  clipW = 0

  /** Takes the frame's view-projection matrix and screen size. */
  setFrame(viewProjection: Matrix4, widthPixels: number, heightPixels: number): void {
    this.matrix = viewProjection.elements
    this.widthPixels = widthPixels
    this.heightPixels = heightPixels
  }

  /**
   * Projects `position` into `xPixels` and `yPixels`; false (pixels left as they were) when it is behind the camera.
   *
   * @hot
   */
  project(position: Vector3): boolean {
    const matrix = this.matrix
    const clipX = matrix[0]! * position.x + matrix[4]! * position.y + matrix[8]! * position.z + matrix[12]!
    const clipY = matrix[1]! * position.x + matrix[5]! * position.y + matrix[9]! * position.z + matrix[13]!
    const clipW = matrix[3]! * position.x + matrix[7]! * position.y + matrix[11]! * position.z + matrix[15]!

    this.clipW = clipW
    if (clipW <= 0) return false

    this.xPixels = ((clipX / clipW + 1) / 2) * this.widthPixels
    this.yPixels = ((1 - clipY / clipW) / 2) * this.heightPixels

    return true
  }
}
