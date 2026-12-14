// Drawing, measuring, editing, shapes, transforming and mesh editing, and solids over the sky.

const near = (left, right, tolerance) => Math.abs(left - right) <= tolerance

const turned = (left, right) => Math.abs(((left - right + 540) % 360) - 180)

/** Selecting a box and moving it along an arrow. */
const transformingMoves = (result, globe) => [
  ['a tap where the box stands in 3D selects it, with its gizmo', result.selected && result.gizmoShown],
  [
    'the gizmo shows its arrows, planes, rings, arcs and cubes',
    [
      'move-x',
      'move-y',
      'move-z',
      'move-xy',
      'move-free',
      'rotate-z',
      'scale-x',
      'scale-y',
      'scale-uniform',
      ...(globe ? ['rotate-x', 'rotate-y', 'scale-z'] : []),
    ].every(handle => result.handleNames.includes(handle)),
  ],
  // The east arrow may point west: an axis pointing away from the camera is drawn towards it.
  [
    'the east arrow moves it along east-west only',
    result.east.updates === 1 &&
      Math.abs(result.east.after.center.east - result.east.before.center.east) > 50 &&
      Math.abs(result.east.after.center.north - result.east.before.center.north) <
        Math.abs(result.east.after.center.east - result.east.before.center.east) * 0.02 &&
      near(result.east.after.base, result.east.before.base, 1e-3),
  ],
  [
    'the up arrow raises it, keeping its footprint and height',
    result.up.updates === 1 &&
      result.up.after.base > result.up.before.base + 50 &&
      near(result.up.after.height, result.up.before.height, 0.01) &&
      near(result.up.after.center.east, result.up.before.center.east, 0.5) &&
      near(result.up.after.center.north, result.up.before.center.north, 0.5),
  ],
]

/** Scaling, turning and tilting a box, and what the drags leave. */
const transformingTurns = (result, globe) => [
  [
    'the cube on the east axis widens it east-west only',
    result.scale.updates === 1 &&
      result.scale.after.extent.east > result.scale.before.extent.east * 1.15 &&
      near(result.scale.after.extent.north, result.scale.before.extent.north, result.scale.before.extent.north * 0.01) &&
      result.scale.after.faces === 6,
  ],
  [
    'the arc around up turns its heading, its top level',
    result.heading.updates === 1 &&
      turned(result.heading.after.headingDegrees, result.heading.before.headingDegrees) > 15 &&
      result.heading.after.topTiltMeters < 1,
  ],
  ...(globe
    ? [
        [
          'the arc around east tilts it: its top face no longer level',
          result.tilt.updates === 1 && result.tilt.after.topTiltMeters > 10 && result.tilt.after.faces === 6,
        ],
      ]
    : []),
  ['each drag fires one update', result.updates === (globe ? 5 : 4)],
  ['the previews leave once released: one solid per stored feature', result.solids.stored === 6 && result.solids.inScene === 6],
]

/** Entering edit mode and pulling a face. */
const meshEnteringAndPulling = result => {
  const { before, after } = result.pull

  return [
    [
      "a double tap on the box's top enters edit mode with that face picked, its arrow shown",
      result.entered.editing &&
        result.entered.elementMode === 'face' &&
        result.entered.picked?.kind === 'face' &&
        result.entered.picked.index === 0 &&
        result.entered.canExtrude &&
        result.entered.handle !== null,
    ],
    [
      'the arrow pulls the top up: the box grows along its normal, footprint and base kept, in one update',
      result.pull.updates === 1 &&
        after.height > before.height + 50 &&
        near(after.base, before.base, 1e-3) &&
        near(after.extent.east, before.extent.east, before.extent.east * 0.01) &&
        near(after.extent.north, before.extent.north, before.extent.north * 0.01) &&
        after.faces === 6,
    ],
  ]
}

/** Extruding a face. */
const meshExtruding = result => [
  [
    'extrude adds four walls and a new top above, in one update, the top still picked',
    result.extrude.updates === 1 &&
      result.extrude.after.faces === 10 &&
      result.extrude.after.height > result.extrude.before.height + 10 &&
      result.extrude.after.picked?.index === 0,
  ],
  ['one solid per stored feature', result.solids.stored === 6 && result.solids.inScene === 6],
]

/** check name → assertions on its result, each [description, passes]. */
export const EXPECTATIONS = {
  ...Object.fromEntries(
    [
      ['globe, mouse', true],
      ['flat map, touch', false],
    ].map(([name, globe]) => [`transforming, ${name}`, result => [...transformingMoves(result, globe), ...transformingTurns(result, globe)]]),
  ),
  ...Object.fromEntries(
    ['globe, mouse', 'globe, touch'].map(name => [`mesh editing, ${name}`, result => [...meshEnteringAndPulling(result), ...meshExtruding(result)]]),
  ),
  ...Object.fromEntries(
    ['globe, mouse', 'globe, touch', 'flat map, touch'].map(name => [
      `drawing, ${name}`,
      result => [
        [
          'four taps place four vertices of a polygon that can finish',
          result.inProgress.drawing && result.inProgress.vertexCount === 4 && result.inProgress.canFinish,
        ],
        [
          'taps on the first and last vertices finish a polygon and a line, a tap places a point',
          JSON.stringify(result.features) === '["Polygon","LineString","Point"]' && JSON.stringify(result.vertices) === '[5,3,1]',
        ],
        ['a drag still pans the map', result.panned],
        ['finished features drape on the terrain (red line and point, green fill)', result.redPixels > 300 && result.greenPixels > 2000],
        [
          'the draped layer draws only inside its bounds',
          result.drapedLayers[0]?.regionsDrawn > 0 && result.drapedLayers[0].regionsDrawn < result.drapedLayers[0].regions,
        ],
      ],
    ]),
  ),
  ...Object.fromEntries(
    ['globe, mouse', 'flat map, touch'].map(name => [
      `measuring, ${name}`,
      result => [
        ...(name === 'globe, mouse' ? [['the length follows the pointer while drawing', result.liveFollowsPointer]] : []),
        ['four taps show the area being drawn', result.liveArea > 0],
        [
          'taps on the last and first vertices finish a distance and an area',
          JSON.stringify(result.kinds) === '["distance","area"]' && JSON.stringify(result.vertices) === '[3,4]' && result.liveAfter === null,
        ],
        ['the length is geodesic: within 0.5 % of the spherical one', result.lengthMeters > 1000 && Math.abs(result.lengthAgainstSphere - 1) < 0.005],
        ['the area and its perimeter are measured', result.areaSquareMeters > 1e6 && result.perimeterMeters > 1000],
        [
          'the elevation profile samples the loaded terrain along the line',
          result.profile?.samples === 64 &&
            result.profile.known >= 60 &&
            result.profile.finite &&
            Math.abs(result.profile.lengthMeters - result.lengthMeters) < 1e-6,
        ],
        [
          'each measurement has its label, and the panel draws the profile',
          result.labels.length === 2 && result.labels.every(text => /\d/.test(text)) && result.chart,
        ],
        ['the measurements drape on the terrain in yellow', result.yellowPixels > 1500],
      ],
    ]),
  ),
  ...Object.fromEntries(
    ['globe, mouse', 'globe, touch', 'flat map, touch'].map(name => [
      `editing, ${name}`,
      result => [
        ['a tap selects the polygon, with its gizmo', result.selected === 1 && result.gizmoFirst],
        ['a second tap on it shows its vertex handles', result.editingVertices],
        ['a drag on a vertex handle moves that vertex only', result.vertexMoved],
        ['a tap on a midpoint inserts a vertex, which is picked', result.verticesAfterInsert === 5 && result.pickedAfterInsert === 1],
        ['a drag inside the selection moves it whole, and the camera stays', result.movedWhole && result.cameraHeldDuringMove],
        ['each edit fires one update', result.updates === 3],
        ['a picked vertex is deleted, and undo brings it back', result.deleted && result.verticesAfterDelete === 4 && result.verticesAfterUndo === 5],
        ['a drag off the selection still pans', result.pannedOffSelection],
        [
          'a tap on the empty map leaves edit mode, keeping the selection; a second clears it',
          result.leftEditingOnEmptyTap && result.selectedAfterEmptyTap === 0,
        ],
        ...(name === 'globe, mouse'
          ? [
              [
                'G, then X, moves the selection east only under the pointer, in one update on Enter',
                result.keyboardMove.updates === 1 &&
                  result.keyboardMove.eastDegrees > 1e-4 &&
                  result.keyboardMove.northDegrees < result.keyboardMove.eastDegrees * 0.01,
              ],
            ]
          : []),
      ],
    ]),
  ),
  ...Object.fromEntries(
    ['globe, mouse', 'flat map, touch'].map(name => [
      `shapes, ${name}`,
      result => [
        ['the six starting shapes stand as solids', result.startingSolids === 6],
        [
          'two taps draw a cylinder and two more a box, meshes of faces as tall as the height picked',
          JSON.stringify(result.drawn) === '[{"type":"MultiPolygon","faces":66,"heightMeters":600},{"type":"MultiPolygon","faces":6,"heightMeters":600}]' &&
            result.solids === 8,
        ],
        ['the solids draw over the map (orange prisms, magenta sphere)', result.orangePixels > 8000 && result.magentaPixels > 300],
        ['clearing removes every solid from the scene', result.solidsAfterClear === 0 && result.solidObjectsAfterClear === 0 && result.orangeAfterClear < 50],
      ],
    ]),
  ),
  'solids over the sky': result => [
    ['a see-through solid keeps its colour above the horizon: the sky goes behind it, not over it', result.aboveHorizon > 0.9 && result.belowHorizon > 0.9],
    // Before the translucent pass: 64 levels (dark above, pale below); after: 16, the sky and the ground behind differing.
    ["its shaded face keeps its shade across the horizon: hazed at its own distance, not the ground's", result.shadeStep < 30],
  ],
}
