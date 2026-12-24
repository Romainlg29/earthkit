import { writeFileSync } from 'node:fs'

import { OUT, analyse, open, results, waitForSettledMap } from './harness.mjs'

const waitForLabelsToSettle = async page => {
  let previous = ''

  for (let attempt = 0; attempt < 40; attempt++) {
    await page.waitForTimeout(1000)
    const state = await page.evaluate(() => {
      const symbols = window.earth.inspect().terrain.symbols ?? { labelsShown: 0, elevationsPending: 0, tilesRequested: 0, tilesDrawn: 0 }

      return JSON.stringify([
        symbols.labelsShown,
        symbols.elevationsPending,
        symbols.tilesRequested,
        symbols.tilesDrawn,
        window.earth.terrain.getScreenLabels().filter(label => label.opacity < 1).length,
      ])
    })

    if (state === previous && JSON.parse(state)[1] === 0 && JSON.parse(state)[4] === 0) break

    previous = state
  }
}

const readScreenLabelFacts = async page => {
  const result = await page.evaluate(() => {
    const symbols = window.earth.inspect().terrain.symbols
    const labels = window.earth.terrain.getScreenLabels()
    const width = window.innerWidth
    const height = window.innerHeight
    const colliding = labels.filter(label => !label.ignorePlacement && !label.allowOverlap)
    // Road names collide glyph by glyph; a pixel of slack: boxes that touch are not an overlap.
    const meets = (first, second) => first[0] < second[2] - 1 && second[0] < first[2] - 1 && first[1] < second[3] - 1 && second[1] < first[3] - 1
    let overlaps = 0

    for (let i = 0; i < colliding.length; i++) {
      for (let j = i + 1; j < colliding.length; j++) {
        const [first, second] = [colliding[i].collisionBoxes ?? [colliding[i].box], colliding[j].collisionBoxes ?? [colliding[j].box]]

        if (first.some(boxA => second.some(boxB => meets(boxA, boxB)))) overlaps++
      }
    }

    // Road names read left to right: no glyph turned past a quarter turn from the horizontal, beyond the slack
    // that keeps a name on a vertical road from turning back and forth (a tenth of its length, about 6°).
    const roads = labels.filter(label => label.glyphAnglesRadians !== null)
    const upsideDown = roads.filter(label => label.glyphAnglesRadians.some(angle => Math.cos(angle) < -0.2)).length
    let duplicates = 0

    for (let i = 0; i < labels.length; i++) {
      for (let j = i + 1; j < labels.length; j++) {
        if (labels[i].text === labels[j].text && Math.hypot(labels[i].xPixels - labels[j].xPixels, labels[i].yPixels - labels[j].yPixels) < 24) duplicates++
      }
    }

    // Box height (text size plus padding) of the towns nearest the centre of the screen.
    const central = labels
      .filter(label => label.text.startsWith('Town') && Math.hypot(label.xPixels - width / 2, label.yPixels - height / 2) < 150)
      .map(label => label.box[3] - label.box[1])
      .sort((left, right) => left - right)

    return {
      labelsShown: labels.length,
      towns: labels.filter(label => label.text.startsWith('Town')).length,
      // Variable anchors: a town whose box is no longer centred on its point.
      townsBesideTheirPoint: labels.filter(
        label =>
          label.text.startsWith('Town') &&
          Math.abs((label.box[0] + label.box[2]) / 2 - label.xPixels) + Math.abs((label.box[1] + label.box[3]) / 2 - label.yPixels) > 4,
      ).length,
      roadNames: roads.length,
      // Places: an icon's box and its text's (collisionBoxes of 2), the icon at the point.
      iconLabels: labels.filter(label => label.glyphAnglesRadians === null && label.collisionBoxes?.length === 2).length,
      roadNamesUpsideDown: upsideDown,
      overlaps,
      duplicates,
      centralBoxHeightPixels: central.length > 0 ? +central[Math.floor(central.length / 2)].toFixed(1) : null,
      onScreen: labels.every(label => label.box[2] > 0 && label.box[0] < width && label.box[3] > 0 && label.box[1] < height),
      inspection: symbols,
    }
  })

  return result
}

/**
 * Screen-space labels (`?map=labels`: a dense grid of towns): no two placed labels overlap, no text repeats at one
 * place, labels near the centre keep their size whatever the pitch, and the draped mode draws none on the screen.
 * `map` 'vector' is the plain fixture style, where road names show.
 */
export const screenSymbols = async (name, query, map = 'labels') => {
  const { page, errors } = await open(`/?fixtures&stats=0&atmosphereBudget=Infinity&map=${map}${query}`)

  await waitForSettledMap(page)
  // Labels settle: tiles loaded, heights read, no fade running.
  await waitForLabelsToSettle(page)

  const png = await page.screenshot()

  writeFileSync(new URL(`map-labels-${name.replaceAll(/[^a-z0-9]+/gi, '-')}.png`, OUT), png)
  const result = await readScreenLabelFacts(page)

  // A feature query at a label shown on the screen answers its town (labels facing the viewer hit by their box).
  result.queryAtLabel = await page.evaluate(async () => {
    const label = window.earth.terrain.getScreenLabels().find(screenLabel => screenLabel.text.startsWith('Town'))

    if (label === undefined) return null

    const features = await window.earth.queryRenderedFeatures({ xPixels: label.xPixels, yPixels: label.yPixels }, { layers: ['town-label'] })

    return { text: label.text, names: features.map(feature => feature.properties.name) }
  })
  // Dark text with a white halo: pixels of the text colour (#4a3b22) on the lit ground.
  const stats = await analyse(
    page,
    png,
    `
    let text = 0
    for (let i = 0; i < px.length; i += 4) {
      const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
      if (r < 110 && r > g && g > b && r - b > 15 && r - b < 60) text++
    }
    // The pin's red and the summit's blue SDF disc.
    let red = 0, blue = 0
    for (let i = 0; i < px.length; i += 4) {
      const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
      if (r > 150 && g < 80 && b < 80) red++
      if (b > 150 && r < 80 && g < 120) blue++
    }
    return { textShare: +(text / (px.length / 4)).toFixed(4), redPixels: red, bluePixels: blue }
  `,
  )

  await page.close()
  results.push({ check: `screen-space labels, ${name}`, ...result, ...stats, errors })
}

/** Neon green text and magenta outline pixels of the symbol effect example, and the standard town text colour. */
const NEON_PIXELS = `
  let green = 0, magenta = 0, standard = 0
  for (let i = 0; i < px.length; i += 4) {
    const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
    // Thin strokes blend with the ground: green dominates rather than being pure.
    if (g > 200 && g > r + 50 && g > b + 90) green++
    if (r > 180 && b > 140 && g < 110) magenta++
    if (r < 110 && r > g && g > b && r - b > 15 && r - b < 60) standard++
  }
  const share = count => +(count / (px.length / 4)).toFixed(4)
  return { greenShare: share(green), magentaShare: share(magenta), standardShare: share(standard) }
`

/** Labels go on appearing after the first one: counted before they stop, the towns differ from one count to the next. */
const labelsStopAppearing = async page => {
  let previous = -1

  for (let attempt = 0; attempt < 40; attempt++) {
    await page.waitForTimeout(1500)
    const shown = await page.evaluate(() => window.earth.inspect().terrain.symbols?.labelsShown ?? 0)

    if (shown === previous) return

    previous = shown
  }
}

/**
 * The symbol effect example (`src/symbolEffects/`, `?map=labels&neon=late`): the town labels name the `neon` effect in
 * their metadata. Before its plugin is installed they draw the standard look (one warning names the missing effect);
 * installed at runtime, they turn neon with no tile processed again; removed, they are standard again.
 */
export const symbolEffects = async (name, query) => {
  const warnings = []
  // Before the page opens: the first warning comes while it loads.
  const listen = openedPage =>
    openedPage.on('console', message => {
      if (message.type() === 'warning' && message.text().includes('symbol effect')) warnings.push(message.text())
    })
  const { page, errors } = await open(`/?fixtures&stats=0&atmosphere=0&map=labels&neon=late&camera=138.74,35.36,0,40000,0,-30${query}`, undefined, listen)
  const settle = async () => {
    await page.waitForFunction(
      () => {
        const terrain = window.earth?.inspect().terrain

        return (
          terrain &&
          terrain.tilesLoaded > 20 &&
          terrain.tilesDownloading === 0 &&
          terrain.tilesParsing === 0 &&
          terrain.imageryCompositionsPending === 0 &&
          (terrain.symbols?.labelsShown ?? 0) > 0 &&
          terrain.symbols.elevationsPending === 0
        )
      },
      null,
      { timeout: 240_000, polling: 500 },
    )
    await labelsStopAppearing(page)
  }
  const measure = async label => {
    const png = await page.screenshot()

    writeFileSync(new URL(`symbol-effects-${name.replaceAll(' ', '-')}-${label}.png`, OUT), png)
    const stats = await analyse(page, png, NEON_PIXELS)
    const labels = await page.evaluate(() => window.earth.terrain.getScreenLabels().filter(screenLabel => screenLabel.text.startsWith('Town')).length)

    return { ...stats, towns: labels }
  }

  await settle()
  const result = { check: `symbol effects, ${name}`, errors, before: await measure('before') }

  // Tiles processed from here: installing the effect must not process any again.
  await page.evaluate(() => {
    window.__processed = 0
    for (const overlay of window.mapStyleSource.overlays) {
      const backend = overlay.backend // protected, wrapped for the check only
      const processTile = backend.processTile.bind(backend)

      backend.processTile = (...args) => {
        window.__processed++

        return processTile(...args)
      }
    }

    window.earth.addPlugin(window.neonLabelsPlugin)
  })
  await settle()
  result.installed = await measure('installed')
  result.tilesProcessedOnInstall = await page.evaluate(() => window.__processed)
  await page.evaluate(() => window.earth.removePlugin(window.neonLabelsPlugin))
  await settle()
  result.removed = await measure('removed')
  result.warnings = warnings
  await page.close()
  results.push(result)
}

/**
 * Place names in other scripts (`?map=scripts`): every name shows, reported in reading order, with text pixels
 * inside its box. Shaping and order are unit-tested (test/scripts.test.ts); the screenshot shows them drawn.
 */
export const scriptLabels = async (name, query) => {
  const { page, errors } = await open(`/?fixtures&stats=0&atmosphereBudget=Infinity&map=scripts${query}`)

  await page.waitForFunction(
    () => {
      const terrain = window.earth?.inspect()?.terrain

      return terrain && terrain.tilesLoaded > 20 && terrain.tilesDownloading === 0 && terrain.tilesParsing === 0 && terrain.imageryCompositionsPending === 0
    },
    null,
    { timeout: 240_000, polling: 500 },
  )
  let previous = ''

  for (let attempt = 0; attempt < 40; attempt++) {
    await page.waitForTimeout(1000)
    const state = await page.evaluate(() => {
      const symbols = window.earth.inspect().terrain.symbols ?? { labelsShown: 0, elevationsPending: 0 }

      return JSON.stringify([symbols.labelsShown, symbols.elevationsPending, window.earth.terrain.getScreenLabels().filter(label => label.opacity < 1).length])
    })

    if (state === previous && JSON.parse(state)[1] === 0 && JSON.parse(state)[2] === 0) break

    previous = state
  }

  const png = await page.screenshot()

  writeFileSync(new URL(`map-scripts-${name.replaceAll(/[^a-z0-9]+/gi, '-')}.png`, OUT), png)
  const labels = await page.evaluate(() =>
    window.earth.terrain
      .getScreenLabels()
      // Anything outside ASCII, the control characters included
      // oxlint-disable-next-line no-control-regex
      .filter(label => /[^\u0000-\u007F]/.test(label.text))
      .map(label => ({
        text: label.text,
        box: label.box.map(Math.round),
        heightOverWidth: +((label.box[3] - label.box[1]) / (label.box[2] - label.box[0])).toFixed(2),
      })),
  )
  // Text-colour pixels inside each label's box.
  const inBoxes = await analyse(
    page,
    png,
    `
    const boxes = ${JSON.stringify(labels.map(label => label.box))}
    return boxes.map(([left, top, right, bottom]) => {
      let count = 0
      for (let y = Math.max(0, top); y < Math.min(height, bottom); y++) {
        for (let x = Math.max(0, left); x < Math.min(width, right); x++) {
          const i = (y * width + x) * 4
          const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
          if (r < 110 && r > g && g > b && r - b > 15 && r - b < 60) count++
        }
      }
      return count
    })
  `,
  )

  await page.close()
  results.push({
    check: `script labels, ${name}`,
    labels: labels.map((label, index) => ({ ...label, textPixels: inBoxes[index] })),
    errors,
  })
}
