import { GeoTiffReader, TILE_SIZE_PIXELS } from './GeoTiffReader.js'
import type { ReaderRequest, ReaderResponse } from './readerMessages.js'

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/**
 * Answers the requests for one file, in the worker or, without one, on the main thread.
 *
 * @internal
 */
export const createRequestAnswerer = (respond: (response: ReaderResponse, transfer?: Transferable[]) => void): ((request: ReaderRequest) => void) => {
  let reader: Promise<GeoTiffReader> | null = null
  const running = new Map<number, AbortController>()

  const answerOpen = async ({ id, location, style }: Extract<ReaderRequest, { kind: 'open' }>): Promise<void> => {
    reader = GeoTiffReader.open(location, style)
    respond({ id, header: (await reader).header })
  }

  const answerTile = async ({ id, plan }: Extract<ReaderRequest, { kind: 'tile' }>): Promise<void> => {
    if (reader === null) throw new Error('GeoTIFF reader: open the file before asking for a tile.')

    const controller = new AbortController()

    running.set(id, controller)
    try {
      const pixels = await (await reader).readTile(plan, controller.signal)

      if (pixels === null) {
        respond({ id, bitmap: null })

        return
      }

      const bitmap = await createImageBitmap(new ImageData(pixels, TILE_SIZE_PIXELS, TILE_SIZE_PIXELS), {
        premultiplyAlpha: 'none',
        colorSpaceConversion: 'none',
      })

      respond({ id, bitmap }, [bitmap])
    } finally {
      running.delete(id)
    }
  }

  return request => {
    if (request.kind === 'cancel') {
      running.get(request.id)?.abort()

      return
    }

    const answer = request.kind === 'open' ? answerOpen(request) : answerTile(request)

    answer.catch((error: unknown) => respond({ id: request.id, error: messageOf(error) }))
  }
}
