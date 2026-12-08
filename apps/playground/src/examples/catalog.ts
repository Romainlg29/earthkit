/**
 * The examples the sidebar lists, in groups. An entry with `example` switches the map in place (`?example=<name>`);
 * one with `search` is another page of the playground (the demo scenes, the embedded map) and loads it.
 */
export interface CatalogEntry {
  title: string
  /** A `?example=` name, opened in place. */
  example?: string
  /** The query string of a page that is not a gallery example. */
  search?: string
  /** A short hint shown after the title. */
  hint?: string
}

export interface CatalogGroup {
  title: string
  entries: CatalogEntry[]
}

export const catalog: CatalogGroup[] = [
  { title: 'Start here', entries: [{ title: 'Earth', example: 'earth' }] },
  {
    title: 'Terrain and sky',
    entries: [
      { title: 'Terrain and relief', example: 'terrain' },
      { title: 'Sea', example: 'sea' },
      { title: 'Boats and wakes', example: 'boats' },
      { title: 'Clouds', example: 'clouds' },
      { title: 'Weather', example: 'weather' },
      { title: 'Fast loading', example: 'loading', hint: 'sky' },
      { title: 'Trees and rocks', example: 'scatter' },
    ],
  },
  {
    title: 'Map data',
    entries: [
      { title: '3D buildings', example: 'city' },
      { title: 'Labels in every script', example: 'labels' },
      { title: 'GeoJSON and clusters', example: 'geojson' },
      { title: 'Heatmap', example: 'heatmap' },
      { title: 'Image overlay', example: 'overlay' },
      { title: 'Search places', example: 'geocoder' },
    ],
  },
  {
    title: 'Tools',
    entries: [
      { title: 'Draw', example: 'draw' },
      { title: 'Measure', example: 'measure' },
      { title: 'Shapes and solids', example: 'shapes' },
      { title: 'Compare', example: 'compare' },
      { title: 'Camera helpers', example: 'camera' },
      { title: 'Walk, fly, orbit', example: 'controllers' },
      { title: 'Performance', example: 'performance', hint: 'fps' },
    ],
  },
  {
    title: 'Plugins',
    entries: [
      { title: 'Glowing roads, neon names', example: 'night' },
      { title: 'SDF shapes', search: '?sdf' },
      { title: 'Render passes', search: '?effects' },
      { title: 'Afterburner', search: '?test=afterburner' },
    ],
  },
  {
    title: 'Setups',
    entries: [
      { title: 'Demo map', search: '?globe', hint: 'every layer' },
      { title: 'Flat map', search: '?view=2d' },
      { title: 'From space', search: '?camera=138.7,35.4,0,9000000,0,-20' },
      { title: 'Markers and popups', search: '?markers' },
      { title: 'A map in a scrolling page', search: '?example=embedded', hint: 'page' },
      { title: 'No atmosphere', search: '?atmosphere=0' },
    ],
  },
]

/** The query parameters kept across examples: the ones read once at load (the data source, the renderer, the sun). */
const KEPT_PARAMETERS = ['fixtures', 'webgl', 'webgpu', 'timings', 'atmosphere', 'strict', 'date', 'time', 'shafts']

/** The address of an entry, keeping the data source and renderer parameters of the current one. */
export function entryHref(entry: CatalogEntry): string {
  const next = new URLSearchParams(entry.example === undefined ? (entry.search ?? '') : `?example=${entry.example}`)
  const current = new URLSearchParams(location.search)
  for (const name of KEPT_PARAMETERS) {
    const value = current.get(name)
    if (value !== null && !next.has(name)) next.set(name, value)
  }
  const query = next.toString().replace(/=(?=&|$)/g, '')
  return `${import.meta.env.BASE_URL}${query === '' ? '' : `?${query}`}`
}
