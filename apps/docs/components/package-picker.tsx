'use client'

import { Popover, PopoverContent, PopoverTrigger } from 'fumadocs-ui/components/ui/popover'
import { Check, ChevronsUpDown } from 'lucide-react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useState, type ReactNode } from 'react'

/** One package of the docs: a root folder of the page tree. */
export interface PackageOption {
  /** The folder's name in the URL: `globe` for `/docs/globe/…`. */
  slug: string
  title: ReactNode
  description?: ReactNode
  icon?: ReactNode
  /** Its first page. */
  url: string
}

/** The picker's groups, in order. A package missing here goes under the last group, so a new one still shows. */
const GROUPS: { title: string; slugs: string[] }[] = [
  { title: 'Engine', slugs: ['globe', 'baked-atmosphere'] },
  { title: 'Tools', slugs: ['draw', 'measure', 'geocoder', 'compare', 'controls'] },
  { title: 'Data and analysis', slugs: ['tracks', 'data-layers', 'analysis', 'formats', 'geotiff'] },
  { title: 'Scenery and effects', slugs: ['terrain-style', 'water', 'boats', 'clouds', 'scatter', 'weather', 'postprocessing'] },
]

/** `@earthkit/water: a physically based sea` → `a physically based sea`: the package name is the title already. */
const shortDescription = (description: ReactNode) => (typeof description === 'string' ? description.replace(/^@earthkit\/[\w-]+:\s*/, '') : description)

const groupOptions = (options: PackageOption[]) => {
  const grouped = GROUPS.map(group => ({ title: group.title, options: group.slugs.flatMap(slug => options.filter(option => option.slug === slug)) }))
  const listed = new Set(GROUPS.flatMap(group => group.slugs))

  grouped.at(-1)!.options.push(...options.filter(option => !listed.has(option.slug)))

  return grouped.filter(group => group.options.length > 0)
}

/**
 * The package switcher at the top of the sidebar: fumadocs' tab dropdown listed every package with its icon and a
 * two-line description, taller than the window with fourteen of them. This one groups them and gives each one line,
 * so the list fits a laptop screen, and scrolls inside the window where it does not.
 */
export const PackagePicker = ({ options }: { options: PackageOption[] }) => {
  const [open, setOpen] = useState(false)
  const pathname = usePathname()
  const selected = options.find(option => pathname === `/docs/${option.slug}` || pathname.startsWith(`/docs/${option.slug}/`))

  if (selected === undefined) return null

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label={`Package: ${typeof selected.title === 'string' ? selected.title : selected.slug}. Switch package`}
        className="flex items-center gap-2 rounded-lg border bg-fd-secondary/50 p-2 text-start text-fd-secondary-foreground transition-colors hover:bg-fd-accent data-[popup-open]:bg-fd-accent data-[popup-open]:text-fd-accent-foreground"
      >
        <span className="package-icon size-5 shrink-0 empty:hidden">{selected.icon}</span>
        <span className="text-sm font-medium">{selected.title}</span>
        <ChevronsUpDown className="ms-auto size-4 shrink-0 text-fd-muted-foreground" />
      </PopoverTrigger>
      <PopoverContent align="start" className="flex w-80 max-w-[calc(100vw-2rem)] flex-col p-1 fd-scroll-container">
        {groupOptions(options).map(group => (
          <div key={group.title} role="group" aria-label={group.title} className="flex flex-col not-first:mt-1 not-first:border-t not-first:pt-1">
            <p className="px-2 pt-1.5 pb-1 text-xs font-medium text-fd-muted-foreground">{group.title}</p>
            {group.options.map(option => {
              const active = option.slug === selected.slug

              return (
                <Link
                  key={option.slug}
                  href={option.url}
                  onClick={() => setOpen(false)}
                  aria-current={active ? 'true' : undefined}
                  className="flex min-h-8 items-center gap-2 rounded-md px-2 py-1.5 hover:bg-fd-accent hover:text-fd-accent-foreground"
                >
                  <span className="package-icon size-4 shrink-0 text-fd-muted-foreground empty:hidden">{option.icon}</span>
                  <span className="shrink-0 text-sm font-medium">{option.title}</span>
                  <span className="min-w-0 truncate text-[0.8125rem] text-fd-muted-foreground">{shortDescription(option.description)}</span>
                  <Check className={active ? 'ms-auto size-3.5 shrink-0 text-fd-primary' : 'invisible ms-auto size-3.5 shrink-0'} />
                </Link>
              )
            })}
          </div>
        ))}
      </PopoverContent>
    </Popover>
  )
}
