// Screen-space labels: collisions, scripts, road names and symbol effects.

// Screen-space labels on a dense grid of towns (124 labels, a third fit at 40 km).
const screenLabels = (result, textShare = 0.005) => [
  ...(textShare === null ? [] : [[`text draws (over ${textShare * 100} % text pixels)`, result.textShare > textShare]]),
  [
    'between 20 and 80 labels show, most of them towns',
    result.labelsShown >= 20 && result.labelsShown <= 80 && result.towns >= result.labelsShown - result.roadNames - 6,
  ],
  ['no two placed labels overlap (road names glyph by glyph)', result.overlaps === 0],
  ['no text repeats at one place', result.duplicates === 0],
  ['every label shown is on the screen', result.onScreen],
  [
    'labels at the centre are 14 to 26 px tall (text size and padding)',
    result.centralBoxHeightPixels !== null && result.centralBoxHeightPixels > 14 && result.centralBoxHeightPixels < 26,
  ],
  ['all terrain heights read', result.inspection?.elevationsPending === 0],
  ['no label hidden behind the flat fixture ground', result.inspection?.labelsOccluded === 0],
  ['some towns moved beside their point (variable anchors)', result.townsBesideTheirPoint > 0],
  ['places show their icons, which collide apart from their text', result.iconLabels >= 2],
  ...(textShare === null ? [] : [['red pins and the blue summit disc draw', result.redPixels > 20 && result.bluePixels > 20]]),
  ['a feature query at a label answers its town', result.queryAtLabel !== null && result.queryAtLabel.names[0] === result.queryAtLabel.text],
]

// Place names in other scripts: each shows, reported as the style gives it, and draws text.
const SCRIPT_NAMES = ['القاهرة', 'תל אביב', 'شارع السلام 12', 'Haifa (חיפה)', 'नई दिल्ली', 'ถนนสุขุมวิท']

/** check name → assertions on its result, each [description, passes]. */
export const EXPECTATIONS = {
  // The symbol effect example (src/symbolEffects/): towns turn neon when the plugin is installed, back when removed.
  ...Object.fromEntries(
    ['webgpu', 'webgl2'].map(name => [
      `symbol effects, ${name}`,
      result => [
        [
          'before the plugin, towns draw the standard look, with no neon',
          result.before.towns > 10 && result.before.standardShare > 0.003 && result.before.greenShare < 0.0005,
        ],
        // Once while the plugin is missing, once again after it was removed.
        [
          'a warning names the layer and the missing effect, once per absence',
          result.warnings.length === 2 && result.warnings.every(warning => warning.includes('"town-label"') && warning.includes('"neon"')),
        ],
        [
          'installed, towns draw neon: green text with a magenta outline, fewer pixels of the standard text colour (roads share it)',
          result.installed.greenShare > 0.002 && result.installed.magentaShare > 0.005 && result.installed.standardShare < result.before.standardShare * 0.9,
        ],
        ['the same towns show (placement is unchanged)', Math.abs(result.installed.towns - result.before.towns) <= 2],
        ['installing processes no tile again', result.tilesProcessedOnInstall === 0],
        ['removed, the standard look is back', result.removed.greenShare < 0.0005 && result.removed.standardShare > result.before.standardShare * 0.8],
      ],
    ]),
  ),
  ...Object.fromEntries(['top-down', 'pitched', 'webgl2', 'strict mode'].map(name => [`screen-space labels, ${name}`, result => screenLabels(result)])),
  // The haze covers the text colour: no text-pixel count, but the same placement as without it.
  'screen-space labels, atmosphere on': result => screenLabels(result, null),
  // Unlit on the flat map: the same placement as the top-down globe, thinner text against the grey land.
  'screen-space labels, 2d': result => screenLabels(result, 0.002),
  ...Object.fromEntries(
    ['top-down', 'webgl2'].map(name => [
      `script labels, ${name}`,
      result => [
        ['every script label shows, with its text in reading order', SCRIPT_NAMES.every(text => result.labels.some(label => label.text === text))],
        ['every script label draws text pixels', result.labels.length > 0 && result.labels.every(label => label.textPixels > 30)],
        [
          'the vertical Japanese labels stand taller than wide',
          ['東京都庁', '富士Q'].every(text => (result.labels.find(label => label.text === text)?.heightOverWidth ?? 0) > 2),
        ],
      ],
    ]),
  ),
  ...Object.fromEntries(
    ['road names, pitched', 'road names, top-down'].map(name => [
      `screen-space labels, ${name}`,
      result => [
        ['road names show along their roads, none upside down', result.roadNames >= 2 && result.roadNamesUpsideDown === 0],
        ['no label hidden behind the flat fixture ground', result.inspection?.labelsOccluded === 0],
        ['no two placed labels overlap (road names glyph by glyph)', result.overlaps === 0],
        ['no text repeats at one place', result.duplicates === 0],
        ['all terrain heights read', result.inspection?.elevationsPending === 0],
      ],
    ]),
  ),
  'screen-space labels, draped': result => [
    ['no label faces the viewer', result.labelsShown === 0 && result.inspection === null && result.queryAtLabel === null],
    ['labels are drawn on the ground instead', result.textShare > 0.005],
  ],
}
