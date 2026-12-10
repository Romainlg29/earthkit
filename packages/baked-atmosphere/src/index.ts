/**
 * The default atmosphere's lookup textures, baked (`atmosphere.exportTextures()` with `new AtmosphereParameters()`):
 * `atmosphere.bin.gz` next to this module, about 3 MB. Give its URL to `precomputedTextures` and a first visit skips
 * generating them (2 to 3 s on a desktop GPU, longer on a phone):
 *
 * ```tsx
 * <Atmosphere initialPrecomputedTextures={bakedAtmosphereTexturesUrl} />
 * ```
 *
 * The URL is resolved by the app's bundler (`new URL(..., import.meta.url)`: webpack 5, Next.js on webpack and
 * Vite in a build; under Vite's dev server, exclude this package from `optimizeDeps`). Or import the file itself
 * (`@earthkit/baked-atmosphere/atmosphere.bin.gz?url` with Vite), or copy it to the app's public folder. Nothing is fetched
 * until `<Atmosphere>` needs the textures, and only when the IndexedDB cache does not hold them.
 *
 * It serves only the default parameters and the `@earthkit/globe` version it was baked with: for others, the textures
 * generate as usual, with a warning.
 */
export const bakedAtmosphereTexturesUrl: URL = new URL('../atmosphere.bin.gz', import.meta.url)
