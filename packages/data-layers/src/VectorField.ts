/** A wind or current at a place, in metres per second. */
export interface FieldVector {
  /** Towards the east. */
  east: number
  /** Towards the north. */
  north: number
}

/** A wind, a current, or any flow over the Earth: what `WindParticles` traces. Write your own, or use a `GridVectorField`. */
export interface VectorField {
  /** Writes the flow at a place into `target`. False where there is none (land, for a current). Called thousands of times a frame. */
  sample(longitudeDegrees: number, latitudeDegrees: number, target: FieldVector): boolean
}

/** What a `GridVectorField` is made from. */
export interface GridVectorFieldOptions {
  columns: number
  rows: number
  /** The flow towards the east at each point, row by row from the north, each row from the west. NaN where there is none. */
  east: ArrayLike<number>
  /** The flow towards the north, in the same order. */
  north: ArrayLike<number>
  /**
   * Where the first and last points are: `[west, south, east, north]` in degrees. Default: the whole Earth, the last
   * column one step short of the first (as weather models give it).
   */
  bounds?: readonly [westDegrees: number, southDegrees: number, eastDegrees: number, northDegrees: number]
}

/** How the pixels of an image hold a flow, for `GridVectorField.fromImage`. */
export interface VectorFieldImageOptions {
  /** The speeds towards the east that a red of 0 and of 255 stand for. */
  eastRange: readonly [minimum: number, maximum: number]
  /** The speeds towards the north that a green of 0 and of 255 stand for. */
  northRange: readonly [minimum: number, maximum: number]
  bounds?: GridVectorFieldOptions['bounds']
}

/**
 * A flow given on a regular grid of longitudes and latitudes, read between its points: a wind model's output (GFS, ERA5),
 * an ocean current analysis. A grid that spans the Earth joins up across the antimeridian.
 *
 * @example
 * ```ts
 * import { GridVectorField } from '@earthkit/data-layers'
 *
 * // One value a degree, from a file of 32-bit floats: all the eastward winds, then all the northward ones.
 * const values = new Float32Array(await (await fetch('/wind.bin')).arrayBuffer())
 * const field = new GridVectorField({ columns: 360, rows: 181, east: values.subarray(0, 65_160), north: values.subarray(65_160) })
 * const wind = { east: 0, north: 0 }
 * if (field.sample(-4.5, 48.4, wind)) console.log(Math.hypot(wind.east, wind.north))
 * ```
 */
export class GridVectorField implements VectorField {
  readonly columns: number
  readonly rows: number
  protected readonly east: ArrayLike<number>
  protected readonly north: ArrayLike<number>
  protected readonly westDegrees: number
  protected readonly northDegrees: number
  protected readonly columnDegrees: number
  protected readonly rowDegrees: number
  /** Whether the last column's neighbour is the first. */
  protected readonly joined: boolean

  constructor({ columns, rows, east, north, bounds }: GridVectorFieldOptions) {
    if (!(columns >= 2) || !(rows >= 2)) throw new Error(`GridVectorField: needs 2 columns and 2 rows or more, got ${columns} × ${rows}.`)

    if (east.length < columns * rows || north.length < columns * rows) {
      throw new Error(`GridVectorField: east and north need columns × rows = ${columns * rows} values, got ${east.length} and ${north.length}.`)
    }

    const [westDegrees, southDegrees, eastDegrees, northDegrees] = bounds ?? [-180, -90, 180 - 360 / columns, 90]

    if (!(eastDegrees > westDegrees) || !(northDegrees > southDegrees)) {
      throw new Error('GridVectorField: bounds are [west, south, east, north], with east past west (add 360 to east when it crosses the antimeridian).')
    }

    this.columns = columns
    this.rows = rows
    this.east = east
    this.north = north
    this.westDegrees = westDegrees
    this.northDegrees = northDegrees
    this.columnDegrees = (eastDegrees - westDegrees) / (columns - 1)
    this.rowDegrees = (northDegrees - southDegrees) / (rows - 1)
    this.joined = Math.abs(this.columnDegrees * columns - 360) < this.columnDegrees / 2
  }

  /**
   * A field from the pixels of an image, as wind maps are often served: red holds the flow towards the east, green towards
   * the north; clear pixels hold none. Read the pixels with a 2D canvas (`getImageData`).
   */
  static fromImage(
    { data, width, height }: Pick<ImageData, 'data' | 'width' | 'height'>,
    { eastRange, northRange, bounds }: VectorFieldImageOptions,
  ): GridVectorField {
    const count = width * height
    const east = new Float32Array(count)
    const north = new Float32Array(count)

    for (let index = 0; index < count; index++) {
      const clear = data[index * 4 + 3] === 0

      east[index] = clear ? Number.NaN : eastRange[0] + (data[index * 4]! / 255) * (eastRange[1] - eastRange[0])
      north[index] = clear ? Number.NaN : northRange[0] + (data[index * 4 + 1]! / 255) * (northRange[1] - northRange[0])
    }

    return new GridVectorField({ columns: width, rows: height, east, north, bounds })
  }

  /** @hot */
  sample(longitudeDegrees: number, latitudeDegrees: number, target: FieldVector): boolean {
    const { columns, rows, east, north } = this
    const around = 360 / this.columnDegrees
    const column = ((((longitudeDegrees - this.westDegrees) / this.columnDegrees) % around) + around) % around
    const row = (this.northDegrees - latitudeDegrees) / this.rowDegrees

    if (!(row >= 0 && row <= rows - 1) || (!this.joined && column > columns - 1)) return false

    const left = Math.min(Math.floor(column), columns - 1)
    const right = left + 1 < columns ? left + 1 : this.joined ? 0 : left
    const top = Math.min(Math.floor(row), rows - 2)
    const across = column - left
    const down = row - top
    const topLeft = top * columns + left
    const topRight = top * columns + right
    const bottomLeft = topLeft + columns
    const bottomRight = topRight + columns
    const first = (1 - across) * (1 - down)
    const second = across * (1 - down)
    const third = (1 - across) * down
    const fourth = across * down

    target.east = east[topLeft]! * first + east[topRight]! * second + east[bottomLeft]! * third + east[bottomRight]! * fourth
    target.north = north[topLeft]! * first + north[topRight]! * second + north[bottomLeft]! * third + north[bottomRight]! * fourth

    return !Number.isNaN(target.east) && !Number.isNaN(target.north)
  }
}
