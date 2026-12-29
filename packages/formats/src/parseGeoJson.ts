import type { FeatureCollection, Geometry } from 'geojson'

import { checkCrs, checkGeometry, readFeature, type GeoJsonFeature } from './validate.js'

/** @internal */
export interface ReadSummary {
  collection: FeatureCollection<Geometry | null>
  missingGeometry: number
  multipleCollections: boolean
  large: boolean
}

/** @internal */
export interface Piece {
  features: GeoJsonFeature[]
  large: boolean
}

// Blob.stream can hand over a whole file. Completed records can carry text across several decode cuts.
const CHUNK_BYTES = 32 * 1024
const BATCH_CHARACTERS = 32 * 1024
const BATCH_FEATURES = 256
const RECORD_SEPARATOR = 30
const isSpace = (code: number): boolean => code === 32 || code === 9 || code === 13 || code === 10
const isFeatures = (prefix: string): boolean => {
  const key = prefix.trimEnd()

  return key.endsWith(':') && JSON.parse(key.slice(0, -1)) === 'features'
}

// The scanner only finds boundaries. JSON.parse checks each feature and the enclosing object with an empty
// features array. Looking only at direct members works even when "type" comes last or a property is named "features".
class Scanner {
  readonly summary: ReadSummary = { collection: { type: 'FeatureCollection', features: [] }, missingGeometry: 0, multipleCollections: false, large: false }
  line = 1
  recordLine = 1
  protected depth = 0
  protected quoted = false
  protected escaped = false
  protected needSeparator = false
  protected records = 0
  protected hasCollection = false
  protected inFeatures = false
  protected sawFeatures = false
  protected firstItem = true
  protected readonly envelope: string[] = []
  protected readonly fragments: string[] = []
  protected first = 0
  protected readonly pieces: Piece[] = []
  protected characters = 0

  scan(text: string): Piece[] {
    this.first = 0
    this.characters = 0
    this.pieces.push({ features: [], large: false })
    for (let index = 0; index < text.length; index++) {
      const code = text.charCodeAt(index)

      if (code === 10) this.line++

      if (this.depth === 0) this.betweenRecords(code, index)
      else if (this.quoted) this.inString(code)
      else if (code === 34) this.quoted = true
      else if (code === 123 || code === 91 || code === 125 || code === 93 || code === 44) this.delimiter(text, index, code)
    }

    if (this.depth > 0 && this.first < text.length) this.fragments.push(text.slice(this.first))

    return this.pieces
  }

  finish(file: Blob): ReadSummary {
    if (this.depth !== 0) throw new Error('Incomplete GeoJSON. Close the record and its arrays.')

    if (this.records === 0 && !emptySequence(file)) throw new Error('Choose a file containing a GeoJSON object or newline-delimited records.')

    if (this.records > 1 && this.hasCollection) {
      // No one record's bbox or other metadata describes the combined collection.
      this.summary.multipleCollections = true
      this.summary.collection = { type: 'FeatureCollection', features: [] }
      this.summary.large = false
    }

    return this.summary
  }

  protected betweenRecords(code: number, index: number): void {
    if (code === 10 || code === RECORD_SEPARATOR) this.needSeparator = false

    if (isSpace(code) || code === RECORD_SEPARATOR) return

    this.recordLine = this.line
    if (code !== 123 || this.needSeparator) throw new Error('Start each GeoJSON object on a new line or with a record separator.')

    this.depth = 1
    this.sawFeatures = false
    this.first = index + 1
    this.envelope.push('{')
  }

  protected inString(code: number): void {
    if (this.escaped) this.escaped = false
    else if (code === 92) this.escaped = true
    else if (code === 34) this.quoted = false
  }

  protected delimiter(text: string, index: number, code: number): void {
    if (this.depth === 1) this.member(text, index, code)
    else if (this.inFeatures && this.depth === 2 && (code === 44 || code === 93)) this.item(text, index, code === 93)

    if (code === 123 || code === 91) this.depth++
    else if (code === 125 || code === 93) this.depth--

    if (this.depth === 0) {
      this.envelope.push(this.take(text, index + 1))
      this.record(this.envelope.join(''))
      this.envelope.length = 0
      this.needSeparator = true
      this.records++
    }
  }

  protected member(text: string, index: number, code: number): void {
    if (code === 44) this.envelope.push(this.take(text, index + 1))

    if (code !== 91) return

    const prefix = this.take(text, index)

    this.envelope.push(prefix)
    if (!isFeatures(prefix)) return

    if (this.sawFeatures) throw new Error('Give the collection just one features array.')

    this.sawFeatures = true
    this.inFeatures = true
    this.firstItem = true
    this.envelope.push('[')
    this.first++
  }

  protected item(text: string, index: number, last: boolean): void {
    const raw = this.take(text, index)

    if (!(last && this.firstItem && /^[\t\n\r ]*$/.test(raw))) this.add(readFeature(JSON.parse(raw)), raw.length)

    this.firstItem = false
    this.inFeatures = !last
    // Keep the closing ] for the envelope, but skip a comma between features.
    if (!last) this.first++
  }

  protected take(text: string, end: number): string {
    const value = text.slice(this.first, end)

    this.first = end
    if (this.fragments.length === 0) return value

    this.fragments.push(value)
    const joined = this.fragments.join('')

    this.fragments.length = 0

    return joined
  }

  protected record(raw: string): void {
    const value = JSON.parse(raw) as FeatureCollection<Geometry | null> | GeoJsonFeature | Geometry

    if (value.type === 'FeatureCollection') {
      if (!this.sawFeatures || !Array.isArray(value.features)) throw new Error('Give the FeatureCollection a features array.')

      checkCrs(value)
      if (raw.length > BATCH_CHARACTERS) this.summary.large = true

      this.hasCollection = true
      if (this.records === 0) this.summary.collection = value

      return
    }

    if (this.sawFeatures) throw new Error('Use type "FeatureCollection" for an object with a features array.')

    const feature: GeoJsonFeature = value.type === 'Feature' ? readFeature(value) : { type: 'Feature', properties: {}, geometry: checkGeometry(value) }

    this.add(feature, raw.length)
  }

  protected add(feature: GeoJsonFeature, length: number): void {
    if (feature.geometry === null) this.summary.missingGeometry++

    let piece = this.pieces.at(-1)!

    if (piece.features.length >= BATCH_FEATURES || (piece.features.length > 0 && this.characters + length > BATCH_CHARACTERS)) {
      piece = { features: [], large: false }
      this.pieces.push(piece)
      this.characters = 0
    }

    piece.large = length > BATCH_CHARACTERS
    piece.features.push(feature)
    this.characters += length
  }
}

// Only an empty file needs a hint. In particular a zero-feature newline-delimited export must round-trip.
const emptySequence = (file: Blob): boolean =>
  /^(?:application\/(?:x-ndjson|ndjson|geo\+json-seq|jsonl))(?:;|$)/i.test(file.type) ||
  ('name' in file && typeof file.name === 'string' && /\.(?:ndjson|ndgeojson|jsonl|geojsonl|geojsonseq)$/i.test(file.name))

// A fatal decoder returns no valid prefix. Replay only the failing slice line by line, keeping enough
// bytes from the previous reads to finish a four-byte character split across any number of cuts.
const utf8Reader = (scanner: Scanner) => {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const tail = new Uint8Array(3)

  return (part?: Uint8Array): string => {
    try {
      const text = decoder.decode(part, { stream: part !== undefined })

      if (part !== undefined) {
        tail.copyWithin(0, part.length)
        tail.set(part.subarray(-3), Math.max(0, 3 - part.length))
      }

      return text
    } catch (error) {
      scanner.recordLine = scanner.line
      if (part === undefined) throw error

      const retry = new TextDecoder('utf-8', { fatal: true })
      let first = 0

      while (first < tail.length && (tail[first]! & 0xc0) === 0x80) first++

      retry.decode(tail.subarray(first), { stream: true })
      let start = 0

      for (let end = part.indexOf(10); end !== -1; end = part.indexOf(10, start)) {
        retry.decode(part.subarray(start, end + 1))
        scanner.recordLine++
        start = end + 1
      }

      throw error
    }
  }
}

/** @internal */
export const parseGeoJson = async (file: Blob, receive: (piece: Piece) => Promise<void> | void, signal?: AbortSignal): Promise<ReadSummary> => {
  signal?.throwIfAborted()
  const reader = file.stream().getReader()
  const scanner = new Scanner()
  const decode = utf8Reader(scanner)
  const cancel = (): void => {
    void reader.cancel().catch(() => null)
  }

  signal?.addEventListener('abort', cancel, { once: true })
  try {
    for (;;) {
      const { done, value } = await reader.read()

      signal?.throwIfAborted()
      if (done) break

      for (let start = 0; start < value.length; start += CHUNK_BYTES) {
        const part = value.subarray(start, start + CHUNK_BYTES)
        const pieces = scanner.scan(decode(part))

        while (pieces.length > 0) {
          await receive(pieces.shift()!)
          signal?.throwIfAborted()
        }
      }
    }

    decode()

    return scanner.finish(file)
  } catch (error) {
    cancel()
    signal?.throwIfAborted()

    const detail = error instanceof Error ? error.message.slice(0, 512) : 'Could not read the file.'

    throw new Error(`GeoJSON at line ${scanner.recordLine}: ${detail} Check the record and its UTF-8 encoding.`, { cause: error })
  } finally {
    signal?.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
}
