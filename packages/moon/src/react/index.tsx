import { useInstallPlugin, useInstance } from '@earthkit/globe/react'
import { useEffect, useImperativeHandle, useLayoutEffect, useState, type Ref } from 'react'
import { TextureLoader, type Texture } from 'three'

import { Moon as MoonPlugin, type MoonOptions } from '../Moon.js'

/** The props of `<Moon>`: a `MoonOptions` and a `ref` to the `Moon` plugin. */
export interface MoonProps extends MoonOptions {
  ref?: Ref<MoonPlugin>
}

/**
 * The real Moon in the atmosphere's sky while mounted, inside `<Earth>` with an `<Atmosphere>`: a `Moon` plugin. A new
 * `map` makes a new plugin; `name` is read once.
 *
 * @example
 * ```tsx
 * import { Atmosphere, Earth, RenderPipeline } from '@earthkit/globe/react'
 * import { Moon, useMoonMap } from '@earthkit/moon/react'
 *
 * export const MoonlitMap = () => {
 *   const map = useMoonMap('/lroc_color_poles_1k.jpg')
 *
 *   return (
 *     <Earth>
 *       <RenderPipeline>
 *         <Atmosphere />
 *         <Moon map={map} />
 *       </RenderPipeline>
 *     </Earth>
 *   )
 * }
 * ```
 */
export const Moon = ({ map = null, earthshineIntensity = 1, ut1MinusUtcSeconds = 0, name, ref }: MoonProps) => {
  const moon = useInstance(() => new MoonPlugin({ map, name }), [map])

  useLayoutEffect(() => {
    moon.earthshineIntensity.value = earthshineIntensity
    moon.ut1MinusUtcSeconds = ut1MinusUtcSeconds
  }, [moon, earthshineIntensity, ut1MinusUtcSeconds])
  useInstallPlugin(moon)
  useImperativeHandle(ref, () => moon, [moon])

  return null
}

/**
 * Loads a map of the Moon's surface for `<Moon map>`: null until it has loaded, if it fails (the error is logged), and
 * for a null URL. Loads again when the URL changes, and disposes of the texture it made.
 *
 * @example
 * ```tsx
 * import { Moon, useMoonMap } from '@earthkit/moon/react'
 *
 * export const MappedMoon = () => <Moon map={useMoonMap('/lroc_color_poles_1k.jpg')} />
 * ```
 */
export const useMoonMap = (url: string | null): Texture | null => {
  const [loaded, setLoaded] = useState<{ url: string; map: Texture } | null>(null)

  useEffect(() => {
    if (url === null) return

    let cancelled = false
    let made: Texture | null = null

    new TextureLoader()
      .loadAsync(url)
      .then(map => {
        made = map
        if (cancelled) map.dispose()
        else setLoaded({ url, map })
      })
      .catch((error: unknown) => {
        if (!cancelled) console.error(`useMoonMap: ${url} could not be loaded. Check that the app serves it.`, error)
      })

    return () => {
      cancelled = true
      made?.dispose()
      // Forget the texture just disposed, so a return to this URL loads it again.
      setLoaded(current => (current?.map === made ? null : current))
    }
  }, [url])

  return loaded?.url === url ? loaded.map : null
}
