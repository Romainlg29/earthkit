import type { BaseLayoutProps } from 'fumadocs-ui/layouts/shared'

import { appName, basePath, playgroundUrl, repository } from './shared'

/** What the landing page and the docs share: the title, the links, GitHub. */
export const baseOptions = (): BaseLayoutProps => ({
  nav: {
    title: (
      <>
        {/* A plain <img>: Next does not prefix a src with the base path */}
        <img src={`${basePath}/logo.svg`} alt="" width={24} height={24} />
        <span className="font-semibold">{appName}</span>
      </>
    ),
  },
  githubUrl: repository,
  links: [
    { text: 'Docs', url: '/docs/globe/start/introduction/', active: 'nested-url', on: 'nav' },
    { text: 'Playground', url: playgroundUrl, external: true },
  ],
})
