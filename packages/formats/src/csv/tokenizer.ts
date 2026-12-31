const QUOTE = 34
const NEW_LINE = 10
const RETURN = 13
/** Past this, an unfinished row is scanned again only once it has doubled, so one huge field stays linear. */
const RESCAN_CHARACTERS = 1024 * 1024

/** A record's fields and the line it starts on.
 * @internal */
export interface CsvRow {
  fields: string[]
  line: number
}

const afterBreak = (text: string, end: number): number => (text.charCodeAt(end) === RETURN && text.charCodeAt(end + 1) === NEW_LINE ? end + 2 : end + 1)

const isLineBreak = (code: number): boolean => code === NEW_LINE || code === RETURN

// `\r\n` is one break; a lone `\r` (old Macintosh exports) is one too
const lineBreaks = (text: string, start: number, end: number): number => {
  let count = 0

  for (let index = start; index < end; index++) {
    const code = text.charCodeAt(index)

    if (code === NEW_LINE || (code === RETURN && text.charCodeAt(index + 1) !== NEW_LINE)) count++
  }

  return count
}

/** The delimiter the first line uses most, outside quotes. */
const detectDelimiter = (text: string): string => {
  let commas = 0
  let semicolons = 0
  let tabs = 0
  let quoted = false
  // Blank lines before the header say nothing
  const start = text.search(/[^\r\n]/)

  for (let index = Math.max(start, 0); index < text.length; index++) {
    const character = text[index]

    if (character === '"') quoted = !quoted
    else if (quoted) continue
    else if (character === '\n' || character === '\r') break
    else if (character === ',') commas++
    else if (character === ';') semicolons++
    else if (character === '\t') tabs++
  }

  if (tabs > commas && tabs > semicolons) return '\t'

  return semicolons > commas ? ';' : ','
}

/**
 * Cuts text that arrives in pieces into RFC 4180 rows. Blank lines are skipped.
 * @internal
 */
export class CsvTokenizer {
  protected buffer = ''
  protected line = 1
  protected waitFor = 0
  protected position = 0
  protected fields: string[] = []

  protected started = false

  constructor(public delimiter?: string) {}

  /** Waits for the header, reads Excel's `sep=;` line and picks the delimiter. */
  protected start(last: boolean): boolean {
    if (!last && !this.hasHeaderLine()) {
      // A file without line breaks must not be searched again for every piece of it
      this.waitFor = this.buffer.length * 2

      return false
    }

    const separator = /^sep=(.)(?:\r\n|\r|\n|$)/i.exec(this.buffer)

    if (separator !== null) {
      this.delimiter ??= separator[1]
      this.buffer = this.buffer.slice(separator[0].length)
      this.line++
    } else this.delimiter ??= detectDelimiter(this.buffer)

    this.started = true

    return true
  }

  /** The rows this piece completes. `last` says that no more text follows. */
  push(text: string, last = false): CsvRow[] {
    const rows: CsvRow[] = []

    this.buffer += text
    if (!last && this.buffer.length < this.waitFor) return rows

    if (!this.started && !this.start(last)) return rows

    let start = 0

    while (start < this.buffer.length) {
      if (!this.readRow(start, last)) break

      const { fields, position } = this

      // A blank line, unlike `""`, is nothing but its line break
      if (fields.length > 1 || fields[0] !== '' || this.buffer.charCodeAt(start) === QUOTE) rows.push({ fields, line: this.line })

      this.line += lineBreaks(this.buffer, start, position)
      start = position
    }

    this.buffer = this.buffer.slice(start)
    this.waitFor = this.buffer.length > RESCAN_CHARACTERS ? this.buffer.length * 2 : 0

    return rows
  }

  /** Whether a first line that is not blank has ended, with the `\n` of a final `\r\n` in. */
  protected hasHeaderLine(): boolean {
    const { buffer } = this
    let index = 0

    while (index < buffer.length && isLineBreak(buffer.charCodeAt(index))) index++

    while (index < buffer.length && !isLineBreak(buffer.charCodeAt(index))) index++

    return index < buffer.length && !(index === buffer.length - 1 && buffer.charCodeAt(index) === RETURN)
  }

  /** Fills `fields` and `position`, or returns false when the row has not all arrived. */
  protected readRow(start: number, last: boolean): boolean {
    const { buffer } = this
    const delimiter = this.delimiter!
    const fields: string[] = []
    let index = start

    for (;;) {
      let value = ''

      if (buffer.charCodeAt(index) === QUOTE) {
        const quoted = this.readQuoted(index, last)

        if (quoted === undefined) return false

        value = quoted
        index = this.position
      }

      const end = this.fieldEnd(index)

      if (!last && this.isCut(end)) return false

      // What follows a closing quote belongs to the field
      fields.push(value + buffer.slice(index, end))
      if (buffer[end] !== delimiter) {
        this.fields = fields
        this.position = afterBreak(buffer, end)

        return true
      }

      index = end + 1
    }
  }

  /** Where the unquoted text at `index` stops: a delimiter, a line break or the end of what has arrived. */
  protected fieldEnd(index: number): number {
    const { buffer, delimiter } = this
    let end = index

    while (end < buffer.length && buffer[end] !== delimiter && !isLineBreak(buffer.charCodeAt(end))) end++

    return end
  }

  /** Whether more text could change where the field ends. A final `\r` waits for its `\n`. */
  protected isCut(end: number): boolean {
    const { buffer } = this

    return end === buffer.length || (end === buffer.length - 1 && buffer.charCodeAt(end) === RETURN)
  }

  /** The text of the quoted field at `start`, leaving `position` after it, or undefined when it has not all arrived. */
  protected readQuoted(start: number, last: boolean): string | undefined {
    const { buffer } = this
    let value = ''

    for (let from = start + 1; ;) {
      const quote = buffer.indexOf('"', from)

      if (quote === -1 && last) throw new Error(`CSV at line ${this.line}: a quoted field never ends. Close it with a quote.`)

      // A quote at the very end may be the first of a doubled one
      if (quote === -1 || (!last && quote === buffer.length - 1)) return undefined

      value += buffer.slice(from, quote)
      if (buffer.charCodeAt(quote + 1) !== QUOTE) {
        this.position = quote + 1

        return value
      }

      value += '"'
      from = quote + 2
    }
  }
}
