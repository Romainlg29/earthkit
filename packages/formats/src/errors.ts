/** Long enough for any advice, short enough when the file itself ends up in a message. */
const LONGEST_MESSAGE = 512

/**
 * What is wrong in a file, and where.
 * @internal
 */
export class LocatedError extends Error {
  constructor(line: number, problem: string, featureIndex?: number, cause?: unknown) {
    const place = featureIndex === undefined ? `line ${line}` : `line ${line} (feature ${featureIndex})`

    super(`GeoJSON at ${place}: ${problem.slice(0, LONGEST_MESSAGE)}`, { cause })
  }
}

/** @internal */
export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : 'Could not read the file. Check that the Blob is readable.')
