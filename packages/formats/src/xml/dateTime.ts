const DATE_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)?$/
/** ISO 8601 as files write it: a date, or a date and time with a space, no seconds or `+0000`. */
const LOOSE_DATE_TIME = /^(\d{4}-\d\d-\d\d)(?:[T ](\d\d:\d\d(?::\d\d(?:\.\d+)?)?)(Z|[+-]\d\d(?::?\d\d)?)?)?$/

/**
 * What `xsd:dateTime` takes, or undefined for anything else. A time without a zone is read as UTC, as GPX's are.
 * @internal
 */
export const dateTimeOf = (time: unknown): string | undefined => {
  if (time instanceof Date) return Number.isFinite(time.getTime()) ? time.toISOString() : undefined

  if (typeof time !== 'string') return undefined

  // A matching shape is not yet a real date
  if (DATE_TIME.test(time)) return Number.isFinite(Date.parse(time)) ? time : undefined

  const [, date, clock = '00:00', zone = 'Z'] = LOOSE_DATE_TIME.exec(time.trim()) ?? []
  const offset = zone === 'Z' ? zone : `${zone.slice(0, 3)}:${zone.slice(3).replace(':', '') || '00'}`
  const milliseconds = Date.parse(`${date}T${clock}${offset}`)

  return Number.isFinite(milliseconds) ? new Date(milliseconds).toISOString() : undefined
}
