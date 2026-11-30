'use client'

import dynamic from 'next/dynamic'
import type { ComponentType, FC } from 'react'

const Loading = () => <div className="example-fallback">Starting…</div>

// Browser only: three/webgpu has nothing to render on the server
const load = (module: () => Promise<{ default: ComponentType }>): ComponentType => dynamic(module, { ssr: false, loading: Loading })

/** Every live example, by its file name in examples/. */
const EXAMPLES = {
  'first-globe': load(() => import('@/examples/first-globe')),
} satisfies Record<string, ComponentType>

export type ExampleName = keyof typeof EXAMPLES

/** One live example. */
export const Live: FC<{ name: ExampleName }> = ({ name }) => {
  const Example = EXAMPLES[name]
  return <Example />
}
