import { parquetHeader } from 'hyparquet/src/column.js'
import type { AsyncBuffer, RowGroup } from 'hyparquet'

/** What the read columns of one row group may inflate to. */
const MOST_GROUP_BYTES = 1024 ** 3
/** Far past any real page. */
const MOST_PAGE_VALUES = 2 ** 24

const damaged = (): Error => new Error('a page header is damaged.')

const isCount = (value: unknown, most = Number.MAX_SAFE_INTEGER): boolean => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= most

type Header = ReturnType<typeof parquetHeader>

// hyparquet loops without end on a page whose lengths are missing or negative
const checkHeader = (header: Header): void => {
  const page = header.data_page_header ?? header.data_page_header_v2 ?? header.dictionary_page_header

  if (!isCount(header.compressed_page_size) || !isCount(header.uncompressed_page_size)) throw damaged()

  if (page !== undefined && !isCount(page.num_values, MOST_PAGE_VALUES)) throw damaged()

  const levels = header.data_page_header_v2

  if (levels === undefined) return

  const { num_nulls: nulls, num_rows: rows, definition_levels_byte_length: definitions, repetition_levels_byte_length: repetitions } = levels

  if (![nulls, rows, definitions, repetitions].every(value => isCount(value)) || definitions + repetitions > header.compressed_page_size) throw damaged()
}

/** The bytes a column chunk's pages declare they inflate to. */
const chunkBytes = async (file: AsyncBuffer, start: number, length: number): Promise<number> => {
  if (!isCount(start) || !isCount(length) || start + length > file.byteLength) throw new Error('a column ends past the end of the file.')

  const view = new DataView(await file.slice(start, start + length))
  const reader = { view, offset: 0 }
  let bytes = 0

  while (reader.offset < view.byteLength - 1) {
    const header = parquetHeader(reader)

    checkHeader(header)
    bytes += header.uncompressed_page_size
    reader.offset += header.compressed_page_size
  }

  return bytes
}

/**
 * Walks the page headers of the columns to be read, before they are decoded: a damaged one is refused, and so is a group
 * that would inflate past what a browser holds, whatever its footer says.
 * @internal
 */
export const checkPages = async (file: AsyncBuffer, group: RowGroup, names: Set<string>): Promise<void> => {
  let bytes = 0

  for (const { meta_data: chunk } of group.columns) {
    if (chunk === undefined || !names.has(chunk.path_in_schema[0]!)) continue

    const start = Number(Number(chunk.dictionary_page_offset ?? 0) > 0 ? chunk.dictionary_page_offset : chunk.data_page_offset)

    bytes += await chunkBytes(file, start, Number(chunk.total_compressed_size))
    if (bytes > MOST_GROUP_BYTES) throw new Error('a row group is too large to read in a browser. Write the file with smaller row groups.')
  }
}
