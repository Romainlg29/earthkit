/**
 * What a promise rejected with, typed as the `Error` it is: a failure passes on what threw unchanged, and an abort
 * its signal's reason (a `DOMException` named `AbortError`, or what was given to `abort`), so callers tell them apart
 * by `name`.
 *
 * @internal
 */
export const asError = (reason: unknown): Error => reason as Error

/** The reason a signal aborted with, passed on unchanged (`asError`). @internal */
export const abortReason = (signal: AbortSignal): Error => asError(signal.reason)
