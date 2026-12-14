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

export const DRAWING = {
  ...Object.fromEntries(
    [
      ['globe, mouse', true],
      ['flat map, touch', false],
    ].map(([name, globe]) => [`transforming, ${name}`, result => [...transformingMoves(result, globe), ...transformingTurns(result, globe)]]),
  ),
  ...Object.fromEntries(
    ['globe, mouse', 'globe, touch'].map(name => [`mesh editing, ${name}`, result => [...meshEnteringAndPulling(result), ...meshExtruding(result)]]),
  ),
}
