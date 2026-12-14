import { useThree } from '@react-three/fiber/extension'
import { FiberProvider } from 'its-fine'
import { use, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'
import type { WebGPURenderer } from 'three/webgpu'

import { Controls as ControlsImpl, type MapControl } from '../controls/Controls.js'
import type { ControlsLocale } from '../controls/locale.js'
import { ControlsContext } from './context.js'
import { useDomRoot } from './domRoot.js'

/**
 * The props of `<Controls>`: its class, its style, where it goes and the controls inside it.
 */
export interface ControlsProps {
  /** Class names for the element (it has none of its own). Place it over the map with them. */
  className?: string
  /** Inline style of the element. */
  style?: CSSProperties
  /** Where the element goes. Default: the element around the canvas. */
  container?: HTMLElement | null
  /** Your controls, as HTML: buttons built with `useNavigationControl`, `useScaleControl` and the other hooks. */
  children?: ReactNode
}

/**
 * An unstyled `<div>` over the map for your controls, from inside `<Earth>`: its children are rendered as HTML in the
 * element around the canvas, where hooks such as `useNavigationControl` and `useEarth` work. It has no CSS of its own:
 * place it with `className` or `style`. Presses, clicks and wheel turns inside it never reach the map.
 *
 * @example
 * ```tsx
 * import { Controls, useNavigationControl } from '@earthkit/globe/react'
 *
 * function ZoomButtons() {
 *   const { zoomIn, zoomOut } = useNavigationControl()
 *   return (
 *     <>
 *       <button onClick={zoomIn}>+</button>
 *       <button onClick={zoomOut}>−</button>
 *     </>
 *   )
 * }
 *
 * export const Overlay = () => (
 *   <Controls className="top-right">
 *     <ZoomButtons />
 *   </Controls>
 * )
 * ```
 */
export const Controls = (props: ControlsProps) => {
  return (
    <FiberProvider>
      <ControlsContent {...props} />
    </FiberProvider>
  )
}

const ControlsContent = ({ className, style, container, children }: ControlsProps) => {
  const parent = useControlsContainer(container)
  const [controls, setControls] = useState<ControlsImpl | null>(null)

  useLayoutEffect(() => {
    if (parent === null) return

    const created = new ControlsImpl({ container: parent })

    setControls(created)

    return () => {
      setControls(null)
      created.dispose()
    }
  }, [parent])

  useLayoutEffect(() => {
    if (controls === null) return

    controls.element.className = className ?? ''
  }, [controls, className])

  const appliedStyle = useRef<string[]>([])

  useLayoutEffect(() => {
    if (controls === null) return

    const elementStyle = controls.element.style

    for (const property of appliedStyle.current) elementStyle.removeProperty(property)

    appliedStyle.current = []
    for (const [key, value] of Object.entries(style ?? {}) as Array<[string, unknown]>) {
      if (value === undefined || value === null || value === false) continue

      const property = cssPropertyName(key)

      elementStyle.setProperty(property, cssValue(key, value))
      appliedStyle.current.push(property)
    }
  })

  useDomRoot(controls?.element ?? null, <ControlsContext value={controls}>{children}</ControlsContext>)

  return null
}

/** Properties whose numbers take no unit, as React treats them. */
const UNITLESS_PROPERTIES = new Set([
  'opacity',
  'zIndex',
  'flex',
  'flexGrow',
  'flexShrink',
  'order',
  'fontWeight',
  'lineHeight',
  'zoom',
  'gridRow',
  'gridColumn',
  'aspectRatio',
])

/** `marginTop` → `margin-top`, `WebkitBackdropFilter` → `-webkit-backdrop-filter`; custom properties stay as they are. */
const cssPropertyName = (key: string): string => {
  if (key.startsWith('--')) return key

  return key.replace(/^(Webkit|Moz|ms)(?=[A-Z])/, prefix => `-${prefix.toLowerCase()}`).replaceAll(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)
}

/** A style value as React writes it: numbers get `px` unless the property is unitless or custom. */
const cssValue = (key: string, value: unknown): string => {
  if (typeof value === 'number' && value !== 0 && !key.startsWith('--') && !UNITLESS_PROPERTIES.has(key)) return `${value}px`

  return String(value)
}

/**
 * The vanilla `Controls` of the nearest `<Controls>`, or null outside one.
 *
 * @example
 * ```tsx
 * import { useControls } from '@earthkit/globe/react'
 *
 * export const Probe = () => {
 *   const controls = useControls() // null outside <Controls>
 *   console.log(controls?.element)
 *   return null
 * }
 * ```
 */
export const useControls = (): ControlsImpl | null => {
  return use(ControlsContext)
}

/**
 * `container`, or the element around the canvas.
 * @internal
 */
export const useControlsContainer = (container: HTMLElement | null | undefined): HTMLElement | null => {
  const renderer = useThree(state => state.renderer) as unknown as WebGPURenderer

  return container ?? renderer.domElement.parentElement
}

/** What to spread on a `<button>`: its type, accessible name, tooltip, and press. */
export interface ControlButtonProps {
  type: 'button'
  'aria-label': string
  title: string
  onClick: () => void
  disabled?: boolean
  hidden?: boolean
  'aria-pressed'?: boolean
  'aria-busy'?: boolean
}

/** @internal */
export const buttonProps = (label: string, onClick: () => void, extra?: Partial<ControlButtonProps>): ControlButtonProps => {
  return { type: 'button', 'aria-label': label, title: label, onClick, ...extra }
}

/**
 * Follows a headless control's state; the control listens to the earth while the component is mounted.
 * @internal
 */
export const useControlState = <State extends object>(control: MapControl<State>): State => {
  return useSyncExternalStore(control.subscribe, control.getState, control.getState)
}

/** @internal */
export const localeKey = (locale: Partial<ControlsLocale> | undefined): string | undefined => {
  return locale === undefined ? undefined : JSON.stringify(locale)
}
