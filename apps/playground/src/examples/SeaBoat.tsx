import type { Earth as EarthImpl } from '@earthkit/globe'
import { useEarth } from '@earthkit/globe/react'
import { useWaveBuoyancy } from '@earthkit/water/react'
import { useFrame } from '@react-three/fiber'
import { useLayoutEffect, useState } from 'react'
import { BoxGeometry, CylinderGeometry, Group, Mesh } from 'three'
import { MeshStandardNodeMaterial } from 'three/webgpu'

/** The hull's size, metres: the corners its buoyancy samples. */
const HULL_LENGTH_METERS = 11
const HULL_BEAM_METERS = 3.6

export interface BoatProps {
  longitudeDegrees: number
  latitudeDegrees: number
  /** Where the bow points, degrees clockwise from north. */
  headingDegrees: number
}

/** Scratch for the boat's position each frame. */
const boatPosition: [number, number, number] = [0, 0, 0]

/**
 * A small boat riding the waves: a `WaveBuoyancy` samples the sea at its hull's four corners and gives its height, pitch
 * and roll, followed with a little lag as a real hull's inertia would.
 */
export const Boat = ({ longitudeDegrees, latitudeDegrees, headingDegrees }: BoatProps) => {
  const earth = useEarth()
  const [boat, setBoat] = useState<ReturnType<typeof createBoat> | null>(null)
  const buoyancy = useWaveBuoyancy(
    { position: [longitudeDegrees, latitudeDegrees], headingDegrees, lengthMeters: HULL_LENGTH_METERS, beamMeters: HULL_BEAM_METERS },
    { draftMeters: 0.4 },
  )

  // Made in the effect, not in state: a disposed anchor is no longer placed, and StrictMode runs effects twice.
  useLayoutEffect(() => {
    const created = createBoat(earth, longitudeDegrees, latitudeDegrees)

    earth.add(created.anchor)
    setBoat(created)

    return () => {
      earth.remove(created.anchor)
      created.anchor.dispose()
      created.dispose()
    }
  }, [earth, longitudeDegrees, latitudeDegrees])

  useFrame(() => {
    const state = buoyancy?.state

    if (boat === null || state === undefined || !state.ready) return

    boatPosition[0] = longitudeDegrees
    boatPosition[1] = latitudeDegrees
    boatPosition[2] = state.heightMeters
    boat.anchor.setPosition(boatPosition, headingDegrees)
    // The hull's frame: x starboard, y forward, z up. Bow up turns about x, starboard up about y (the other way).
    boat.hull.rotation.set(state.pitchRadians, -state.rollRadians, 0)
  })

  return null
}

/** A hull, a cabin and a mast, in a frame anchored on the sea (x starboard, y forward, z up). */
const createBoat = (earth: EarthImpl, longitudeDegrees: number, latitudeDegrees: number) => {
  const anchor = earth.createAnchor([longitudeDegrees, latitudeDegrees, 0])
  const hull = new Group()
  const white = new MeshStandardNodeMaterial({ color: '#f2f0ea', roughness: 0.4 })
  const blue = new MeshStandardNodeMaterial({ color: '#1d3557', roughness: 0.5 })
  const body = new Mesh(new BoxGeometry(3.6, 11, 1.4), blue)

  body.position.z = 0.2
  const deck = new Mesh(new BoxGeometry(3.4, 10.6, 0.2), white)

  deck.position.z = 1
  const cabin = new Mesh(new BoxGeometry(2.4, 3.5, 1.4), white)

  cabin.position.set(0, -1, 1.8)
  const mast = new Mesh(new CylinderGeometry(0.08, 0.1, 9), white)

  mast.rotation.x = Math.PI / 2
  mast.position.set(0, 1.5, 5.5)
  hull.add(body, deck, cabin, mast)
  anchor.add(hull)
  const dispose = () => {
    for (const mesh of [body, deck, cabin, mast]) mesh.geometry.dispose()

    white.dispose()
    blue.dispose()
  }

  return { anchor, hull, dispose }
}
