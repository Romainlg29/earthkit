import { ServerCodeBlock } from 'fumadocs-ui/components/codeblock.rsc'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { FC } from 'react'

import { ExampleFrame } from './example-frame'
import type { ExampleName } from './live'

/** An example's source, exactly as it is in examples/. */
const readExample = (file: string): Promise<string> => readFile(join(process.cwd(), 'examples', file), 'utf8')

/** A live example, with its own source one tab away. */
export const Example: FC<{ name: ExampleName }> = async ({ name }) => {
  const file = `${name}.tsx`
  const code = await readExample(file)

  return <ExampleFrame name={name} file={file} code={<ServerCodeBlock code={code} lang="tsx" codeblock={{ className: 'my-0 rounded-none border-0' }} />} />
}

/** One file of examples/, highlighted. */
export const Source: FC<{ file: string }> = async ({ file }) => <ServerCodeBlock code={await readExample(file)} lang="tsx" codeblock={{ title: file }} />
