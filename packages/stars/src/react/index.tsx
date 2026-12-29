import { useInstallPlugin, useInstance } from '@earthkit/globe/react'
import { useEffect, useImperativeHandle, useLayoutEffect, useState, type Ref } from 'react'

import { loadStarCatalogue, type StarCatalogue } from '../StarCatalogue.js'
import { ALL_STARS_MAGNITUDE, Stars as StarsPlugin, type StarsOptions } from '../Stars.js'

/** The props of `<Stars>`: a `StarsOptions` and a `ref` to the `Stars` plugin. */
export interface StarsProps extends Omit<StarsOptions, 'catalogue'> {
  /** The stars to draw (`useStarCatalogue(starCatalogueUrl)`): nothing is drawn while null. A new one makes a new plugin. */
  catalogue: StarCatalogue | null
  ref?: Ref<StarsPlugin>
}

/**
 * The real stars in the atmosphere's night sky while mounted, inside `<Earth>` with an `<Atmosphere>`: a `Stars` plugin.
 * Mount `<AtmosphereStars>` too: it sets how bright the stars are drawn. `name` is read once.
 *
 * @example
 * ```tsx
 * import { Atmosphere, AtmosphereStars, Earth, RenderPipeline } from '@earthkit/globe/react'
 * import { starCatalogueUrl } from '@earthkit/stars'
 * import { Stars, useStarCatalogue } from '@earthkit/stars/react'
 *
 * export const NightSky = () => {
 *   const catalogue = useStarCatalogue(starCatalogueUrl)
 *
 *   return (
 *     <Earth>
 *       <RenderPipeline>
 *         <Atmosphere>
 *           <AtmosphereStars />
 *         </Atmosphere>
 *         <Stars catalogue={catalogue} faintestMagnitude={6.5} />
 *       </RenderPipeline>
 *     </Earth>
 *   )
 * }
 * ```
 */
export const Stars = ({ catalogue, ...props }: StarsProps) => {
  if (catalogue === null) return null

  return <InstalledStars catalogue={catalogue} {...props} />
}

const InstalledStars = ({
  catalogue,
  faintestMagnitude = ALL_STARS_MAGNITUDE,
  ut1MinusUtcSeconds = 0,
  name,
  ref,
}: StarsProps & { catalogue: StarCatalogue }) => {
  const stars = useInstance(() => new StarsPlugin({ catalogue, name }), [catalogue])

  useLayoutEffect(() => {
    stars.faintestMagnitude.value = faintestMagnitude
    stars.ut1MinusUtcSeconds = ut1MinusUtcSeconds
  }, [stars, faintestMagnitude, ut1MinusUtcSeconds])
  useInstallPlugin(stars)
  useImperativeHandle(ref, () => stars, [stars])

  return null
}

/**
 * Downloads a star catalogue (`loadStarCatalogue`): null until it has loaded, and if it fails (the error is logged). Loads
 * again when the URL changes.
 *
 * @example
 * ```tsx
 * import { starCatalogueUrl } from '@earthkit/stars'
 * import { Stars, useStarCatalogue } from '@earthkit/stars/react'
 *
 * export const CatalogueStars = () => <Stars catalogue={useStarCatalogue(starCatalogueUrl)} />
 * ```
 */
export const useStarCatalogue = (url: string | URL): StarCatalogue | null => {
  const key = String(url)
  const [loaded, setLoaded] = useState<{ key: string; catalogue: StarCatalogue } | null>(null)

  useEffect(() => {
    const controller = new AbortController()

    loadStarCatalogue(key, { signal: controller.signal })
      .then(catalogue => setLoaded({ key, catalogue }))
      .catch((error: unknown) => {
        if (!controller.signal.aborted) console.error(error)
      })

    return () => controller.abort()
  }, [key])

  return loaded?.key === key ? loaded.catalogue : null
}
