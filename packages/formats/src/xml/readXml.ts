import { readText } from '../features/readText.js'
import { XmlTokenizer, type XmlHandler } from './XmlTokenizer.js'

/** The encoding from the byte order mark or the XML declaration. */
const encodingOf = async (file: Blob): Promise<string> => {
  const head = new Uint8Array(await file.slice(0, 200).arrayBuffer())

  if (head[0] === 0xff && head[1] === 0xfe) return 'utf-16le'

  if (head[0] === 0xfe && head[1] === 0xff) return 'utf-16be'

  const declared = /^(?:\u00EF\u00BB\u00BF)?<\?xml[^>]*encoding\s*=\s*["']([\w.:-]+)["']/.exec(String.fromCharCode(...head))?.[1]

  // A declaration that reads as single bytes is not UTF-16, whatever it says: some .NET programs write that
  return declared === undefined || /^utf-?16/i.test(declared) ? 'utf-8' : declared
}

/**
 * Streams an XML file into a handler, awaiting `drain` after each piece so that what it has built can be passed on.
 * @internal
 */
export const readXml = async (
  file: Blob,
  handler: XmlHandler,
  { label, drain, signal }: { label: string; drain: () => Promise<void>; signal?: AbortSignal },
): Promise<void> => {
  const tokenizer = new XmlTokenizer(handler, label)

  await readText(
    file,
    text => {
      tokenizer.push(text)

      return drain()
    },
    signal,
    await encodingOf(file),
  )
  tokenizer.push('', true)
  await drain()
}
