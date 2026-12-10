import { createContext, use, type Context, type ReactNode } from 'react'

import type { EarthPlugin, StatefulPlugin } from '../plugins/plugin.js'
import { useInstallPlugin } from './hooks.js'
import { useInstance } from './useInstance.js'
import { useStore, type ReadableStore } from './useStore.js'

/**
 * What a plugin's store holds: its state, the actions the store was given, and the plugin itself as `instance`.
 * Read it with the `State` type argument of `PluginStoreHook` and `PluginStore`.
 */
export type PluginState<Plugin extends EarthPlugin, Actions extends object = object> = (Plugin extends StatefulPlugin<infer State> ? State : object) &
  Actions & { instance: Plugin }

/**
 * The hook `createPluginStore` returns: the plugin without a selector, a value of its store with one.
 * Call it with a selector: `const mode = useDraw((state) => state.mode)`.
 */
export interface PluginStoreHook<Plugin extends EarthPlugin, State extends object> {
  (): Plugin
  <Selected>(selector: (state: State) => Selected): Selected
}

/**
 * What `createPluginStore` returns.
 * Made by `createPluginStore`: a provider and a hook.
 */
export interface PluginStore<Plugin extends EarthPlugin, Options extends object, State extends object> {
  /** Makes the plugin from its props (read once at mount), installs it on the nearest `<EarthProvider>` and disposes it at unmount. */
  Provider: (props: Options & { children?: ReactNode }) => ReactNode
  /** Reads the plugin, or a part of its store, from any component under the provider, inside or outside the canvas. */
  usePluginStore: PluginStoreHook<Plugin, State>
}

/**
 * How a plugin package describes its provider to `createPluginStore`.
 * Passed to `createPluginStore`.
 */
export interface PluginStoreOptions<Plugin extends EarthPlugin, Options extends object, Actions extends object> {
  /** The name in errors: `'Draw'` gives `<DrawProvider>`. */
  name: string
  /** The provider's component name in errors, when it is not `name` plus `Provider`: `'Water'` for a `<Water>` that is the provider. */
  providerName?: string
  /** The hook's name in the error thrown outside the provider. Default: `use` plus `name`. */
  hookName?: string
  /** Makes the plugin from the provider's props, once per mount. */
  create: (options: Options) => Plugin
  /** The functions the store holds beside the state, made once per plugin: `plugin => ({ setMode: plugin.setMode.bind(plugin) })`. */
  actions?: (plugin: Plugin) => Actions
}

interface PluginEntry<Plugin extends EarthPlugin, State extends object> {
  plugin: Plugin
  store: ReadableStore<State>
}

const noopUnsubscribe = (): void => {}

/** A read-only store over a plugin's `getState` and `subscribe`: one object per plugin state, so selectors stay cheap. */
const readPlugin = <Plugin extends EarthPlugin, State extends object>(plugin: Plugin, actions: object): ReadableStore<State> => {
  const stateful = plugin as Partial<StatefulPlugin<object>>
  let source: object | undefined
  let state: State | undefined
  const getState = (): State => {
    const next = stateful.getState?.() ?? actions

    if (state === undefined || next !== source) {
      source = next
      state = { ...actions, ...next, instance: plugin } as State
    }

    return state
  }

  return {
    getState,
    subscribe: listener => {
      if (stateful.subscribe === undefined) return noopUnsubscribe

      return stateful.subscribe(() => {
        const previous = state

        // The plugin's state changed, so this read builds a new object.
        listener(getState(), previous ?? getState())
      })
    },
  }
}

/**
 * Makes the provider and the hook of a plugin: the provider owns the plugin (made at mount, installed on the earth,
 * disposed at unmount) and its store holds the plugin's state, the actions you give it and the plugin as `instance`,
 * read like zustand with a selector that renders again only when what it picked changed. Every plugin with
 * `getState` and `subscribe` fits; one without has just `instance` and the actions.
 * @example
 * ```tsx
 * import { createPluginStore, EarthProvider } from '@earthkit/globe/react'
 * import { PLUGIN_API_VERSION, type StatefulPlugin } from '@earthkit/globe/plugin'
 *
 * interface CounterOptions {
 *   start: number
 * }
 *
 * class Counter implements StatefulPlugin<{ count: number }> {
 *   readonly name = 'counter'
 *   readonly apiVersion = PLUGIN_API_VERSION
 *   protected state: { count: number }
 *   protected readonly listeners = new Set<(state: { count: number }) => void>()
 *
 *   constructor({ start }: CounterOptions) {
 *     this.state = { count: start }
 *   }
 *
 *   install(): void {}
 *   getState = () => this.state
 *   subscribe = (listener: (state: { count: number }) => void) => {
 *     this.listeners.add(listener)
 *     return () => void this.listeners.delete(listener)
 *   }
 *   increment(): void {
 *     this.state = { count: this.state.count + 1 }
 *     for (const listener of this.listeners) listener(this.state)
 *   }
 * }
 *
 * export const { Provider: CounterProvider, usePluginStore: useCounter } = createPluginStore({
 *   name: 'Counter',
 *   create: (options: CounterOptions) => new Counter(options),
 *   actions: (counter) => ({ increment: () => counter.increment() }),
 * })
 *
 * const Button = () => {
 *   const [count, increment] = useCounter((state) => [state.count, state.increment] as const)
 *   return <button onClick={increment}>{count}</button>
 * }
 *
 * export const Example = () => (
 *   <EarthProvider>
 *     <CounterProvider start={0}>
 *       <Button />
 *     </CounterProvider>
 *   </EarthProvider>
 * )
 * ```
 */
export const createPluginStore = <Plugin extends EarthPlugin, Options extends object = object, Actions extends object = object>({
  name,
  providerName = `${name}Provider`,
  hookName = `use${name}`,
  create,
  actions,
}: PluginStoreOptions<Plugin, Options, Actions>): PluginStore<Plugin, Options, PluginState<Plugin, Actions>> => {
  type State = PluginState<Plugin, Actions>
  const Context: Context<PluginEntry<Plugin, State> | null> = createContext<PluginEntry<Plugin, State> | null>(null)

  Context.displayName = providerName

  const Provider = ({ children, ...options }: Options & { children?: ReactNode }): ReactNode => {
    const entry = useInstance(
      () => {
        const plugin = create(options as unknown as Options)

        return { plugin, store: readPlugin<Plugin, State>(plugin, actions?.(plugin) ?? {}) }
      },
      [],
      ({ plugin }) => (plugin as { dispose?: () => void }).dispose?.(),
    )

    useInstallPlugin(entry.plugin)

    return <Context value={entry}>{children}</Context>
  }

  Provider.displayName = providerName

  const usePluginStore = (<Selected,>(selector?: (state: State) => Selected): Plugin | Selected => {
    const entry = use(Context)

    if (entry === null) throw new Error(`${hookName}: call it inside <${providerName}>, which sits inside <EarthProvider>.`)

    // Always the same hook calls: without a selector it picks the plugin, which never changes.
    return useStore<State, Plugin | Selected>(entry.store, selector ?? ((state: State) => state.instance))
  }) as PluginStoreHook<Plugin, State>

  return { Provider, usePluginStore }
}
