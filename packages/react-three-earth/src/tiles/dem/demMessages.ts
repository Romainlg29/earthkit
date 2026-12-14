// The terrain worker's protocol: a raster-dem tile's bytes in, a terrain mesh out. Shared by the worker and the
// main-thread fallback; the per-vertex work is in `demSurface.ts`.
import { decodeImageBytes } from '../../core/decodeImageBytes.js'
import { decodeDemPixels, type DemUnpackFactors } from '../../vector/raster/rasterTiles.js'
import {
  buildDemTileSurface,
  buildPolarCapSurface,
  holdsFilledSea,
  type DemTileRequest,
  type ElevationRaster,
  type PolarCapRequest,
  type TerrainSurface,
} from './demSurface.js'

export type DemTask = ({ kind: 'tile' } & DemTileRequest) | ({ kind: 'cap' } & PolarCapRequest)

export interface DemTaskRequest {
  id: number
  /** The encoded image (PNG, WebP). Transferred to the worker. */
  bytes: ArrayBuffer
  /** An ancestor's encoded image whose seafloor fills the tile's sea (`DemTileRequest.seafloorSubview`). Transferred. */
  seafloorBytes?: ArrayBuffer
  factors: DemUnpackFactors
  task: DemTask
}

export interface DemTaskResult {
  surface: TerrainSurface
  /** The raster's width in pixels: how many levels deeper than the data its pixels still add detail. */
  rasterWidth: number
}

export type DemTaskResponse = { id: number; result: DemTaskResult } | { id: number; error: string }

/** Decoded RGBA pixels, straight alpha, rows from the top. */
interface DemPixels {
  width: number
  height: number
  data: Uint8Array | Uint8ClampedArray
}

/** Decodes image bytes to exact RGBA bytes. Replaced in tests: Node has no `createImageBitmap`. */
export type DemImageDecoder = (bytes: ArrayBuffer) => Promise<DemPixels>

/** Decodes with the browser's image decoder, keeping the bytes exact (no premultiplication, no colour conversion). */
const decodeDemImageInBrowser: DemImageDecoder = bytes =>
  decodeImageBytes(bytes, 'no OffscreenCanvas 2D context to decode elevation tiles; pass createWorker: null to RasterDemSource to decode on the main thread')

export const runDemTask = async (
  { bytes, seafloorBytes, factors, task }: Omit<DemTaskRequest, 'id'>,
  decode: DemImageDecoder = decodeDemImageInBrowser,
): Promise<DemTaskResult> => {
  const { width, height, data } = await decode(bytes)
  const raster = { width, height, elevations: decodeDemPixels(data, width, height, factors) }
  // Decoded only for a tile whose raster holds the sea filled with the floor: none inland, nor over a charted seafloor.
  const fills =
    task.kind === 'tile' && seafloorBytes !== undefined && task.floorHeightMeters != null && holdsFilledSea(raster, task.subview, task.floorHeightMeters)
  const seafloor = fills ? await decodeSeafloor(seafloorBytes!, factors, decode) : null
  const surface = task.kind === 'tile' ? buildDemTileSurface(raster, task, seafloor) : buildPolarCapSurface(raster, task)

  return { surface, rasterWidth: width }
}

/** The seafloor's raster, or none when its image does not decode: the tile keeps its own heights. */
const decodeSeafloor = async (bytes: ArrayBuffer, factors: DemUnpackFactors, decode: DemImageDecoder): Promise<ElevationRaster | null> => {
  try {
    const { width, height, data } = await decode(bytes)

    return { width, height, elevations: decodeDemPixels(data, width, height, factors) }
  } catch {
    return null
  }
}

/** The arrays of a surface, to transfer instead of copy. */
export const surfaceTransferables = ({ surface }: DemTaskResult): ArrayBuffer[] => {
  const buffers = [surface.positions.buffer, surface.normals.buffer, surface.uvs.buffer, surface.indices.buffer]

  if (surface.elevations !== undefined) buffers.push(surface.elevations.buffer)

  return buffers as ArrayBuffer[]
}

/** How the worker sends an answer: its `postMessage`. */
export type DemTaskPost = (message: DemTaskResponse, transfer?: Transferable[]) => void

/** Runs a request's task and posts the result with its buffers transferred, or the error's message. */
export const answerDemTask = (request: DemTaskRequest, post: DemTaskPost): void => {
  const { id } = request

  runDemTask(request).then(
    result => post({ id, result }, surfaceTransferables(result)),
    (error: unknown) => post({ id, error: error instanceof Error ? error.message : String(error) }),
  )
}
