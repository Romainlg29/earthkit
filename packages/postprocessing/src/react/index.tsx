import { usePlugin } from '@earthkit/globe/react'
import { useImperativeHandle, useLayoutEffect, useState, type Ref } from 'react'

import { Bloom as BloomImpl, type BloomOptions } from '../effects/Bloom.js'
import { ColorGrading as ColorGradingImpl, type ColorGradingOptions } from '../effects/ColorGrading.js'
import { Vignette as VignetteImpl, type VignetteOptions } from '../effects/Vignette.js'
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
 * const [underwater] = useState(() => new Underwater())
 * <Earth>
 *   <Effect effect={underwater} enabled={diving} />
 * </Earth>
 * ```
 */
export function Effect({ effect, enabled = true }: EffectProps) {
  usePlugin(effect)
  useLayoutEffect(() => {
    effect.enabled = enabled
  }, [effect, enabled])
  return null
}

/** An effect made once from its options, with its settings and `enabled` applied as the props change (uniforms only). */
function useScreenEffect<T extends ScreenEffect & { setSettings(settings: S): void }, S, O extends S & { enabled?: boolean }>(
  create: () => T,
  { enabled = true, ...settings }: O,
  ref: Ref<T> | undefined,
): T {
  const [effect] = useState(create)
  usePlugin(effect)
  const key = JSON.stringify(settings)
  useLayoutEffect(() => {
    effect.setSettings(settings as unknown as S)
  }, [effect, key])
  useLayoutEffect(() => {
    effect.enabled = enabled
  }, [effect, enabled])
  useImperativeHandle(ref, () => effect, [effect])
  return effect
}

export interface BloomProps extends BloomOptions {
  ref?: Ref<BloomImpl>
}

/**
 * Light spilling around bright pixels, inside `<Earth>`: a `Bloom` plugin while mounted. `name` and `order` are read once.
 *
 * ```tsx
 * <Earth>
 *   <Atmosphere />
 *   <Bloom strength={0.4} />
 * </Earth>
 * ```
 */
export function Bloom({ ref, name, order, ...settings }: BloomProps) {
  useScreenEffect(() => new BloomImpl({ name, order, ...settings }), settings, ref)
  return null
}

export interface ColorGradingProps extends ColorGradingOptions {
  ref?: Ref<ColorGradingImpl>
}

/** Brightness, contrast and saturation, inside `<Earth>`: a `ColorGrading` plugin while mounted. `name` and `order` are read once. */
export function ColorGrading({ ref, name, order, ...settings }: ColorGradingProps) {
  useScreenEffect(() => new ColorGradingImpl({ name, order, ...settings }), settings, ref)
  return null
}

export interface VignetteProps extends VignetteOptions {
  ref?: Ref<VignetteImpl>
}

/** Darkened corners, inside `<Earth>`: a `Vignette` plugin while mounted. `name` and `order` are read once. */
export function Vignette({ ref, name, order, ...settings }: VignetteProps) {
  useScreenEffect(() => new VignetteImpl({ name, order, ...settings }), settings, ref)
  return null
}
