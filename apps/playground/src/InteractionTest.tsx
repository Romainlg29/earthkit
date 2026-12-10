// Interactive waves test (`?test=interaction`): the GPU's eWave step (`WaveInteraction`, @earthkit/water) against its CPU
// reference (`stepInteractionGrid`), with no globe: a pressure patch runs across the square for a few seconds on both, the
// square scrolling once halfway, then the heights are compared. The pressure goes through the class's own upload (its
// heading, its ramp and its widening to the grid) on a stub wave plane. The result lands on `window.interactionTest`.
import { createInteractionGrid, stepInteractionGrid, WAVE_INTERACTION_LENGTH_METERS, type InteractionGrid } from '@earthkit/water/physics'
import { pressureRamp, WaveInteraction } from '@earthkit/water'
import { type WaveSurface } from '@earthkit/water/nodes'
import { useEffect, useState } from 'react'
import type { Vector3 } from 'three'
import { Vector2 } from 'three'
import { WebGPURenderer, type StorageBufferNode } from 'three/webgpu'

const SIZE = 64
const TEXEL_METERS = WAVE_INTERACTION_LENGTH_METERS / SIZE
const STEP_SECONDS = 1 / 30
const STEPS = 120
const SPEED_METERS_PER_SECOND = 6
const HEADING_RADIANS = 0.3
const LENGTH_METERS = 24
/** Narrower than three texels: widened to 1.5 texels each way, its force kept. */
const WIDTH_METERS = 8
const PRESSURE_PASCALS = 3000
/** The square scrolls this many texels east at the step `SCROLL_STEP` (west: the pressure stays clear of the sponge). */
const SCROLL_TEXELS = -16
const SCROLL_STEP = 60

interface InteractionTestResult {
  steps: number
  scrolledTexels: number
  maximumHeightMeters: number
  maximumDifferenceMeters: number
  relativeDifference: number
  error?: string
}

declare global {
  interface Window {
    interactionTest?: InteractionTestResult
  }
}

/** The pressure's centre on the plane at a step, metres east and north of the plane's anchor. */
const pressurePlane = (step: number): Vector2 => {
  const time = step * STEP_SECONDS

  return new Vector2(
    80 + SPEED_METERS_PER_SECOND * time * Math.cos(HEADING_RADIANS),
    WAVE_INTERACTION_LENGTH_METERS / 2 + SPEED_METERS_PER_SECOND * time * Math.sin(HEADING_RADIANS),
  )
}

/** A `WaveInteraction` whose state buffer the test reads. */
class TestInteraction extends WaveInteraction {
  get stateBuffer(): StorageBufferNode<'vec4'> {
    return this.resources!.buffers[0] as unknown as StorageBufferNode<'vec4'>
  }
}

/** Scrolls the CPU grid as the GPU's square does: texel c takes what was at c + texels, still water past the old edge. */
const scrollEast = (grid: InteractionGrid, texels: number): void => {
  for (const field of [grid.height, grid.potential]) {
    const copy = field.slice()

    for (let row = 0; row < SIZE; row++) {
      for (let column = 0; column < SIZE; column++) {
        const source = column + texels

        field[row * SIZE + column] = source >= 0 && source < SIZE ? copy[row * SIZE + source]! : 0
      }
    }
  }
}

const run = async (): Promise<InteractionTestResult> => {
  const renderer = new WebGPURenderer()

  await renderer.init()
  const camera = new Vector2(WAVE_INTERACTION_LENGTH_METERS / 2, WAVE_INTERACTION_LENGTH_METERS / 2)
  let pressureOnPlane = pressurePlane(0)
  // Only what the square reads of the wave plane: the camera, where the pressure lies on it, a plane never laid again.
  const surface = {
    cameraPlane: { value: camera },
    anchorVersion: 0,
    planePosition: (_: Vector3, target: Vector2) => target.copy(pressureOnPlane),
    planeOrigin: () => null,
    planeDirectionToEarth: (direction: Vector3) => direction,
  } as unknown as WaveSurface
  const interaction = new TestInteraction(surface, SIZE)
  const pressure = interaction.createPressure({ lengthMeters: LENGTH_METERS, widthMeters: WIDTH_METERS, pressurePascals: PRESSURE_PASCALS })

  // Clockwise from north, for HEADING_RADIANS from east.
  pressure.setPose({ position: [0, 0], headingDegrees: 90 - (HEADING_RADIANS * 180) / Math.PI })
  // Its kernels compile in the background before its first step: compiled first, so every step runs.
  await interaction.compileAsync(renderer)
  const grid = createInteractionGrid(SIZE)
  const halfWidth = Math.max(WIDTH_METERS / 2, 1.5 * TEXEL_METERS)
  const spread = (LENGTH_METERS * WIDTH_METERS) / (4 * (LENGTH_METERS / 2) * halfWidth)
  let originX = 0

  for (let step = 0; step < STEPS; step++) {
    if (step === SCROLL_STEP) {
      camera.x += SCROLL_TEXELS * TEXEL_METERS
      originX += SCROLL_TEXELS * TEXEL_METERS
      scrollEast(grid, SCROLL_TEXELS)
    }

    pressureOnPlane = pressurePlane(step)
    interaction.update(STEP_SECONDS, renderer, true, camera)
    stepInteractionGrid(grid, STEP_SECONDS, [
      {
        xMeters: pressureOnPlane.x - originX,
        yMeters: pressureOnPlane.y,
        headingRadians: HEADING_RADIANS,
        halfLengthMeters: LENGTH_METERS / 2,
        halfWidthMeters: halfWidth,
        // Aged by the step before it presses, as the class does.
        pressurePascals: PRESSURE_PASCALS * spread * pressureRamp((step + 1) * STEP_SECONDS),
      },
    ])
  }

  const state = new Float32Array(await renderer.getArrayBufferAsync(interaction.stateBuffer.value))
  let maximumHeightMeters = 0
  let maximumDifferenceMeters = 0

  for (let index = 0; index < SIZE * SIZE; index++) {
    maximumHeightMeters = Math.max(maximumHeightMeters, Math.abs(grid.height[index]!))
    maximumDifferenceMeters = Math.max(maximumDifferenceMeters, Math.abs(grid.height[index]! - state[index * 4]!))
  }

  const scrolledTexels = Math.round(interaction.origin.value.x / TEXEL_METERS)

  interaction.dispose()
  void renderer.dispose()

  return { steps: STEPS, scrolledTexels, maximumHeightMeters, maximumDifferenceMeters, relativeDifference: maximumDifferenceMeters / maximumHeightMeters }
}

export const InteractionTest = () => {
  const [result, setResult] = useState<InteractionTestResult | null>(null)

  useEffect(() => {
    void run()
      .catch(error => ({
        steps: 0,
        scrolledTexels: 0,
        maximumHeightMeters: 0,
        maximumDifferenceMeters: Infinity,
        relativeDifference: Infinity,
        error: String(error),
      }))
      .then(value => {
        window.interactionTest = value
        setResult(value)
      })
  }, [])

  return <pre style={{ color: 'white', padding: 16 }}>{result === null ? 'Running…' : JSON.stringify(result, null, 2)}</pre>
}
