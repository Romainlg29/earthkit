import { EventDispatcher, Matrix4, PerspectiveCamera } from 'three'
import { describe, expect, it } from 'vitest'

import { SettledSelectionPlugin } from '../src/tiles/SettledSelectionPlugin.js'

class FakeTiles extends EventDispatcher<Record<string, object>> {
  readonly cameras = [new PerspectiveCamera()]
  readonly group = { matrixWorld: new Matrix4() }
  errorTarget = 2
  isLoading = false
  readonly stats = { queued: 0, downloading: 0, parsing: 0 }
  readonly view = { morph: 0, anchorMercatorXMeters: 0, anchorLatitudeRadians: 0, scale: 1, firstWorldCopy: 0, worldCopyCount: 1 }
}

const settled = () => {
  const tiles = new FakeTiles()
  const plugin = new SettledSelectionPlugin()

  plugin.init(tiles as never)
  while (plugin.doTilesNeedUpdate());

  return { tiles, plugin }
}

describe('SettledSelectionPlugin', () => {
  it('skips the selection once nothing changed for a few updates', () => {
    const { plugin } = settled()

    expect(plugin.doTilesNeedUpdate()).toBe(false)
  })

  it('selects again when the camera moves, zooms, or the flat map pans', () => {
    const changes: ((tiles: FakeTiles) => void)[] = [
      tiles => tiles.cameras[0]!.matrixWorld.makeTranslation(1, 0, 0),
      tiles => {
        tiles.cameras[0]!.fov = 20
        tiles.cameras[0]!.updateProjectionMatrix()
      },
      tiles => (tiles.view.morph = 1),
      tiles => (tiles.errorTarget = 8),
    ]

    for (const change of changes) {
      const { tiles, plugin } = settled()

      change(tiles)
      expect(plugin.doTilesNeedUpdate()).toBe(true)
    }

    const { tiles, plugin } = settled()

    tiles.view.morph = 1
    while (plugin.doTilesNeedUpdate());

    tiles.view.anchorMercatorXMeters = 100
    expect(plugin.doTilesNeedUpdate()).toBe(true)
  })

  it('selects while tiles load, and again once one arrives, fails or goes', () => {
    const { tiles, plugin } = settled()

    tiles.stats.downloading = 1
    for (let update = 0; update < 10; update++) expect(plugin.doTilesNeedUpdate()).toBe(true)

    // Its own tiles are in, but the queues it shares with another tileset are not idle: only a selection clears this.
    tiles.stats.downloading = 0
    tiles.isLoading = true
    for (let update = 0; update < 10; update++) expect(plugin.doTilesNeedUpdate()).toBe(true)

    tiles.isLoading = false
    while (plugin.doTilesNeedUpdate());

    for (const type of ['load-model', 'load-error', 'dispose-model', 'needs-update', 'tile-visibility-change']) {
      tiles.dispatchEvent({ type })
      expect(plugin.doTilesNeedUpdate()).toBe(true)
      while (plugin.doTilesNeedUpdate());
    }
  })

  it('still selects now and then at rest, for a field an app set on the tiles', () => {
    const { plugin } = settled()
    let selections = 0

    for (let update = 0; update < 120; update++) if (plugin.doTilesNeedUpdate()) selections++

    expect(selections).toBe(4)
  })
})
