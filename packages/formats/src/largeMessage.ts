// A coastline or a property can be larger than an entire batch of small features.
// Strings too long for a pair travel once in slices before the pair, with an empty string in their place.
type Entry = [key: string | number, value: unknown] | { field: 'key' | 'value'; text: string } | null

const MESSAGE_CHARACTERS = 16 * 1024
const ENTRIES_PER_MESSAGE = 512

const isPosition = (value: unknown[]): boolean => value.length > 0 && value.length <= 4 && value.every(item => Number.isFinite(item))

const slices = function* (field: 'key' | 'value', text: string): Generator<Entry> {
  for (let start = 0; start < text.length; start += MESSAGE_CHARACTERS) yield { field, text: text.slice(start, start + MESSAGE_CHARACTERS) }
}

// An empty container opens a level, null closes it. A position fits in one entry.
const entries = function* (key: string | number, value: unknown): Generator<Entry> {
  if (typeof key === 'string' && key.length > MESSAGE_CHARACTERS / 2) {
    yield* slices('key', key)
    yield* entries('', value)
  } else if (typeof value === 'string' && value.length > MESSAGE_CHARACTERS / 2) {
    yield* slices('value', value)
    yield [key, '']
  } else if (Array.isArray(value) && isPosition(value)) {
    yield [key, value]
  } else if (Array.isArray(value)) {
    yield [key, []]
    for (let index = 0; index < value.length; index++) yield* entries(index, value[index])

    yield null
  } else if (value !== null && typeof value === 'object') {
    yield [key, {}]
    for (const name of Object.keys(value)) yield* entries(name, (value as Record<string, unknown>)[name])

    yield null
  } else yield [key, value]
}

const charactersIn = (entry: Entry): number => {
  if (entry === null) return 0

  if (!Array.isArray(entry)) return entry.text.length

  return (typeof entry[0] === 'string' ? entry[0].length : 0) + (typeof entry[1] === 'string' ? entry[1].length : 0)
}

/** @internal */
export interface Fragment {
  kind: 'fragment'
  items: Entry[]
  last: boolean
}

/** @internal */
export const sendLargeMessage = async (value: object, send: (fragment: Fragment) => Promise<void> | void): Promise<void> => {
  let items: Entry[] = []
  let characters = 0

  for (const entry of entries('message', value)) {
    const length = charactersIn(entry)

    if (items.length >= ENTRIES_PER_MESSAGE || characters + length > MESSAGE_CHARACTERS) {
      await send({ kind: 'fragment', items, last: false })
      items = []
      characters = 0
    }

    items.push(entry)
    characters += length
  }

  await send({ kind: 'fragment', items, last: true })
}

/** @internal */
export class AssembleMessage {
  protected readonly root: { message?: object } = {}
  protected readonly stack: object[] = [this.root]
  protected key = ''
  protected text = ''

  receive(fragment: Fragment): object | undefined {
    for (const entry of fragment.items) {
      if (entry === null) this.stack.pop()
      else if (Array.isArray(entry)) {
        this.insert(this.key.length > 0 ? this.key : entry[0], this.text.length > 0 ? this.text : entry[1])
        this.key = ''
        this.text = ''
      } else if (entry.field === 'key') this.key += entry.text
      else this.text += entry.text
    }

    if (!fragment.last) return undefined

    const result = this.root.message

    this.root.message = undefined

    return result
  }

  protected insert(key: string | number, value: unknown): void {
    const parent = this.stack.at(-1)!

    if (Array.isArray(parent)) parent[key as number] = value
    // JSON names, even __proto__, are own data properties.
    else Object.defineProperty(parent, key, { value, enumerable: true, configurable: true, writable: true })

    if (value !== null && typeof value === 'object' && !(Array.isArray(value) && value.length > 0)) this.stack.push(value)
  }
}
