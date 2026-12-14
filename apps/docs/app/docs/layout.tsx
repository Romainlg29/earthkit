import { DocsLayout } from 'fumadocs-ui/layouts/docs'
import { getLayoutTabs } from 'fumadocs-ui/layouts/shared'
import type { ReactNode } from 'react'

import { PackagePicker, type PackageOption } from '@/components/package-picker'
import { baseOptions } from '@/lib/layout.shared'
import { source } from '@/lib/source'

/** The packages for the sidebar's picker: each root folder of the page tree, by its first page. */
const packageOptions = (tree: ReturnType<typeof source.getPageTree>): PackageOption[] =>
  getLayoutTabs(tree).map(({ title, description, icon, url }) => ({ slug: url.split('/')[2] ?? '', title, description, icon, url }))

/** The docs: sidebar (with the package picker in place of fumadocs' tab dropdown), search and table of contents. */
const Layout = ({ children }: { children: ReactNode }) => {
  const tree = source.getPageTree()

  return (
    <DocsLayout tree={tree} {...baseOptions()} tabs={false} sidebar={{ banner: <PackagePicker options={packageOptions(tree)} /> }}>
      {children}
    </DocsLayout>
  )
}

export default Layout
