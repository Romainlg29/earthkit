import type { GeodeticRadians } from '@earthkit/globe/geodesy'
import type { GroundPlane } from '@earthkit/globe/nodes'
import { DataTexture, LinearFilter, RGBAFormat, UnsignedByteType, Vector4 } from 'three'
import { float, texture, uniform } from 'three/tsl'
import type { Node, UniformNode } from 'three/webgpu'

import { FLOW_MAP_SIZE, type FlowMapLine, type FlowMapTarget, type FlowMapWater } from './flowField.js'
import { visitGeometry, type InlandWaterFeature } from './inlandWaterFeatures.js'

const TO_RADIANS = Math.PI / 180
/** How far across the water a middle line's flow is felt, metres: half the width of the widest rivers. */
const FLOW_REACH_METERS = 600

/** Where a flow map lies, radians: its centre and half sides. */
export interface FlowMapPlace {
  longitude: number
  latitude: number
  halfLongitude: number
  halfLatitude: number
}

/** A river's width and speed, read off its feature. */
export type ReadLine = (feature: InlandWaterFeature) => { widthMeters: number; speedMetersPerSecond: number }

/**
 * One square flow map around the camera, with its place on the ground plane.
 *
 * @internal
 */
export class FlowMapLevel implements FlowMapTarget {
  /** The map drawn, and the one being built: swapped once complete. */
  data: Uint8Array<ArrayBuffer> = new Uint8Array(FLOW_MAP_SIZE ** 2 * 4)
  readonly reachTexels: number
  readonly metersPerTexel: number
  readonly map: DataTexture
  /** Its centre on the plane (x, y) and its half sides (z, w), metres. A half side of 0: nothing built yet. */
  readonly rectangle: UniformNode<'vec4', Vector4> = uniform(new Vector4())
  place: FlowMapPlace | null = null
  /** The reading or build under way, or null. */
  reading: object | null = null
  retryAt = 0

  constructor(readonly halfSizeMeters: number) {
    this.metersPerTexel = (halfSizeMeters * 2) / FLOW_MAP_SIZE
    this.reachTexels = FLOW_REACH_METERS / this.metersPerTexel
    this.map = new DataTexture(new Uint8Array(this.data.length), FLOW_MAP_SIZE, FLOW_MAP_SIZE, RGBAFormat, UnsignedByteType)
    this.map.name = 'InlandWaterFlow'
    this.map.minFilter = LinearFilter
    this.map.magFilter = LinearFilter
    this.map.needsUpdate = true
  }

  /** Forgets the water: nothing is drawn from it until it is built again. */
  clear(): void {
    this.reading = null
    this.retryAt = 0
    this.place = null
    this.rectangle.value.set(0, 0, 0, 0)
  }

  /** Whether the camera has come far enough from the map's centre for a new one. @hot */
  left(position: Readonly<GeodeticRadians>, share: number): boolean {
    const { place } = this

    return (
      place === null ||
      Math.abs(wrapLongitude(position.longitude - place.longitude)) > place.halfLongitude * share ||
      Math.abs(position.latitude - place.latitude) > place.halfLatitude * share
    )
  }

  /** The place of a map centred on a position. */
  placeAt({ longitude, latitude }: Readonly<GeodeticRadians>, plane: GroundPlane): FlowMapPlace {
    const step = 1e-5
    const corner = plane.fromGeographic(plane.longitudeRadians + step, plane.latitudeRadians + step, { x: 0, y: 0 })

    return { longitude, latitude, halfLongitude: (this.halfSizeMeters * step) / corner.x, halfLatitude: (this.halfSizeMeters * step) / corner.y }
  }

  /** Shows the map built, at its place. */
  show(place: FlowMapPlace, plane: GroundPlane): void {
    const shown = this.map.image.data as Uint8Array<ArrayBuffer>

    this.map.image.data = this.data
    this.data = shown
    this.map.needsUpdate = true
    this.place = place
    this.lay(plane)
  }

  /** Lays the map on the plane, from its geographic centre. */
  lay(plane: GroundPlane): void {
    if (this.place === null) return

    const { longitude, latitude, halfLongitude, halfLatitude } = this.place
    const centre = plane.fromGeographic(longitude, latitude, { x: 0, y: 0 })
    const corner = plane.fromGeographic(longitude + halfLongitude, latitude + halfLatitude, { x: 0, y: 0 })

    this.rectangle.value.set(centre.x, centre.y, corner.x - centre.x, corner.y - centre.y)
  }

  sample(local: Node<'vec2'>): Node<'vec4'> {
    return texture(this.map, local.mul(0.5).add(0.5)).level(float(0)) as unknown as Node<'vec4'>
  }

  dispose(): void {
    this.reading = null
    this.map.dispose()
  }
}

/**
 * A difference of longitudes, radians, the short way round.
 *
 * @internal
 */
export const wrapLongitude = (radians: number): number => {
  if (radians > Math.PI) return radians - 2 * Math.PI

  return radians < -Math.PI ? radians + 2 * Math.PI : radians
}

/**
 * Lays features on a map's texels, leaving out those that do not reach it.
 *
 * @internal
 */
export const waterOnMap = (features: readonly InlandWaterFeature[], place: FlowMapPlace, metersPerTexel: number, readLine: ReadLine): FlowMapWater => {
  const polygons: Float64Array[][] = []
  const lines: FlowMapLine[] = []

  for (const feature of features) {
    if (feature.geometry === null) continue

    visitGeometry(
      feature.geometry,
      rings => {
        const outer = rings[0] === undefined ? null : pathOnMap(rings[0], place, 3)

        if (outer === null) return

        polygons.push([outer, ...rings.slice(1).flatMap(ring => pathOnMap(ring, place, 3) ?? [])])
      },
      path => {
        const onMap = pathOnMap(path, place, 2)

        if (onMap === null) return

        const { widthMeters, speedMetersPerSecond } = readLine(feature)

        if (widthMeters > 0) lines.push({ path: onMap, widthTexels: widthMeters / metersPerTexel, speedMetersPerSecond })
      },
    )
  }

  return { polygons, lines }
}

/** A path in a map's texels, or null when it is too short or lies off the map. */
const pathOnMap = (path: readonly (readonly number[])[], place: FlowMapPlace, leastPoints: number): Float64Array | null => {
  if (path.length < leastPoints) return null

  const onMap = new Float64Array(path.length * 2)
  const perLongitude = FLOW_MAP_SIZE / 2 / place.halfLongitude
  const perLatitude = FLOW_MAP_SIZE / 2 / place.halfLatitude
  let west = Infinity
  let south = Infinity
  let east = -Infinity
  let north = -Infinity

  for (let index = 0; index < path.length; index++) {
    const [longitude = 0, latitude = 0] = path[index]!
    const x = wrapLongitude(longitude * TO_RADIANS - place.longitude) * perLongitude + FLOW_MAP_SIZE / 2
    const y = (latitude * TO_RADIANS - place.latitude) * perLatitude + FLOW_MAP_SIZE / 2

    onMap[index * 2] = x
    onMap[index * 2 + 1] = y
    west = Math.min(west, x)
    east = Math.max(east, x)
    south = Math.min(south, y)
    north = Math.max(north, y)
  }

  // Past the edge by more than any bank distance or river's width needs: nothing of it shows.
  const margin = FLOW_MAP_SIZE / 8

  return west < FLOW_MAP_SIZE + margin && east > -margin && south < FLOW_MAP_SIZE + margin && north > -margin ? onMap : null
}
