import { galleryExample } from './examples.mjs'

/**
 * Heights along the runway's axis every 100 m, read from the tiles (`sampleElevation`, what markers clamp to) and by a
 * raycast from the camera (`unproject`, what taps and the controls hit).
 */
const readAlongRunway = page =>
  page.evaluate(() => {
    const { position, runwayHeadingDegrees } = window.terrainEditsExample
    const radians = Math.PI / 180
    const heading = runwayHeadingDegrees * radians
    const reads = []

    for (let along = -500; along <= 500; along += 100) {
      const latitudeDegrees = position[1] + (Math.cos(heading) * along) / 110_574
      const longitudeDegrees = position[0] + (Math.sin(heading) * along) / (111_320 * Math.cos(position[1] * radians))
      const sampled = window.earth.terrain.sampleElevation(longitudeDegrees * radians, latitudeDegrees * radians)
      const screen = window.earth.camera.project([longitudeDegrees, latitudeDegrees, sampled ?? 0])
      const hit = screen.visible ? window.earth.camera.unproject(screen) : null

      reads.push({ sampled, raycast: hit?.[2] ?? null })
    }

    return reads
  })

/** `examples/terrain-edits`: the runway flattened into the slope, a stroke of the lowering brush, and the edits cleared. */
export const terrainEditsExample = () =>
  galleryExample('terrain-edits', '&time=10:00', async (page, idle) => {
    const press = async name => {
      await page.getByRole('button', { name }).click()
      await page.waitForTimeout(500)
      await idle()
    }
    const heightAt = screen => page.evaluate(point => window.earth.camera.unproject(point)?.[2] ?? null, screen)
    const source = await readAlongRunway(page)

    await press('Flatten the runway')
    const flattened = await readAlongRunway(page)
    const runwayHeightMeters = await page.evaluate(() => window.terrainEditsExample.runwayHeightMeters)
    const point = await page.evaluate(() => {
      const canvas = document.querySelector('canvas').getBoundingClientRect()

      return { xPixels: canvas.width / 2 + 120, yPixels: canvas.height / 2 + 120 }
    })
    const before = await heightAt(point)

    await press('Lower the ground')
    await page.mouse.click(point.xPixels, point.yPixels)
    await page.waitForTimeout(500)
    await idle()
    const after = await heightAt(point)

    await press('Clear the edits')

    return { source, flattened, runwayHeightMeters, brush: { before, after }, cleared: await readAlongRunway(page) }
  })
