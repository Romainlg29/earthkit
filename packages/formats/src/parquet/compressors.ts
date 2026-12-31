import { gunzipSync } from 'fflate'
import { decompress } from 'fzstd'
import { snappyUncompress, type Compressors } from 'hyparquet'

/** Far past any real page; a header can claim any size. */
const MOST_PAGE_BYTES = 256 * 1024 ** 2

const room = (length: number): number => {
  if (!(length >= 0 && length <= MOST_PAGE_BYTES)) throw new RangeError('a page is too large to read in a browser.')

  return length
}

/** A decompressor writes into a buffer of the declared size, so a page cannot inflate past it. */
const bounded =
  (inflate: (input: Uint8Array, out: Uint8Array) => Uint8Array) =>
  (input: Uint8Array, length: number): Uint8Array =>
    inflate(input, new Uint8Array(room(length)))

const unsupported = (codec: string) => (): never => {
  throw new Error(`${codec} compression is not read. Write the file with ZSTD, Snappy or gzip.`)
}

/** hyparquet's own Snappy allocates whatever a page header claims. */
const snappy = (input: Uint8Array, length: number): Uint8Array => {
  const out = new Uint8Array(room(length))

  snappyUncompress(input, out)

  return out
}

/**
 * The codecs of GeoParquet files. Every one is held to the size its page declares.
 * @internal
 */
export const compressors: Compressors = {
  SNAPPY: snappy,
  GZIP: bounded((input, out) => gunzipSync(input, { out })),
  ZSTD: bounded((input, out) => decompress(input, out)),
  BROTLI: unsupported('Brotli'),
  LZ4: unsupported('LZ4'),
  LZ4_RAW: unsupported('LZ4'),
}
