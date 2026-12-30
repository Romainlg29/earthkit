import type { Tile, TilesRenderer } from '3d-tiles-renderer'
import { BoxGeometry, EventDispatcher, Group, InstancedMesh, Mesh, MeshStandardMaterial, Scene, Texture, type Material, type Object3D } from 'three'
import { color, Fn, texture } from 'three/tsl'
import { MeshStandardNodeMaterial, type NodeMaterial, type WebGPURenderer } from 'three/webgpu'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  BackgroundCompilationGroup,
  backgroundCompilationsPending,
  backgroundDrawsSkipped,
  compileInBackground,
  enableBackgroundCompilation,
} from '../src/core/backgroundCompilation.js'
import { TilesetMaterialsPlugin, type TilesetMaterialCallback } from '../src/core/tileset/TilesetMaterialsPlugin.js'
import { excludeFromFade } from '../src/tiles/FadeMaterialManager.js'
import { TilesFadePlugin } from '../src/tiles/TilesFadePlugin.js'

/** A renderer that compiles each material once, when `finish` says so for those it compiles in the background. */
const createRenderer = () => {
  const compiled = new Map<Material, { ready: boolean; finish: () => void }>()
  const synchronous: Material[] = []
  const pipelines = {
    getForRender({ material }: { material: Material }, promises: Promise<void>[] | null = null): object {
      const existing = compiled.get(material)

      if (existing !== undefined) return existing

      const pipeline = { ready: promises === null, finish: () => {} }

      if (promises === null) synchronous.push(material)
      else {
        promises.push(
          new Promise<void>(resolve => {
            pipeline.finish = () => {
              pipeline.ready = true
              resolve()
            }
          }),
        )
      }

      compiled.set(material, pipeline)

      return pipeline
    },
    isReady: ({ material }: { material: Material }) => compiled.get(material)?.ready === true,
    get: ({ material }: { material: Material }) => ({ pipeline: compiled.get(material) }),
  }

  enableBackgroundCompilation({ _pipelines: pipelines, backend: { destroyPipeline: () => {} } } as unknown as WebGPURenderer)
  const scene = new Scene()

  return {
    synchronous,
    /** Draws every mesh, as three does: the pipeline, then the mesh's callback. */
    draw(root: Object3D): void {
      root.traverseVisible(object => {
        if (!(object instanceof Mesh)) return

        pipelines.getForRender({ material: object.material as Material })
        object.onAfterRender({} as never, scene, null as never, null as never, null as never, null as never)
      })
    },
    /** Ends every compilation, and lets its promises settle. */
    async finish(): Promise<void> {
      for (const pipeline of compiled.values()) pipeline.finish()

      await new Promise(resolve => {
        setTimeout(resolve, 0)
      })
    },
  }
}

class FakeTiles extends EventDispatcher<Record<string, object>> {
  readonly group = new Group()
  readonly visibleTiles = new Set<Tile>()
  readonly cameras = []
  readonly tiles: Tile[] = []
  getPluginByName = () => null
  invokeOnePlugin = () => false
  markTileUsed = vi.fn()
  traverse(callback: (tile: Tile) => void): void {
    this.tiles.forEach(callback)
  }

  emit(type: string, event: object = {}): void {
    this.dispatchEvent({ type, ...event } as never)
  }
}

let group: BackgroundCompilationGroup

const createMaterial = (settings: Partial<MeshStandardNodeMaterial> = {}): NodeMaterial => {
  const material = Object.assign(new MeshStandardNodeMaterial(), settings)

  compileInBackground(material, { onlyBeforeFirstDraw: group })

  return material
}

const setUp = () => {
  const tiles = new FakeTiles()
  const plugin = new TilesFadePlugin()

  plugin.fadeDuration = 1e9
  plugin.init(tiles as unknown as TilesRenderer)

  const show = (tile: Tile, visible: boolean): boolean => {
    const fading = plugin.setTileVisible(tile, visible)

    if (visible) {
      tiles.visibleTiles.add(tile)
      tiles.group.add((tile as unknown as { engineData: { scene: Object3D } }).engineData.scene)
    } else if (!fading) tiles.visibleTiles.delete(tile)

    return fading
  }

  return {
    tiles,
    plugin,
    show,
    /** A loaded tile that stood in view last frame, as those of a swap do. */
    load(mesh: Object3D): Tile {
      const scene = new Group()

      scene.add(mesh)
      const tile = { traversal: { wasSetActive: true, wasInFrustum: true }, internal: { depthFromRenderedParent: 2 }, engineData: { scene } } as unknown as Tile

      tiles.tiles.push(tile)
      tiles.emit('load-model', { scene, tile })

      return tile
    },
    update(): void {
      tiles.emit('update-before')
      tiles.emit('update-after')
    },
    standIns: (): Mesh[] => tiles.group.children.filter((child): child is Mesh => child instanceof Mesh),
  }
}

const box = (material = createMaterial()): Mesh => new Mesh(new BoxGeometry(), material)

beforeEach(() => {
  group = new BackgroundCompilationGroup()
})

/** Tiles on screen, drawn, with their fade compiled. */
const warmedUp = async () => {
  const renderer = createRenderer()
  const setup = setUp()
  const coarse = setup.load(box())

  setup.show(coarse, true)
  setup.tiles.emit('update-after')
  renderer.draw(setup.tiles.group)
  await renderer.finish()
  renderer.draw(setup.tiles.group)
  // One frame makes the stand-in, the next finds that none is missing.
  setup.update()
  setup.update()
  renderer.draw(setup.tiles.group)

  return { ...setup, renderer, coarse }
}

describe('the fade of tiles, compiled ahead', () => {
  it('waits for the tiles own shader to be drawn, then compiles the fading one without counting as loading', async () => {
    const renderer = createRenderer()
    const { tiles, load, show, update, standIns } = setUp()
    const render = vi.fn()

    tiles.addEventListener('needs-render', render)
    show(load(box()), true)
    update()
    expect(standIns()).toHaveLength(0)
    renderer.draw(tiles.group)
    await renderer.finish()
    render.mockClear()
    renderer.draw(tiles.group)
    // Its first draw asks for the frame that starts the compile.
    expect(render).toHaveBeenCalled()
    update()
    expect(standIns()).toHaveLength(1)
    const pending = backgroundCompilationsPending()
    const skipped = backgroundDrawsSkipped()

    renderer.draw(tiles.group)
    expect(backgroundCompilationsPending()).toBe(pending)
    expect(backgroundDrawsSkipped()).toBe(skipped)
    await renderer.finish()
    expect(renderer.synchronous).toHaveLength(0)
  })

  it('swaps tiles without a fade until it is compiled, then fades them', async () => {
    const { plugin, load, show, coarse, renderer } = await warmedUp()
    const fine = load(box())

    show(fine, true)
    expect(show(coarse, false)).toBe(false)
    expect(plugin.fadingTiles).toBe(0)
    await renderer.finish()
    show(coarse, true)
    expect(show(fine, false)).toBe(true)
    expect(plugin.fadingTiles).toBe(2)
  })
})

describe('the stand-ins of fading shaders', () => {
  it('keeps one stand-in per shader, which holds none of the tile textures', async () => {
    const { tiles, load, show, update, standIns } = await warmedUp()
    const map = new Texture()

    show(load(box()), true)
    update()
    expect(standIns()).toHaveLength(1)
    show(load(box(createMaterial({ map }))), true)
    show(load(box(createMaterial({ map: new Texture() }))), true)
    for (let frame = 0; frame < 4; frame++) update()

    expect(standIns()).toHaveLength(2)
    expect((standIns()[1]!.material as MeshStandardNodeMaterial).map).not.toBe(map)
    expect((standIns()[1]!.material as MeshStandardNodeMaterial).map).not.toBeNull()
    expect(tiles.group.children.every(child => !(child instanceof Mesh) || child.matrixWorld.determinant() === 0)).toBe(true)
  })

  it('compiles the shader its tiles then fade with', async () => {
    const { load, show, renderer, standIns, plugin, update } = await warmedUp()

    await renderer.finish()
    const material = createMaterial()

    show(load(box(material)), true)
    plugin.fadeDuration = 1e9
    update()
    await new Promise(resolve => {
      setTimeout(resolve, 5)
    })
    update()
    const [standIn] = standIns()

    expect(material.outputNode).not.toBeNull()
    expect((standIn!.material as NodeMaterial).outputNode).toBe(material.outputNode)
    expect((standIn!.material as NodeMaterial).customProgramCacheKey()).toBe(material.customProgramCacheKey())
  })
})

describe('the stand-ins of an app materials', () => {
  it('tells an alpha-masked material from an opaque one', async () => {
    const { load, show, update, standIns } = await warmedUp()

    show(load(box(createMaterial({ alphaTest: 0.5 }))), true)
    update()
    expect(standIns()).toHaveLength(2)
  })

  it('fades tiles whose materials each have nodes of their own', async () => {
    const { tiles, plugin, load, show, update, standIns, renderer } = await warmedUp()

    for (let index = 0; index < 10; index++) {
      show(load(box(createMaterial({ colorNode: color(0xffffff) as never }))), true)
      update()
      update()
      renderer.draw(tiles.group)
      await renderer.finish()
    }

    // One for the plain material, four for those with nodes.
    expect(standIns()).toHaveLength(5)
    expect(plugin.fadingTiles).toBeGreaterThan(0)
  })

  it('comes to rest with a tile of more shaders than it keeps', async () => {
    const { tiles, load, show, update, standIns } = await warmedUp()
    const model = new Group()
    const render = vi.fn()

    for (let index = 0; index < 24; index++) {
      const settings = { transparent: index % 2 > 0, depthWrite: index % 4 > 1, fog: index % 8 > 3, flatShading: index % 16 > 7, wireframe: index > 15 }

      model.add(box(createMaterial(settings)))
    }

    show(load(model), true)
    for (let frame = 0; frame < 30; frame++) update()

    tiles.addEventListener('needs-render', render)
    update()
    expect(standIns()).toHaveLength(16)
    expect(render).not.toHaveBeenCalled()
  })

  it('makes none for a material whose nodes sample a texture of its tile', async () => {
    const { load, show, update, standIns } = await warmedUp()
    const map = new Texture()

    show(load(box(createMaterial({ map, colorNode: texture(map).mul(0.5) as never }))), true)
    update()
    update()
    expect(standIns()).toHaveLength(1)
  })
})

describe('the fade of tiles, materials an app changed', () => {
  it.each<[string, number, TilesetMaterialCallback]>([
    [
      'samples the texture of its tile inside a function',
      1,
      material => void (material.colorNode = Fn(() => texture((material as MeshStandardNodeMaterial).map!).mul(0.5))()),
    ],
    [
      'took the texture off its material',
      1,
      material => {
        const { map } = material as MeshStandardNodeMaterial

        Object.assign(material, { map: null, colorNode: Fn(() => texture(map!))() })
      },
    ],
    ['changed no node', 2, material => void (material.alphaTest = 0.5)],
  ])('keeps no nodes of an app that may sample a texture of its tile: %s', async (_name, expected, customize) => {
    const { load, show, update, standIns, renderer, tiles } = await warmedUp()
    const materials = new TilesetMaterialsPlugin({ track: () => {} } as never, {} as never, () => customize)
    const mesh = new Mesh(new BoxGeometry(), new MeshStandardMaterial({ map: new Texture() }))

    materials.processTileModel(mesh, {} as Tile)
    show(load(mesh), true)

    for (let frame = 0; frame < 4; frame++) {
      renderer.draw(tiles.group)
      await renderer.finish()
      update()
    }

    expect(standIns()).toHaveLength(expected)
  })
})

describe('the fade of tiles, changes and exceptions', () => {
  it('hides a tile at once while its own shader still compiles', () => {
    const { plugin, load, show, update } = setUp()
    const coarse = load(box())

    createRenderer()
    show(coarse, true)
    update()
    expect(show(coarse, false)).toBe(false)
    expect(plugin.fadingTiles).toBe(0)
  })

  it('starts over when the tiles shaders change', async () => {
    const { plugin, show, coarse, renderer, standIns, update } = await warmedUp()
    const [old] = standIns()

    await renderer.finish()
    plugin.renewShaders()
    expect(standIns()).toHaveLength(0)
    expect(show(coarse, false)).toBe(false)
    show(coarse, true)
    update()
    expect(standIns()).toHaveLength(1)
    expect(standIns()[0]).not.toBe(old)
  })

  it('leaves out splats, and lets instanced meshes fade as they did', async () => {
    const { load, show, renderer, standIns, update, plugin } = await warmedUp()

    await renderer.finish()
    const splats = createMaterial({ transparent: true })

    excludeFromFade(splats)
    show(load(box(splats)), true)
    show(load(new InstancedMesh(new BoxGeometry(), createMaterial({ transparent: true }), 2)), true)
    update()
    expect(standIns()).toHaveLength(1)
    expect(plugin.fadingTiles).toBe(2)
  })

  it('removes its meshes with the plugin', async () => {
    const { plugin, standIns, tiles } = await warmedUp()

    plugin.dispose()
    expect(standIns()).toHaveLength(0)
    expect(() => tiles.emit('update-after')).not.toThrow()
  })
})

describe('the tiles a fade finishes quickly', () => {
  it('forgets a tile once it unloads, so it is not kept for good', () => {
    const { tiles, plugin, load } = setUp()
    const parent = load(new Mesh())
    const child = load(new Mesh())

    ;(child as unknown as { parent: Tile }).parent = parent
    tiles.visibleTiles.add(child)
    const quick = (plugin as unknown as { _quickFadeTiles: Set<Tile> })._quickFadeTiles

    tiles.emit('dispose-model', { tile: child, scene: (child as unknown as { engineData: { scene: Object3D } }).engineData.scene })
    expect(quick.has(parent)).toBe(true)

    tiles.emit('dispose-model', { tile: parent, scene: (parent as unknown as { engineData: { scene: Object3D } }).engineData.scene })
    expect(quick.has(parent)).toBe(false)
    plugin.dispose()
  })
})
