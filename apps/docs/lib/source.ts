import { llms, loader } from 'fumadocs-core/source'
import { lucideIconsPlugin } from 'fumadocs-core/source/lucide-icons'
import { metaSchema, pageSchema } from 'fumadocs-core/source/schema'
import { defineDocs } from 'fumadocs-mdx/macro'

import { siteUrl } from './shared'

const docs = defineDocs({
  dir: 'content/docs',
  docs: { schema: pageSchema, postprocess: { includeProcessedMarkdown: true } },
  meta: { schema: metaSchema },
})

export const source = loader({
  baseUrl: '/docs',
  source: docs.toFumadocsSource(),
  plugins: [lucideIconsPlugin()],
})

/** A page's absolute URL, with the base path: what an agent reading `llms.txt` can follow. */
const absoluteUrl = (page: { url: string }) => `${siteUrl}${page.url}/`

/** Every page as markdown, for `llms.txt` and the copy-page button. */
export const docsLlms = llms(source, {
  renderPage: async page => `# ${page.data.title} (${absoluteUrl(page)})\n\n${await page.data.getText('processed')}`,
})

/** The `llms.txt` index: every page with its absolute URL and description. */
export const llmsIndex = () =>
  [
    '# earthkit',
    '',
    '> A WebGPU globe and map engine for three.js and React Three Fiber.',
    '',
    ...source.getPages().map(page => `- [${page.data.title}](${absoluteUrl(page)})${page.data.description ? `: ${page.data.description}` : ''}`),
    '',
  ].join('\n')
