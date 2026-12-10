/** Heap growth tolerated over one window of calls, for the engine's own bookkeeping (inline caches, feedback vectors). */
const NOISE_BYTES = 32 * 1024

/** The warm-up: at least this many calls and this long, so V8's optimising compiler has run on `fn` and what it calls. */
const WARMUP_CALLS = 1_000
const WARMUP_MILLISECONDS = 150

/**
 * Windows measured before giving up. Compiled code is installed on the heap while a window runs, so the first window
 * of a large function can read as growth; a function that allocates per call grows in every window.
 */
const WINDOWS = 4

// Node's globals, declared here: the packages do not depend on `@types/node`.
declare const process: { memoryUsage(): { heapUsed: number } }
declare const gc: (() => void) | undefined

function collect(): number {
  if (typeof gc !== 'function') throw new Error('expectNoAllocations needs node --expose-gc: run the tests through `vitest run`, whose package config passes it.')
  gc()
  gc()
  return process.memoryUsage().heapUsed
}

/** Calls `fn` `iterations` times; the bytes the heap grew and how many collections ran meanwhile. */
function measure(fn: () => void, iterations: number, observer: PerformanceObserver): { grown: number; collections: number } {
  const before = collect()
  observer.takeRecords()
  for (let index = 0; index < iterations; index++) fn()
  const after = process.memoryUsage().heapUsed
  return { grown: after - before, collections: observer.takeRecords().length }
}

/**
 * Asserts that `fn` allocates nothing per call, so a per-frame path that starts allocating fails CI, not a phone. The
 * heap is measured after a collection, then after `iterations` calls with no collection in between: garbage still
 * counts as growth until the engine collects, and a collection during the calls (which also hides growth) fails the
 * window on its own. Use enough iterations that a single small object per call adds up past the noise allowance.
 *
 * @example
 * ```ts
 * expectNoAllocations(() => placement.place(candidates, 1280, 720), 2_000)
 * ```
 */
export function expectNoAllocations(fn: () => void, iterations = 10_000): void {
  const warmupEnd = performance.now() + WARMUP_MILLISECONDS
  for (let index = 0; index < WARMUP_CALLS || performance.now() < warmupEnd; index++) fn()
  const observer = new PerformanceObserver(() => {})
  observer.observe({ entryTypes: ['gc'] })
  try {
    let result = measure(fn, iterations, observer)
    for (let window = 1; window < WINDOWS && (result.grown > NOISE_BYTES || result.collections > 0); window++) result = measure(fn, iterations, observer)
    if (result.grown > NOISE_BYTES || result.collections > 0) {
      throw new Error(
        `expected no allocations, but ${iterations} calls grew the heap by ${result.grown} bytes (${(result.grown / iterations).toFixed(1)} per call) and triggered ${result.collections} garbage collections, in each of ${WINDOWS} windows. Reuse objects and arrays across calls instead of creating them.`,
      )
    }
  } finally {
    observer.disconnect()
  }
}
