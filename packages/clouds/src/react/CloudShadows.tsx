import { use, useLayoutEffect } from 'react'

import { CloudsContext } from './context.js'

/**
 * Makes the enclosing `<Clouds>` shade the ground, the sea and models from the sun, as the atmosphere's sun shadow: about as
 * many noise reads per lit pixel as the clouds take per sky pixel. On while mounted (it needs an atmosphere);
 * unmounting turns it off with a uniform, the shadow staying registered.
 * @example
 * import { CloudShadows, Clouds } from '@earthkit/clouds/react'
 *
 * const View = () => (
 *   <Clouds coverage={0.6}>
 *     <CloudShadows />
 *   </Clouds>
 * )
 */
export const CloudShadows = (): null => {
  const clouds = use(CloudsContext)

  if (clouds === null) throw new Error('<CloudShadows> must sit inside <Clouds>.')

  useLayoutEffect(() => {
    // `setSettings` replaces: keep the parent's settings.
    clouds.setSettings({ ...clouds.settings, shadows: true })

    return () => clouds.setSettings({ ...clouds.settings, shadows: false })
  }, [clouds])

  return null
}
