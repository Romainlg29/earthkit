const LOCAL_HEADER = 0x04034b50
const CENTRAL_HEADER = 0x02014b50
const END_RECORD = 0x06054b50
/** The end record and the longest comment after it. */
const END_BYTES = 22 + 0xffff
/** Far past any real document; an archive claiming more is refused. */
const LARGEST_DOCUMENT_BYTES = 512 * 1024 ** 2

const viewOf = async (blob: Blob): Promise<DataView> => new DataView(await blob.arrayBuffer())

interface Entry {
  name: string
  method: number
  packed: number
  size: number
  offset: number
}

const broken = (): Error => new Error('The KMZ archive is damaged or of a kind that is not read (ZIP64). Unzip it and open the .kml file.')

const centralDirectory = async (file: Blob): Promise<Entry[]> => {
  const tail = await viewOf(file.slice(Math.max(0, file.size - END_BYTES)))
  let end = tail.byteLength - 22

  while (end >= 0 && tail.getUint32(end, true) !== END_RECORD) end--

  if (end < 0) throw broken()

  const count = tail.getUint16(end + 10, true)
  const size = tail.getUint32(end + 12, true)
  const start = tail.getUint32(end + 16, true)

  if (count === 0xffff || start === 0xffffffff || start + size > file.size) throw broken()

  const view = await viewOf(file.slice(start, start + size))
  const decoder = new TextDecoder()
  const entries: Entry[] = []

  for (let at = 0, index = 0; index < count; index++) {
    if (at + 46 > view.byteLength || view.getUint32(at, true) !== CENTRAL_HEADER) throw broken()

    const length = view.getUint16(at + 28, true)

    entries.push({
      name: decoder.decode(new Uint8Array(view.buffer, at + 46, Math.min(length, view.byteLength - at - 46))),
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

/**
 * The KML document of a KMZ archive: `doc.kml`, or else the first `.kml` file.
 * @internal
 */
export const unzipKml = async (file: Blob): Promise<Blob> => {
  const entries = await centralDirectory(file)
  // macOS zips add a `__MACOSX` folder of metadata under the same names; a document at the root comes first
  const documents = entries
    .filter(entry => /\.kml$/i.test(entry.name) && !entry.name.startsWith('__MACOSX/'))
    .sort((left, right) => Number(left.name.includes('/')) - Number(right.name.includes('/')))
  const entry = documents.find(candidate => candidate.name.toLowerCase() === 'doc.kml') ?? documents[0]

  if (entry === undefined) throw new Error('The archive holds no .kml file. Choose a KMZ file.')

  if (entry.size > LARGEST_DOCUMENT_BYTES || entry.offset === 0xffffffff) throw broken()

  const header = await viewOf(file.slice(entry.offset, entry.offset + 30))

  if (header.byteLength < 30 || header.getUint32(0, true) !== LOCAL_HEADER) throw broken()

  const start = entry.offset + 30 + header.getUint16(26, true) + header.getUint16(28, true)
  const data = file.slice(start, start + entry.packed)

  if (entry.method === 0) return data

  if (entry.method !== 8) throw broken()

  try {
    return await inflate(data, entry.size)
  } catch (error) {
    throw new Error('The KMZ archive is damaged: its document does not decompress to the size it declares.', { cause: error })
  }
}

/** Whether a file starts as a zip does.
 * @internal */
export const isZip = async (file: Blob): Promise<boolean> => {
  const head = await viewOf(file.slice(0, 4))

  return head.byteLength === 4 && head.getUint32(0, true) === LOCAL_HEADER
}

const crcTable = new Uint32Array(256).map((_value, index) => {
  let code = index

  for (let bit = 0; bit < 8; bit++) code = code & 1 ? 0xedb88320 ^ (code >>> 1) : code >>> 1

  return code
})

const crc32 = (bytes: Uint8Array): number => {
  let code = 0xffffffff

  for (let index = 0; index < bytes.length; index++) code = crcTable[(code ^ bytes[index]!) & 0xff]! ^ (code >>> 8)

  return (code ^ 0xffffffff) >>> 0
}

/**
 * A zip of one file, `doc.kml`.
 * @internal
 */
export const zipKml = async (kml: Blob): Promise<Blob> => {
  const name = new TextEncoder().encode('doc.kml')
  const bytes = new Uint8Array(await kml.arrayBuffer())
  const packed = await new Response(kml.stream().pipeThrough(new CompressionStream('deflate-raw'))).blob()
  const local = new DataView(new ArrayBuffer(30))
  const central = new DataView(new ArrayBuffer(46))
  const end = new DataView(new ArrayBuffer(22))
  // Version, flags, method, time, date (1 January 1980), checksum, sizes and name length, as both headers hold them
  const checksum = crc32(bytes)
  const describe = (view: DataView, at: number): void => {
    view.setUint16(at, 20, true)
    view.setUint16(at + 4, 8, true)
    view.setUint16(at + 8, 0x21, true)
    view.setUint32(at + 10, checksum, true)
    view.setUint32(at + 14, packed.size, true)
    view.setUint32(at + 18, bytes.length, true)
    view.setUint16(at + 22, name.length, true)
  }

  local.setUint32(0, LOCAL_HEADER, true)
  describe(local, 4)
  central.setUint32(0, CENTRAL_HEADER, true)
  central.setUint16(4, 20, true)
  describe(central, 6)
  end.setUint32(0, END_RECORD, true)
  end.setUint16(8, 1, true)
  end.setUint16(10, 1, true)
  end.setUint32(12, 46 + name.length, true)
  end.setUint32(16, 30 + name.length + packed.size, true)

  return new Blob([local, name, packed, central, name, end], { type: 'application/vnd.google-earth.kmz' })
}
