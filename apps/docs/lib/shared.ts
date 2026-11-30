// What the site needs to know about where it lives

export const appName = 'earthkit'

export const tagline = 'A WebGPU globe and map engine for three.js and React Three Fiber.'

// What search engines and link previews show
export const description =
  'earthkit is a WebGPU map engine for three.js and React Three Fiber: a centimetre-precise 3D globe and 2D map with terrain, imagery, vector map styles, 3D buildings, labels, markers and a physically based atmosphere, plus plugins for drawing, measuring, geocoding, swipe comparison, stylised terrain, water, clouds, ground scattering and weather.'

// The base path, for URLs Next does not prefix itself (a plain <a>, fetch)
export const basePath = process.env.NEXT_PUBLIC_BASE_PATH ?? ''

// Where the site is served, for absolute URLs: the sitemap, link previews
export const siteUrl = `${process.env.NEXT_PUBLIC_SITE_ORIGIN ?? 'https://romainlg29.github.io'}${basePath}`

export const repository = process.env.NEXT_PUBLIC_REPOSITORY_URL ?? 'https://github.com/Romainlg29/react-three-earth'

// The playground, published next to the docs
export const playgroundUrl = `${basePath}/playground/`

/** Where a page's markdown is served, for the copy and open buttons: the route's segments, and its URL. */
export const pageMarkdown = (page: { slugs: string[] }) => {
  const segments = [...page.slugs, 'content.md']
  // Fetched by hand, so it needs the base path
  return { segments, url: `${basePath}/llms.mdx/docs/${segments.join('/')}` }
}
