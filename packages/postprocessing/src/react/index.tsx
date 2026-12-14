import { useEarthRenderPipeline, useInstallPlugin, useInstance } from '@earthkit/globe/react'
import { useImperativeHandle, useLayoutEffect, type Ref } from 'react'

import { BLOOM_DEFAULTS, Bloom as BloomImpl, type BloomOptions } from '../effects/Bloom.js'
import { COLOR_GRADING_DEFAULTS, ColorGrading as ColorGradingImpl, type ColorGradingOptions } from '../effects/ColorGrading.js'
import { VIGNETTE_DEFAULTS, Vignette as VignetteImpl, type VignetteOptions } from '../effects/Vignette.js'
import type { ScreenEffect } from '../ScreenEffect.js'

/** The props of `<Effect>`. */
export interface EffectProps {
  /** Any `ScreenEffect`, made once by the app (or by another package): installed while mounted. */
  effect: ScreenEffect
  /** False keeps it mounted without its pass. Default: true. */
  active?: boolean
}

/**
 * Installs a screen effect inside `<RenderPipeline>` while mounted: for effects of your own or from another package.
 *
 * @example
 * import { Earth, RenderPipeline } from '@earthkit/globe/react'
 * import { Effect } from '@earthkit/postprocessing/react'
 * import { Vignette } from '@earthkit/postprocessing'
 *
 * const vignette = new Vignette({ strength: 0.6 })
 *
 * const View = ({ cinematic }: { cinematic: boolean }) => (
 *   <Earth>
 *     <RenderPipeline>
 *       <Effect effect={vignette} active={cinematic} />
 *     </RenderPipeline>
 *   </Earth>
 * )
 */
export const Effect = ({ effect, active = true }: EffectProps) => {
  useEarthRenderPipeline()
  // Before the plugin is installed, so an inactive effect never registers a pass to remove it again.
  useLayoutEffect(() => {
    effect.active = active
  }, [effect, active])
  useInstallPlugin(effect)

  return null
}

/**
 * An effect made once from its options, with its settings and `active` applied as the props change (uniforms only). A
 * prop left out goes back to the effect's default. For a component of your own around an effect with `setSettings`.
 *
 * @example
 * import { Bloom, BLOOM_DEFAULTS, type BloomOptions } from '@earthkit/postprocessing'
 * import { useScreenEffect } from '@earthkit/postprocessing/react'
 *
 * const Glow = ({ name, order, ...settings }: BloomOptions) => {
 *   useScreenEffect(() => new Bloom({ name, order, ...settings }), BLOOM_DEFAULTS, settings, undefined)
 *   return null
 * }
 */
export const useScreenEffect = <
  EffectType extends ScreenEffect & { setSettings(settings: Settings): void },
  Settings extends object,
  Options extends Settings & { active?: boolean },
>(
  create: () => EffectType,
  defaults: Readonly<Required<Settings>>,
  { active = true, ...settings }: Options,
  ref: Ref<EffectType> | undefined,
): EffectType => {
  useEarthRenderPipeline()
  const effect = useInstance(create, [])

  // Before the plugin is installed, so an inactive effect never registers a pass to remove it again.
  useLayoutEffect(() => {
    effect.active = active
  }, [effect, active])
  useInstallPlugin(effect)
  const key = JSON.stringify(settings)

  useLayoutEffect(() => {
    effect.setSettings({ ...defaults, ...withoutUndefined(settings) } as Settings)
  }, [effect, key])
  useImperativeHandle(ref, () => effect, [effect])

  return effect
}

const withoutUndefined = (settings: object): object => {
  return Object.fromEntries(Object.entries(settings).filter(([, value]) => value !== undefined))
}

/** The props of `<Bloom>`: a `BloomOptions` and a `ref` to the `Bloom` plugin. */
export interface BloomProps extends BloomOptions {
  ref?: Ref<BloomImpl>
}

/**
 * Light spilling around bright pixels, inside `<RenderPipeline>`: a `Bloom` plugin while mounted. `name` and `order` are read once.
 *
 * @example
 * import { Atmosphere, Earth, RenderPipeline } from '@earthkit/globe/react'
 * import { Bloom } from '@earthkit/postprocessing/react'
 *
 * const View = () => (
 *   <Earth>
 *     <RenderPipeline>
 *       <Atmosphere />
 *       <Bloom strength={0.4} />
 *     </RenderPipeline>
 *   </Earth>
 * )
 */
export const Bloom = ({ ref, name, order, ...settings }: BloomProps) => {
  useScreenEffect(() => new BloomImpl({ name, order, ...settings }), BLOOM_DEFAULTS, settings, ref)

  return null
}

/** The props of `<ColorGrading>`: a `ColorGradingOptions` and a `ref` to the `ColorGrading` plugin. */
export interface ColorGradingProps extends ColorGradingOptions {
  ref?: Ref<ColorGradingImpl>
}

/**
 * Brightness, contrast and saturation, inside `<RenderPipeline>`: a `ColorGrading` plugin while mounted. `name` and `order` are read once.
 *
 * @example
 * import { Earth, RenderPipeline } from '@earthkit/globe/react'
 * import { ColorGrading } from '@earthkit/postprocessing/react'
 *
 * const View = () => (
 *   <Earth>
 *     <RenderPipeline>
 *       <ColorGrading contrast={1.05} saturation={1.15} />
 *     </RenderPipeline>
 *   </Earth>
 * )
 */
export const ColorGrading = ({ ref, name, order, ...settings }: ColorGradingProps) => {
  useScreenEffect(() => new ColorGradingImpl({ name, order, ...settings }), COLOR_GRADING_DEFAULTS, settings, ref)

  return null
}

/** The props of `<Vignette>`: a `VignetteOptions` and a `ref` to the `Vignette` plugin. */
export interface VignetteProps extends VignetteOptions {
  ref?: Ref<VignetteImpl>
}

/**
 * Darkened corners, inside `<RenderPipeline>`: a `Vignette` plugin while mounted. `name` and `order` are read once.
 *
 * @example
 * import { Earth, RenderPipeline } from '@earthkit/globe/react'
 * import { Vignette } from '@earthkit/postprocessing/react'
 *
 * const View = () => (
 *   <Earth>
 *     <RenderPipeline>
 *       <Vignette strength={0.4} />
 *     </RenderPipeline>
 *   </Earth>
 * )
 */
export const Vignette = ({ ref, name, order, ...settings }: VignetteProps) => {
  useScreenEffect(() => new VignetteImpl({ name, order, ...settings }), VIGNETTE_DEFAULTS, settings, ref)

  return null
}
