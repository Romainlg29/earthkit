import { MathUtils, Object3D, Quaternion, Vector3 } from 'three'

import type { ViewMorph } from '../view/ViewMorph.js'
import type { ElevatedTuple, GeographicTuple } from './geographicTuple.js'
import { placeOnMap, type MapFrame } from './mapFrame.js'

/**
 * How an `Anchor` is oriented: the heading of its frame.
 */
export interface AnchorOptions {
  /** Turns the anchor's frame clockwise from north, seen from above. Default: 0 (x east, y north, z up). */
  headingDegrees?: number
}

const headingRotation = new Quaternion()
const place = { longitudeRadians: 0, latitudeRadians: 0, heightMeters: 0 }
const frame: MapFrame = { position: new Vector3(), quaternion: new Quaternion(), scale: 1 }
const Z_AXIS = new Vector3(0, 0, 1)

/**
 * An `Object3D` at a geographic position, oriented east-north-up (x east, y north, z up, in metres), that stays on its spot through the
 * globe-to-map morph. Children placed in it sit on the map like terrain does: it blends its position, rotation and scale every frame as the
 * terrain blends its vertices. Create it with `earth.createAnchor([longitudeDegrees, latitudeDegrees, heightMeters])`, which keeps it updated,
 * and add it under the earth (`earth.add(anchor)`, or `context.addObject(anchor)` in a plugin). On the flat map it is drawn on the copy of the
 * world nearest the camera.
 *
 * @example
 * ```ts
 * import { BoxGeometry, Mesh, MeshStandardMaterial } from 'three'
 * import type { Earth } from '@earthkit/globe'
 *
 * declare const earth: Earth
 *
 * const anchor = earth.createAnchor([138.73, 35.36, 3776], { headingDegrees: 45 })
 * anchor.add(new Mesh(new BoxGeometry(100, 100, 500), new MeshStandardMaterial()))
 * earth.add(anchor)
 * ```
 */
export class Anchor extends Object3D {
  /** `[longitudeDegrees, latitudeDegrees, heightMeters]`, the place as a camera target (`earth.camera.follow(anchor)`). Rewritten in place. */
  readonly geographicPosition: ElevatedTuple = [0, 0, 0]
  headingDegrees: number
  protected disposed = false

  constructor(position: GeographicTuple, { headingDegrees = 0 }: AnchorOptions = {}) {
    super()
    this.name = 'Anchor'
    this.headingDegrees = headingDegrees
    this.setPosition(position)
  }

  /** Whether `dispose` was called: `Earth` no longer updates it. */
  get isDisposed(): boolean {
    return this.disposed
  }

  /** Moves the anchor. It takes effect at the next `update`. */
  setPosition(position: GeographicTuple, headingDegrees = this.headingDegrees): void {
    this.geographicPosition[0] = position[0]
    this.geographicPosition[1] = position[1]
    this.geographicPosition[2] = position[2] ?? 0
    this.headingDegrees = headingDegrees
  }

  /**
   * Places the anchor for the view's current morph. `Earth.update` calls it every frame for anchors it
   * created; call it yourself for an anchor you made with `new Anchor`.
   */
  update(view: ViewMorph | null): void {
    const [longitudeDegrees, latitudeDegrees, heightMeters] = this.geographicPosition

    place.longitudeRadians = MathUtils.degToRad(longitudeDegrees)
    place.latitudeRadians = MathUtils.degToRad(latitudeDegrees)
    place.heightMeters = heightMeters
    placeOnMap(place, view, view?.morph ?? 0, frame)
    headingRotation.setFromAxisAngle(Z_AXIS, -MathUtils.degToRad(this.headingDegrees))
    this.position.copy(frame.position)
    this.quaternion.copy(frame.quaternion).multiply(headingRotation)
    // The flat map's scale at this latitude, so children keep their size against the terrain.
    this.scale.setScalar(frame.scale)
    this.updateMatrix()
    this.matrixWorldNeedsUpdate = true
  }

  /** Stops `Earth` updating the anchor and takes it out of its parent. */
  override dispose(): void {
    this.disposed = true
    this.removeFromParent()
  }
}

/**
 * Places the anchors made by `Earth.createAnchor` for this frame's morph, and forgets the disposed ones.
 *
 * @internal
 */
export const updateAnchors = (anchors: Set<Anchor>, view: ViewMorph): void => {
  for (const anchor of anchors) {
    if (anchor.isDisposed) anchors.delete(anchor)
    else anchor.update(view)
  }
}
