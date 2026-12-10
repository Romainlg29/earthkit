import { useInstallPlugin } from '@earthkit/globe/react'
import type { EarthPlugin } from '@earthkit/globe/plugin'
import type { ComponentType, ReactNode } from 'react'

/**
 * A provider for plugins the app made at module scope (browser checks reach them from `window`): each one installs while
 * the provider is mounted. Call it once, outside render. A plugin of a package has its own provider (`DrawProvider`).
 */
export const pluginProvider = (plugins: readonly EarthPlugin[]): ComponentType<{ children?: ReactNode }> => {
  const PluginProvider = ({ children }: { children?: ReactNode }) => (
    <>
      {plugins.map(plugin => (
        <InstallPlugin key={plugin.name} plugin={plugin} />
      ))}
      {children}
    </>
  )

  return PluginProvider
}

/** Installs without disposing: the app owns these plugins and reuses them after the example is left and entered again. */
const InstallPlugin = ({ plugin }: { plugin: EarthPlugin }) => {
  useInstallPlugin(plugin)

  return null
}
