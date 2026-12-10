import { useInstance, useInstallPlugin } from '@earthkit/globe/react'
import { useImperativeHandle, useLayoutEffect, type Ref } from 'react'

import { BLOOM_DEFAULTS, Bloom as BloomImpl, type BloomOptions } from '../effects/Bloom.js'
import { COLOR_GRADING_DEFAULTS, ColorGrading as ColorGradingImpl, type ColorGradingOptions } from '../effects/ColorGrading.js'
import { VIGNETTE_DEFAULTS, Vignette as VignetteImpl, type VignetteOptions } from '../effects/Vignette.js'
import type { ScreenEffect } from '../ScreenEffect.js'

export interface EffectProps {
  /** Any `ScreenEffect`, made once by the app (or by another package): installed while mounted. */
  effect: ScreenEffect
  /** False keeps it mounted without its pass. Default: true. */
  enabled?: boolean
}

/**
 * Installs a screen effect inside `<Earth>` while mounted: for effects of your own or from another package.
 *
 * ```tsx
 * const underwater = useInstance(() => new Underwater(), [])
 * <Earth>
 *   <Effect effect={underwater} enabled={diving} />
 * </Earth>
 * ```
 */
export const Effect = ({ effect, enabled = true }: EffectProps) => {
  // Before the plugin is installed, so a disabled effect never registers a pass to remove it again.
  useLayoutEffect(() => {
    effect.enabled = enabled
  }, [effect, enabled])
  useInstallPlugin(effect)
  return null
}

/**
 * An effect made once from its options, with its settings and `enabled` applied as the props change (uniforms only). A
 * prop left out goes back to the effect's default. For a component of your own around an effect with `setSettings`:
 *
 * ```tsx
 * function Underwater({ ref, ...props }: UnderwaterProps) {
 *   useScreenEffect(() => new UnderwaterImpl(props), UNDERWATER_DEFAULTS, props, ref)
 *   return null
 * }
 * ```
 */
export const useScreenEffect = <T extends ScreenEffect & { setSettings(settings: S): void }, S extends object, O extends S & { enabled?: boolean }>(
  create: () => T,
  defaults: Readonly<Required<S>>,
  { enabled = true, ...settings }: O,
  ref: Ref<T> | undefined,
): T => {
  const effect = useInstance(create, [])
  // Before the plugin is installed, so a disabled effect never registers a pass to remove it again.
  useLayoutEffect(() => {
    effect.enabled = enabled
  }, [effect, enabled])
  useInstallPlugin(effect)
  const key = JSON.stringify(settings)
  useLayoutEffect(() => {
    effect.setSettings({ ...defaults, ...withoutUndefined(settings) } as S)
  }, [effect, key])
  useImperativeHandle(ref, () => effect, [effect])
  return effect
}

const withoutUndefined = (settings: object): object => {
  return Object.fromEntries(Object.entries(settings).filter(([, value]) => value !== undefined))
}

export interface BloomProps extends BloomOptions {
  ref?: Ref<BloomImpl>
}

/**
 * Light spilling around bright pixels, inside `<Earth>`: a `Bloom` plugin while mounted. `name`, `order` and `standby` are read once.
 *
 * ```tsx
 * <Earth>
 *   <Atmosphere />
 *   <Bloom strength={0.4} />
 * </Earth>
 * ```
 */
export const Bloom = ({ ref, name, order, standby, ...settings }: BloomProps) => {
  useScreenEffect(() => new BloomImpl({ name, order, standby, ...settings }), BLOOM_DEFAULTS, settings, ref)
  return null
}

export interface ColorGradingProps extends ColorGradingOptions {
  ref?: Ref<ColorGradingImpl>
}

/** Brightness, contrast and saturation, inside `<Earth>`: a `ColorGrading` plugin while mounted. `name`, `order` and `standby` are read once. */
export const ColorGrading = ({ ref, name, order, standby, ...settings }: ColorGradingProps) => {
  useScreenEffect(() => new ColorGradingImpl({ name, order, standby, ...settings }), COLOR_GRADING_DEFAULTS, settings, ref)
  return null
}

export interface VignetteProps extends VignetteOptions {
  ref?: Ref<VignetteImpl>
}

/** Darkened corners, inside `<Earth>`: a `Vignette` plugin while mounted. `name`, `order` and `standby` are read once. */
export const Vignette = ({ ref, name, order, standby, ...settings }: VignetteProps) => {
  useScreenEffect(() => new VignetteImpl({ name, order, standby, ...settings }), VIGNETTE_DEFAULTS, settings, ref)
  return null
}
