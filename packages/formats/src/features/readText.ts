import { readChunks } from './readChunks.js'

const decode = (decoder: TextDecoder, bytes?: Uint8Array): string => {
  try {
    return decoder.decode(bytes, { stream: bytes !== undefined })
  } catch (error) {
    throw new Error(`The file is not valid ${decoder.encoding}. Save it as UTF-8, or pass its encoding.`, { cause: error })
  }
}

/**
 * Streams a file as text, waiting for `push` between two pieces. A byte order mark is dropped.
 * @internal
 */
export const readText = async (file: Blob, push: (text: string) => Promise<void>, signal?: AbortSignal, encoding = 'utf-8'): Promise<void> => {
  const decoder = new TextDecoder(encoding, { fatal: true })

  await readChunks(file, chunk => push(decode(decoder, chunk)), signal)
  await push(decode(decoder))
}
