import { describe, expect, it } from 'vitest'

import { PerspectiveCamera } from 'three'
import type { Node } from 'three/webgpu'
import type { TranslucentOnScreen } from '@earthkit/globe/nodes'
import { float, property, sin, uniform, vec4 } from 'three/tsl'
import { PassPresenceNode } from '../../react-three-earth/src/core/renderPipelineNodes.js'
import { generateFragmentShader } from '../../react-three-earth/test/helpers/generateFragmentShader.js'
import { composeCloudLayer, isLayerInFront, stackCloudLayer, type StackedCloudLayer } from '../src/cloudLayerStack.js'

const layer = (sequence: number, altitudeMeters: number) => ({ sequence, baseMeters: () => altitudeMeters })

describe('isLayerInFront', () => {
  const layers = [layer(3, 1500), layer(1, 4500), layer(2, 9000)]
  const nearestFirst = (cameraHeightMeters: number): number[] =>
    [...layers].sort((first, second) => (isLayerInFront(first, second, cameraHeightMeters) ? -1 : 1)).map(({ baseMeters }) => baseMeters())

  it.each([
    [0, [1500, 4500, 9000]],
    [3000, [1500, 4500, 9000]],
    [6000, [4500, 1500, 9000]],
    [12_000, [9000, 4500, 1500]],
  ])('orders the layers for a camera at %i m', (cameraHeightMeters, expected) => {
    expect(nearestFirst(cameraHeightMeters)).toEqual(expected)
  })

  it('puts exactly one of two layers of the same altitude in front', () => {
    const first = layer(1, 2000)
    const second = layer(2, 2000)

    for (const height of [0, 5000]) expect(isLayerInFront(first, second, height)).not.toBe(isLayerInFront(second, first, height))
  })
})

const stacked = (sequence: number, clouds: Node, isRegistered = () => true): StackedCloudLayer => ({
  sequence,
  clouds: clouds as Node<'vec4'>,
  drawn: property('vec4') as unknown as Node<'vec4'>,
  baseMeters: () => sequence * 1000,
  startKilometers: () => float(sequence),
  drawnStartKilometers: property('float') as unknown as Node<'float'>,
  isRegistered,
})

describe('composeCloudLayer', () => {
  const translucent = { color: vec4(0.1, 0.2, 0.3, 0.5), distanceMeters: float(500) } as unknown as TranslucentOnScreen

  it.each([
    ['alone', null],
    ['with see-through objects', translucent],
  ])('draws each layer once, though the layers after it read it and each pass sits in its presence branch: %s', (_name, translucent) => {
    const camera = new PerspectiveCamera()
    const layers = [1, 2, 3].map(sequence => stacked(sequence, sin(vec4(sequence * 1111))))
    let color: Node = vec4(0.5)

    for (const [index, layer] of layers.entries()) {
      color = new PassPresenceNode(uniform(1), composeCloudLayer(color as Node<'vec4'>, layer, { earlier: layers.slice(0, index), translucent, camera }), color)
    }

    const shader = generateFragmentShader(color)

    expect(shader.split('sin(').length - 1).toBe(layers.length)
  })
})

describe('stackCloudLayer', () => {
  it('gives the layers composed before one, without those registered again or gone', () => {
    const depth = {}
    const low = {}
    const first = stacked(1, vec4(0))
    let registered = true
    const second = stacked(2, vec4(0), () => registered)
    const third = stacked(3, vec4(0))

    expect(stackCloudLayer(depth, low, first)).toEqual([])
    expect(stackCloudLayer(depth, {}, second)).toEqual([first])
    registered = false
    expect(stackCloudLayer(depth, {}, third)).toEqual([first])
    expect(stackCloudLayer({}, {}, third)).toEqual([])
  })
})
