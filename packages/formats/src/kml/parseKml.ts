import { messageOf } from '../errors.js'
import type { FeatureParser, FeatureSink } from '../features/sink.js'
import type { GeoJsonFeature } from '../validate.js'
import { readXml } from '../xml/readXml.js'
import type { XmlHandler } from '../xml/XmlTokenizer.js'
import { isZip, unzipKml } from './kmz.js'
import { KmlNode } from './node.js'
import { featuresOf, type Placemark, type PlacemarkReading } from './placemark.js'
import { StyleSheet } from './styles.js'

/** How to read a KML file's heights and descriptions. */
export interface KmlReading {
  /**
   * Added to every `absolute` altitude. KML's are above sea level and earthkit's heights above the WGS 84 ellipsoid:
   * pass the geoid's height there (about -110 to 90 m). Defaults to 0.
   */
  heightOffsetMeters?: number
  /** Keep descriptions as the file's HTML instead of their text. Sanitise it before showing it as HTML. */
  keepDescriptionHtml?: boolean
}

const ROOTS = new Set(['kml', 'Document', 'Folder', 'Placemark'])
/** Elements read whole. */
const TREES = new Set(['CascadingStyle', 'Placemark', 'Schema', 'Style', 'StyleMap'])
/** A folder path longer than this is cut: it is repeated on every placemark. */
const LONGEST_FOLDER = 1024
const SKIPPED = new Map([
  ['NetworkLink', 'network links, which are never followed'],
  ['GroundOverlay', 'ground overlays'],
  ['ScreenOverlay', 'screen overlays'],
  ['PhotoOverlay', 'photo overlays'],
])

class KmlHandler implements XmlHandler {
  /** Placemarks that are ready to become features. */
  ready: Placemark[] = []
  /** Those from the first whose shared style has not been read yet, so that their order stays. */
  protected waiting: Placemark[] = []
  protected readonly path: string[] = []
  /** The path of each open folder, the outermost first. */
  protected readonly folders: string[] = []
  /** How deep inside an `Update`, whose placemarks only change other ones. */
  protected updating = 0
  protected readonly nodes: KmlNode[] = []
  protected characters = ''

  constructor(
    protected readonly sink: FeatureSink,
    readonly reading: PlacemarkReading,
  ) {}

  open(name: string, attributes: Map<string, string>): void {
    if (this.path.length === 0 && !ROOTS.has(name)) throw new Error(`KML: the root element is <${name.slice(0, 64)}>, not <kml>. Choose a KML file.`)

    this.path.push(name)
    this.characters = ''
    const parent = this.nodes.at(-1)

    if (name === 'Update' || this.updating > 0) {
      this.updating++

      return
    }

    if (parent !== undefined || TREES.has(name)) {
      const node = new KmlNode(name, attributes)

      parent?.children.push(node)
      this.nodes.push(node)

      return
    }

    if (this.isFolder(name)) this.folders.push(this.folders.at(-1) ?? '')

    const skipped = SKIPPED.get(name)

    if (skipped !== undefined) this.sink.warn(name, count => `Left out ${count} ${skipped}.`)
  }

  text(text: string): void {
    const node = this.nodes.at(-1)

    if (node === undefined) this.characters += text
    else node.text += text
  }

  /** A folder, or a Document inside one or inside the file's: GDAL writes each layer as one. */
  protected isFolder(name: string): boolean {
    const parent = this.path.at(-2)

    return name === 'Folder' || (name === 'Document' && (parent === 'Document' || parent === 'Folder'))
  }

  close(name: string): void {
    const folder = this.updating === 0 && this.nodes.length === 0 && this.isFolder(name)

    this.path.pop()
    if (this.updating > 0) {
      this.updating--

      return
    }

    const node = this.nodes.pop()

    if (node !== undefined) {
      if (this.nodes.length === 0) this.finishTree(node)

      return
    }

    if (folder) this.folders.pop()
    else if (name === 'name') this.nameFolder(this.characters.trim())

    this.characters = ''
  }

  /** Hands over what was held for a style that never came. */
  finish(): void {
    for (const placemark of this.waiting) this.ready.push(placemark)

    this.waiting = []
  }

  /** Names the folder the closed `name` belongs to. */
  protected nameFolder(name: string): void {
    const element = this.path.at(-1)
    const parent = this.path.at(-2)

    if (name === '' || !(element === 'Folder' || (element === 'Document' && (parent === 'Document' || parent === 'Folder')))) return

    const above = this.folders.at(-2) ?? ''

    this.folders[this.folders.length - 1] = (above === '' ? name : `${above}/${name}`).slice(0, LONGEST_FOLDER)
  }

  protected finishTree(node: KmlNode): void {
    if (node.name === 'Placemark') {
      this.addPlacemark(node)

      return
    }

    if (node.name === 'Schema') {
      const schema = node.attributes.get('id') ?? node.attributes.get('name') ?? ''

      for (const field of node.children) {
        const name = field.attributes.get('name')

        if (field.name === 'SimpleField' && name !== undefined) this.reading.types.set(`${schema}\n${name}`, field.attributes.get('type') ?? '')
      }
    } else this.reading.styles.add(node)
  }

  protected addPlacemark(node: KmlNode): void {
    const folder = this.folders.at(-1) ?? ''
    const url = node.value('styleUrl')

    if (folder !== '') this.sink.layer(folder)

    const placemark = { node, folder }

    if (this.waiting.length > 0 || (url.startsWith('#') && this.reading.styles.styleAt(url) === undefined)) this.waiting.push(placemark)
    else this.ready.push(placemark)
  }
}

/** @internal */
export const parseKml: FeatureParser<KmlReading> = async (file, { heightOffsetMeters = 0, keepDescriptionHtml = false }, sink, signal) => {
  if (!Number.isFinite(heightOffsetMeters)) throw new Error('Pass a finite number as heightOffsetMeters.')

  const reading: PlacemarkReading = { sink, styles: new StyleSheet(), types: new Map(), heightOffsetMeters, keepDescriptionHtml }
  const handler = new KmlHandler(sink, reading)
  const add = async (features: GeoJsonFeature[]): Promise<void> => {
    for (const feature of features) {
      const wait = sink.add(feature)

      if (wait !== undefined) await wait
    }
  }
  const drain = async (): Promise<void> => {
    const { ready } = handler

    handler.ready = []
    for (const placemark of ready) {
      let features: GeoJsonFeature[]

      try {
        features = featuresOf(placemark, reading)
      } catch (error) {
        const name = placemark.node.value('name').slice(0, 64)

        throw new Error(`KML placemark${name === '' ? '' : ` "${name}"`}: ${messageOf(error)}`, { cause: error })
      }

      await add(features)
    }
  }
  const document = (await isZip(file)) ? await unzipKml(file) : file

  signal?.throwIfAborted()
  await readXml(document, handler, { label: 'KML', drain, signal })
  handler.finish()
  await drain()
}
