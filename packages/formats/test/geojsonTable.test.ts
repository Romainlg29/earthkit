import { ShapeTable } from '@earthkit/globe/vector'
import { expect, it, vi } from 'vitest'

import { answerTableRequest, type TableReply, type TableRequest } from '../src/buildTable.js'
import { readGeoJsonTable } from '../src/geojson-table.js'

class TableWorker {
  onmessage: ((event: MessageEvent<TableReply>) => void) | null = null
  readonly terminate = vi.fn()
  readonly createWorker = () => this as unknown as Worker

  postMessage(request: TableRequest): void {
    void answerTableRequest(request, (reply, transfer) => {
      const data = structuredClone(reply, { transfer })

      queueMicrotask(() => this.onmessage?.({ data } as MessageEvent<TableReply>))
    })
  }
}

const feature = (id: number) => ({
  type: 'Feature' as const,
  id,
  properties: { name: `site ${id}` },
  geometry: { type: 'Point' as const, coordinates: [14.123456789, 50, 245.25] },
})
const lines = new Blob([[feature(1), feature(2), { ...feature(3), geometry: null }].map(value => JSON.stringify(value)).join('\n')])

it.each(['worker', 'page'])('gives a table with the ids, properties and heights of a line-delimited file from the %s', async mode => {
  const worker = new TableWorker()
  const { data, layers, warnings } = await readGeoJsonTable(lines, { createWorker: mode === 'page' ? null : worker.createWorker, precision: 'full' })

  expect(data).toBeInstanceOf(ShapeTable)
  expect(data.length).toBe(3)
  expect(data.getFeature(1)).toEqual(feature(2))
  expect(data.getFeature(2).geometry).toBeNull()
  expect(layers).toEqual([])
  expect(warnings).toEqual([expect.stringMatching(/1 feature has no geometry/)])
  expect(worker.terminate).toHaveBeenCalledTimes(mode === 'page' ? 0 : 1)
})

it('rounds to a centimetre by default', async () => {
  const { data } = await readGeoJsonTable(lines, { createWorker: null })

  expect(data.precision).toBe('centimeter')
  expect((data.getFeature(0).geometry as unknown as { coordinates: number[] }).coordinates).toEqual([14.1234568, 50, 245.25])
})

it.each([
  ['a malformed line', `${JSON.stringify(feature(1))}\n{"type":`, /line 2/],
  ['a projected file', '{"type":"Point","coordinates":[1,2],"crs":"EPSG:3857"}', /Reproject/],
  ['a GeometryCollection', '{"type":"GeometryCollection","geometries":[]}', /GeometryCollection/],
])('rejects %s and ends the worker', async (_kind, text, message) => {
  const worker = new TableWorker()

  await expect(readGeoJsonTable(new Blob([text]), { createWorker: worker.createWorker })).rejects.toThrow(message)
  expect(worker.terminate).toHaveBeenCalledTimes(1)
})

it('ends the worker when the read is aborted', async () => {
  const controller = new AbortController()
  const worker = new TableWorker()
  const pending = readGeoJsonTable(lines, { createWorker: worker.createWorker, signal: controller.signal })

  controller.abort()
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  expect(worker.terminate).toHaveBeenCalledTimes(1)
})
