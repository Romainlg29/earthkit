import { brokenZip, CENTRAL_HEADER, END_RECORD, LOCAL_HEADER, openZipEntry, readZipDirectory, viewOf, type ZipKind } from '../zip/readZip.js'

/** Far past any real document; an archive claiming more is refused. */
const LARGEST_DOCUMENT_BYTES = 512 * 1024 ** 2

const KMZ: ZipKind = { name: 'KMZ', advice: 'Unzip it and open the .kml file.', entry: 'document' }

/**
 * The KML document of a KMZ archive: `doc.kml`, or else the first `.kml` file.
 * @internal
 */
export const unzipKml = async (file: Blob): Promise<Blob> => {
  const entries = await readZipDirectory(file, KMZ)
  // macOS zips add a `__MACOSX` folder of metadata under the same names; a document at the root comes first
  const documents = entries
    .filter(entry => /\.kml$/i.test(entry.name) && !entry.name.startsWith('__MACOSX/'))
    .sort((left, right) => Number(left.name.includes('/')) - Number(right.name.includes('/')))
  const entry = documents.find(candidate => candidate.name.toLowerCase() === 'doc.kml') ?? documents[0]

  if (entry === undefined) throw new Error('The archive holds no .kml file. Choose a KMZ file.')

  if (entry.size > LARGEST_DOCUMENT_BYTES) throw brokenZip(KMZ)

  return openZipEntry(file, entry, KMZ)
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
