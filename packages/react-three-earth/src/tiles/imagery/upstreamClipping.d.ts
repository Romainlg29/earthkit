// Types for the parts of 3d-tiles-renderer 0.5.4's sources that tile splitting builds on: the package exports them
// (`3d-tiles-renderer/src/*`) without declarations.

declare module '3d-tiles-renderer/src/three/plugins/utilities/GeometryClipper.js' {
  import type { BufferGeometry, Matrix4, Mesh, Object3D, Triangle, Vector3 } from 'three'

  /** Per vertex of the clipped triangle (`a`, `b`, `c`). */
  type Corners<Value> = Record<'a' | 'b' | 'c', Value>

  /** A piece of a source triangle: its corners as barycentric coordinates over the source triangle's vertices. */
  export interface ClipTriangle {
    indices: Corners<number>
    clipValues: Corners<number>
    barycoord: Triangle
    initFromIndices(i0: number, i1: number, i2: number): this
    /** The source vertex's index when the corner is one, else a string of every attribute's interpolated value. */
    getVertexHash(index: number, geometry: BufferGeometry): number | string
    /** Appends the corner's interpolated attributes to the arrays of `target`, by attribute name. */
    getVertexData(index: number, geometry: BufferGeometry, target: Partial<Record<string, number[]>>): void
  }

  export type SplitCallback = (
    ...parameters: [geometry: BufferGeometry, i0: number, i1: number, i2: number, barycoord: Vector3, matrixWorld: Matrix4]
  ) => number

  export interface SplitOperation {
    callback: SplitCallback
    keepPositive: boolean
  }

  export class GeometryClipper {
    attributeList: ((key: string) => boolean) | string[] | null
    splitOperations: SplitOperation[]
    trianglePool: { get(): ClipTriangle; reset(): void }
    forEachSplitPermutation(callback: () => void): void
    addSplitOperation(callback: SplitCallback, keepPositive?: boolean): void
    clearSplitOperations(): void
    clipObject<Target extends Object3D>(object: Target): Target
    clip(mesh: Mesh, range?: { start: number; count: number } | null): Mesh
    splitTriangle(triangle: ClipTriangle, keepNegative: boolean, target: ClipTriangle[]): void
  }
}

declare module '3d-tiles-renderer/src/three/plugins/images/overlays/utils.js' {
  import type { Mesh } from 'three'

  export function getMeshesCartographicRange(meshes: Mesh[], surface: object): { region: number[] }
}
