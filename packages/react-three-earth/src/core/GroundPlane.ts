import { Matrix4, Vector3, type Camera, type Object3D } from 'three'
import { cameraWorldMatrix, positionView, uniform, vec3, vec4 } from 'three/tsl'
import type { Node, UniformNode } from 'three/webgpu'

import {
  earthCenteredToGeodetic,
  eastNorthUpAxes,
  geodeticToEarthCentered,
  meridianRadiusOfCurvatureMeters,
  primeVerticalRadiusOfCurvatureMeters,
  type GeodeticRadians,
} from './geodesy.js'

const scratchMatrix = new Matrix4()
const scratchAnchor = new Vector3()
const scratchEarthCentered = new Float64Array(3)

/**
 * A flat plane touching the ellipsoid at a point, whose coordinates (metres east, north and up of that point) shaders read
 * at any fragment to the millimetre, anywhere on Earth: what a plugin lays its own maps, grids and patterns of the ground
 * around the camera on. Follow the camera with it every frame, and place it again as the camera leaves its surroundings
 * (the plane is flat, and leaves the ellipsoid by 8 cm a kilometre away, 8 m ten kilometres away).
 *
 * @example
 * ```ts
 * import { GroundPlane } from '@earthkit/globe/nodes'
 * import type { EarthPlugin } from '@earthkit/globe/plugin'
 * import { fract, vec4 } from 'three/tsl'
 *
 * const plane = new GroundPlane()
 * plane.place(7.66 * (Math.PI / 180), 45.98 * (Math.PI / 180), 0)
 *
 * // A grid of 100 m drawn on the terrain around the plane's anchor.
 * const grid: EarthPlugin = {
 *   name: 'grid',
 *   apiVersion: 1,
 *   install(context) {
 *     context.onUpdate(({ camera, earth }) => plane.follow(camera, earth))
 *     context.registerTerrainShading({
 *       name: 'grid',
 *       shade: ({ color }) => {
 *         const cell = fract(plane.fragment().xy.div(100))
 *         return { color: vec4(color.rgb.mul(cell.x.min(cell.y).step(0.02).oneMinus()), color.a) }
 *       },
 *     })
 *   },
 * }
 * ```
 */
export class GroundPlane {
  /** The plane's axes in the world, unit vectors, as of the last `follow`. */
  readonly east: UniformNode<'vec3', Vector3> = uniform(new Vector3(1, 0, 0))
  readonly north: UniformNode<'vec3', Vector3> = uniform(new Vector3(0, 1, 0))
  readonly up: UniformNode<'vec3', Vector3> = uniform(new Vector3(0, 0, 1))
  /** From the anchor to the camera, in the world's axes: small near the anchor, so exact in a shader's 32-bit floats. */
  readonly cameraFromAnchor: UniformNode<'vec3', Vector3> = uniform(new Vector3())
  /** The camera on the plane (east, north, up of the anchor, metres), as of the last `follow`. */
  readonly camera: UniformNode<'vec3', Vector3> = uniform(new Vector3())
  /** The plane's frame in ECEF: x east, y north, z up, metres. The matrix of an object laid on the plane. */
  readonly frame = new Matrix4()
  /** The anchor in ECEF, metres. */
  readonly anchorEarthCentered = new Vector3()
  longitudeRadians = 0
  latitudeRadians = 0
  heightMeters = 0
  /** Counts the calls of `place`: what is laid on the plane lays itself again when it changes. */
  version = 0
  protected readonly axes = { east: new Vector3(1, 0, 0), north: new Vector3(0, 1, 0), up: new Vector3(0, 0, 1) }
  /** The ellipsoid's radius of curvature across the meridian at the anchor, metres. */
  protected primeVerticalRadiusMeters = 1
  /** Metres per radian of latitude at the anchor. */
  protected metersPerLatitudeRadian = 1

  /** Lays the plane at a geodetic position. Call `follow` after it, before the next draw. */
  place(longitudeRadians: number, latitudeRadians: number, heightMeters: number): void {
    const { east, north, up } = eastNorthUpAxes(longitudeRadians, latitudeRadians)

    this.longitudeRadians = longitudeRadians
    this.latitudeRadians = latitudeRadians
    this.heightMeters = heightMeters
    geodeticToEarthCentered(longitudeRadians, latitudeRadians, heightMeters, scratchEarthCentered)
    this.anchorEarthCentered.fromArray(scratchEarthCentered)
    this.axes.east.fromArray(east)
    this.axes.north.fromArray(north)
    this.axes.up.fromArray(up)
    this.frame.makeBasis(this.axes.east, this.axes.north, this.axes.up).setPosition(this.anchorEarthCentered)
    this.primeVerticalRadiusMeters = primeVerticalRadiusOfCurvatureMeters(latitudeRadians) + heightMeters
    this.metersPerLatitudeRadian = meridianRadiusOfCurvatureMeters(latitudeRadians) + heightMeters
    this.version++
  }

  /**
   * Brings the uniforms to this frame's camera, in 64-bit. `earth` is the object whose frame is ECEF (the `Earth`). Call it
   * once a frame, and again with its own camera around a pass drawn from another one.
   *
   * @hot
   */
  follow(camera: Camera, earth: Object3D): void {
    this.east.value.copy(this.axes.east).transformDirection(earth.matrixWorld)
    this.north.value.copy(this.axes.north).transformDirection(earth.matrixWorld)
    this.up.value.copy(this.axes.up).transformDirection(earth.matrixWorld)
    this.cameraFromAnchor.value.setFromMatrixPosition(camera.matrixWorld).sub(scratchAnchor.copy(this.anchorEarthCentered).applyMatrix4(earth.matrixWorld))
    this.fromEarthCentered(
      scratchAnchor.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(scratchMatrix.copy(earth.matrixWorld).invert()),
      this.camera.value,
    )
  }

  /**
   * An ECEF position on the plane: metres east, north and up of the anchor.
   *
   * @hot
   */
  fromEarthCentered(point: Vector3, target: Vector3): Vector3 {
    const { east, north, up } = this.axes
    const x = point.x - this.anchorEarthCentered.x
    const y = point.y - this.anchorEarthCentered.y
    const z = point.z - this.anchorEarthCentered.z

    return target.set(x * east.x + y * east.y + z * east.z, x * north.x + y * north.y + z * north.z, x * up.x + y * up.y + z * up.z)
  }

  /**
   * A geographic position (radians) on the plane, metres east (x) and north (y) of the anchor: along the ground, by the
   * ellipsoid's curvature there, within a metre up to about 10 km away for ground at the plane's own height. For laying map data on the plane.
   *
   * @hot
   */
  fromGeographic(longitudeRadians: number, latitudeRadians: number, target: { x: number; y: number }): { x: number; y: number } {
    let longitude = longitudeRadians - this.longitudeRadians

    if (longitude > Math.PI) longitude -= 2 * Math.PI
    else if (longitude < -Math.PI) longitude += 2 * Math.PI

    // The circle of latitude, its radius at the point's own latitude, which curves towards the pole on the plane.
    const radius = this.primeVerticalRadiusMeters * Math.cos(latitudeRadians)

    target.x = radius * Math.sin(longitude)
    target.y = (latitudeRadians - this.latitudeRadians) * this.metersPerLatitudeRadian + radius * Math.sin(this.latitudeRadians) * (1 - Math.cos(longitude))

    return target
  }

  /** The geodetic position (radians, metres) of a point of the plane, metres east and north of the anchor. */
  toGeographic(eastMeters: number, northMeters: number, target: GeodeticRadians): GeodeticRadians {
    const { east, north } = this.axes
    const { x, y, z } = this.anchorEarthCentered

    return earthCenteredToGeodetic(
      x + east.x * eastMeters + north.x * northMeters,
      y + east.y * eastMeters + north.y * northMeters,
      z + east.z * eastMeters + north.z * northMeters,
      target,
    )
  }

  /** The fragment (or vertex) on the plane, metres east (x), north (y) and up (z) of the anchor, whatever object is drawn. */
  fragment(): Node<'vec3'> {
    const offset = cameraWorldMatrix.mul(vec4(positionView, 0)).xyz.add(this.cameraFromAnchor)

    return vec3(offset.dot(this.east), offset.dot(this.north), offset.dot(this.up)) as unknown as Node<'vec3'>
  }
}
