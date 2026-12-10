/** Synthetic map data around Mount Fuji, in longitude and latitude degrees. */
export const LAKES = [
  { name: 'Lake Kawaguchi', center: [138.76, 35.515], radius: 0.03 },
  { name: 'Lake Yamanaka', center: [138.87, 35.415], radius: 0.025 },
  { name: 'Lake Motosu', center: [138.585, 35.465], radius: 0.02 },
] as const

export const PLACES = [
  { name: 'Mount Fuji', position: [138.7274, 35.3606], rank: 1 },
  { name: 'Fujinomiya', position: [138.6156, 35.2222], rank: 2 },
  { name: 'Gotemba', position: [138.9346, 35.3087], rank: 2 },
  { name: 'Fujiyoshida', position: [138.8077, 35.4875], rank: 2 },
] as const

/** A grid of towns around the mountain, 0.025° apart (about 2.5 km): dense enough that labels collide below zoom 12. */
export const TOWNS = Array.from({ length: 12 * 10 }, (_unused, index) => {
  const column = index % 12
  const row = Math.floor(index / 12)

  return {
    name: `Town ${String.fromCharCode(65 + row)}${column + 1}`,
    position: [138.6 + column * 0.025, 35.25 + row * 0.025] as const,
    rank: (column % 3) + (row % 2) * 3,
  }
})

/**
 * Place names in other scripts (`?map=scripts`), in a column west of the mountain, for the right-to-left and
 * complex script check: Arabic (joined letters, a lam-alef), Hebrew, Arabic with digits, Latin mixed with Hebrew,
 * Hindi (conjuncts, vowel signs) and Thai (marks above and below); further west, two vertical Japanese names, one
 * with a Latin letter turned in its column.
 */
export const SCRIPT_PLACES = [
  { name: 'القاهرة', position: [138.62, 35.42] },
  { name: 'תל אביב', position: [138.62, 35.39] },
  { name: 'شارع السلام 12', position: [138.62, 35.36] },
  { name: 'Haifa (חיפה)', position: [138.62, 35.33] },
  { name: 'नई दिल्ली', position: [138.62, 35.3] },
  { name: 'ถนนสุขุมวิท', position: [138.62, 35.27] },
  { name: '東京都庁', position: [138.55, 35.38], vertical: true },
  { name: '富士Q', position: [138.52, 35.38], vertical: true },
] as const

/** A road grid every 0.05 degrees; every other road is a primary. */
export const roads = (): Array<{ name: string; kind: string; line: Array<[number, number]> }> => {
  const result: Array<{ name: string; kind: string; line: Array<[number, number]> }> = []

  for (let index = 0; index <= 12; index++) {
    const longitude = 138.45 + index * 0.05
    const latitude = 35.1 + index * 0.05
    const kind = index % 2 === 0 ? 'primary' : 'minor'

    result.push(
      {
        name: `North Road ${index + 1}`,
        kind,
        line: [
          [longitude, 35.1],
          [longitude + 0.02, 35.35],
          [longitude, 35.7],
        ],
      },
      {
        name: `East Road ${index + 1}`,
        kind,
        line: [
          [138.45, latitude],
          [138.75, latitude + 0.015],
          [139.05, latitude],
        ],
      },
    )
  }

  return result
}

/** Where the fixture buildings stand: the fixture terrain's peak plateau (3900 m), on the corner of four tiles at every zoom. */
export const BUILDINGS_CENTER = [-90, 0] as const
export const METERS_PER_DEGREE = 111_320

export interface FixtureBuilding {
  /** Outer ring then holes, each as [east, north] metres from `BUILDINGS_CENTER`, counter-clockwise. */
  rings: Array<Array<[number, number]>>
  properties: { height: number; base: number; color: string; kind: string }
}

export const rectangle = (east: number, north: number, width: number, depth: number): Array<[number, number]> => {
  return [
    [east - width / 2, north - depth / 2],
    [east + width / 2, north - depth / 2],
    [east + width / 2, north + depth / 2],
    [east - width / 2, north + depth / 2],
  ]
}

/**
 * A block of buildings: a 5 × 5 grid of 40 m squares 100 m apart, 20 to 120 m tall (the 100 m and taller ones red);
 * in the middle, across the corner of four tiles, a red courtyard building (80 m square, 30 m hole, 100 m); a blue
 * glass tower east (layer `building-glass`, translucent) and a raised block west (base 40 m, roof 60 m).
 */
export const BUILDINGS: FixtureBuilding[] = [
  ...Array.from({ length: 25 }, (_unused, index): FixtureBuilding | null => {
    const column = index % 5
    const row = Math.floor(index / 5)

    if (column === 2 && row === 2) return null

    const height = 20 + ((column * 7 + row * 13) % 6) * 20

    return {
      rings: [rectangle((column - 2) * 100, (row - 2) * 100, 40, 40)],
      properties: { height, base: 0, color: height >= 100 ? '#d03030' : '#c8b89a', kind: 'block' },
    }
  }).filter(building => building !== null),
  { rings: [rectangle(0, 0, 80, 80), rectangle(0, 0, 30, 30).reverse()], properties: { height: 100, base: 0, color: '#d03030', kind: 'courtyard' } },
  { rings: [rectangle(320, 0, 60, 40)], properties: { height: 150, base: 0, color: '#2050e0', kind: 'glass' } },
  { rings: [rectangle(-320, 0, 60, 40)], properties: { height: 60, base: 40, color: '#c8b89a', kind: 'raised' } },
]
