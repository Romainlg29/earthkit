/** What a tokenizer reports, in document order.
 * @internal */
export interface XmlHandler {
  /** Names come without their namespace prefix. */
  open(name: string, attributes: Map<string, string>, line: number): void
  /** Text of the innermost open element, maybe in several pieces. */
  text(text: string): void
  close(name: string): void
}

/** Deeper than any real file, shallow enough to keep recursion on a tree safe. */
const DEEPEST = 256
/** Past this, an unfinished tag or comment is searched again only once it has doubled. */
const RESCAN_CHARACTERS = 1024 * 1024
/** The longest reference worth waiting for, such as `&#x10FFFF;`. */
const LONGEST_REFERENCE = 12
const ENTITIES = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
])
const ATTRIBUTE = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g

const localName = (name: string): string => name.slice(name.indexOf(':') + 1)

// Only XML's own entities: a document's DTD is never expanded, so it cannot blow up
const decode = (text: string): string =>
  text.includes('&')
    ? text.replaceAll(/&(#x[\da-fA-F]+|#\d+|\w+);/g, (whole, name: string) => {
        if (!name.startsWith('#')) return ENTITIES.get(name) ?? whole

        const code = name[1] === 'x' ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1))

        return code <= 0x10ffff ? String.fromCodePoint(code) : whole
      })
    : text

/**
 * A small non-validating XML parser for text that arrives in pieces.
 * @internal
 */
export class XmlTokenizer {
  protected buffer = ''
  protected position = 0
  protected line = 1
  protected waitFor = 0
  protected roots = 0
  protected readonly open: string[] = []

  constructor(
    protected readonly handler: XmlHandler,
    /** The format's name, for errors. */
    protected readonly label: string,
  ) {}

  push(text: string, last = false): void {
    this.buffer += text
    if (!last && this.buffer.length < this.waitFor) return

    this.position = 0
    while (this.position < this.buffer.length) {
      const read = this.buffer[this.position] === '<' ? this.readMarkup() : this.readText(last)

      if (!read) break
    }

    this.buffer = this.buffer.slice(this.position)
    this.waitFor = this.buffer.length > RESCAN_CHARACTERS ? this.buffer.length * 2 : 0
    if (last && (this.buffer !== '' || this.open.length > 0 || this.roots === 0)) {
      this.fail('the file ends too early, or holds no XML. Check that it is complete.')
    }
  }

  protected fail(problem: string): never {
    throw new Error(`${this.label} at line ${this.line}: ${problem}`)
  }

  protected advance(end: number): void {
    for (let index = this.buffer.indexOf('\n', this.position); index !== -1 && index < end; index = this.buffer.indexOf('\n', index + 1)) this.line++

    this.position = end
  }

  protected readText(last: boolean): boolean {
    const { buffer, position } = this
    let end = buffer.indexOf('<', position)

    if (end === -1) {
      end = buffer.length
      // A reference cut in two waits for the rest
      const reference = buffer.lastIndexOf('&')

      if (!last && reference >= position && end - reference < LONGEST_REFERENCE && !buffer.includes(';', reference)) end = reference

      if (end === position) return false
    }

    const text = buffer.slice(position, end)

    if (this.open.length > 0) this.handler.text(decode(text))
    else if (text.trim() !== '') this.fail('text outside the root element. Choose an XML file.')

    this.advance(end)

    return true
  }

  /** Reads what starts with `<`, or returns false when it has not all arrived. */
  protected readMarkup(): boolean {
    const { buffer, position } = this

    if (buffer.startsWith('<!--', position)) return this.skip('-->', 4)

    if (buffer.startsWith('<![CDATA[', position)) return this.readData()

    if (buffer.startsWith('<?', position)) return this.skip('?>', 2)

    // Too short to tell a comment or CDATA from a declaration
    if (buffer.length - position < 9 && '<![CDATA['.startsWith(buffer.slice(position, position + 9))) return false

    if (buffer.startsWith('<!', position)) return this.skipDeclaration()

    return this.readTag()
  }

  protected skip(terminator: string, from: number): boolean {
    const end = this.buffer.indexOf(terminator, this.position + from)

    if (end === -1) return false

    this.advance(end + terminator.length)

    return true
  }

  protected readData(): boolean {
    const start = this.position + 9
    const end = this.buffer.indexOf(']]>', start)

    if (end === -1) return false

    this.handler.text(this.buffer.slice(start, end))
    this.advance(end + 3)

    return true
  }

  /** A DOCTYPE, whose internal subset may hold `>`. */
  protected skipDeclaration(): boolean {
    let brackets = 0

    for (let index = this.position + 2; index < this.buffer.length; index++) {
      const character = this.buffer[index]

      if (character === '[') brackets++
      else if (character === ']') brackets--
      else if (character === '>' && brackets <= 0) {
        this.advance(index + 1)

        return true
      }
    }

    return false
  }

  /** The index of the `>` that ends the tag, passing over any inside an attribute's quotes. */
  protected tagEnd(): number {
    let quote = ''

    for (let index = this.position + 1; index < this.buffer.length; index++) {
      const character = this.buffer[index]!

      if (quote !== '') {
        if (character === quote) quote = ''
      } else if (character === '"' || character === "'") quote = character
      else if (character === '>') return index
    }

    return -1
  }

  protected readTag(): boolean {
    const end = this.tagEnd()

    if (end === -1) return false

    const closing = this.buffer[this.position + 1] === '/'
    const empty = !closing && this.buffer[end - 1] === '/'
    const inside = this.buffer.slice(this.position + (closing ? 2 : 1), empty ? end - 1 : end)
    const space = inside.search(/\s/)
    const name = localName(space === -1 ? inside : inside.slice(0, space))

    if (name === '') this.fail('a tag without a name.')

    if (closing) this.closeElement(name)
    else {
      this.openElement(name, space === -1 ? '' : inside.slice(space))
      if (empty) this.closeElement(name)
    }

    this.advance(end + 1)

    return true
  }

  protected openElement(name: string, rest: string): void {
    const attributes = new Map<string, string>()

    for (const [, key, double, single] of rest.matchAll(ATTRIBUTE)) attributes.set(localName(key!), decode(double ?? single!))

    if (this.open.length === 0 && this.roots++ > 0) this.fail('a second root element.')

    if (this.open.length >= DEEPEST) this.fail('elements nested too deeply.')

    this.open.push(name)
    this.handler.open(name, attributes, this.line)
  }

  protected closeElement(name: string): void {
    if (this.open.pop() !== name) this.fail(`</${name.slice(0, 64)}> closes an element that is not open.`)

    this.handler.close(name)
  }
}
