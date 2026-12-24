import type { TilePlan } from './tilePlan.js'

/** Pixel to file coordinates: `x = xPerColumn·column + xPerRow·row + originX`, and `y` alike. */
export type PixelTransform = readonly [xPerColumn: number, xPerRow: number, originX: number, yPerColumn: number, yPerRow: number, originY: number]

/** What the first image of a file says of it. */
export interface GeoTiffHeader {
  width: number
  height: number
  transform: PixelTransform
  /** EPSG code of its coordinate system, or null when it is not written as one. */
  code: number | null
}

/** The file to open: an address read by range requests, or the bytes themselves. */
export interface GeoTiffLocation {
  url?: string
  data?: Blob
  requestHeaders?: Readonly<Record<string, string>>
}

/** How the file's values become colours, ready for the worker. */
export interface GeoTiffStyle {
  /** Bands read, from 0; empty reads the file's own colours. */
  bands: readonly number[]
  /** The values drawn as the darkest and the brightest. Null: the whole range of the file's integers. */
  valueRange: readonly [number, number] | null
  /** RGBA bytes from the lowest value to the highest, for a single band. */
  ramp: Uint8Array | null
  /** The value that means "no data", instead of the file's own. */
  noDataValue: number | null
  resampling: 'linear' | 'nearest'
}

/** One question to the worker; `cancel` names a tile that is no longer wanted. */
export type ReaderRequest =
  | { kind: 'open'; id: number; location: GeoTiffLocation; style: GeoTiffStyle }
  | { kind: 'tile'; id: number; plan: TilePlan }
  | { kind: 'cancel'; id: number }

/** The worker's answer to the request of the same id. */
export type ReaderResponse = { id: number; header: GeoTiffHeader } | { id: number; bitmap: ImageBitmap | null } | { id: number; error: string }
