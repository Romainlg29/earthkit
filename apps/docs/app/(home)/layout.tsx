import { HomeLayout } from 'fumadocs-ui/layouts/home'
import type { ReactNode } from 'react'

import { baseOptions } from '@/lib/layout.shared'

/** The landing page's frame: the top bar, without the docs sidebar. */
const Layout = ({ children }: { children: ReactNode }) => <HomeLayout {...baseOptions()}>{children}</HomeLayout>

export default Layout
