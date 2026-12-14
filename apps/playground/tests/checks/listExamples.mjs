import { galleryExample, loadingExample, manyImageryLayers } from './examples.mjs'
import { analyse } from './harness.mjs'

export const LIST_EXAMPLES = [
  ['examples/earth', () => galleryExample('earth')],
  [
    'examples/performance',
    () =>
      galleryExample('performance', '', async page => {
        await page.waitForFunction(() => window.performanceSample?.framesPerSecond > 0 && window.performanceSample.drawCalls > 0, null, {
          timeout: 60_000,
          polling: 250,
        })
        const sample = await page.evaluate(() => window.performanceSample)
        const panel = await page.locator('.example-detail').innerText()

        return { sample, panel }
      }),
  ],
  ['examples/city', () => galleryExample('city')],
  [
    'examples/labels',
    () =>
      galleryExample('labels', '', async (page, idle) => {
        await page.getByRole('button', { name: 'Vertical Japanese and Chinese' }).click()
        await page.waitForTimeout(500)
        await idle()
        await page.waitForTimeout(1500)
        // A vertical label is taller than wide.
        const tokyo = await page.evaluate(() => window.earth.terrain.getScreenLabels().find(label => label.text === '東京都庁'))

        return { verticalLabel: tokyo === undefined ? null : { width: tokyo.box[2] - tokyo.box[0], height: tokyo.box[3] - tokyo.box[1] } }
      }),
  ],
  [
    'examples/geojson',
    () =>
      galleryExample('geojson', '&camera=84.5,28.3,0,400000,0,-90', async page => {
        // Manaslu stands alone at this zoom, at the centre, clear of the sidebar: a click on it opens its popup.
        const point = await page.evaluate(() => window.earth.project([84.5597, 28.5494]))

        await page.mouse.click(point.xPixels, point.yPixels)
        await page.waitForTimeout(1000)

        return { popup: await page.evaluate(() => document.querySelector('[role=dialog]')?.textContent ?? null) }
      }),
  ],
  [
    'examples/camera',
    () =>
      galleryExample('camera', '', async (page, idle) => {
        const settled = () => page.waitForFunction(() => !window.earth.camera.animating, null, { timeout: 120_000, polling: 200 })
        const onScreen = positions =>
          page.evaluate(
            list =>
              list.every(position => {
                const { xPixels, yPixels, visible } = window.earth.project(position)

                return visible && xPixels >= 0 && yPixels >= 0 && xPixels <= innerWidth && yPixels <= innerHeight
              }),
            positions,
          )

        await page.getByRole('button', { name: 'Frame the summits' }).click()
        await settled()
        const summits = [
          [6.8652, 45.8326],
          [7.6586, 45.9763],
          [7.2992, 45.9375],
          [7.6122, 46.0342],
          [7.2664, 45.5181],
        ]
        const framed = await onScreen(summits)

        // Followed: after the flight the moving marker stays at the centre of the screen.
        await page.getByRole('button', { name: 'Follow the paraglider' }).click()
        await settled()
        await page.waitForTimeout(1500)
        const follow = await page.evaluate(() => {
          const marker = document.querySelector('[aria-label="Paraglider"]').getBoundingClientRect()

          return {
            mode: window.earth.camera.trackingMode,
            offsetPixels: Math.hypot(marker.x + marker.width / 2 - innerWidth / 2, marker.y + marker.height / 2 - innerHeight / 2),
          }
        })

        // A drag ends it (right of the card).
        await page.mouse.move(560, 420)
        await page.mouse.down()
        await page.mouse.move(620, 440, { steps: 5 })
        await page.mouse.up()
        follow.afterDrag = await page.evaluate(() => window.earth.camera.trackingMode)

        // Orbiting: the heading turns while the centre stays on Mont Blanc.
        await page.getByRole('button', { name: 'Orbit Mont Blanc' }).click()
        await settled()
        const before = await page.evaluate(() => window.earth.camera.getView())

        await page.waitForTimeout(2500)
        const after = await page.evaluate(() => window.earth.camera.getView())
        const orbit = {
          turnedDegrees: ((((after.headingDegrees - before.headingDegrees) % 360) + 540) % 360) - 180,
          centreMovedDegrees: Math.hypot(after.center[0] - 6.8652, after.center[1] - 45.8326),
        }

        await page.evaluate(() => window.earth.camera.stop())

        // Limited: a jump out to the whole globe stops at zoom 7, inside the Alps.
        await page.getByRole('button', { name: 'Keep to the Alps' }).click()
        await page.evaluate(() => window.earth.camera.jumpTo({ center: [20, 50], zoom: 3, pitchDegrees: -90 }))
        await page.waitForTimeout(500)
        const limited = await page.evaluate(() => window.earth.camera.getView())

        await idle()

        return { framed, follow, orbit, limited: { zoom: limited.zoom, longitudeDegrees: limited.center[0], latitudeDegrees: limited.center[1] } }
      }),
  ],
  ['examples/heatmap', () => galleryExample('heatmap')],
  ['examples/loading', () => loadingExample()],
  [
    'examples/terrain',
    () =>
      galleryExample('terrain', '&camera=-77.15,0.02,0,30000,20,-30', async (page, idle) => {
        await page.getByRole('slider', { name: 'Exaggeration' }).fill('3')
        await page.getByRole('button', { name: 'Map and hillshade' }).click()
        await page.waitForTimeout(500)
        await idle()
        const exaggeration = await page.evaluate(() => window.earth.terrain.exaggeration)

        // No layers: the terrain material colours the ground by elevation, slope and aspect.
        await page.getByRole('button', { name: 'Stylised, no layers' }).click()
        await page.waitForTimeout(500)
        await idle()
        await page.waitForTimeout(1500)
        const stylized = await analyse(
          page,
          await page.screenshot(),
          `
      // Low ground between the fixture hills: green below 1200 m, earthy hilltops above.
      let green = 0, earth = 0, ground = 0
      for (let i = 0; i < px.length; i += 4) {
        const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
        if (r + g + b < 60) continue // sky
        ground++
        if (g > r + 8 && g > b + 15) green++
        else if (r > g && g > b && r - b > 30) earth++
      }
      return { green: green / ground, earth: earth / ground }
    `,
        )

        // Another preset is another material factory: the tiles reload with it.
        await page.getByRole('button', { name: 'monochrome' }).click()
        await page.waitForTimeout(500)
        await idle()
        await page.waitForTimeout(1500)
        const card = await page.evaluate(() => document.querySelector('.example-card').getBoundingClientRect().toJSON())
        const monochrome = await analyse(
          page,
          await page.screenshot(),
          `
      let grey = 0, ground = 0
      for (let i = 0; i < px.length; i += 4) {
        const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
        const x = (i / 4) % width, y = Math.floor(i / 4 / width)
        if (r + g + b < 60 || (x < ${card.right} && y < ${card.bottom})) continue // sky, the example's card
        ground++
        if (Math.max(r, g, b) - Math.min(r, g, b) < 12) grey++
      }
      return { grey: grey / ground }
    `,
        )

        return { exaggeration, stylized, monochrome }
      }),
  ],
  ['imagery/many-layers', () => manyImageryLayers()],
  [
    'examples/overlay',
    () =>
      galleryExample('overlay', '', async (page, idle) => {
        const radarShare = async () => {
          await idle()
          await page.waitForTimeout(1000)
          const card = await page.evaluate(() => document.querySelector('.example-card').getBoundingClientRect().toJSON())

          return analyse(
            page,
            await page.screenshot(),
            `
        // Radar colours over the green fixture imagery, below the card: more red or blue than green. The centre
        // of the rain moves between frames.
        let radar = 0, sumX = 0
        for (let y = Math.floor(height / 3); y < height - 40; y++) {
          for (let x = 0; x < width; x++) {
            if (x < ${card.right} && y < ${card.bottom}) continue // the example's card
            const i = (y * width + x) * 4
            if (px[i] > px[i + 1] + 15 || px[i + 2] > px[i + 1] + 15) { radar++; sumX += x }
          }
        }
        return { share: radar / (width * height), centreX: radar === 0 ? null : sumX / radar }
      `,
          )
        }
        const shown = await radarShare()

        await page.getByRole('button', { name: 'Play' }).click()
        await page.waitForTimeout(2000)
        await page.getByRole('button', { name: 'Pause' }).click()
        const played = await radarShare()

        await page.getByRole('slider', { name: 'Opacity' }).fill('0')
        const hidden = await radarShare()

        return { radar: { shown, played, hidden } }
      }),
  ],
]
