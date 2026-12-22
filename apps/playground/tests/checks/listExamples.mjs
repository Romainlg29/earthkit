import { galleryExample, loadingExample, manyImageryLayers } from './examples.mjs'
import { terrainEditsExample } from './examplesTerrainEdits.mjs'
import { performanceExample, labelsExample, geojsonExample, cameraExample, terrainExample, overlayExample } from './examplesMap.mjs'

export const LIST_EXAMPLES = [
  ['examples/earth', () => galleryExample('earth')],
  ['examples/performance', performanceExample],
  ['examples/city', () => galleryExample('city')],
  ['examples/labels', labelsExample],
  ['examples/geojson', geojsonExample],
  ['examples/camera', cameraExample],
  ['examples/heatmap', () => galleryExample('heatmap')],
  ['examples/loading', () => loadingExample()],
  ['examples/terrain', terrainExample],
  ['examples/terrain-edits', terrainEditsExample],
  ['imagery/many-layers', () => manyImageryLayers()],
  ['examples/overlay', overlayExample],
]
