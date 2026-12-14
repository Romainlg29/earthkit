'use client'

import { Code2, ExternalLink, Play } from 'lucide-react'
import { type FC, type ReactNode, useEffect, useRef, useState } from 'react'

import { cn } from '@/lib/cn'
import { repository } from '@/lib/shared'

import { type ExampleName, Live } from './live'

type Tab = 'preview' | 'code'

/** Whether the element has come within a screen of the viewport yet: a globe starts only once it is about to be seen. */
const useSeen = () => {
  const ref = useRef<HTMLDivElement>(null)
  const [seen, setSeen] = useState(false)

  useEffect(() => {
    const element = ref.current

    if (!element || seen) return

    const observer = new IntersectionObserver(entries => entries.some(entry => entry.isIntersecting) && setSeen(true), { rootMargin: '100% 0px' })

    observer.observe(element)

    return () => observer.disconnect()
  }, [seen])

  return [ref, seen] as const
}

/**
 * A live example with its source a tab away. The canvas stays mounted while the code shows, so switching back does
 * not restart WebGPU or reload tiles.
 */
export const ExampleFrame: FC<{ name: ExampleName; file: string; code: ReactNode }> = ({ name, file, code }) => {
  const [tab, setTab] = useState<Tab>('preview')
  const [ref, seen] = useSeen()

  const button = (value: Tab, label: string, icon: ReactNode) => (
    <button
      type="button"
      onClick={() => setTab(value)}
      aria-pressed={tab === value}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
        tab === value ? 'bg-fd-background text-fd-foreground shadow-sm' : 'text-fd-muted-foreground hover:text-fd-foreground',
      )}
    >
      {icon}
      {label}
    </button>
  )

  return (
    <figure className="not-prose my-6 overflow-hidden rounded-xl border bg-fd-card">
      <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
        <div className="flex gap-1 rounded-lg bg-fd-muted p-0.5">
          {button('preview', 'Preview', <Play className="size-3.5" />)}
          {button('code', 'Code', <Code2 className="size-3.5" />)}
        </div>
        <a
          href={`${repository}/blob/master/apps/docs/examples/${file}`}
          target="_blank"
          rel="noreferrer"
          className="inline-flex min-w-0 items-center gap-1 truncate font-mono text-xs text-fd-muted-foreground hover:text-fd-foreground"
        >
          {file}
          <ExternalLink className="size-3 shrink-0" />
        </a>
      </div>
      <div ref={ref} className={cn('example', tab !== 'preview' && 'hidden')}>
        {seen ? <Live name={name} /> : null}
      </div>
      <div className={cn('example-code max-h-[32rem] overflow-auto', tab !== 'code' && 'hidden')}>{code}</div>
    </figure>
  )
}
