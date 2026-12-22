/**
 * The default atmosphere's lookup textures, baked into `atmosphere.bin.gz` next to this module (about 3 MB). Pass the URL as
 * `initialPrecomputedTextures` (`precomputedTextures` in vanilla) so a first visit skips generating them (2 to 3 s on a desktop GPU). It serves only the default
 * parameters and the `@earthkit/globe` version it was baked with; the app's bundler resolves the URL (see the `use-baked-atmosphere` skill for the bundler setup).
 *
 * @example
 * ```tsx no-check
 * import { Atmosphere } from '@earthkit/globe/react'
 * import { bakedAtmosphereTexturesUrl } from '@earthkit/baked-atmosphere'
 *
 * export const Sky = () => <Atmosphere initialPrecomputedTextures={bakedAtmosphereTexturesUrl} />
 * ```
 */
export const bakedAtmosphereTexturesUrl: URL = new URL('../atmosphere.bin.gz', import.meta.url)
