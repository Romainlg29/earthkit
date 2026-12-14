import { createContext, useContext } from 'react'

export interface ExampleNavigation {
  /** The `?example=` name on screen. */
  current: string
  /** Opens another gallery example in place, with an address of its own (`history.pushState`). */
  open: (example: string, href: string) => void
}

export const ExampleNavigationContext = createContext<ExampleNavigation | null>(null)

/** The in-place navigation, or null outside the gallery (an example embedded in a page loads links instead). */
export const useExampleNavigation = (): ExampleNavigation | null => {
  return useContext(ExampleNavigationContext)
}
