/** Anything that credits the data it shows: a source, a layer, or your own class. */
export interface AttributionProvider {
  /** The credits as strings of text, optionally with `<a href>` links. Cheap to call: it runs on every change. */
  getAttributions(): readonly string[]
  /** Optional: call `listener` when `getAttributions()` would answer differently. Returns a function that removes it. */
  addAttributionListener?(listener: () => void): () => void
}

/** What an app passes as `attribution`: one string or several. */
export type AttributionInput = string | readonly string[] | undefined

/** One run of attribution text: plain, or a link (always http or https). */
export interface AttributionSegment {
  text: string
  href?: string
}

/** Longest attribution kept, in characters: credits are a line of text, and tile metadata is untrusted. */
const MAXIMUM_ATTRIBUTION_LENGTH = 2048

/**
 * Trims, caps at `MAXIMUM_ATTRIBUTION_LENGTH`, drops empty strings and de-duplicates (whitespace-insensitively), keeping the first of each.
 *
 * @example
 * ```ts
 * import { normalizeAttributions } from '@earthkit/globe'
 *
 * normalizeAttributions(['© OpenStreetMap', ' © OpenStreetMap ', '']) // ['© OpenStreetMap']
 * ```
 */
export const normalizeAttributions = (input: AttributionInput | readonly AttributionInput[]): string[] => {
  const strings =
    typeof input === 'string'
      ? [input]
      : input === undefined
        ? []
        : input.flatMap(entry => (entry === undefined ? [] : typeof entry === 'string' ? [entry] : [...entry]))
  const seen = new Set<string>()
  const result: string[] = []

  for (const entry of strings) {
    const trimmed = entry.slice(0, MAXIMUM_ATTRIBUTION_LENGTH).trim()
    const key = trimmed.replaceAll(/\s+/g, ' ')

    if (trimmed === '' || seen.has(key)) continue

    seen.add(key)
    result.push(trimmed)
  }

  return result
}

/**
 * The de-duplicated attributions of `providers`, in the order given.
 *
 * @example
 * ```ts
 * import { collectAttributions, type Earth } from '@earthkit/globe'
 *
 * declare const earth: Earth
 *
 * const credits = collectAttributions([...(earth.terrain ? [earth.terrain] : [])])
 * ```
 */
export const collectAttributions = (providers: Iterable<AttributionProvider>): string[] => {
  const all: string[] = []

  for (const provider of providers) all.push(...provider.getAttributions())

  return normalizeAttributions(all)
}

/**
 * Holds the attribution of a source: what the app passed plus what the source learned from its data (a style's
 * or TileJSON's `attribution`). Source classes extend it, which makes them `AttributionProvider`s.
 *
 * @example
 * ```ts
 * import { AttributionTracker } from '@earthkit/globe'
 *
 * const tracker = new AttributionTracker('© My data provider')
 * console.log(tracker.getAttributions())
 * ```
 */
export class AttributionTracker implements AttributionProvider {
  protected provided: string[]
  protected loaded: string[] = []
  protected readonly attributionListeners = new Set<() => void>()

  constructor(attribution?: AttributionInput) {
    this.provided = normalizeAttributions(attribution)
  }

  getAttributions(): readonly string[] {
    return normalizeAttributions([this.provided, this.loaded])
  }

  /** Replaces the attribution the app provided. Notifies listeners only when it changed. */
  setAttribution(attribution: AttributionInput): void {
    const next = normalizeAttributions(attribution)

    if (next.join('\0') === this.provided.join('\0')) return

    this.provided = next
    this.notifyAttributionChange()
  }

  addAttributionListener(listener: () => void): () => void {
    this.attributionListeners.add(listener)

    return () => {
      this.attributionListeners.delete(listener)
    }
  }

  /** For subclasses: the attribution found in loaded metadata. */
  protected setLoadedAttributions(attribution: AttributionInput): void {
    const next = normalizeAttributions(attribution)

    if (next.join('\0') === this.loaded.join('\0')) return

    this.loaded = next
    this.notifyAttributionChange()
  }

  protected notifyAttributionChange(): void {
    for (const listener of [...this.attributionListeners]) listener()
  }
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  copy: '©',
  reg: '®',
  trade: '™',
  middot: '·',
  ndash: '–',
  mdash: '—',
}

/** Decodes the common named and numeric character references. Unknown ones stay as written. */
const decodeEntities = (text: string): string => {
  return text.replaceAll(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z]+));/g, (match, decimal?: string, hexadecimal?: string, name?: string) => {
    if (name !== undefined) return NAMED_ENTITIES[name] ?? match

    const codePoint = decimal !== undefined ? Number(decimal) : Number.parseInt(hexadecimal!, 16)

    return codePoint > 0 && codePoint <= 0x10ffff && !(codePoint >= 0xd800 && codePoint <= 0xdfff) ? String.fromCodePoint(codePoint) : match
  })
}

const TAG_PATTERN = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:[^<>"']|"[^"]*"|'[^']*')*)>/y
const ATTRIBUTE_PATTERN = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
/** Elements whose content is code, not text: dropped with their content. */
const OPAQUE_ELEMENTS = new Set(['script', 'style', 'template', 'noscript', 'iframe', 'object', 'embed', 'svg', 'math', 'textarea'])

/** The `href` of an `<a>` tag's attribute text if it is an absolute http(s) URL, else undefined. */
const readSafeHref = (attributes: string): string | undefined => {
  for (const match of attributes.matchAll(ATTRIBUTE_PATTERN)) {
    if (match[1]!.toLowerCase() !== 'href') continue

    // Browsers ignore tabs, newlines and other control characters inside a URL: strip them before checking the scheme.
    // eslint-disable-next-line no-control-regex
    const value = decodeEntities(match[2] ?? match[3] ?? match[4] ?? '').replaceAll(/[\u0000- \u007F-\u009F]/g, '')

    if (!/^https?:\/\//i.test(value)) return undefined

    try {
      const url = new URL(value)

      return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined
    } catch {
      return undefined
    }
  }

  return undefined
}

/**
 * Reduces attribution HTML (from an app, a style, TileJSON or PMTiles metadata: all untrusted) to text and
 * links. Only `<a href="http(s)://…">` survives, as a segment with `href`; every other tag is dropped but its text
 * stays, except the content of `<script>`, `<style>` and similar, which goes too. Entities are decoded into plain
 * text. The result is for `textContent` and `<a>` elements, never `innerHTML`, and needs no DOM to compute.
 *
 * @example
 * ```ts
 * import { parseAttribution } from '@earthkit/globe'
 *
 * const segments = parseAttribution('© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>')
 * console.log(segments)
 * ```
 */
export const parseAttribution = (html: string): AttributionSegment[] => {
  const parser = new AttributionParser(html)

  parser.run()

  return trimSegments(parser.segments)
}

/** The parse of one attribution: text gathered between tags, flushed into segments at each link's edge. */
class AttributionParser {
  readonly segments: AttributionSegment[] = []
  protected href: string | undefined
  protected skipping: string | null = null
  protected buffer = ''
  protected index = 0

  constructor(protected readonly html: string) {}

  run(): void {
    const html = this.html

    while (this.index < html.length) {
      if (html[this.index] !== '<') this.readText()
      else if (html.startsWith('<!--', this.index)) this.skipComment()
      else this.readTag()
    }

    this.flush()
  }

  protected flush(): void {
    if (this.buffer === '') return

    const text = decodeEntities(this.buffer)

    this.buffer = ''
    const last = this.segments.at(-1)

    if (last !== undefined && last.href === this.href) last.text += text
    else this.segments.push(this.href === undefined ? { text } : { text, href: this.href })
  }

  protected readText(): void {
    const next = this.html.indexOf('<', this.index)
    const end = next === -1 ? this.html.length : next

    if (this.skipping === null) this.buffer += this.html.slice(this.index, end)

    this.index = end
  }

  protected skipComment(): void {
    const end = this.html.indexOf('-->', this.index + 4)

    this.index = end === -1 ? this.html.length : end + 3
  }

  protected readTag(): void {
    TAG_PATTERN.lastIndex = this.index
    const tag = TAG_PATTERN.exec(this.html)

    if (tag === null) {
      // A lone "<" that starts no tag is text (or a half-written tag: its remaining text shows, harmlessly).
      if (this.skipping === null) this.buffer += '<'

      this.index++

      return
    }

    this.index += tag[0].length
    const closing = tag[1] === '/'
    const name = tag[2]!.toLowerCase()

    if (this.skipping !== null) {
      if (closing && name === this.skipping) this.skipping = null

      return
    }

    if (!closing && OPAQUE_ELEMENTS.has(name)) {
      if (!tag[3]!.trimEnd().endsWith('/')) this.skipping = name

      return
    }

    if (name !== 'a') return

    this.flush()
    this.href = closing ? undefined : readSafeHref(tag[3]!)
  }
}

/** The segments with text, the whole attribution's leading and trailing space trimmed. */
const trimSegments = (segments: AttributionSegment[]): AttributionSegment[] => {
  const nonEmpty = segments.filter(segment => segment.text !== '')
  const first = nonEmpty[0]

  if (first !== undefined) first.text = first.text.trimStart()

  const last = nonEmpty.at(-1)

  if (last !== undefined) last.text = last.text.trimEnd()

  return nonEmpty.filter(segment => segment.text !== '')
}

/**
 * Plain text of an attribution, as a screen reader or a log would read it.
 *
 * @example
 * ```ts
 * import { attributionText } from '@earthkit/globe'
 *
 * attributionText('© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>') // "© OpenStreetMap"
 * ```
 */
export const attributionText = (html: string): string => {
  return parseAttribution(html)
    .map(segment => segment.text)
    .join('')
}

/**
 * Whether the control is compact: `compact` when set, otherwise when the container is narrower than
 * `automaticCompactBelowPixels` (640).
 *
 * @example
 * ```ts
 * import { resolveCompact } from '@earthkit/globe'
 *
 * resolveCompact(undefined, 400) // true: narrower than 640 pixels
 * ```
 */
export const resolveCompact = (compact: boolean | undefined, containerWidthPixels: number, automaticCompactBelowPixels = 640): boolean => {
  return compact ?? containerWidthPixels < automaticCompactBelowPixels
}
