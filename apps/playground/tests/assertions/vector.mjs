// Vector map styles: runtime changes, invalidation, feature queries, patterns, GeoJSON sources, heatmaps, root properties.

/** check name → assertions on its result, each [description, passes]. */
export const EXPECTATIONS = {
  // Redrawn in place: the lakes change colour and never disappear while regions redraw.
  'vector map style with fixtures, invalidate': result => [
    ['lakes start blue', result.before.blueShare > 0.002 && result.before.pinkShare < 0.0005],
    ['invalidate reports pending recompositions', result.pendingAfterCall > 0],
    ['lakes end pink', result.after.pinkShare > result.before.blueShare * 0.6 && result.after.blueShare < result.before.blueShare * 0.2],
    ['no frame of missing texture (lakes stay drawn)', result.minimumLakeShareDuringRedraw > result.before.blueShare * 0.6],
    // The bounds cover the lakes, not the whole view: far regions (the horizon, the globe) stay as they are.
    ['only regions reaching into the bounds marked', result.pendingAfterCall < result.regionsHeld],
    [
      'each marked region redrawn once (a few new tiles may load meanwhile)',
      result.regionsRedrawn >= result.pendingAfterCall && result.regionsRedrawn <= result.pendingAfterCall + 10,
    ],
  ],
  // StrictMode mounts, unmounts and mounts again: the plugin is removed and installed once more, its shape kept.
  // The same shapes from GeoJSON objects and from a ShapeTable (`?shapes=`): the same pictures, far and close.
  'shape tables': result => [
    [
      'the area, the lines and the points draw from the table',
      result.overview.magentaShare > 0.002 && result.overview.cyanShare > 0.001 && result.overview.greenShare > 0.0001,
    ],
    ['the outline of the 2 m strip draws, far and close', result.overview.redShare > 0.0005 && result.close.redShare > 0.001],
    [
      'the shape the source filter leaves out does not draw (yellow), nor a route without its gradient',
      result.overview.yellowShare === 0 && result.close.yellowShare === 0,
    ],
    ['the clusters draw (blue), far and close', result.overview.blueShare > 0.0005 && result.close.blueShare > 0.0005],
    ['both pictures match the GeoJSON ones (under 0.01 % of pixels differ)', result.overview.differentShare < 0.0001 && result.close.differentShare < 0.0001],
    ['the pictures from URLs match the GeoJSON ones', result.overview.urlDifferentShare < 0.0001 && result.close.urlDifferentShare < 0.0001],
    ['the three tables were built in the shape table worker', result.overview.builtInWorker === 3 && result.close.builtInWorker === 3],
    ['updateData redraws both', result.overview.editedShare > 0.001 && result.close.editedShare > 0.001],
    ['the edited pictures match the GeoJSON ones', result.overview.editedDifferentShare < 0.0001 && result.close.editedDifferentShare < 0.0001],
  ],
  // GeoJSON sources (`?geojson`): an area, a route with a line gradient, clustered points; setData redraws near the change.
  ...Object.fromEntries(
    ['webgpu', 'webgl2', 'strict mode'].map(name => [
      `geojson sources, ${name}`,
      result => [
        ['the area draws (magenta)', result.before.magentaShare > 0.002],
        ['the route draws with its gradient, red at the start and cyan at the end', result.before.redShare > 0.001 && result.before.cyanShare > 0.003],
        ['the clusters draw (green)', result.before.greenShare > 0.0008 && result.close.greenShare > 0.003],
        [
          'a new data prop moves the area east',
          result.moved.magentaCentreX > result.before.magentaCentreX + 0.05 &&
            Math.abs(result.moved.magentaShare - result.before.magentaShare) < result.before.magentaShare * 0.5,
        ],
        [
          'the route and clusters stay as they were',
          Math.abs(result.moved.cyanShare - result.before.cyanShare) < 0.001 && Math.abs(result.moved.greenShare - result.before.greenShare) < 0.0005,
        ],
        ['updateData redraws regions', result.regionsRedrawnAfterUpdateData > 0],
        [
          'setData far from the view leaves the detailed regions in view as they are',
          result.detailedRegionsHeld >= 4 && result.detailedRegionsRedrawn === 0 && result.regionsRedrawnFarFromView < result.regionsHeldClose,
        ],
        ['a cluster query reaches the worker and states the fix', /has no cluster 987654.*use a `cluster_id`/.test(result.clusterQuery)],
      ],
    ]),
  ),
  // Heatmap layers (`?heatmap`): MapLibre's default ramp over points straddling a tile edge, and a magenta ramp.
  ...Object.fromEntries(
    ['2d', '2d webgl2', '3d'].map(name => [
      `heatmap layers, ${name}`,
      (result, results) => {
        const webgpu = results.find(other => other.check === 'heatmap layers, 2d')

        return [
          ['the quake heatmap draws, with its red core', result.heatShare > 0.02 && result.redShare > (name === '3d' ? 0.0001 : 0.005)],
          ['the sensor heatmap draws in its own magenta ramp', result.magentaShare > 0.0005],
          ['no heatmap layer is skipped, no error', result.warnings.length === 0 && result.errors.length === 0],
          // Measured: 22 against 25 seamless; 57 against 38 with ring tiles left out (a seam).
          ...(name === '3d'
            ? []
            : [
                [
                  'no seam at the tile edge: the colour steps across it no more than beside it',
                  result.edgeRows > 100 && result.edgeStep < result.nearbyStep * 1.2,
                ],
              ]),
          ...(name === '2d webgl2'
            ? [
                [
                  'WebGL2 draws the same heat as WebGPU',
                  webgpu !== undefined &&
                    Math.abs(result.redShare - webgpu.redShare) <= webgpu.redShare * 0.1 &&
                    Math.abs(result.magentaShare - webgpu.magentaShare) <= webgpu.magentaShare * 0.2,
                ],
              ]
            : []),
        ]
      },
    ]),
  ),
  // `?terrain=style`: an empty <Terrain>, a style with root terrain (exaggeration 1.5), center, zoom, bearing and pitch.
  'style root properties': result => [
    ['the earth built the terrain from the style', result.fromStyle === true],
    ['every point of the grid has a height', result.heights?.count === 49],
    ["heights read 1.5 times the fixture's (within 8 m)", result.heights?.maximum < 8],
    ["the camera starts at the style's center", Math.abs(result.camera?.center[0] + 90) < 0.05 && Math.abs(result.camera?.center[1]) < 0.05],
    [
      'at its zoom, bearing and pitch',
      Math.abs(result.camera?.zoom - 9) < 0.15 && Math.abs(result.camera?.headingDegrees - 30) < 0.5 && Math.abs(result.camera?.pitchDegrees + 70) < 0.5,
    ],
    ["the style's raster layer drapes on it (over 50 % checker pixels)", result.greenShare > 0.5],
    ['the terrain credit shows', result.attributions?.includes('Synthetic test elevation')],
  ],
  // The runtime style API: setPaintProperty, setLayerVisibility, addLayer, setFeatureState on fixture lakes.
  'vector map style with fixtures, runtime style': result => [
    ['lakes start blue', result.before.blueShare > 0.002 && result.before.pinkShare < 0.0005],
    [
      'setPaintProperty recolours the lakes',
      result.recoloured.pinkShare > result.before.blueShare * 0.6 && result.recoloured.blueShare < result.before.blueShare * 0.2,
    ],
    ['setLayerVisibility hides them', result.hidden.pinkShare < result.before.blueShare * 0.1 && result.hidden.blueShare < result.before.blueShare * 0.1],
    ['they come back blue', result.restored.blueShare > result.before.blueShare * 0.8 && result.restored.pinkShare < 0.0005],
    [
      'setFeatureState highlights one lake of three',
      result.hovered.pinkShare > result.before.blueShare * 0.05 && result.hovered.blueShare > result.before.blueShare * 0.2,
    ],
    ['feature-state reads back', result.featureState.hover === true],
    ['a hover redraws regions without processing tiles again', result.tilesProcessedDuringHover === 0 && result.hover.regionsRedrawn > 0],
  ],
  // queryRenderedFeatures, layer click / pointerenter / pointerleave, hover feature-state and cursor, querySourceFeatures.
  'vector map style with fixtures, feature queries and layer events': result => [
    [
      'a point on Lake Kawaguchi returns it, as a polygon',
      result.lake.features.some(
        feature => feature.layer === 'water' && feature.id === 1 && feature.name === 'Lake Kawaguchi' && feature.geometry === 'Polygon',
      ),
    ],
    [
      'a point on East Road 6 returns the road above its casing',
      result.road.features.some(feature => feature.layer === 'road' && feature.name === 'East Road 6') &&
        result.road.features.findIndex(feature => feature.layer === 'road' && feature.name === 'East Road 6') <
          result.road.features.findIndex(feature => feature.layer === 'road-casing'),
    ],
    [
      'a mouse click reaches the layer listener with the lake only',
      result.clicked.length === 1 && JSON.stringify(result.clicked[0]) === JSON.stringify([{ layer: 'water', id: 1 }]),
    ],
    ['lakes start blue', result.before.blueShare > 0.002 && result.before.pinkShare < 0.0005],
    [
      'hovering sets feature-state, the pointer cursor and pointerenter',
      result.hover.state.hover === true && result.hover.cursor === 'pointer' && JSON.stringify(result.hover.entered) === '[1]',
    ],
    ['the hovered lake turns pink, the others stay blue', result.hovered.pinkShare > 0.0005 && result.hovered.blueShare > 0.001],
    [
      'leaving clears the state, the cursor and fires pointerleave',
      result.leave.state.hover === false && result.leave.cursor === '' && result.leave.entered.length === 0,
    ],
    ['the lake is blue again', result.left.pinkShare < 0.0005 && result.left.blueShare > result.before.blueShare * 0.8],
    [
      'a whole-screen query and querySourceFeatures list the three lakes',
      JSON.stringify(result.screenLakes) === '[1,2,3]' && JSON.stringify(result.sourceLakes) === '[1,2,3]',
    ],
  ],
  ...Object.fromEntries(
    ['webgpu', 'webgl2'].map(name => [
      `vector map style with fixtures, patterns, ${name}`,
      result => [
        ['background-pattern covers the land (green checks)', result.sprite.meadowShare > 0.5],
        ['fill-pattern stripes the lakes, dark and light', result.sprite.darkBlueShare > 0.004 && result.sprite.lightBlueShare > 0.003],
        ['line-pattern dashes the primary roads', result.sprite.redShare > 0.008],
        ['the image the sprite lacks draws nothing and is reported once', result.sprite.magentaShare === 0 && JSON.stringify(result.missing) === '["hatch"]'],
        ['addImage draws it', result.added.magentaShare > 0.001],
        [
          'updateImage replaces it',
          result.updated.magentaShare < result.added.magentaShare * 0.1 && result.updated.yellowShare > result.added.yellowShare + 0.001,
        ],
        ['the other patterns stay', result.updated.darkBlueShare > result.sprite.darkBlueShare * 0.8 && result.updated.redShare > result.sprite.redShare * 0.8],
      ],
    ]),
  ),
}
