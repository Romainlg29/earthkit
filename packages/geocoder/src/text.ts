/**
 * Lower case, accents and other combining marks removed, spaces collapsed: `'Genève '` → `'geneve'`.
 *
 * @example
 * ```ts
 * import { normalizeText } from '@earthkit/geocoder'
 * normalizeText('Genève ') // 'geneve'
 * ```
 */
export const normalizeText = (text: string): string => {
  return text
    .normalize('NFD')
    .replaceAll(/\p{M}/gu, '')
    .toLowerCase()
    .replaceAll(/[\s\-‐-―_'’.,]+/g, ' ')
    .trim()
}

/** Whole text, start of the text, start of a word, inside the text, every query word starting a word. */
const SCORE_EXACT = 0
const SCORE_PREFIX = 1
const SCORE_WORD_PREFIX = 2
const SCORE_CONTAINS = 3
const SCORE_ALL_WORDS = 4

/**
 * How well a normalised `text` matches a normalised `query`, lower is better, or infinity for no match. Both go
 * through `normalizeText` first. A search that scores many texts passes the query's words (`query.split(' ')`) once.
 *
 * @example
 * ```ts
 * import { matchScore, normalizeText } from '@earthkit/geocoder'
 * const score = matchScore(normalizeText('Mont Blanc'), normalizeText('blanc')) // 2: the query starts a word
 * ```
 */
export const matchScore = (text: string, query: string, queryWords?: readonly string[]): number => {
  if (text === query) return SCORE_EXACT

  if (text.startsWith(query)) return SCORE_PREFIX

  if (text.includes(` ${query}`)) return SCORE_WORD_PREFIX

  if (text.includes(query)) return SCORE_CONTAINS

  // A query of one word has matched above or not at all: its words cannot each start a word of the text otherwise.
  const wanted = queryWords ?? (query.includes(' ') ? query.split(' ') : null)

  if (wanted === null || wanted.length < 2) return Number.POSITIVE_INFINITY

  const words = text.split(' ')

  return wanted.every(queryWord => words.some(word => word.startsWith(queryWord))) ? SCORE_ALL_WORDS : Number.POSITIVE_INFINITY
}
