import { Imagery, type ImageryProps } from '@earthkit/globe/react'
import { useCallback, useRef, type ComponentProps, type ReactNode } from 'react'

import type { Imagery as ImageryImpl } from '@earthkit/globe'
import type { CompareSide } from '../Compare.js'
import { useCompare } from './store.js'

/** Props of `<CompareBefore>` and `<CompareAfter>`: those of `<Imagery>` (`opacity`, source children), without `screenClip` and `ref`, which the comparison owns. */
export type CompareSideProps = Omit<ImageryProps, 'screenClip' | 'ref'>

const CompareSideLayer = ({ side, ...props }: CompareSideProps & { side: CompareSide }): ReactNode => {
  const compare = useCompare()
  const current = useRef<ImageryImpl | null>(null)
  // `<Imagery>` calls its ref with the layer, and with null before it hands over a rebuilt one or unmounts: a function
  // component's ref never runs a returned cleanup, so the old layer leaves the comparison on null.
  const ref = useCallback(
    (imagery: ImageryImpl | null) => {
      if (current.current !== null) compare.removeImagery(current.current)

      current.current = imagery
      if (imagery !== null) compare.addImagery(imagery, side)
    },
    [compare, side],
  )

  return <Imagery {...props} ref={ref} />
}

/**
 * An imagery layer shown before the line only (left of a vertical one, above a horizontal one): `<Imagery>` with the
 * comparison's clip. Its children are imagery sources. Put it inside `<Earth>`, under the `<CompareProvider>`.
 * @example
 * ```tsx
 * import { CompareBefore } from '@earthkit/compare/react'
 * import { MapStyleSource } from '@earthkit/globe/react'
 * const Streets = () => (
 *   <CompareBefore>
 *     <MapStyleSource url="https://tiles.openfreemap.org/styles/liberty" />
 *   </CompareBefore>
 * )
 * ```
 */
export const CompareBefore = (props: CompareSideProps): ReactNode => <CompareSideLayer {...props} side="before" />

/**
 * An imagery layer shown after the line only (right of a vertical one, below a horizontal one): `<Imagery>` with the
 * comparison's clip. Its children are imagery sources. Put it inside `<Earth>`, under the `<CompareProvider>`.
 * @example
 * ```tsx
 * import { CompareAfter } from '@earthkit/compare/react'
 * import { RasterTileSource } from '@earthkit/globe/react'
 * const Satellite = () => (
 *   <CompareAfter>
 *     <RasterTileSource url="https://example.com/satellite/{z}/{x}/{y}.jpg" levels={15} />
 *   </CompareAfter>
 * )
 * ```
 */
export const CompareAfter = (props: CompareSideProps): ReactNode => <CompareSideLayer {...props} side="after" />

/** The props of `<CompareHandle>`: those of a `<div>`, and the handle's accessible name. */
export interface CompareHandleProps extends Omit<ComponentProps<'div'>, 'ref'> {
  /** The accessible name, unless it has one (`aria-label`, `aria-labelledby`). Default: `'Comparison position'`. */
  label?: string
}

/**
 * The slider's handle: a `<div role="slider">` that drags and answers the arrow keys, Page Up and Page Down. It gets the
 * `--compare-position` CSS property (`'37.5%'`) to place it with, so a drag re-renders nothing. Unstyled; its children
 * are your grip. Put it over the canvas, in the box the canvas fills.
 * @example
 * ```tsx
 * import { CompareHandle } from '@earthkit/compare/react'
 * // .swiper { left: var(--compare-position) }
 * const Handle = () => <CompareHandle label="Street map and satellite" className="swiper" />
 * ```
 */
export const CompareHandle = ({ label, ...rest }: CompareHandleProps): ReactNode => {
  const compare = useCompare()
  const ref = useCallback(
    (element: HTMLDivElement | null) => (element === null ? undefined : compare.attachHandle(element, label === undefined ? {} : { label })),
    [compare, label],
  )

  return <div {...rest} ref={ref} />
}
