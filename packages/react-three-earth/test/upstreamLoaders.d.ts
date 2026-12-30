declare module '3d-tiles-renderer/src/three/plugins/loaders/QuantizedMeshLoader.js' {
  import type { Mesh } from 'three'

  /** 3DTilesRenderer's quantized-mesh parser, as `QuantizedMeshPlugin` runs it on a terrain tile. */
  export class QuantizedMeshLoader {
    ellipsoid: { copy(ellipsoid: object): void }
    // oxlint-disable-next-line earthkit/no-abbreviations -- upstream's name
    minLat: number
    // oxlint-disable-next-line earthkit/no-abbreviations -- upstream's name
    maxLat: number
    minLon: number
    maxLon: number
    skirtLength: number
    parse(buffer: ArrayBuffer): Mesh
  }
}
