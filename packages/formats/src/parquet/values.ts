/** A value as GeoJSON properties can hold it: what `JSON` can write. Binary values are undefined.
 * @internal */
export const jsonValue = (value: unknown): unknown => {
  if (typeof value === 'bigint') return Number.isSafeInteger(Number(value)) ? Number(value) : String(value)

  if (typeof value === 'number') return Number.isFinite(value) ? value : null

  if (value === null || value === undefined) return null

  if (typeof value !== 'object') return value

  if (ArrayBuffer.isView(value)) return undefined

  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString()

  if (Array.isArray(value)) return value.map(item => jsonValue(item))

  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key === '__proto__' ? '_proto_' : key, jsonValue(item)]))
}

/** A date column's value, without a time of day.
 * @internal */
export const dateOf = (days: number): string | null => {
  const date = new Date(days * 86_400_000)

  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10)
}
