/** Heap growth tolerated over one window of calls, for the engine's own bookkeeping (inline caches, feedback vectors). */
const NOISE_BYTES = 32 * 1024

/** Fewest calls per window, so the allowance above is under 8 bytes per call: a boxed number per call is caught. */
const MINIMUM_ITERATIONS = 5_000

/** Calls between two heap readings. */
const CHUNK_CALLS = 250

/** The same when an allowance is given: `fn` allocates, so collections are frequent and each would hide a long chunk. */
const CHUNK_CALLS_WITH_ALLOWANCE = 20

/** The warm-up: at least this many calls and this long, so V8's optimising compiler has run on `fn` and what it calls. */
const WARMUP_CALLS = 1_000
const WARMUP_MILLISECONDS = 400

/**
 * Windows measured before giving up. Compiled code is installed on the heap while a window runs, so the first window
 * of a large function can read as growth; a function that allocates per call grows in every window.
 */
const WINDOWS = 4

// Node's globals, declared here: the packages do not depend on `@types/node`.
declare const process: { memoryUsage(): { heapUsed: number } }
declare const gc: (() => void) | undefined

const collect = (): number => {
  if (typeof gc !== 'function') {
    throw new Error('expectNoAllocations needs node --expose-gc: run the tests through `vitest run`, whose package config passes it.')
  }

  gc()
  gc()

  return process.memoryUsage().heapUsed
}

/**
 * Calls `fn` `iterations` times in chunks; the heap growth summed over the chunks that grew. Garbage counts until the
 * engine collects, and a collection inside a chunk only hides that chunk's growth, not the others'.
 */
const measure = (fn: () => void, iterations: number, chunkCalls: number): number => {
  let grown = 0

  for (let done = 0; done < iterations; done += chunkCalls) {
    const before = process.memoryUsage().heapUsed

    for (let index = 0; index < chunkCalls; index++) fn()

    const delta = process.memoryUsage().heapUsed - before

    if (delta > 0) grown += delta
  }

  return grown
}

/**
 * Asserts that `fn` allocates nothing per call, so a per-frame path that starts allocating fails CI, not a phone. The
 * heap growth over `iterations` calls is summed after a collection: garbage still counts as growth until the engine collects, and the heap is read every few hundred calls, so a collection hides only its own chunk's growth. At least 5,000 calls run.
 * `allowedBytesPerCall` is for what a library called by `fn` allocates; with it, `iterations` may be fewer.
 *
 * @example
 * ```ts
 * expectNoAllocations(() => placement.place(candidates, 1280, 720), 2_000)
 * ```
 */
export const expectNoAllocations = (fn: () => void, iterations = MINIMUM_ITERATIONS, allowedBytesPerCall = 0): void => {
  const calls = allowedBytesPerCall > 0 ? iterations : Math.max(iterations, MINIMUM_ITERATIONS)
  const warmupEnd = performance.now() + WARMUP_MILLISECONDS

  for (let index = 0; index < WARMUP_CALLS || performance.now() < warmupEnd; index++) fn()

  const chunkCalls = allowedBytesPerCall > 0 ? CHUNK_CALLS_WITH_ALLOWANCE : CHUNK_CALLS
  let grown = 0

  for (let window = 0; window < WINDOWS; window++) {
    collect()
    grown = measure(fn, calls, chunkCalls)
    if (grown <= NOISE_BYTES + allowedBytesPerCall * calls) return
  }

  throw new Error(
    `expected no allocations, but ${calls} calls grew the heap by ${grown} bytes (${(grown / calls).toFixed(1)} per call), in each of ${WINDOWS} windows. Reuse objects and arrays across calls instead of creating them.`,
  )
}
