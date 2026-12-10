import { DocsBody, DocsDescription, DocsPage, DocsTitle, MarkdownCopyButton, ViewOptionsPopover } from 'fumadocs-ui/layouts/docs/page'
import { createRelativeLink } from 'fumadocs-ui/mdx'
import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'

import { getMDXComponents } from '@/components/mdx'
import { pageMarkdown, repository } from '@/lib/shared'
import { source } from '@/lib/source'

/** Where each package's docs start, for /docs/ and /docs/<package>/. */
const STARTS: Record<string, string> = {
  globe: '/docs/globe/start/introduction/',
}

/** The MDX component that renders links: its name is `a`, which the lint rules do not allow as a key. */
const ANCHOR_COMPONENT = 'a'

/** One docs page. */
const Page = async (props: PageProps<'/docs/[[...slug]]'>) => {
  const { slug } = await props.params

  if (!slug) redirect(STARTS.globe!)

  const start = slug.length === 1 ? STARTS[slug[0]!] : undefined

  if (start !== undefined && start !== '') redirect(start)

  const page = source.getPage(slug)

  if (!page) notFound()

  const MDX = page.data.body
  const markdown = pageMarkdown(page).url

  return (
    <DocsPage toc={page.data.toc} full={page.data.full}>
      <DocsTitle>{page.data.title}</DocsTitle>
      <DocsDescription className="mb-0">{page.data.description}</DocsDescription>
      <div className="flex flex-row items-center gap-2 border-b pb-6">
        <MarkdownCopyButton markdownUrl={markdown} />
        <ViewOptionsPopover markdownUrl={markdown} githubUrl={`${repository}/blob/master/apps/docs/content/docs/${page.path}`} />
      </div>
      <DocsBody>
        <MDX components={getMDXComponents({ [ANCHOR_COMPONENT]: createRelativeLink(source, page) })} />
      </DocsBody>
    </DocsPage>
  )
}

export default Page

export const generateStaticParams = () => [{ slug: [] }, ...Object.keys(STARTS).map(name => ({ slug: [name] })), ...source.generateParams()]

export const generateMetadata = async (props: PageProps<'/docs/[[...slug]]'>): Promise<Metadata> => {
  const { slug } = await props.params
  const page = slug ? source.getPage(slug) : undefined

  if (!page) return {}

  return { title: page.data.title, description: page.data.description }
}
