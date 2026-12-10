import type { MultiPolygon, Polygon } from 'geojson'
import { describe, expect, it } from 'vitest'

import { isMeshFeature, meshTop, prismMesh, wallMesh } from '../src/mesh.js'
import { LineStringMode, PolygonMode } from '../src/modes/PathModes.js'
import { HeightSampler } from '../src/render/LiveOverlay.js'
import { isSolidFeature } from '../src/render/SolidFeatures.js'
import { extrudeFeature, liftFeature, placeOnTerrain } from '../src/transform.js'
import { createRectangle, destination } from '../src/shapes.js'
import type { DrawFeature } from '../src/types.js'
import { CENTER, expectClosedOutwards, createContext, tap, store, meshFeature, flatPair } from './helpers/shapesHelpers.js'

describe('shape modes (4 of 4)', () => {
  it('makes prisms of polygons and walls of lines drawn with heightMeters, flat features without', () => {
    const { context, created } = createContext()
    const prisms = new PolygonMode({ heightMeters: 40 })

    prisms.enter(context)
    for (const [longitude, latitude] of [
      [6.6, 46.45],
      [6.62, 46.45],
      [6.62, 46.47],
    ] as const) {
      prisms.click(tap(longitude, latitude))
    }

    prisms.finish()
    expect(created[0]!.properties).toEqual({})
    expect((created[0]!.geometry as MultiPolygon).coordinates).toHaveLength(2 + 3)
    expectClosedOutwards(created[0]!.geometry as MultiPolygon)
    const walls = new LineStringMode({ heightMeters: 3 })

    walls.enter(context)
    for (const [longitude, latitude] of [
      [6.6, 46.45],
      [6.62, 46.45],
      [6.62, 46.47],
    ] as const) {
      walls.click(tap(longitude, latitude))
    }

    walls.finish()
    expect((created[1]!.geometry as MultiPolygon).coordinates).toHaveLength(2)
    walls.heightMeters = undefined
    for (const [longitude, latitude] of [
      [6.6, 46.45],
      [6.62, 46.45],
    ] as const) {
      walls.click(tap(longitude, latitude))
    }

    walls.finish()
    expect(created[2]!.geometry.type).toBe('LineString')
  })
})

describe('mesh detection and validation (1 of 3)', () => {
  it('keeps flat multipolygons flat when lifted over relief, and drapes them again', () => {
    const pair = flatPair()

    expect(isMeshFeature(pair)).toBe(false)
    expect(isSolidFeature(pair)).toBe(false)
    // Lifted over relief, every position gets an altitude, but no face is steep: still flat polygons, now in the air.
    const lifted = liftFeature(pair, 100, longitude => 400 + (longitude - CENTER[0]) * 20_000)

    expect(isMeshFeature(lifted)).toBe(false)
    expect(isSolidFeature(lifted)).toBe(true)
    expect(placeOnTerrain(lifted).geometry).toEqual(pair.geometry)
    // Imported footprints at z = 0: flat polygons at the ellipsoid, not a mesh.
    expect(isMeshFeature(liftFeature(pair, 0, 0))).toBe(false)
    // Some positions without an altitude: flat polygons, drawn where the hit test and gizmo find them (at the lowest).
    const partial = {
      ...pair,
      geometry: {
        ...(pair.geometry as MultiPolygon),
        coordinates: [(lifted.geometry as MultiPolygon).coordinates[0]!, (pair.geometry as MultiPolygon).coordinates[1]!],
      },
    } as DrawFeature

    expect(isMeshFeature(partial)).toBe(false)
    expect(isSolidFeature(partial)).toBe(true)
    // Walls, prisms and spheres are meshes; so is a closed mesh without steep faces (a flat octahedron).
    expect(isMeshFeature(meshFeature(wallMesh([CENTER, destination(CENTER, 100, 90)], 0, 10)))).toBe(true)
    expect(isMeshFeature(meshFeature(prismMesh((createRectangle(CENTER, 100, 100).geometry as Polygon).coordinates, 0, 1)))).toBe(true)
    const [east, north, west, south] = [90, 0, 270, 180].map(bearing => [...destination(CENTER, 1000, bearing), 0])
    const [top, bottom] = [
      [...CENTER, 100],
      [...CENTER, -100],
    ]
    const ring = (...positions: number[][]) => [[...positions, positions[0]!]]
    const octahedron: MultiPolygon = {
      type: 'MultiPolygon',
      coordinates: [
        ring(top!, east!, north!),
        ring(top!, north!, west!),
        ring(top!, west!, south!),
        ring(top!, south!, east!),
        ring(bottom!, north!, east!),
        ring(bottom!, west!, north!),
        ring(bottom!, south!, west!),
        ring(bottom!, east!, south!),
      ],
    }

    expect(isMeshFeature(meshFeature(octahedron))).toBe(true)
  })
})

describe('mesh detection and validation (2 of 3)', () => {
  it('extrudes a flat multipolygon into one prism per polygon under one level top', () => {
    const relief = (longitude: number) => 400 + (longitude - CENTER[0]) * 20_000
    const extruded = extrudeFeature(flatPair(), 50, relief)
    const geometry = extruded.geometry as MultiPolygon

    expect(geometry.coordinates).toHaveLength(12)
    expect(isMeshFeature(extruded)).toBe(true)
    const top = meshTop(geometry)!

    expect(top.topMeters).toBeCloseTo(Math.max(...geometry.coordinates.flat(2).map(position => relief(position[0]!))) + 50, 6)
    // Both tops at that altitude, so moving the top moves both.
    expect(geometry.coordinates.filter(face => face[0]!.every(position => Math.abs(position[2]! - top.topMeters) < 1e-6))).toHaveLength(2)
  })
  it('winds prisms outwards around a pole and across the antimeridian, whatever the rings winding', () => {
    for (const ring of [
      [
        [0, 89.9],
        [90, 89.9],
        [180, 89.9],
        [-90, 89.9],
      ],
      [
        [45, -89.5],
        [-45, -89.5],
        [-135, -89.5],
        [135, -89.5],
      ],
      [
        [179.9, 10],
        [-179.9, 10],
        [-179.9, 10.1],
        [179.9, 10.1],
      ],
    ]) {
      expectClosedOutwards(prismMesh([ring], 0, 100))
      expectClosedOutwards(prismMesh([[...ring].reverse()], 0, 100))
    }
  })
})

describe('mesh detection and validation (3 of 3)', () => {
  it('rejects malformed coordinates with an error that says the fix', () => {
    const polygon = (coordinates: unknown): DrawFeature => ({
      type: 'Feature',
      id: 'bad',
      properties: {},
      geometry: { type: 'Polygon', coordinates } as Polygon,
    })

    const rejected = (coordinates: unknown, message: RegExp) => expect(() => store.set([polygon(coordinates)])).toThrow(message)

    rejected(
      [
        [
          [0, 0],
          [1, 0],
          [0, 0],
        ],
      ],
      /give each ring 4 or more positions/,
    )
    rejected(
      [
        [
          [0, 0],
          [1, Number.NaN],
          [1, 1],
          [0, 0],
        ],
      ],
      /finite numbers of degrees/,
    )
    rejected(
      [
        [
          [46, 6],
          [46, 95],
          [47, 95],
          [46, 6],
        ],
      ],
      /between -90 and 90 degrees/,
    )
    rejected(
      [
        [
          [0, 0, null],
          [1, 0, 0],
          [1, 1, 0],
          [0, 0, 0],
        ],
      ],
      /finite number of metres.*leave it out/,
    )
    expect(() => store.set([{ type: 'Feature', id: 'bad', properties: {}, geometry: { type: 'MultiPolygon', coordinates: [] } }])).toThrow(/array of polygons/)
    expect(() => store.set([{ type: 'Feature', id: 'bad', properties: {}, geometry: { type: 'LineString', coordinates: [[0, 0]] } }])).toThrow(
      /coordinates; give a line string 2 or more positions/,
    )
    expect(store.size).toBe(0)
  })
})

describe('height sampler', () => {
  it('reads the terrain now when asked for an immediate height, falling back to the remembered one', () => {
    let terrain: number | null = 120
    const sampler = new HeightSampler({ queryTerrainElevation: () => terrain } as never)

    sampler.remember(6.6, 46.45, 100)
    expect(sampler.heightAt(6.6, 46.45)).toBe(100)
    // Finer tiles loaded since the tap: the immediate read sees them, and remembers them.
    expect(sampler.heightAt(6.6, 46.45, 0, { immediate: true })).toBe(120)
    expect(sampler.heightAt(6.6, 46.45)).toBe(120)
    terrain = null
    expect(sampler.heightAt(6.6, 46.45, 0, { immediate: true })).toBe(120)
    expect(sampler.heightAt(7, 46, 55, { immediate: true })).toBe(55)
    expect(sampler.pending).toBe(false)
    expect(sampler.heightAt(7, 46, 55)).toBe(55)
    expect(sampler.pending).toBe(true)
  })
})
