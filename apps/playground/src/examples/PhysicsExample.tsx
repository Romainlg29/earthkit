import * as RAPIER from '@dimforge/rapier3d-compat'
import type { RigidBody, World } from '@dimforge/rapier3d-compat'
import { TerrainEditSet, type Earth as EarthImpl, type GeographicTuple } from '@earthkit/globe'
import { useInstance } from '@earthkit/globe/react'
import { rapierBody, RapierGround } from '@earthkit/physics/rapier'
import { GroundCollision, useGroundBody, useGroundCollision } from '@earthkit/physics/react'
import { useTerrainStyle } from '@earthkit/terrain-style/react'
import { useFrame } from '@react-three/fiber'
import { Suspense, use, useEffect, useMemo, useRef, useState } from 'react'
import type { Mesh } from 'three'

import { ActionButton, ActionButtons, ControlStatus } from './controls'
import { useFixtures } from './data'
import { ExampleShell } from './ExampleShell'

/** A slope for the crates to tumble down: live, above Courchevel; with `?fixtures`, a fixture hill. */
const ORIGIN: GeographicTuple = useFixtures ? [-77.15, 0.02, 1000] : [6.6345, 45.3925, 1800]
const CRATE_SIZE_METERS = 4
const CRATE_COUNT = 24
const DROP_METERS = 60
const STEP_SECONDS = 1 / 60

const rapierReady = RAPIER.init()

/** A pad raised out of the slope under the crates: they ride it up. */
const PAD = new TerrainEditSet({
  origin: ORIGIN,
  edits: [
    {
      type: 'heightDeltas',
      southWest: [-90, -90],
      spacingMeters: 30,
      columns: 7,
      rows: 7,
      deltasMeters: Array.from({ length: 49 }, (_crate, index) => (index % 7 === 0 || index % 7 === 6 || index < 7 || index > 41 ? 0 : 20)),
    },
  ],
})

declare global {
  interface Window {
    /** What the browser check reads: each crate's height over the drawn ground, metres; null where the ground is not loaded. */
    physicsExample?: { heightsAboveGroundMeters: () => (number | null)[] }
  }
}

const Crate = ({ world, index }: { world: World; index: number }) => {
  const ground = useGroundCollision()
  const mesh = useRef<Mesh>(null)
  const [body, setBody] = useState<RigidBody | null>(null)

  useEffect(() => {
    const eastMeters = ((index % 5) - 2) * CRATE_SIZE_METERS * 1.7
    const northMeters = (Math.floor(index / 5) - 2) * CRATE_SIZE_METERS * 1.7
    const upMeters = (ground.groundUpMeters(eastMeters, northMeters) ?? 0) + DROP_METERS + index * 2
    const description = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(eastMeters, northMeters, upMeters)
      .setAngvel({ x: index % 3, y: index % 2, z: 0.5 })
    const crate = world.createRigidBody(description)
    const halfSize = CRATE_SIZE_METERS / 2

    world.createCollider(RAPIER.ColliderDesc.cuboid(halfSize, halfSize, halfSize).setFriction(0.8), crate)
    setBody(crate)

    return () => {
      setBody(null)
      world.removeRigidBody(crate)
    }
  }, [world, ground, index])

  useGroundBody(
    useMemo(() => (body === null ? null : rapierBody(body)), [body]),
    { clearanceMeters: CRATE_SIZE_METERS / 2 },
  )
  useFrame(() => {
    if (body === null || mesh.current === null) return

    mesh.current.position.copy(body.translation())
    mesh.current.quaternion.copy(body.rotation())
  })

  return (
    <mesh ref={mesh} name="crate">
      <boxGeometry args={[CRATE_SIZE_METERS, CRATE_SIZE_METERS, CRATE_SIZE_METERS]} />
      <meshStandardMaterial color={index % 2 === 0 ? '#c8853c' : '#8a5a2b'} />
    </mesh>
  )
}

/** Steps the world at a fixed rate, whatever the display's, and tells the browser check how the crates stand. */
const Simulation = ({ world }: { world: World }) => {
  const ground = useGroundCollision()
  const lateSeconds = useRef(0)

  useFrame((_state, deltaSeconds) => {
    lateSeconds.current = Math.min(lateSeconds.current + deltaSeconds, STEP_SECONDS * 5)
    for (; lateSeconds.current >= STEP_SECONDS; lateSeconds.current -= STEP_SECONDS) world.step()
  })
  useEffect(() => {
    window.physicsExample = {
      heightsAboveGroundMeters: () =>
        world.bodies.getAll().map(body => {
          const { x, y, z } = body.translation()
          const upMeters = ground.groundUpMeters(x, y)

          return upMeters === null ? null : z - upMeters
        }),
    }

    return () => {
      window.physicsExample = undefined
    }
  }, [world, ground])

  return null
}

const Playfield = () => {
  use(rapierReady)
  const world = useInstance(
    () => new RAPIER.World({ x: 0, y: 0, z: -9.81 }),
    [],
    instance => instance.free(),
  )
  const physics = useInstance(() => new RapierGround({ world, rapier: RAPIER, configureCollider: ground => ground.setFriction(0.8) }), [world])

  return (
    <GroundCollision origin={ORIGIN} physics={physics}>
      <Simulation world={world} />
      {Array.from({ length: CRATE_COUNT }, (_crate, index) => (
        <Crate key={index} world={world} index={index} />
      ))}
    </GroundCollision>
  )
}

/**
 * `?example=physics`: Rapier crates on the terrain (`@earthkit/physics`). They wait for the ground to load, fall, and
 * tumble down the slope; raising a pad under them (a terrain edit) lifts them.
 */
export const PhysicsExample = () => {
  const [earth, setEarth] = useState<EarthImpl | null>(null)
  const [drop, setDrop] = useState(0)
  const [raised, setRaised] = useState(false)
  const edits = useMemo(() => (raised ? [PAD] : []), [raised])
  const createTerrainMaterial = useTerrainStyle({ color: 'alpine' })

  return (
    <ExampleShell
      title="Falling crates"
      description="Rapier rigid bodies on the terrain, with @earthkit/physics: the ground around each crate is solid as drawn, terrain edits included."
      camera={{ center: ORIGIN, distanceMeters: 320, headingDegrees: 30, pitchDegrees: -20 }}
      onEarth={setEarth}
      terrainEdits={edits}
      createTerrainMaterial={createTerrainMaterial}
      panel={
        <>
          <ActionButtons label="Crates">
            <ActionButton
              onClick={() => {
                setDrop(count => count + 1)
                earth?.requestFrame()
              }}
            >
              Drop them again
            </ActionButton>
            <ActionButton pressed={raised} onClick={() => setRaised(value => !value)}>
              Raise the ground
            </ActionButton>
          </ActionButtons>
          <ControlStatus>The crates are held in the air until the ground under them has loaded.</ControlStatus>
        </>
      }
    >
      <Suspense fallback={null}>
        <Playfield key={drop} />
      </Suspense>
    </ExampleShell>
  )
}
