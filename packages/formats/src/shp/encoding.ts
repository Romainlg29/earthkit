/** The DBF header's language byte to an encoding. */
const LANGUAGES = new Map([
  [0x03, 'windows-1252'],
  [0x13, 'shift_jis'],
  [0x26, 'ibm866'],
  [0x4d, 'gbk'],
  [0x4e, 'euc-kr'],
  [0x4f, 'big5'],
  [0x50, 'windows-874'],
  [0x57, 'windows-1252'],
  [0x59, 'windows-1252'],
  [0x65, 'ibm866'],
  [0x7d, 'windows-1255'],
  [0x7e, 'windows-1256'],
  [0xc8, 'windows-1250'],
  [0xc9, 'windows-1251'],
  [0xca, 'windows-1254'],
  [0xcb, 'windows-1253'],
])
/** DOS code pages, which `TextDecoder` does not have. */
const DOS = new Set([0x01, 0x02])

/** Turns a field's bytes into text.
 * @internal */
export type DecodeText = (bytes: Uint8Array) => string

/** Windows code pages that are not named `windows-…`. */
const CODE_PAGES = new Map([
  ['874', 'windows-874'],
  ['932', 'shift_jis'],
  ['936', 'gbk'],
  ['949', 'euc-kr'],
  ['950', 'big5'],
  ['65001', 'utf-8'],
])

const named = (label: string): string => {
  const language = /^LDID\/(\d+)/i.exec(label.trim())?.[1]
  const fromHeader = language === undefined ? undefined : LANGUAGES.get(Number(language))

  if (fromHeader !== undefined) return fromHeader

  const code = label.trim().replace(/^(?:ANSI|OEM|CP)[ _-]?/i, '')

  const page = CODE_PAGES.get(code)

  if (page !== undefined) return page

  if (/^125\d$/.test(code)) return `windows-${code}`

  if (/^(?:ISO)?[ _-]?8859[ _-]?1$/i.test(code) || code === '88591') return 'windows-1252'

  const part = /^(?:ISO)?[ _-]?8859[ _-]?(\d{1,2})$/i.exec(code)?.[1]

  return part === undefined ? code : `iso-8859-${part}`
}

const decoderOf = (label: string): TextDecoder | undefined => {
  try {
    return new TextDecoder(label)
  } catch {
    return undefined
  }
}

/**
 * The encoding the app gave, else the one `.cpg` or the DBF header names, else UTF-8 with windows-1252 for the values
 * that are not. `unknown` is called for a named encoding that cannot be decoded.
 * @internal
 */
export const textDecoderOf = (asked: string | undefined, cpg: string | undefined, language: number, unknown: (label: string) => void): DecodeText => {
  if (asked !== undefined) {
    const decoder = decoderOf(asked)

    if (decoder === undefined) throw new Error(`Unknown text encoding "${asked.slice(0, 32)}". Pass one TextDecoder knows, such as "windows-1252".`)

    return bytes => decoder.decode(bytes)
  }

  const label = cpg === undefined || cpg === '' ? LANGUAGES.get(language) : named(cpg)
  const decoder = label === undefined ? undefined : decoderOf(label)

  if (decoder !== undefined) return bytes => decoder.decode(bytes)

  if (label !== undefined) unknown(label)
  else if (DOS.has(language)) unknown('a DOS code page')

  const strict = new TextDecoder('utf-8', { fatal: true })
  const western = new TextDecoder('windows-1252')

  return bytes => {
    try {
      return strict.decode(bytes)
    } catch {
      return western.decode(bytes)
    }
  }
}
