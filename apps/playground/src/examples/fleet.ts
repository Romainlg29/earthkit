import type { TrackSample } from '@earthkit/tracks'
import { BufferAttribute, BufferGeometry, Color, Mesh } from 'three'
import { MeshStandardNodeMaterial } from 'three/webgpu'

import { cities } from './cities'

/** One flight of the day: when and where, as an app's schedule or ADS-B feed would give it. */
export interface Flight {
  id: string
  from: string
  to: string
  color: string
  samples: TrackSample[]
}

const DEGREES = Math.PI / 180

export const DAY_SECONDS = 86_400
const CRUISE_METERS = 11_000
const CRUISE_METERS_PER_SECOND = 245
const CLIMB_SECONDS = 1500
const SAMPLES_PER_FLIGHT = 40
const COLORS = ['#ffd43b', '#ff922b', '#74c0fc', '#f783ac', '#8ce99a']

/** Repeatable random numbers (mulberry32): the same day at every load. */
export const createRandom = (seed: number) => {
  let state = seed

  return () => {
    state = (state + 0x6d_2b_79_f5) | 0
    let value = Math.imul(state ^ (state >>> 15), 1 | state)

    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value

    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296
  }
}

type Direction = readonly [number, number, number]

const direction = (longitudeDegrees: number, latitudeDegrees: number): Direction => {
  const across = Math.cos(latitudeDegrees * DEGREES)

  return [across * Math.cos(longitudeDegrees * DEGREES), across * Math.sin(longitudeDegrees * DEGREES), Math.sin(latitudeDegrees * DEGREES)]
}

/** The great circle between two cities, climbing and coming down. */
const flightSamples = (from: Direction, to: Direction, departureSeconds: number): TrackSample[] => {
  const angle = Math.acos(from[0] * to[0] + from[1] * to[1] + from[2] * to[2])
  const durationSeconds = (angle * 6_371_000) / CRUISE_METERS_PER_SECOND + CLIMB_SECONDS

  return Array.from({ length: SAMPLES_PER_FLIGHT + 1 }, (_unused, index) => {
    const share = index / SAMPLES_PER_FLIGHT
    const start = Math.sin((1 - share) * angle) / Math.sin(angle)
    const end = Math.sin(share * angle) / Math.sin(angle)
    const [x, y, z] = [0, 1, 2].map(axis => from[axis]! * start + to[axis]! * end) as [number, number, number]
    const seconds = share * durationSeconds

    return {
      timeSeconds: departureSeconds + seconds,
      position: [
        Math.atan2(y, x) / DEGREES,
        Math.asin(z) / DEGREES,
        CRUISE_METERS * Math.min(1, seconds / CLIMB_SECONDS, (durationSeconds - seconds) / CLIMB_SECONDS),
      ],
    }
  })
}

/** A day of made-up flights between the largest cities. */
export const createFlights = (count: number): Flight[] => {
  const random = createRandom(7)
  const places = cities.features.map(({ geometry, properties }) => ({
    name: properties.name,
    direction: direction(geometry.coordinates[0]!, geometry.coordinates[1]!),
  }))

  return Array.from({ length: count }, (_unused, index) => {
    const from = places[Math.floor(random() * places.length)]!
    const others = places.filter(place => place !== from)
    const to = others[Math.floor(random() * others.length)]!

    return {
      id: `EK ${100 + index}`,
      from: from.name,
      to: to.name,
      color: COLORS[index % COLORS.length]!,
      samples: flightSamples(from.direction, to.direction, random() * DAY_SECONDS * 0.8),
    }
  })
}

/** An airliner as a dart: a flat body and two swept wings, 60 m long, its nose along y. */
export const createAircraft = (): Mesh => {
  const outline = [
    [0, 32, 3, 3, 20, 4, 3, -4, 4],
    [0, 32, 3, 3, -4, 4, -3, -4, 4],
    [0, 32, 3, -3, -4, 4, -3, 20, 4],
    [3, 10, 2, 29, -8, 4, 3, -4, 2],
    [-3, 10, 2, -3, -4, 2, -29, -8, 4],
    [3, -4, 4, 2, -28, 4, -2, -28, 4],
    [3, -4, 4, -2, -28, 4, -3, -4, 4],
    [0, -22, 4, 11, -31, 5, -11, -31, 5],
  ]
  const geometry = new BufferGeometry()

  geometry.setAttribute('position', new BufferAttribute(new Float32Array(outline.flat()), 3))
  geometry.computeVertexNormals()
  const material = new MeshStandardNodeMaterial({ color: 'white', roughness: 0.6, side: 2 })

  // Seen from space on the night side too.
  material.emissive = new Color(0.12, 0.12, 0.12)

  return new Mesh(geometry, material)
}
