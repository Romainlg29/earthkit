import { writeFileSync } from 'node:fs'

import { addCross } from './cloudDeck.mjs'
import { cloudsSettled, ready } from './clouds.mjs'
import { OUT, analysePair, open, results } from './harness.mjs'

const FRAMES = 36

// `FRAMES` frames that end at the page's first view, `stepMeters` apart sideways and ahead, turning by `turnDegrees` each with
// the cross of `addCross`, if any, held before the camera, and the last one's picture: read as
// it is drawn, since a WebGPU canvas is blank once shown and a screenshot would draw more frames, at rest.
const flyIn = async (page, stepMeters, turnDegrees = 0) => {
  const picture = await page.evaluate(
    async ({ stepMeters, turnDegrees, frames }) => {
      const { camera, cross, earth } = window
      const { position } = camera
      const Vector = position.constructor
      const up = position.clone().normalize()
      const right = new Vector(0, 0, -1).applyQuaternion(camera.quaternion).cross(up).normalize()
      const course = new Vector().crossVectors(up, right).addScaledVector(right, 0.35).normalize()

      window.endPosition ??= position.clone()
      window.endQuaternion ??= camera.quaternion.clone()
      const turn = camera.quaternion.clone()
      const canvas = document.querySelector('canvas')
      const copy = new OffscreenCanvas(canvas.width, canvas.height)
      const context = copy.getContext('2d')
      const { requestAnimationFrame: request } = window

      window.requestAnimationFrame = callback =>
        request.call(window, time => {
          callback(time)
          context.drawImage(canvas, 0, 0)
        })

      for (let frame = 1; frame <= frames; frame++) {
        position.copy(window.endPosition).addScaledVector(course, (frame - frames) * stepMeters)
        turn.setFromAxisAngle(up, ((frame - frames) * turnDegrees * Math.PI) / 180)
        camera.quaternion.copy(window.endQuaternion).premultiply(turn)
        camera.updateMatrixWorld()
        cross?.quaternion.copy(camera.quaternion)
        cross?.position.copy(position).add(new Vector(0, 0, -60).applyQuaternion(camera.quaternion))
        earth.requestFrame()
        await new Promise(resolve => {
          window.requestAnimationFrame(() => setTimeout(resolve, 0))
        })
      }

      window.requestAnimationFrame = request
      const bytes = new Uint8Array(await (await copy.convertToBlob()).arrayBuffer())

      return Array.from(bytes)
    },
    { stepMeters, turnDegrees, frames: FRAMES },
  )

  return Buffer.from(picture)
}

/**
 * Clouds seen in flight (`clouds/motion`), from among cumulus, 9 m a frame: their edges are as sharp as at rest, as each
 * pixel follows its cloud from frame to frame.
 */
export const cloudsInMotion = async () => {
  const query = '/?fixtures&example=clouds&details=0&date=2026-06-21T18:00:00Z&cloudType=cumulus&cloudQuality=high'
  const { page, errors } = await open(`${query}&camera=-75.06,-3.02,1407,10,76,9`, { width: 480, height: 300 })

  await ready(page)
  await page.evaluate(() =>
    window.clouds.setSettings({ ...window.clouds.settings, windMetersPerSecond: 0, coverage: 0.35, altitudeMeters: 1000, thicknessMeters: 1500 }),
  )
  await cloudsSettled(page)
  // Twice: the tiles and the clouds' shadow around the course settle over the first.
  await flyIn(page, 9)
  const moving = await flyIn(page, 9)
  const still = await flyIn(page, 0)

  writeFileSync(new URL('clouds-motion.png', OUT), moving)
  writeFileSync(new URL('clouds-motion-still.png', OUT), still)
  const changed = await analysePair(
    page,
    still,
    moving,
    `
    let changed = 0
    for (let i = 0; i < firstPixels.length; i += 4) if (Math.abs(secondPixels[i + 1] - firstPixels[i + 1]) > 12) changed++
    return changed
  `,
  )

  // Turning with a black cross held in front of the clouds: none of them shows on it.
  await addCross(page)
  await flyIn(page, 0, 3)
  const turning = await flyIn(page, 0, 3)
  const crossStill = await flyIn(page, 0)

  writeFileSync(new URL('clouds-motion-cross.png', OUT), turning)
  const onCross = await analysePair(
    page,
    crossStill,
    turning,
    `
    let crossPixels = 0, cloudOnCross = 0
    for (let i = 0; i < firstPixels.length; i += 4) {
      if (firstPixels[i + 1] >= 12) continue
      crossPixels++
      if (secondPixels[i + 1] > 20) cloudOnCross++
    }
    return { crossPixels, cloudOnCross }
  `,
  )

  await page.close()
  results.push({ check: 'clouds, in motion', changed, ...onCross, errors })
}
