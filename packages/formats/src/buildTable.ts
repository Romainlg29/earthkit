import { ShapeTable, type ShapePrecision, type ShapeTableTransferable } from '@earthkit/globe/vector'
import type { GeoJSON } from 'geojson'

import { messageOf } from './errors.js'
import { RecordReader } from './RecordReader.js'
import { splitBlob } from './splitBlob.js'

/** @internal */
export interface TableRequest {
  file: Blob
  precision: ShapePrecision
}

/** The table, or the error's message.
 * @internal */
export interface TableReply {
  table?: ShapeTableTransferable
  warnings?: string[]
  error?: string
}

/** @internal */
export const tableOf = (reader: RecordReader, precision: ShapePrecision): { table: ShapeTable; warnings: string[] } => {
  const { data, warnings } = reader.finish()

  return { table: ShapeTable.fromGeoJson(data as GeoJSON, { precision }), warnings }
}

/**
 * The worker's side: builds the table there and moves its arrays to the page.
 * @internal
 */
export const answerTableRequest = async ({ file, precision }: TableRequest, post: (reply: TableReply, transfer: ArrayBuffer[]) => void): Promise<void> => {
  try {
    const reader = new RecordReader()

    await splitBlob(file, batch => reader.read(batch))

    const { table, warnings } = tableOf(reader, precision)

    post({ table: table.toTransferable(), warnings }, table.transferables())
  } catch (error) {
    post({ error: messageOf(error) }, [])
  }
}
