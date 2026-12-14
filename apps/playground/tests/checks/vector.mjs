import { writeFileSync } from 'node:fs'

import { BASE, OUT, analyse, open, results } from './harness.mjs'

/** A MapLibre style (synthetic vector tiles: water, roads, places) draped through the GPU compositor. */
export const vectorMap = async (name, query) => {
  const { page, errors } = await open(`/?fixtures&stats=0&atmosphere=0&map=vector${query}`)
  const warnings = []

  page.on('console', message => {
    if (message.type() === 'warning') warnings.push(message.text())
  })
  await page.waitForFunction(
    () => {
      const terrain = window.earth?.inspect()?.terrain

      return terrain && terrain.tilesLoaded > 20 && terrain.tilesDownloading === 0 && terrain.tilesParsing === 0 && terrain.imageryCompositionsPending === 0
    },
    null,
    { timeout: 240_000, polling: 500 },
  )
  await page.waitForTimeout(4000) // remaining compositions and fades
  const png = await page.screenshot()

  writeFileSync(new URL(`map-vector-${name}.png`, OUT), png)
  const inspection = await page.evaluate(() => window.earth.inspect())
  const stats = await analyse(
    page,
    png,
    `
    // By hue, since the terrain is lit: water is blue, primary roads orange, land a warm grey.
    let water = 0, road = 0, land = 0, dark = 0
    for (let i = 0; i < px.length; i += 4) {
      const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
      if (b > r * 1.5 && b > g * 1.1 && b > 60) water++
      else if (r > b * 1.6 && r > g * 1.15 && r > 60) road++
      else if (r >= g && g >= b && r - b < 30 && r > 50) land++
      if (r + g + b < 60) dark++
    }
    const n = px.length / 4
    return { waterShare: +(water / n).toFixed(3), primaryRoadShare: +(road / n).toFixed(4), landShare: +(land / n).toFixed(3), darkShare: +(dark / n).toFixed(4) }
  `,
  )

  await page.close()
  results.push({
    check: `vector map style with fixtures, ${name}`,
    ...stats,
    tilesLoaded: inspection.terrain.tilesLoaded,
    imageryTilesCompositedTotal: inspection.terrain.imageryTilesCompositedTotal,
    errors,
    warnings,
  })
}

/** The attribution control: its DOM, its links, its compact mode, and a style's own attribution. */
export const attribution = async () => {
  const read = page =>
    page.evaluate(() => {
      const element = document.querySelector('.earthkit-attribution')
      const button = element?.querySelector('button')
      const text = element?.querySelector('.earthkit-attribution-text')
      const links = [...(element?.querySelectorAll('a') ?? [])].map(link => ({ text: link.textContent, href: link.href, target: link.target, rel: link.rel }))
      const visible = node => node !== null && node !== undefined && node.getBoundingClientRect().width > 0
      const box = element?.getBoundingClientRect()

      return {
        present: element != null,
        text: text?.textContent ?? '',
        links,
        buttonVisible: visible(button),
        textVisible: visible(text),
        earthAttributions: window.earth?.getAttributions() ?? [],
        bottomRight: box ? { right: Math.round(innerWidth - box.right), bottom: Math.round(innerHeight - box.bottom) } : null,
      }
    })
  const waitForControl = (page, needle) =>
    page.waitForFunction(needle => document.querySelector('.earthkit-attribution-text')?.textContent.includes(needle), needle, { timeout: 120_000 })

  // Wide window: full text, no button
  const wide = await open('/?fixtures&stats=0&atmosphere=0', { width: 1000, height: 600 })

  await waitForControl(wide.page, 'OpenStreetMap')
  const wideState = await read(wide.page)

  // Narrow window: compact, the button expands it
  await wide.page.setViewportSize({ width: 400, height: 600 })
  await wide.page.waitForFunction(() => document.querySelector('.earthkit-attribution-toggle')?.getBoundingClientRect().width > 0, null, { timeout: 30_000 })
  const compactState = await read(wide.page)

  await wide.page.click('.earthkit-attribution-toggle')
  const expandedState = await read(wide.page)

  writeFileSync(new URL('attribution-compact-expanded.png', OUT), await wide.page.screenshot())
  await wide.page.close()

  // A style's source attribution arrives once the style has loaded
  const vector = await open('/?fixtures&stats=0&atmosphere=0&map=vector', { width: 1000, height: 600 })

  await waitForControl(vector.page, 'Fixture map')
  const vectorState = await read(vector.page)

  await vector.page.close()

  results.push({
    check: 'attribution control',
    wide: wideState,
    compact: compactState,
    expanded: expandedState,
    vector: vectorState,
    errors: [...wide.errors, ...vector.errors],
  })
}

export const LAKE_COLOURS = `
  // Lakes start blue (the style's colour) and turn pink once their tiles change and are redrawn.
  let blue = 0, pink = 0
  for (let i = 0; i < px.length; i += 4) {
    const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
    if (b > r * 1.5 && b > g * 1.1 && b > 60) blue++
    else if (r > g * 1.8 && b > g * 1.2 && r > 80) pink++
  }
  const n = px.length / 4
  return { blueShare: +(blue / n).toFixed(4), pinkShare: +(pink / n).toFixed(4) }
`

const recolourWater = async (setWaterColor, page, settled) => {
  await setWaterColor('#e0457b')
  // In the same task as the call, so no frame runs between: regions marked, and regions held in total.
  const { pendingAfterCall, regionsHeld } = await page.evaluate(() => {
    window.mapStyleSource.invalidate({ westDegrees: 138.4, southDegrees: 35.3, eastDegrees: 139.1, northDegrees: 35.65 })
    const overlays = [...window.mapStyleSource.overlays] // protected, read for the check only

    return {
      pendingAfterCall: window.earth.inspect().terrain.imageryRecompositionsPending,
      regionsHeld: overlays.reduce((sum, overlay) => sum + overlay.regionTextures.regions.size, 0),
    }
  })
  const during = []
  const startMilliseconds = Date.now()

  while (Date.now() - startMilliseconds < 120_000) {
    const pending = await page.evaluate(() => window.earth.inspect().terrain.imageryRecompositionsPending)
    const shares = await analyse(page, await page.screenshot(), LAKE_COLOURS)

    during.push({ ...shares, pending })
    if (pending === 0) break
  }

  await settled()
  await page.waitForTimeout(1000)

  return { during, pendingAfterCall, regionsHeld }
}

/**
 * `MapStyleSource.invalidate`: the fixture server recolours the lakes, the page invalidates their bounds, and
 * the redrawn regions show the new colour. Screenshots taken while regions redraw must never lose the lakes
 * (no frame of missing texture): every region keeps its old texture until the new one is drawn over it.
 */
export const vectorInvalidate = async () => {
  const setWaterColor = value => fetch(`${BASE}/fixtures/vector-live/water-color?value=${encodeURIComponent(value)}`)

  await setWaterColor('')
  const { page, errors } = await open('/?fixtures&stats=0&atmosphere=0&map=vector&test=invalidate')
  const settled = () =>
    page.waitForFunction(
      () => {
        const terrain = window.earth?.inspect()?.terrain

        return (
          terrain &&
          terrain.tilesLoaded > 20 &&
          terrain.tilesDownloading === 0 &&
          terrain.tilesParsing === 0 &&
          terrain.imageryCompositionsPending === 0 &&
          terrain.imageryRecompositionsPending === 0
        )
      },
      null,
      { timeout: 240_000, polling: 200 },
    )

  await settled()
  await page.waitForTimeout(4000) // remaining compositions and fades
  const beforePng = await page.screenshot()

  writeFileSync(new URL('map-vector-invalidate-before.png', OUT), beforePng)
  const before = await analyse(page, beforePng, LAKE_COLOURS)
  const composedBefore = await page.evaluate(() => window.earth.inspect().terrain.imageryTilesCompositedTotal)

  const { during, pendingAfterCall, regionsHeld } = await recolourWater(setWaterColor, page, settled)
  const afterPng = await page.screenshot()

  writeFileSync(new URL('map-vector-invalidate-after.png', OUT), afterPng)
  const after = await analyse(page, afterPng, LAKE_COLOURS)
  const composedAfter = await page.evaluate(() => window.earth.inspect().terrain.imageryTilesCompositedTotal)

  await page.close()
  await setWaterColor('')
  const lakeShares = during.map(frame => frame.blueShare + frame.pinkShare)

  results.push({
    check: 'vector map style with fixtures, invalidate',
    before,
    after,
    pendingAfterCall,
    regionsHeld,
    framesDuringRedraw: during.length,
    minimumLakeShareDuringRedraw: Math.min(...lakeShares),
    regionsRedrawn: composedAfter - composedBefore,
    errors,
  })
}
