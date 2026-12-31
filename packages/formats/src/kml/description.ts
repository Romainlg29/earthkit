const BLOCK_END = /<(?:br|\/p|\/div|\/tr|\/li|\/h\d)\b[^<>]*>/gi
const TAG = /<\/?[a-z!][^<>]*>/gi
const ENTITIES = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
  ['nbsp', ' '],
  ['deg', '°'],
  ['agrave', 'à'],
  ['eacute', 'é'],
  ['egrave', 'è'],
  ['ndash', '–'],
  ['mdash', '—'],
  ['hellip', '…'],
  ['euro', '€'],
  ['copy', '©'],
])

// Block by block rather than by a lazy regular expression, which is quadratic on tags that never close. The positions come
// from the text itself: lowercasing it first can change its length.
const withoutBlocks = (html: string, tag: string): string => {
  const open = new RegExp(`<${tag}`, 'gi')
  const close = new RegExp(`</${tag}[^<>]*>?`, 'gi')
  let text = ''
  let from = 0

  for (;;) {
    open.lastIndex = from
    const start = open.exec(html)

    if (start === null) return text + html.slice(from)

    text += html.slice(from, start.index)
    close.lastIndex = start.index

    if (close.exec(html) === null) return text

    from = close.lastIndex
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
