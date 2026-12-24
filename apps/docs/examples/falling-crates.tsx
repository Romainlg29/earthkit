import * as RAPIER from '@dimforge/rapier3d-compat'
import type { RigidBody, World } from '@dimforge/rapier3d-compat'
import { bakedAtmosphereTexturesUrl } from '@earthkit/baked-atmosphere'
import { prefersWebGLBackend } from '@earthkit/globe/rendering'
import {
  Atmosphere,
  AtmosphereStandInSky,
  AttributionControl,
  Controls,
  Earth,
  EarthControls,
  EarthProvider,
  Imagery,
  RasterDemSource,
  RasterTileSource,
  RenderPipeline,
  Terrain,
  useInstance,
} from '@earthkit/globe/react'
import { rapierBody, RapierGround } from '@earthkit/physics/rapier'
import { GroundCollision, useGroundBody, useGroundCollision } from '@earthkit/physics/react'
import { Canvas, useFrame } from '@react-three/fiber'
import { Suspense, use, useEffect, useMemo, useRef, useState } from 'react'
import type { Mesh } from 'three'

const rapierReady = RAPIER.init()
const STEP_SECONDS = 1 / 60
const CRATES = Array.from({ length: 24 }, (_crate, index) => index)

/** A 4 m crate: a rigid body, its mesh, and the ground kept solid around it. */
const Crate = ({ world, index }: { world: World; index: number }) => {
  const ground = useGroundCollision()
  const mesh = useRef<Mesh>(null)
  const [body, setBody] = useState<RigidBody | null>(null)

  useEffect(() => {
    const east = ((index % 5) - 2) * 7
    const north = (Math.floor(index / 5) - 2) * 7
    const up = (ground.groundUpMeters(east, north) ?? 0) + 60 + index * 2
    const crate = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(east, north, up).setAngvel({ x: 1, y: 0, z: 0.5 }))

    world.createCollider(RAPIER.ColliderDesc.cuboid(2, 2, 2), crate)
    setBody(crate)

    return () => {
      setBody(null)
      world.removeRigidBody(crate)
    }
  }, [world, ground, index])

  useGroundBody(useMemo(() => (body === null ? null : rapierBody(body)), [body]))
  useFrame(() => {
    if (body === null || mesh.current === null) return

    mesh.current.position.copy(body.translation())
    mesh.current.quaternion.copy(body.rotation())
  })

  return (
    <mesh ref={mesh}>
      <boxGeometry args={[4, 4, 4]} />
      <meshStandardMaterial color="#c8853c" />
    </mesh>
  )
}

/** The physics world on the mountainside: x east, y north, z up, stepped 60 times a second. */
const Playfield = () => {
  use(rapierReady)
  const lateSeconds = useRef(0)
  const world = useInstance(
    () => new RAPIER.World({ x: 0, y: 0, z: -9.81 }),
    [],
    instance => instance.free(),
  )
  const physics = useInstance(() => new RapierGround({ world, rapier: RAPIER }), [world])

  useFrame((_state, deltaSeconds) => {
    lateSeconds.current = Math.min(lateSeconds.current + deltaSeconds, 5 * STEP_SECONDS)
    for (; lateSeconds.current >= STEP_SECONDS; lateSeconds.current -= STEP_SECONDS) world.step()
  })

  return (
    <GroundCollision origin={[6.6345, 45.3925, 1800]} physics={physics}>
      {CRATES.map(index => (
        <Crate key={index} world={world} index={index} />
      ))}
    </GroundCollision>
  )
}

/** Crates that fall on a mountain above Courchevel and tumble down it. */
export default function FallingCrates() {
  const [drop, setDrop] = useState(0)

  return (
    <EarthProvider initialView={{ center: [6.6345, 45.3925], zoom: 16, headingDegrees: 30, pitchDegrees: -20 }}>
      <Canvas
        renderer={{ antialias: true, reversedDepthBuffer: true, forceWebGL: prefersWebGLBackend() }}
        camera={{ fov: 60, near: 1, far: 1e8 }}
        dpr={[1, 1.5]}
      >
        <Earth>
          <Terrain>
            <RasterDemSource
              url="https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
              encoding="terrarium"
              maximumZoom={15}
              attribution='Elevation: <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md">Mapzen Terrain Tiles</a>'
            />
          </Terrain>
          <Imagery>
            <RasterTileSource
              url="https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2020_3857/default/g/{z}/{y}/{x}.jpg"
              levels={15}
              attribution='<a href="https://s2maps.eu">Sentinel-2 cloudless</a> by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2020)'
            />
          </Imagery>
          <Suspense fallback={null}>
            <Playfield key={drop} />
          </Suspense>
          <RenderPipeline>
            <Atmosphere initialPrecomputedTextures={bakedAtmosphereTexturesUrl}>
              <AtmosphereStandInSky />
            </Atmosphere>
          </RenderPipeline>
          <EarthControls />
          <Controls className="example-panel">
            <button type="button" onClick={() => setDrop(count => count + 1)}>
              Drop them again
            </button>
          </Controls>
          <AttributionControl className="example-credits" />
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
