import { createContext, use } from 'react'

import type { Atmosphere } from '../core/Atmosphere.js'

/** The vanilla atmosphere of the nearest `<Atmosphere>`, for its children. */
export const AtmosphereContext = createContext<Atmosphere | null>(null)

/** The atmosphere around a part; throws, stating the fix, outside one. */
export const useAtmospherePart = (part: string): Atmosphere => {
  const atmosphere = use(AtmosphereContext)
  if (atmosphere === null) throw new Error(`<${part}> must sit inside <Atmosphere>.`)
  return atmosphere
}

/**
 * The vanilla `Atmosphere` of the nearest `<Atmosphere>`, on the first render of its children, for one that builds its own
 * render pipeline or light effects from it (`createBackdropNode`, `getSunAndSkyIlluminanceNode`). Reading it never causes a
 * React render. Outside the atmosphere (a panel, the weather), read `useAtmosphere(state => state.instance)` instead.
 * @example
 * const Probe = () => {
 *   const atmosphere = useAtmosphereInstance()
 *   const light = useMemo(() => atmosphere.getSunAndSkyIlluminanceNode(position), [atmosphere])
 *   return null
 * }
 */
export const useAtmosphereInstance = (): Atmosphere => {
  const atmosphere = use(AtmosphereContext)
  if (atmosphere === null) throw new Error('useAtmosphereInstance: call it inside <Atmosphere>.')
  return atmosphere
}
