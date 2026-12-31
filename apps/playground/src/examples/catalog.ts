/** The examples the sidebar lists, in groups. Each entry switches the map in place (`?example=<name>`). */
export interface CatalogEntry {
  title: string
  /** A `?example=` name, opened in place. */
  example: string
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
      { title: 'Terrain edits', example: 'terrain-edits' },
      { title: 'Sea', example: 'sea' },
      { title: 'Boats and wakes', example: 'boats' },
      { title: 'Falling crates', example: 'physics', hint: 'physics' },
      { title: 'Clouds', example: 'clouds' },
      { title: 'Weather', example: 'weather' },
      { title: 'Stars', example: 'stars', hint: 'night sky' },
      { title: 'Moon', example: 'moon', hint: 'phase, libration' },
      { title: 'Fast loading', example: 'loading', hint: 'sky' },
      { title: 'Trees and rocks', example: 'scatter' },
      { title: 'Grass and meadows', example: 'grass' },
      { title: 'Rivers and lakes', example: 'rivers' },
    ],
  },
  {
    title: 'Map data',
    entries: [
      { title: '3D buildings', example: 'city' },
      { title: 'Cities at night', example: 'night' },
      { title: '3D Tiles', example: 'tileset', hint: 'splats' },
      { title: 'Labels in every script', example: 'labels' },
      { title: 'GeoJSON and clusters', example: 'geojson' },
      { title: 'GeoJSON files', example: 'geojson-files' },
      { title: 'Heatmap', example: 'heatmap' },
      { title: 'Image overlay', example: 'overlay' },
      { title: 'GeoTIFF, WMS, WMTS', example: 'sources' },
      { title: 'Moving objects', example: 'tracks' },
      { title: 'Data layers', example: 'layers', hint: 'wind' },
      { title: 'Search places', example: 'geocoder' },
    ],
  },
  {
    title: 'Tools',
    entries: [
      { title: 'Draw', example: 'draw' },
      { title: 'Measure', example: 'measure' },
      { title: 'Terrain analysis', example: 'analysis', hint: 'viewshed' },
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
      { title: 'SDF shapes', example: 'sdf' },
      { title: 'Render passes', example: 'effects' },
      { title: 'Afterburner', example: 'afterburner' },
    ],
  },
]

/** The query parameters kept across examples: the ones read once at load (the data source, the renderer, the sun). */
const KEPT_PARAMETERS = ['fixtures', 'webgl', 'webgpu', 'timings', 'atmosphere', 'strict', 'date', 'time', 'shafts']

/** The address of an entry, keeping the data source and renderer parameters of the current one. */
export const entryHref = (entry: CatalogEntry): string => {
  const next = new URLSearchParams(`?example=${entry.example}`)
  const current = new URLSearchParams(location.search)

  for (const name of KEPT_PARAMETERS) {
    const value = current.get(name)

    if (value !== null && !next.has(name)) next.set(name, value)
  }

  const query = next.toString().replaceAll(/=(?=&|$)/g, '')

  return `${import.meta.env.BASE_URL}${query === '' ? '' : `?${query}`}`
}
