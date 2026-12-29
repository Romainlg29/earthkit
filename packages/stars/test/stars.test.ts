import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'

import { Vector3 } from 'three'
import { describe, expect, it, vi } from 'vitest'

import { StarCatalogue } from '../src/StarCatalogue.js'
import { Stars } from '../src/Stars.js'

const ARCSECOND = Math.PI / (180 * 3600)

const shipped = (): StarCatalogue => {
  const bytes = gunzipSync(readFileSync(new URL('../stars.bin.gz', import.meta.url)))

  return StarCatalogue.parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
}

// ERFA's apparent places (scripts/apparent-place-reference.py), in the earth's frame without polar motion.
const PLACES = [
  { number: 2491, name: 'Sirius', date: '2026-12-29T22:00:00Z', direction: [0.8010530112339794, 0.5246172632527815, -0.28825474894637193] },
  { number: 424, name: 'Polaris', date: '2026-12-29T22:00:00Z', direction: [0.010056422669901113, -0.0039018433251476504, 0.9999418202984364] },
  { number: 5340, name: 'Arcturus', date: '2041-06-15T03:30:00Z', direction: [-0.1950916911399611, -0.9253477654255738, 0.3250703694126045] },
  { number: 7001, name: 'Vega', date: '1995-02-01T00:00:00Z', direction: [-0.6643793655655552, 0.4078490733567696, 0.6263059890921806] },
]

describe('the shipped catalogue', () => {
  const catalogue = shipped()

  it('holds the Bright Star Catalogue, brightest first', () => {
    expect(catalogue.count).toBe(9096)
    expect(catalogue.epoch).toBe(2000)
    const sirius = catalogue.findNumber(2491)

    expect(sirius).toBe(0)
    expect(catalogue.magnitudes[sirius]).toBeCloseTo(-1.46, 3)
    expect(catalogue.colorIndices[sirius]).toBeCloseTo(0, 2)
  })
})

describe('Stars', () => {
  const stars = new Stars({ catalogue: shipped() })

  it.each(PLACES)('places $name where ERFA does on $date', ({ number, date, direction }) => {
    stars.update(new Date(date))
    const ours = stars.getApparentDirection(stars.catalogue.findNumber(number), new Vector3())

    // Light deflection by the sun (milliarcseconds this far from it) and our model's few hundredths.
    expect(ours.angleTo(new Vector3(...direction))).toBeLessThan(0.1 * ARCSECOND)
  })

  it('reports what it draws', () => {
    stars.update(new Date('2026-01-01T00:00:00Z'))
    const writes = stars.inspect()

    expect(writes).toMatchObject({ stars: 9096, faintestMagnitude: 100 })
  })

  it('warns once when the date is too far for its fastest stars to stay in their cells', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const far = new Stars({ catalogue: shipped() })

    far.update(new Date('2090-01-01T00:00:00Z'))
    expect(warn).not.toHaveBeenCalled()
    far.update(new Date('2110-01-01T00:00:00Z'))
    far.update(new Date('2120-01-01T00:00:00Z'))
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
    far.dispose()
  })
})
