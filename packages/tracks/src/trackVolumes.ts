import { PositionGrid } from './PositionGrid.js'
import type { GeographicVolume } from './queryVolume.js'
import type { TrackState } from './Track.js'

/**
 * Where the objects of a `Tracks` are at one time, to look for them in many volumes.
 *
 * @internal
 */
export class TrackVolumes {
  protected readonly grid = new PositionGrid()
  protected readonly positions = { longitudesDegrees: new Float64Array(0), latitudesDegrees: new Float64Array(0), heightsMeters: new Float64Array(0), count: 0 }
  protected found = new Uint32Array(0)
  protected readonly ids: string[] = []

  /** Forgets the objects, and makes room for as many as `capacity`. */
  begin(capacity: number): void {
    this.positions.count = 0
    if (capacity <= this.found.length) return

    const length = Math.max(capacity, this.found.length * 2)

    this.positions.longitudesDegrees = new Float64Array(length)
    this.positions.latitudesDegrees = new Float64Array(length)
    this.positions.heightsMeters = new Float64Array(length)
    this.found = new Uint32Array(length)
  }

  /** @hot */
  add(id: string, state: TrackState): void {
    const { positions } = this
    const index = positions.count++

    this.ids[index] = id
    positions.longitudesDegrees[index] = state.longitudeDegrees
    positions.latitudesDegrees[index] = state.latitudeDegrees
    positions.heightsMeters[index] = state.heightMeters
  }

  /** The ids of the objects added in each volume. */
  query(volumes: readonly GeographicVolume[], target: string[][]): string[][] {
    const { found, ids } = this

    ids.length = this.positions.count
    this.grid.update(this.positions)
    for (const [index, volume] of volumes.entries()) {
      const count = this.grid.query(volume, found)
      const inside = (target[index] ??= [])

      for (let place = 0; place < count; place++) inside[place] = ids[found[place]!]!

      inside.length = count
    }

    target.length = volumes.length

    return target
  }
}
