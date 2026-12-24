import type { PluginContext } from '@earthkit/globe/plugin'
import type { CloudsOnScreen } from '../src/cloudsOnScreen.js'
import { PerspectiveCamera, Vector3 } from 'three'
import type { Clouds } from '../src/index.js'

export interface FakeAtmosphere {
  sunOcclusion: number
  overcastTopMeters: number
  drawnCloudShare?: number
  sunDirectionECEF: Vector3
  /** Added by `install`. */
  context?: { undrawnDeckBrightness: { value: number } }
}

export interface Registrations {
  passes: Map<string, number>
  skyLayers: string[]
}

export const install = (
  clouds: Clouds,
  atmosphere: FakeAtmosphere,
  {
    earth = { requestFrame: () => {}, atmosphere, date: new Date(0) },
    camera = groundCamera(),
    registrations = { passes: new Map(), skyLayers: [] } as Registrations,
  } = {},
): { update: () => void; dispose: () => void } => {
  atmosphere.context ??= { undrawnDeckBrightness: { value: 1 } }
  let update = (): void => {}
  let dispose = (): void => {}
  const context = {
    earth,
    apiVersion: 1,
    registerSunShadow: () => () => {},
    registerSkyLayer: ({ name }: { name: string }) => {
      registrations.skyLayers.push(name)

      return () => registrations.skyLayers.splice(registrations.skyLayers.indexOf(name), 1)
    },
    trackLoading: () => {},
    registerRenderPass: ({ name, order }: { name: string; order: number }) => {
      registrations.passes.set(name, order)

      return () => registrations.passes.delete(name)
    },
    onUpdate: (callback: (frame: { deltaSeconds: number; morph: number; camera: PerspectiveCamera }) => boolean) =>
      void (update = () => void callback({ deltaSeconds: 0, morph: 0, camera })),
    onDispose: (callback: () => void) => void (dispose = callback),
  } as unknown as PluginContext

  clouds.install(context)

  return { update: () => update(), dispose: () => dispose() }
}

/** On the ground at the equator, under the clouds. */
export const groundCamera = (): PerspectiveCamera => {
  const camera = new PerspectiveCamera()

  camera.position.set(6_378_237, 0, 0)

  return camera
}

export const atmosphereUnder = (): FakeAtmosphere => ({ sunOcclusion: 0, overcastTopMeters: 8000, drawnCloudShare: 0, sunDirectionECEF: new Vector3(1, 0, 0) })

/** As a build whose low-resolution pass is ready. */
export const compile = (clouds: Clouds): void => (clouds as unknown as { onScreen: CloudsOnScreen }).onScreen.built(null)
