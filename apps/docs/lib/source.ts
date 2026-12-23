import { llms, loader } from 'fumadocs-core/source'
import { lucideIconsPlugin } from 'fumadocs-core/source/lucide-icons'
import { metaSchema, pageSchema } from 'fumadocs-core/source/schema'
import { rehypeCodeDefaultOptions } from 'fumadocs-core/mdx-plugins'
import { applyMdxPreset } from 'fumadocs-mdx/config'
import { defineDocs } from 'fumadocs-mdx/macro'

import { siteUrl } from './shared'

const docs = defineDocs({
  dir: 'content/docs',
  docs: {
    schema: pageSchema,
    // Shiki's WebAssembly engine highlights the code 4 times faster than the default JavaScript one, with the same result
    mdxOptions: applyMdxPreset({ rehypeCodeOptions: { ...rehypeCodeDefaultOptions, engine: 'oniguruma' } }),
    postprocess: { includeProcessedMarkdown: true },
  },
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

/** Moves a page's headings two levels down, outside code fences, where `#` is a comment. */
const demoteHeadings = (markdown: string) => {
  let inFence = false

  return markdown
    .split('\n')
    .map(line => {
      if (/^\s*```/.test(line)) inFence = !inFence

      return inFence ? line : line.replace(/^(#{1,4}) /, '##$1 ')
    })
    .join('\n')
}

/** The same pages two levels down, under the package headings of `llms-full.txt`. */
const nestedLlms = llms(source, {
  renderPage: async page => `### ${page.data.title} (${absoluteUrl(page)})\n\n${demoteHeadings(await page.data.getText('processed'))}`,
})

/** The docs' sections (globe, draw, …) in sidebar order, each with its pages in sidebar order. */
const sections = () =>
  source.getPageTree().children.flatMap(node => {
    if (node.type !== 'folder') return []

    const urls = new Set<string>()
    const walk = (children: typeof node.children) => {
      for (const child of children) {
        if (child.type === 'page') urls.add(child.url)
        else if (child.type === 'folder') {
          if (child.index) urls.add(child.index.url)

          walk(child.children)
        }
      }
    }

    if (node.index) urls.add(node.index.url)

    walk(node.children)
    const pages = source.getPages().filter(page => urls.has(page.url))

    pages.sort((left, right) => [...urls].indexOf(left.url) - [...urls].indexOf(right.url))

    return [{ title: typeof node.name === 'string' ? node.name : (node.$id ?? ''), description: node.description, pages }]
  })

/** A page's description after its title in the index, or nothing when it has none. */
const descriptionSuffix = (description: string | null | undefined): string => {
  if (description === undefined || description === null || description === '') return ''

  return `: ${description}`
}

const isReference = (page: { slugs: string[] }) => page.slugs[1] === 'reference'

const intro = [
  '# earthkit',
  '',
  '> A WebGPU globe and map engine for three.js and React Three Fiber, with plugins for drawing, measuring, place search, swipe comparison, stylised terrain, water, clouds, ground scattering and weather.',
  '',
  `Every page is also markdown: add \`content.md\` to its URL. [llms-full.txt](${siteUrl}/llms-full.txt) holds every page but the API reference in one file.`,
  '',
]

/** The `llms.txt` index: every page with its absolute URL and description, by package. */
export const llmsIndex = () =>
  [
    ...intro,
    ...sections().flatMap(section => [
      `## ${section.title}`,
      '',
      ...(typeof section.description === 'string' ? [section.description, ''] : []),
      ...section.pages.map(page => `- [${page.data.title}](${absoluteUrl(page)})${descriptionSuffix(page.data.description)}`),
      '',
    ]),
  ].join('\n')

/** `llms-full.txt`: every page but the generated reference, as markdown, by package. */
export const llmsFull = async () => {
  const parts = [...intro]

  for (const section of sections()) {
    parts.push(`## ${section.title}`, '')
    for (const page of section.pages.filter(page => !isReference(page))) parts.push(await nestedLlms.page(page), '')
  }

  return parts.join('\n')
}
