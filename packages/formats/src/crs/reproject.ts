import type { Geometry, Position } from 'geojson'

import { positionOf } from '../features/position.js'
import type { FeatureSink } from '../features/sink.js'
import type { GeoJsonFeature } from '../validate.js'
import type { CoordinateSystem, SystemKind } from './coordinateSystem.js'

/** Positions converted at once. */
const BATCH_POSITIONS = 4096
const EARTH_RADIUS_METERS = 6_378_137

const collect = (coordinates: unknown, positions: Position[]): void => {
  const list = coordinates as unknown[]

  if (typeof list[0] === 'number') positions.push(list as Position)
  else for (const item of list) collect(item, positions)
}

/** Every position of a geometry, the arrays themselves.
 * @internal */
export const positionsOf = (geometry: Geometry): Position[] => {
  const positions: Position[] = []

  collect((geometry as { coordinates: unknown }).coordinates, positions)

  return positions
}

const toDegrees = (position: Position, x: number, y: number): void => {
  const [longitude, latitude, height] = positionOf(x, y, position[2] ?? Number.NaN)

  position[0] = longitude!
  position[1] = latitude!
  if (height === undefined) position.length = 2
}

const unproject = (position: Position): void => {
  const x = (position[0]! / EARTH_RADIUS_METERS) * (180 / Math.PI)
  const y = (2 * Math.atan(Math.exp(position[1]! / EARTH_RADIUS_METERS)) - Math.PI / 2) * (180 / Math.PI)

  toDegrees(position, x, y)
}

/** @internal */
export interface ReprojectorOptions {
  system: (CoordinateSystem & { kind: SystemKind }) | undefined
  /** Whether the app's projection converts this file. */
  projected: boolean
  /** Leaves features out once they are in degrees. */
  keep?: (feature: GeoJsonFeature) => boolean
}

/**
 * Turns features in a file's coordinates into degrees and hands them to the sink, in batches when the app's projection
 * converts them. `flush` sends what is left.
 * @internal
 */
export class Reprojector {
  protected pending: GeoJsonFeature[] = []
  protected positions: Position[] = []

  constructor(
    protected readonly sink: FeatureSink,
    protected readonly options: ReprojectorOptions,
  ) {}

  async append(feature: GeoJsonFeature): Promise<void> {
    const { projected } = this.options

    if (feature.geometry !== null) {
      if (projected) for (const position of positionsOf(feature.geometry as Geometry)) this.positions.push(position)
      else this.convert(feature)
    }

    this.pending.push(feature)
    if (!projected || this.positions.length >= BATCH_POSITIONS) await this.flush()
  }

  async flush(): Promise<void> {
    await this.project()
    for (const feature of this.pending) {
      if (this.options.keep?.(feature) === false) continue

      const wait = this.sink.add(feature)

      if (wait !== undefined) await wait
    }

    this.pending = []
    this.positions = []
  }

  /** Longitude and latitude from what the file holds, without the app's projection. */
  protected convert(feature: GeoJsonFeature): void {
    const positions = positionsOf(feature.geometry as Geometry)

    if (positions.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y))) {
      feature.geometry = null
      this.sink.warn('nan', count => `${count} ${count === 1 ? 'geometry has' : 'geometries have'} coordinates that are not numbers.`)

      return
    }

    for (const position of positions) {
      if (this.options.system?.kind === 'mercator') unproject(position)
      else toDegrees(position, position[0]!, position[1]!)
    }
  }

  /** Converts the gathered positions with the app's projection, and drops the geometries it could not place. */
  protected async project(): Promise<void> {
    const { positions } = this

    if (positions.length === 0) return

    const xy = new Float64Array(2 * positions.length)

    for (let index = 0; index < positions.length; index++) {
      xy[2 * index] = positions[index]![0]!
      xy[2 * index + 1] = positions[index]![1]!
    }

    const converted = await this.sink.project!(xy, this.options.system ?? { name: '', code: null, definition: null })
    const lost = new Set<Position>()

    for (let index = 0; index < positions.length; index++) {
      const longitude = converted[2 * index]!
      const latitude = converted[2 * index + 1]!

      if (Number.isFinite(longitude) && Number.isFinite(latitude)) toDegrees(positions[index]!, longitude, latitude)
      else lost.add(positions[index]!)
    }

    if (lost.size > 0) this.dropLost(lost)
  }

  protected dropLost(lost: Set<Position>): void {
    for (const feature of this.pending) {
      if (feature.geometry === null || !positionsOf(feature.geometry as Geometry).some(position => lost.has(position))) continue

      feature.geometry = null
      this.sink.warn('projection', count => `${count} ${count === 1 ? 'geometry' : 'geometries'} could not be projected.`)
    }
  }
}
