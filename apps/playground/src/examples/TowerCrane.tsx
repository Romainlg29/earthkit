import type { GeographicTuple } from '@earthkit/globe'
import { Anchor, useEarth } from '@earthkit/globe/react'
import { useFrame } from '@react-three/fiber'
import { useRef } from 'react'
import type { Group } from 'three'

const MAST_HEIGHT_METERS = 170
const JIB_LENGTH_METERS = 75
const COUNTER_JIB_LENGTH_METERS = 25
const TURN_RADIANS_PER_SECOND = 0.12

const Beam = ({ size, position, color = '#e8a33d' }: { size: [number, number, number]; position: [number, number, number]; color?: string }) => (
  <mesh castShadow position={position}>
    <boxGeometry args={size} />
    <meshStandardMaterial color={color} roughness={0.7} />
  </mesh>
)

/** A tower crane, taller than most of the skyline, whose jib turns slowly: a model whose shadow sweeps over the city. */
export const TowerCrane = ({ position }: { position: GeographicTuple }) => {
  const earth = useEarth()
  const jib = useRef<Group>(null)

  useFrame((_state, delta) => {
    if (jib.current === null) return

    jib.current.rotation.z += delta * TURN_RADIANS_PER_SECOND
    earth.requestFrame()
  })

  return (
    <Anchor position={position}>
      <Beam size={[3, 3, MAST_HEIGHT_METERS]} position={[0, 0, MAST_HEIGHT_METERS / 2]} />
      <group ref={jib} position={[0, 0, MAST_HEIGHT_METERS]}>
        <Beam size={[JIB_LENGTH_METERS, 2, 2.5]} position={[JIB_LENGTH_METERS / 2, 0, 0]} />
        <Beam size={[COUNTER_JIB_LENGTH_METERS, 2, 2.5]} position={[-COUNTER_JIB_LENGTH_METERS / 2, 0, 0]} />
        <Beam size={[6, 4, 7]} position={[-COUNTER_JIB_LENGTH_METERS, 0, -3]} color="#77736b" />
        <Beam size={[3, 3, 12]} position={[0, 0, 6]} />
        <Beam size={[0.8, 0.8, 60]} position={[JIB_LENGTH_METERS * 0.7, 0, -30]} color="#3a3a3a" />
      </group>
    </Anchor>
  )
}
