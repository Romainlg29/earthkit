/** @internal */
export const LOCAL_HEADER = 0x04034b50
/** @internal */
export const CENTRAL_HEADER = 0x02014b50
/** @internal */
export const END_RECORD = 0x06054b50
/** The end record and the longest comment after it. */
const END_BYTES = 22 + 0xffff

/** @internal */
export const viewOf = async (blob: Blob): Promise<DataView> => new DataView(await blob.arrayBuffer())

/** @internal */
export interface ZipEntry {
  name: string
  encrypted: boolean
  method: number
  packed: number
  size: number
  offset: number
}

/** How an archive's errors read.
 * @internal */
export interface ZipKind {
  name: string
  /** What to do about an archive that cannot be read. */
  advice: string
  /** What one of its files is called. */
  entry: string
}

/** @internal */
export const brokenZip = ({ name, advice }: ZipKind): Error => new Error(`The ${name} archive is damaged or of a kind that is not read (ZIP64). ${advice}`)

/** The files an archive lists.
 * @internal */
export const readZipDirectory = async (file: Blob, kind: ZipKind): Promise<ZipEntry[]> => {
  const tail = await viewOf(file.slice(Math.max(0, file.size - END_BYTES)))
  let end = tail.byteLength - 22

  while (end >= 0 && tail.getUint32(end, true) !== END_RECORD) end--

  if (end < 0) throw brokenZip(kind)

  const count = tail.getUint16(end + 10, true)
  const size = tail.getUint32(end + 12, true)
  const start = tail.getUint32(end + 16, true)

  if (count === 0xffff || start === 0xffffffff || start + size > file.size) throw brokenZip(kind)

  const view = await viewOf(file.slice(start, start + size))
  const decoder = new TextDecoder()
  const entries: ZipEntry[] = []

  for (let at = 0, index = 0; index < count; index++) {
    if (at + 46 > view.byteLength || view.getUint32(at, true) !== CENTRAL_HEADER) throw brokenZip(kind)

    const length = view.getUint16(at + 28, true)

    entries.push({
      name: decoder.decode(new Uint8Array(view.buffer, at + 46, Math.min(length, view.byteLength - at - 46))),
      encrypted: (view.getUint16(at + 8, true) & 1) === 1,
      method: view.getUint16(at + 10, true),
      packed: view.getUint32(at + 20, true),
      size: view.getUint32(at + 24, true),
      offset: view.getUint32(at + 42, true),
    })
    at += 46 + length + view.getUint16(at + 30, true) + view.getUint16(at + 32, true)
  }

  return entries
}

// The declared size is only a claim, so the bytes are counted as they come: a zip bomb stops there
const inflate = (data: Blob, size: number): Promise<Blob> => {
  let inflated = 0
  const counter = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
    transform: (chunk, controller) => {
      inflated += chunk.length
      if (inflated > size) controller.error(new Error('larger than declared'))
      else controller.enqueue(chunk)
    },
  })

  return new Response(data.stream().pipeThrough(new DecompressionStream('deflate-raw')).pipeThrough(counter)).blob()
}

/** One file of an archive, never larger than the size it declares.
 * @internal */
export const openZipEntry = async (file: Blob, entry: ZipEntry, kind: ZipKind): Promise<Blob> => {
  if (entry.encrypted) throw new Error(`The ${kind.name} archive is password protected. ${kind.advice}`)

  if (entry.offset === 0xffffffff) throw brokenZip(kind)

  const header = await viewOf(file.slice(entry.offset, entry.offset + 30))

  if (header.byteLength < 30 || header.getUint32(0, true) !== LOCAL_HEADER) throw brokenZip(kind)

  const start = entry.offset + 30 + header.getUint16(26, true) + header.getUint16(28, true)
  const data = file.slice(start, start + entry.packed)

  if (entry.method === 0) {
    if (entry.packed !== entry.size) throw brokenZip(kind)

    return data
  }

  if (entry.method !== 8) throw brokenZip(kind)

  try {
    return await inflate(data, entry.size)
  } catch (error) {
    throw new Error(`The ${kind.name} archive is damaged: its ${kind.entry} does not decompress to the size it declares.`, { cause: error })
  }
}
