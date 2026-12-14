import type { Metadata } from 'next'
import { Inter, JetBrains_Mono } from 'next/font/google'
import type { ReactNode } from 'react'

import { Provider } from '@/components/provider'
import { appName, basePath, description, siteUrl } from '@/lib/shared'
import './global.css'

const sans = Inter({ subsets: ['latin'], variable: '--font-sans' })
const mono = JetBrains_Mono({ subsets: ['latin'], variable: '--font-mono' })

export const metadata: Metadata = {
  metadataBase: new URL(`${siteUrl}/`),
  title: { default: `${appName}: a WebGPU globe and map engine for three.js and React Three Fiber`, template: `%s · ${appName}` },
  description,
  keywords: [
    'three.js globe',
    'React Three Fiber',
    'r3f',
    'WebGPU',
    'map engine',
    '3D map',
    'terrain',
    '3D tiles',
    'vector tiles',
    'MapLibre style',
    'atmosphere',
    'geospatial',
    'TSL',
  ],
  openGraph: { type: 'website', siteName: appName, description },
  icons: { icon: `${basePath}/favicon.svg` },
}

/** Every page's document. */
const Layout = ({ children }: { children: ReactNode }) => (
  <html lang="en" className={`${sans.variable} ${mono.variable}`} suppressHydrationWarning>
    <body className="flex min-h-screen flex-col">
      <Provider>{children}</Provider>
    </body>
  </html>
)

export default Layout
