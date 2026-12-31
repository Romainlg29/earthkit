import { brokenZip, openZipEntry, readZipDirectory, type ZipEntry, type ZipKind } from '../zip/readZip.js'
import { isZip } from '../kml/kmz.js'

const ZIP: ZipKind = { name: 'zip', advice: 'Unzip it and choose the .shp, .dbf and .prj files.', entry: 'file' }
const PARTS = /\.(shp|shx|dbf|prj|cpg)$/i
/** What all the files of an archive may inflate to. */
const MOST_INFLATED_BYTES = 1024 ** 3
/** Far past any real `.prj` or `.cpg`. */
const MOST_TEXT_BYTES = 64 * 1024

/** The files of one shapefile. */
export interface ShapefileParts {
  /** Without its folder or extension. */
  name: string
  shp: () => Promise<Blob>
  shx?: () => Promise<Blob>
  dbf?: () => Promise<Blob>
  prj?: () => Promise<Blob>
  cpg?: () => Promise<Blob>
}

type Part = 'cpg' | 'dbf' | 'prj' | 'shp' | 'shx'

interface Source {
  path: string
  open: () => Promise<Blob>
}

const group = (sources: Source[]): ShapefileParts[] => {
  const layers = new Map<string, Map<Part, Source>>()

  for (const source of sources) {
    const extension = PARTS.exec(source.path)![1]!.toLowerCase() as Part
    const key = source.path.slice(0, -4).toLowerCase()
    const parts = layers.get(key) ?? new Map<Part, Source>()

    parts.set(extension, source)
    layers.set(key, parts)
  }

  return Array.from(layers.values()).flatMap(parts => {
    const shp = parts.get('shp')

    if (shp === undefined) return []

    const name = shp.path.slice(shp.path.lastIndexOf('/') + 1, -4)

    return [{ name, shp: shp.open, shx: parts.get('shx')?.open, dbf: parts.get('dbf')?.open, prj: parts.get('prj')?.open, cpg: parts.get('cpg')?.open }]
  })
}

const sourcesOfZip = async (file: Blob): Promise<Source[]> => {
  const entries = await readZipDirectory(file, ZIP)
  const wanted = entries.filter(({ name }) => PARTS.test(name) && !/(^|\/)(__MACOSX\/|\._)/.test(name))
  const declared = wanted.reduce((total, entry) => total + Math.max(entry.size, entry.packed), 0)

  // Entries that share their bytes would be read over and over from a small file
  if (wanted.reduce((total, entry) => total + entry.packed, 0) > file.size) throw brokenZip(ZIP)

  if (declared > MOST_INFLATED_BYTES) throw new Error('The zip holds more than 1 GiB of shapefile. Unzip it and choose the files of one layer.')

  return wanted.map((entry: ZipEntry) => ({ path: entry.name, open: () => openZipEntry(file, entry, ZIP) }))
}

/** A text file's content, such as `.prj`.
 * @internal */
export const textOf = async (open: (() => Promise<Blob>) | undefined): Promise<string | undefined> => {
  const blob = await open?.()

  if (blob === undefined) return undefined

  if (blob.size > MOST_TEXT_BYTES) throw new Error('A .prj or .cpg file is far too large. Check that it belongs to this shapefile.')

  return (await blob.text()).replace(/^\uFEFF/, '').trim()
}

/** The shapefiles of a zip, a bare `.shp`, or files chosen together.
 * @internal */
export const shapefilesOf = async (input: Blob | readonly File[]): Promise<ShapefileParts[]> => {
  let sources: Source[]

  if (input instanceof Blob) {
    if (!(await isZip(input))) return [{ name: (input as File).name?.replace(/\.shp$/i, '') ?? 'shapefile', shp: () => Promise.resolve(input) }]

    sources = await sourcesOfZip(input)
  } else {
    if (input.length === 1) return shapefilesOf(input[0]!)

    sources = input.filter(file => PARTS.test(file.name)).map(file => ({ path: file.name, open: () => Promise.resolve(file) }))
  }

  const layers = group(sources)

  if (layers.length === 0) throw new Error('No .shp file. Choose a zipped shapefile, or its .shp, .dbf and .prj files together.')

  return layers
}
