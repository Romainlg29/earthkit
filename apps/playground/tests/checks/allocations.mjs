import { BASE, collectErrors, results, session, waitForSettledMap } from './harness.mjs'

/** Frames before the measurement, so V8 has compiled the frame loop: unoptimised code boxes numbers optimised code does not. */
const WARMUP_FRAMES = 900
const MEASURED_FRAMES = 300

/**
 * three.js's matrix methods and its uniform writers: little garbage (the ranges to upload) unless V8 stores their arrays with
 * boxed numbers. V8 charges what an inlined function allocates to its caller, so all from `Bindings._update` down are here.
 */
const MATRIX_AND_UNIFORM_WRITERS = new Set([
  '_update',
  'addUniformUpdateRange',
  'compose',
  'copy',
  'decompose',
  'getNormalMatrix',
  'invert',
  'multiplyMatrices',
  'setFromMatrix4',
  'setArray',
  'updateByType',
  'updateColor',
  'updateMatrix3',
  'updateMatrix4',
  'updateNumber',
  'updateVector2',
  'updateVector3',
  'updateVector4',
])

/** Bytes per frame in a sampling heap profile: all of them, in the matrix and uniform writers, in this repository's packages, and the largest functions. */
const summarise = (profile, frames) => {
  const byFunction = new Map()
  let total = 0
  let writers = 0
  let packages = 0
  let three = 0

  const visit = (node, caller) => {
    const { functionName, url, lineNumber } = node.callFrame
    const file = url.replace(/\?.*$/, '')

    total += node.selfSize
    if (file.includes('/packages/')) packages += node.selfSize

    if (/\/three\.[^/]*\.js$/.test(file)) {
      three += node.selfSize
      // `Bindings._update` calls the uniform groups' `update`; three's other `update`s allocate for reasons of their own.
      if (MATRIX_AND_UNIFORM_WRITERS.has(functionName) || (functionName === 'update' && caller === '_update')) writers += node.selfSize
    }

    const name = `${functionName || '(anonymous)'} ${file.split('/').at(-1)}:${lineNumber + 1}`

    byFunction.set(name, (byFunction.get(name) ?? 0) + node.selfSize)
    for (const child of node.children) visit(child, functionName)
  }

  visit(profile.head, '')
  const perFrame = bytes => Math.round(bytes / frames)
  const largest = [...byFunction].toSorted((first, second) => second[1] - first[1]).slice(0, 25)

  return {
    bytesPerFrame: perFrame(total),
    matrixAndUniformBytesPerFrame: perFrame(writers),
    threeBytesPerFrame: perFrame(three),
    packageBytesPerFrame: perFrame(packages),
    largest: largest.map(([name, bytes]) => `${perFrame(bytes)} ${name}`),
  }
}

/**
 * What a frame allocates on the main thread, at rest or with the camera turning, from V8's sampling heap profiler. The GPU's
 * work is dropped (`submit` does nothing), so the CPU rasteriser does not hold the frames back.
 */
export const frameAllocations = async (name, query, { moving }) => {
  const page = await session.browser.newPage({ viewport: { width: 480, height: 320 } })
  const errors = collectErrors(page)

  await page.goto(`${BASE}/?fixtures&stats=0&atmosphereBudget=Infinity${query}`)
  await waitForSettledMap(page)
  await page.evaluate(moving => {
    window.framesDrawn = 0
    GPUQueue.prototype.submit = () => {}
    const frame = () => {
      window.framesDrawn++
      if (moving) window.camera.rotateZ(Math.sin(window.framesDrawn / 10) * 0.004)

      window.earth.requestFrame()
      requestAnimationFrame(frame)
    }

    frame()
  }, moving)

  const framesDrawn = count => page.waitForFunction(target => window.framesDrawn >= target, count, { timeout: 120_000, polling: 200 })
  const client = await page.context().newCDPSession(page)

  await framesDrawn(WARMUP_FRAMES)
  const first = await page.evaluate(() => window.framesDrawn)

  await client.send('HeapProfiler.startSampling', { samplingInterval: 1024, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true })
  await framesDrawn(first + MEASURED_FRAMES)
  const { profile } = await client.send('HeapProfiler.stopSampling')
  const frames = (await page.evaluate(() => window.framesDrawn)) - first

  await page.close()
  results.push({ check: `allocations per frame, ${name}`, frames, ...summarise(profile, frames), errors })
}
