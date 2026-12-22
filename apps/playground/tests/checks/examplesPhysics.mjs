import { galleryExample } from './examples.mjs'

const heightsAboveGround = page => page.evaluate(() => window.physicsExample?.heightsAboveGroundMeters() ?? [])

/** Waits until every crate lies within a few crates' height of the drawn ground, and returns the heights. */
const waitForLanding = async page => {
  await page.waitForFunction(
    () => {
      const heights = window.physicsExample?.heightsAboveGroundMeters() ?? []

      return heights.length > 0 && heights.every(height => height !== null && height < 12)
    },
    null,
    { timeout: 120_000, polling: 250 },
  )

  return heightsAboveGround(page)
}

/** `examples/physics`: the crates land on the drawn ground, and ride up on a pad raised under them. */
export const physicsExample = () =>
  galleryExample('physics', '&time=10:00', async page => {
    const landed = await waitForLanding(page)

    await page.getByRole('button', { name: 'Raise the ground' }).click()
    await page.waitForTimeout(3000)
    const raised = await waitForLanding(page)
    const { groundHeightMeters, plugin } = await page.evaluate(() => ({
      groundHeightMeters: window.earth.terrain.sampleElevation((-77.15 * Math.PI) / 180, (0.02 * Math.PI) / 180),
      plugin: window.earth.inspect().plugins['ground-collision'],
    }))

    return { landed, raised, groundHeightMeters, plugin }
  })
