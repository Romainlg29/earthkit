import { PanelLeftClose, PanelLeftOpen, Search } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'

import { cn } from '../lib/utils'
import { Button } from '../ui/button'
import { catalog, entryHref, type CatalogEntry } from './catalog'
import { useExampleNavigation } from './navigation'

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => matchMedia(query).matches)
  useEffect(() => {
    const list = matchMedia(query)
    const follow = () => setMatches(list.matches)
    list.addEventListener('change', follow)
    return () => list.removeEventListener('change', follow)
  }, [query])
  return matches
}

/**
 * What the sidebar keeps across in-place switches (each example mounts a sidebar of its own): whether it was collapsed,
 * the filter, where the list was scrolled, and whether the link just followed should take the focus back.
 */
export const sidebarMemory = { collapsed: null as boolean | null, filter: '', scrollTop: null as number | null, refocus: false }

export interface ExampleSidebarProps {
  title: string
  description: ReactNode
  /** The example's own controls. */
  panel?: ReactNode
  /** Rows under the controls (the time of day, on a phone). */
  footer?: ReactNode
  /** Shows only the header ("Show details" opens it again). */
  collapsed: boolean
  onCollapsedChange: (collapsed: boolean) => void
}

/**
 * The gallery's one panel over the map, the height of the window: every example in groups, with the open one's
 * description and controls in place under its name. It collapses to a header with the example's name ("Hide details").
 */
export function ExampleSidebar({ title, description, panel, footer, collapsed, onCollapsedChange }: ExampleSidebarProps) {
  const [filter, setFilterState] = useState(sidebarMemory.filter)
  const setFilter = (value: string) => {
    sidebarMemory.filter = value
    setFilterState(value)
  }
  const nav = useRef<HTMLElement>(null)
  // After an in-place switch: the list where it was, and the focus on the link just followed.
  useLayoutEffect(() => {
    const list = nav.current
    if (list === null) return
    const active = list.querySelector<HTMLElement>('a[aria-current="page"]')
    // The first time, the open example at the top of the list (its controls below it); after that, where it was.
    if (sidebarMemory.scrollTop === null) list.scrollTop = active === null ? 0 : Math.max(0, active.offsetTop - list.offsetTop - 8)
    else list.scrollTop = sidebarMemory.scrollTop
    if (sidebarMemory.refocus && active !== null) {
      active.focus({ preventScroll: true })
      active.scrollIntoView({ block: 'nearest' })
    }
    sidebarMemory.refocus = false
  }, [collapsed])
  const toggle = (
    <Button
      variant="ghost"
      size="icon-sm"
      className="example-toggle text-muted-foreground"
      aria-expanded={!collapsed}
      aria-label={collapsed ? 'Show details' : 'Hide details'}
      onClick={() => onCollapsedChange(!collapsed)}
    >
      {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
    </Button>
  )

  return (
    <section
      className={cn(
        'example-card absolute z-10 flex flex-col overflow-hidden rounded-xl border bg-panel text-[13px] leading-normal text-foreground shadow-2xl shadow-black/50 backdrop-blur-xl',
        'top-[max(12px,env(safe-area-inset-top))] left-[max(12px,env(safe-area-inset-left))] w-[min(340px,calc(100vw-84px))]',
        collapsed ? null : 'bottom-[max(12px,env(safe-area-inset-bottom))]',
      )}
      aria-label={title}
      data-collapsed={collapsed}
    >
      {collapsed ? (
        <header className="flex items-center gap-2 py-2 pr-2 pl-3.5">
          <h1 className="min-w-0 flex-1 text-[14px] leading-snug font-semibold tracking-tight">{title}</h1>
          {toggle}
        </header>
      ) : (
        <>
          <header className="flex items-center gap-2.5 px-4 pt-3.5 pb-2">
            {/* The open example's name, for screen readers: its list item shows it */}
            <h1 className="sr-only">{title}</h1>
            <span className="size-4 rounded-full bg-[radial-gradient(circle_at_35%_30%,#fff,#8a8a8a_55%,#2a2a2a)] ring-1 ring-white/10" aria-hidden="true" />
            <span className="text-sm font-semibold tracking-tight">
              earthkit <span className="font-medium text-muted-foreground">Playground</span>
            </span>
            <Button variant="ghost" size="icon-sm" className="ml-auto text-muted-foreground" asChild>
              <a href="https://github.com/Romainlg29/react-three-earth" aria-label="Source on GitHub">
                <GitHubMark />
              </a>
            </Button>
            {toggle}
          </header>
          <ExampleFilter value={filter} onChange={setFilter} />
          <nav ref={nav} onScroll={event => (sidebarMemory.scrollTop = event.currentTarget.scrollTop)} aria-label="Examples" className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3 [scrollbar-color:var(--color-muted)_transparent] [scrollbar-width:thin]">
            <ExampleList filter={filter} detail={<ExampleDetail description={description} panel={panel} footer={footer} />} />
          </nav>
        </>
      )}
    </section>
  )
}

function ExampleFilter({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const input = useRef<HTMLInputElement>(null)
  // `/` jumps to the filter, as on most documentation sites.
  useEffect(() => {
    const focus = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return
      event.preventDefault()
      input.current?.focus()
    }
    addEventListener('keydown', focus)
    return () => removeEventListener('keydown', focus)
  }, [])
  return (
    <label className="mx-3 mb-1 flex h-8 items-center gap-2 rounded-md border bg-background/40 px-2.5 text-muted-foreground focus-within:ring-[3px] focus-within:ring-ring/50">
      <Search className="size-3.5" aria-hidden="true" />
      <input
        ref={input}
        type="search"
        value={value}
        onChange={event => onChange(event.target.value)}
        placeholder="Filter examples"
        aria-label="Filter examples"
        className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground"
      />
      <kbd className="rounded border px-1.5 font-mono text-[10.5px] leading-4">/</kbd>
    </label>
  )
}

function ExampleList({ filter, detail }: { filter: string; detail: ReactNode }) {
  const navigation = useExampleNavigation()
  const query = filter.trim().toLowerCase()
  const groups = catalog
    .map(group => ({ ...group, entries: group.entries.filter(entry => query === '' || entry.title.toLowerCase().includes(query)) }))
    .filter(group => group.entries.length > 0)
  if (groups.length === 0) return <p className="px-2 pt-4 text-muted-foreground">No example matches “{filter}”.</p>
  return groups.map(group => (
    <div key={group.title} className="mt-3.5">
      <h2 className="mb-1 px-2 text-[11.5px] font-medium text-muted-foreground">{group.title}</h2>
      <ul>
        {group.entries.map(entry => {
          const active = entry.example !== undefined && entry.example === navigation?.current
          return (
            <li key={entry.title} className={cn(active && 'my-1 rounded-lg bg-white/[0.05] ring-1 ring-border')}>
              <ExampleLink entry={entry} active={active} />
              {active ? detail : null}
            </li>
          )
        })}
      </ul>
    </div>
  ))
}

function ExampleLink({ entry, active }: { entry: CatalogEntry; active: boolean }) {
  const navigation = useExampleNavigation()
  const href = entryHref(entry)
  return (
    <a
      href={href}
      aria-current={active ? 'page' : undefined}
      onClick={event => {
        if (entry.example === undefined || navigation === null || event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return
        event.preventDefault()
        sidebarMemory.refocus = true
        navigation.open(entry.example, href)
      }}
      className={cn(
        'flex h-8 items-center gap-2.5 rounded-md px-2 text-muted-foreground no-underline outline-none hover:bg-accent/60 hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50',
        active && 'h-9 text-[14px] font-semibold tracking-tight text-foreground hover:bg-transparent',
      )}
    >
      <span className="truncate">{entry.title}</span>
      {entry.hint ? <span className="ml-auto font-mono text-[10.5px] text-muted-foreground/70">{entry.hint}</span> : null}
    </a>
  )
}

function ExampleDetail({ description, panel, footer }: { description: ReactNode; panel?: ReactNode; footer?: ReactNode }) {
  return (
    <div className="example-detail px-3 pb-3">
      {description === '' ? null : <p className="text-[12.5px] leading-relaxed text-muted-foreground">{description}</p>}
      {panel}
      {footer}
    </div>
  )
}

/** GitHub's mark (lucide ships no brand icons). */
function GitHubMark() {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path d="M8 0a8 8 0 0 0-2.53 15.59c.4.07.55-.17.55-.38v-1.33c-2.23.48-2.7-1.07-2.7-1.07-.36-.92-.89-1.17-.89-1.17-.73-.5.06-.49.06-.49.8.06 1.23.83 1.23.83.72 1.22 1.87.87 2.33.66.07-.52.28-.87.5-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.6 7.6 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48v2.2c0 .21.15.46.55.38A8 8 0 0 0 8 0" />
    </svg>
  )
}
