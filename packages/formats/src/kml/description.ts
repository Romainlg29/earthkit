const BLOCK_END = /<(?:br|\/p|\/div|\/tr|\/li|\/h\d)\b[^<>]*>/gi
const TAG = /<\/?[a-z!][^<>]*>/gi
const ENTITIES = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
  ['nbsp', ' '],
])

// By position rather than by a lazy regular expression, which is quadratic on tags that never close
const withoutBlocks = (html: string, tag: string): string => {
  const lower = html.toLowerCase()
  let text = ''
  let from = 0

  for (;;) {
    const start = lower.indexOf(`<${tag}`, from)

    if (start === -1) return text + html.slice(from)

    text += html.slice(from, start)
    const end = lower.indexOf(`</${tag}`, start)

    if (end === -1) return text

    const close = lower.indexOf('>', end)

    from = close === -1 ? html.length : close + 1
  }
}

/**
 * The words of an HTML description, one line per block. It is text to show as text, not HTML that is safe to insert.
 * @internal
 */
export const plainText = (html: string): string => {
  if (!/[<&]/.test(html)) return html

  return withoutBlocks(withoutBlocks(html, 'script'), 'style')
    .replaceAll(BLOCK_END, '\n')
    .replaceAll(TAG, '')
    .replaceAll(/&(#x[\da-f]+|#\d+|\w+);/gi, (whole, name: string) => {
      if (!name.startsWith('#')) return ENTITIES.get(name) ?? whole

      const code = Number(`0${name.slice(1)}`)

      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole
    })
    .split('\n')
    .map(line => line.trim())
    .filter(line => line !== '')
    .join('\n')
}
