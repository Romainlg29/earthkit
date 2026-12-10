'use client'

import { useEffect } from 'react'

import { playgroundUrl } from '@/lib/shared'

/**
 * The playground used to be the site's root: a shared link such as `/?example=terrain` or `/?fixtures` still lands
 * there. The docs home takes no query, so any query is the playground's.
 */
export const PlaygroundRedirect = () => {
  useEffect(() => {
    if (location.search) location.replace(`${playgroundUrl}${location.search}${location.hash}`)
  }, [])

  return null
}
