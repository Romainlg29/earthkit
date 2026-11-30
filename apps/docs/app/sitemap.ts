import type { MetadataRoute } from 'next'

import { siteUrl } from '@/lib/shared'
import { source } from '@/lib/source'

export const dynamic = 'force-static'

/** Every page, for search engines. */
const sitemap = (): MetadataRoute.Sitemap => [{ url: `${siteUrl}/` }, ...source.getPages().map(page => ({ url: `${siteUrl}${page.url}/` }))]

export default sitemap
