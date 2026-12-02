// Interactive waves test (`?test=interaction`): the GPU's eWave step (`WaveInteraction`, @earthkit/water) against its CPU
// reference (`stepInteractionGrid`), with no globe: a pressure patch runs across a still square for a few seconds on both,
// then the heights are compared. The result lands on `window.interactionTest`.
import { createInteractionGrid, stepInteractionGrid, WAVE_INTERACTION_LENGTH_METERS, WAVE_INTERACTION_WATER_DENSITY, WaveInteraction, type InteractionPressure, type WaveSurface } from '@earthkit/water'
import { useEffect, useState } from 'react'
import { Vector2, Vector3 } from 'three'
import { WebGPURenderer, type StorageBufferNode } from 'three/webgpu'

const SIZE = 64
const STEP_SECONDS = 1 / 30
const STEPS = 120
const SPEED_METERS_PER_SECOND = 6

interface InteractionTestResult {
  steps: number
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

/** The pressure at a step: east across the square's middle, pressing in over the first second. */
function pressureAt(step: number): InteractionPressure {
  const time = step * STEP_SECONDS
  return {
    xMeters: 80 + SPEED_METERS_PER_SECOND * time,
    yMeters: WAVE_INTERACTION_LENGTH_METERS / 2,
    headingRadians: 0.3,
    halfLengthMeters: 12,
    halfWidthMeters: 6,
    pressurePascals: 3000 * Math.min(time, 1),
  }
}

/** A `WaveInteraction` fed one pressure in the square's own metres, its state buffer exposed. */
class TestInteraction extends WaveInteraction {
  step = 0

  protected override writePressures(step: number): boolean {
    const pressure = pressureAt(this.step)
    this.pressureData.set([pressure.xMeters, pressure.yMeters, Math.cos(pressure.headingRadians), Math.sin(pressure.headingRadians), pressure.halfLengthMeters, pressure.halfWidthMeters, (step * pressure.pressurePascals) / WAVE_INTERACTION_WATER_DENSITY, 0])
    this.pressureCount.value = 1
    if (this.resources !== null) this.resources.pressures.value.needsUpdate = true
    return true
  }

  get stateBuffer(): StorageBufferNode<'vec4'> {
    return this.resources!.buffers[0] as unknown as StorageBufferNode<'vec4'>
  }
}

async function run(): Promise<InteractionTestResult> {
  const renderer = new WebGPURenderer()
  await renderer.init()
  const centre = new Vector2(WAVE_INTERACTION_LENGTH_METERS / 2, WAVE_INTERACTION_LENGTH_METERS / 2)
  // Only what the square reads of the wave plane: the camera at its middle, a plane that never moves.
  const surface = { cameraPlane: { value: centre }, anchorVersion: 0, planePosition: () => null, planeOrigin: () => null, planeDirectionToEarth: (direction: Vector3) => direction } as unknown as WaveSurface
  const interaction = new TestInteraction(surface, SIZE)
  // A placed pressure, so it wakes; the test feeds its own.
  interaction.createPressure({ lengthMeters: 1, widthMeters: 1 }).setPose({ longitudeDegrees: 0, latitudeDegrees: 0, headingDegrees: 0 })
  const grid = createInteractionGrid(SIZE)
  for (let step = 0; step < STEPS; step++) {
    interaction.step = step
    interaction.update(STEP_SECONDS, renderer, true, centre)
    stepInteractionGrid(grid, STEP_SECONDS, [pressureAt(step)])
  }
  const state = new Float32Array(await renderer.getArrayBufferAsync(interaction.stateBuffer.value))
  let maximumHeightMeters = 0
  let maximumDifferenceMeters = 0
  for (let index = 0; index < SIZE * SIZE; index++) {
    maximumHeightMeters = Math.max(maximumHeightMeters, Math.abs(grid.height[index]!))
    maximumDifferenceMeters = Math.max(maximumDifferenceMeters, Math.abs(grid.height[index]! - state[index * 4]!))
  }
  interaction.dispose()
  renderer.dispose()
  return { steps: STEPS, maximumHeightMeters, maximumDifferenceMeters, relativeDifference: maximumDifferenceMeters / maximumHeightMeters }
}

export function InteractionTest() {
  const [result, setResult] = useState<InteractionTestResult | null>(null)
  useEffect(() => {
    run()
      .catch(error => ({ steps: 0, maximumHeightMeters: 0, maximumDifferenceMeters: Infinity, relativeDifference: Infinity, error: String(error) }))
      .then(value => {
        window.interactionTest = value
        setResult(value)
      })
  }, [])
  return <pre style={{ color: 'white', padding: 16 }}>{result === null ? 'Running…' : JSON.stringify(result, null, 2)}</pre>
}
