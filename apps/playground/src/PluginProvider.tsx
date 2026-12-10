import { createPluginStore } from '@earthkit/globe/react'
import type { EarthPlugin } from '@earthkit/globe/plugin'
import type { ComponentType, ReactNode } from 'react'

/**
 * A provider for plugins the app made at module scope (browser checks reach them from `window`): each one installs while
 * the provider is mounted. Call it once, outside render. A plugin of a package has its own provider (`DrawProvider`).
 */
export const pluginProvider = (plugins: readonly EarthPlugin[]): ComponentType<{ children?: ReactNode }> => {
  const providers = plugins.map(plugin => createPluginStore({ name: plugin.name, create: () => plugin }).Provider)
  return ({ children }) => providers.reduceRight<ReactNode>((inner, Provider) => <Provider>{inner}</Provider>, children)
}
