import type { DrapedLayerDrawInputs } from '@earthkit/globe/plugin'
import type { GeographicBounds } from '@earthkit/globe'
import {
  BufferAttribute,
  BufferGeometry,
  CustomBlending,
  DataTexture,
  DoubleSide,
  LinearFilter,
  Mesh,
  OneFactor,
  OneMinusSrcAlphaFactor,
  Scene,
  SRGBColorSpace,
} from 'three'
import { texture, uniform, uv, vec4 } from 'three/tsl'
import { MeshBasicNodeMaterial, type TextureNode } from 'three/webgpu'

import type { AnalysisBounds } from './ElevationGrid.js'

/** Draws after which a region's vertices are no longer in use by the GPU. */
const RETIRE_FRAMES = 3

/** A picture over an area, one pixel per point of a grid, drawn into the terrain's draped regions. @internal */
export class DrapedRaster {
  readonly opacity = uniform(1)
  protected readonly scene = new Scene()
  protected readonly textureNode: TextureNode
  protected readonly mesh: Mesh<BufferGeometry, MeshBasicNodeMaterial>
  protected picture = new DataTexture(new Uint8Array(4), 1, 1)
  protected area: AnalysisBounds | null = null
  /** Vertices of regions drawn lately: each region needs its own until the GPU has drawn it. */
  protected readonly retired: Array<{ geometry: BufferGeometry; frame: number }> = []
  protected frame = 0

  constructor() {
    const material = new MeshBasicNodeMaterial({ transparent: true, blending: CustomBlending, depthTest: false, depthWrite: false, side: DoubleSide })

    this.textureNode = texture(this.picture, uv())
    material.blendSrc = OneFactor
    material.blendDst = OneMinusSrcAlphaFactor
    material.blendSrcAlpha = OneFactor
    material.blendDstAlpha = OneMinusSrcAlphaFactor
    const alpha = this.textureNode.a.mul(this.opacity)

    material.colorNode = vec4(this.textureNode.rgb.mul(alpha), alpha)
    this.mesh = new Mesh(new BufferGeometry(), material)
    this.mesh.frustumCulled = false
    this.scene.add(this.mesh)
  }

  /** Where it draws, for the draped layer's `bounds`. */
  get bounds(): GeographicBounds | null {
    if (this.area === null) return null

    const [westDegrees, southDegrees, eastDegrees, northDegrees] = this.area

    return { westDegrees, southDegrees, eastDegrees, northDegrees }
  }

  /** Shows a picture: sRGB red, green, blue and alpha per point, the northern row first. */
  setPicture(pixels: Uint8Array, columns: number, rows: number, area: AnalysisBounds): void {
    this.picture.dispose()
    this.picture = new DataTexture(pixels, columns, rows)
    this.picture.colorSpace = SRGBColorSpace
    this.picture.magFilter = LinearFilter
    this.picture.minFilter = LinearFilter
    this.picture.needsUpdate = true
    this.textureNode.value = this.picture
    this.area = area
  }

  clear(): void {
    this.area = null
  }

  /** Call once a frame. */
  startFrame(): void {
    this.frame++
    while (this.retired.length > 0 && this.retired[0]!.frame < this.frame - RETIRE_FRAMES) this.retired.shift()!.geometry.dispose()
  }

  draw({ renderer, region }: DrapedLayerDrawInputs): void {
    if (this.area === null) return

    const [west, south, east, north] = this.area
    const southWest = region.project([west, south])
    const northEast = region.project([east, north])
    const { width, height } = this.picture.image as { width: number; height: number }
    // The grid's first and last points lie on the edges: the middles of the outer pixels.
    const insetX = 0.5 / width
    const insetY = 0.5 / height
    const geometry = new BufferGeometry()

    // `project` takes each corner to the copy of the world nearest the region: keep east past west.
    const right = northEast.x < southWest.x ? northEast.x + 1 / (region.mercatorRange[2] - region.mercatorRange[0]) : northEast.x

    geometry.setAttribute(
      'position',
      new BufferAttribute(new Float32Array([southWest.x, southWest.y, 0, right, southWest.y, 0, right, northEast.y, 0, southWest.x, northEast.y, 0]), 3),
    )
    geometry.setAttribute(
      'uv',
      new BufferAttribute(new Float32Array([insetX, 1 - insetY, 1 - insetX, 1 - insetY, 1 - insetX, insetY, insetX, insetY]), 2),
    )
    geometry.setIndex([0, 1, 2, 0, 2, 3])
    this.mesh.geometry = geometry
    this.retired.push({ geometry, frame: this.frame })
    renderer.render(this.scene, region.camera)
  }

  dispose(): void {
    for (const { geometry } of this.retired) geometry.dispose()

    this.retired.length = 0
    this.picture.dispose()
    this.mesh.material.dispose()
  }
}
