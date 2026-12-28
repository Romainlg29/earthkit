// 3D Tiles: the fixture tileset's colours, picks and ground on the globe and the flat map.

const near = (value, expected, tolerance) => Math.abs(value - expected) < tolerance
const sameColour = (first, second) => first.every((channel, index) => near(channel, second[index], 12))

/** Buildings red, slab magenta, points blue, splats orange: by channel order, since light and tone mapping change the rest. */
const drawnColours = ({ tower, slab, points, splats }) => [
  ['the lit building is red', tower[0] > tower[1] && tower[0] > tower[2]],
  ['the unlit slab is magenta', slab[0] > slab[1] + 20 && slab[2] > slab[1] + 20],
  ['the points are blue', points[2] > points[1] + 10 && points[1] >= points[0]],
  ['the splats are orange', splats[0] >= splats[1] && splats[1] > splats[2]],
]

const ground = (view, { picks, elevation, unprojected }) => [
  [
    `${view}: picking the roof reads the building's properties`,
    picks.tower?.properties.name === 'Tower' && picks.tower.properties.heightMeters === 80 && picks.tower.featureId === 0,
  ],
  [`${view}: picking the slab finds it, without properties`, picks.slab !== null && Object.keys(picks.slab.properties).length === 0],
  [`${view}: the bare ground picks nothing`, picks.ground === null],
  [`${view}: the pointer meets the roof (3980 m)`, near(unprojected?.[2] ?? 0, 3980, 1)],
  [`${view}: the elevation there is the roof's (3980 m), so measures and pins stand on it`, near(elevation ?? 0, 3980, 1)],
]

const tilesets = result => [
  ['every tile loaded', result.globe.inspection.tilesLoaded === 4 && result.globe.inspection.tilesFailed === 0],
  ['credited on the map', result.globe.attributions.includes('Synthetic test tileset')],
  ...drawnColours(result.globe.colours).map(([description, passes]) => [`globe: ${description}`, passes]),
  ...ground('globe', result.globe),
  ...drawnColours(result.flat.colours).map(([description, passes]) => [`flat map: ${description}`, passes]),
  ...ground('flat map', result.flat),
  [
    'hidden, nothing of it is drawn and the ground is the terrain again (3900 m)',
    near(result.hidden.elevation ?? 0, 3900, 1) &&
      ['tower', 'slab', 'points', 'splats'].every(key => !sameColour(result.hidden.colours[key], result.globe.colours[key])),
  ],
  ['zooming in on the roof stops above it, not inside the building', result.cameraHeightMeters > 3980 && result.cameraHeightMeters < 4080],
]

const firstSwap = result => [
  ['tiles faded', result.fadingTiles > 0],
  ['the points had both their shaders compiled in the background before', result.pointPipelinesBefore === 2],
  ['no tile pipeline created synchronously as they fade', result.synchronousPipelines.length === 0],
]

/** check name → assertions on its result, each [description, passes]. */
export const EXPECTATIONS = { 'tilesets, webgpu': tilesets, 'tilesets, webgl2': tilesets, 'first tile swap, tileset': firstSwap }
