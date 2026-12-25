import { toCartesian, ViewMorph } from '@earthkit/globe'
import type { PluginContext, PluginFrame } from '@earthkit/globe/plugin'
import { BoxGeometry, Mesh, MeshBasicMaterial, PerspectiveCamera } from 'three'
import { it } from 'vitest'

import { expectNoAllocations } from '../../react-three-earth/test/helpers/expectNoAllocations.js'
import { TrackClock, Tracks } from '../src/index.js'

const OBJECTS = 400

it('places moving objects with next to no garbage', () => {
  const clock = new TrackClock({ playing: false, timeSeconds: 0.5 })
  const tracks = new Tracks({ model: new Mesh(new BoxGeometry(1, 2, 1), new MeshBasicMaterial()), clock, minimumSizePixels: 20, showOutsideSamples: false })
  const camera = new PerspectiveCamera(50, 1.5, 10, 1e8)
  const updates: Array<(frame: PluginFrame) => boolean> = []
  const earth = { terrain: null, view: new ViewMorph(), requestFrame: () => {}, camera: { viewportHeightPixels: 700, toScenePosition: toCartesian } }

  for (let index = 0; index < OBJECTS; index++) {
    for (let sample = 0; sample < 4; sample++) {
      tracks.addSample(`flight ${index}`, {
        timeSeconds: sample * 100.5,
        position: [index * 0.11 + sample * 0.1, 40.2 + sample * 0.05, 9000.5 + sample * 10],
        pitchDegrees: 2.5,
        rollDegrees: 1.5,
      })
    }
  }

  camera.position.set(4_000_000.5, 200_000.25, 5_000_000.75)
  tracks.install({ earth, addObject: () => {}, onUpdate: (update: () => boolean) => updates.push(update), onDispose: () => {} } as unknown as PluginContext)
  const frame = { earth, camera, deltaSeconds: 0.016 } as unknown as PluginFrame
  let turn = 0

  // A camera that turns places every object again. What V8 inlines varies from run to run, and with it a few numbers per
  // object (up to 48 bytes): the room given is half of the 120 bytes and more each took when they were passed as arguments.
  expectNoAllocations(
    () => {
      turn = (turn + 1) % 1000
      camera.rotation.set(0.1, turn / 1000, 0)
      camera.updateMatrixWorld()
      clock.seek(0.5 + turn / 7)
      updates[0]!(frame)
    },
    500,
    60 * OBJECTS,
  )
})
