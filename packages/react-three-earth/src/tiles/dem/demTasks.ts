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

/** The worker's answer: exactly one of the surface built and the error's message is set. */
export interface DemTaskResponse {
  id: number
  surface: TerrainSurface | undefined
  error: string | undefined
}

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

/** What the scratch rasters hold between builds, so they keep no tile's elevations alive. */
const noElevations = new Float32Array(0)
/** The tile's raster and its seafloor's, filled just before each synchronous use: no await runs in between. */
const tileRaster: ElevationRaster = { width: 0, height: 0, elevations: noElevations }
const seafloorRaster: ElevationRaster = { width: 0, height: 0, elevations: noElevations }

/** Fills a scratch raster with decoded pixels' size and their elevations. */
const holdRaster = (raster: ElevationRaster, pixels: DemPixels, elevations: Float32Array): ElevationRaster => {
  raster.width = pixels.width
  raster.height = pixels.height
  raster.elevations = elevations

  return raster
}

/** Decodes the tile's image (and its seafloor's when its sea is filled) and builds its surface. */
export const runDemTask = async (request: Omit<DemTaskRequest, 'id'>, decode: DemImageDecoder = decodeDemImageInBrowser): Promise<TerrainSurface> => {
  const { seafloorBytes, factors, task } = request
  const pixels = await decode(request.bytes)
  const elevations = decodeDemPixels(pixels.data, pixels.width, pixels.height, factors)
  // Decoded only for a tile whose raster holds the sea filled with the floor: none inland, nor over a charted seafloor.
  const seafloorPixels = fillsSea(request, holdRaster(tileRaster, pixels, elevations)) ? await decodeSeafloor(seafloorBytes!, decode) : null
  // Filled again: another task may have used it while the seafloor decoded.
  const raster = holdRaster(tileRaster, pixels, elevations)

  let surface: TerrainSurface

  if (task.kind === 'cap') surface = buildPolarCapSurface(raster, task)
  else if (seafloorPixels === null) surface = buildDemTileSurface(raster, task)
  else {
    const seafloorElevations = decodeDemPixels(seafloorPixels.data, seafloorPixels.width, seafloorPixels.height, factors)

    surface = buildDemTileSurface(raster, task, holdRaster(seafloorRaster, seafloorPixels, seafloorElevations))
  }

  tileRaster.elevations = noElevations
  seafloorRaster.elevations = noElevations

  return surface
}

/** Whether a tile's raster holds the sea filled with the floor, which its seafloor image then fills. */
const fillsSea = ({ seafloorBytes, task }: Omit<DemTaskRequest, 'id'>, raster: ElevationRaster): boolean =>
  task.kind === 'tile' && seafloorBytes !== undefined && task.floorHeightMeters != null && holdsFilledSea(raster, task.subview, task.floorHeightMeters)

/** The seafloor's pixels, or none when its image does not decode: the tile keeps its own heights. */
const decodeSeafloor = async (bytes: ArrayBuffer, decode: DemImageDecoder): Promise<DemPixels | null> => {
  try {
    return await decode(bytes)
  } catch {
    return null
  }
}

/** The buffers to transfer with an answer, refilled for each: `postMessage` reads it before it returns. */
const transfer: ArrayBuffer[] = []

/** The answer posted, refilled for each: `postMessage` copies it before it returns. */
const response: DemTaskResponse = { id: 0, surface: undefined, error: undefined }

/** Lists a surface's arrays in `transfer`, to transfer instead of copy. */
const listTransferables = (surface: TerrainSurface): ArrayBuffer[] => {
  transfer.length = 0
  transfer[0] = surface.positions.buffer as ArrayBuffer
  transfer[1] = surface.normals.buffer as ArrayBuffer
  transfer[2] = surface.uvs.buffer as ArrayBuffer
  transfer[3] = surface.indices.buffer as ArrayBuffer
  if (surface.elevations !== undefined) transfer[4] = surface.elevations.buffer as ArrayBuffer

  return transfer
}

/** How the worker sends an answer: its `postMessage`. */
export type DemTaskPost = (message: DemTaskResponse, transfer?: Transferable[]) => void

/** Runs a request's task and posts the surface with its buffers transferred, or the error's message. */
export const answerDemTask = async (request: DemTaskRequest, post: DemTaskPost): Promise<void> => {
  let surface: TerrainSurface | undefined
  let error: string | undefined

  try {
    surface = await runDemTask(request)
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught)
  }

  response.id = request.id
  response.surface = surface
  response.error = error
  if (surface === undefined) post(response)
  else post(response, listTransferables(surface))

  response.surface = undefined
}
