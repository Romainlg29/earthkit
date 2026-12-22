import { useInstance, useRegisterImagerySource } from '@earthkit/globe/react'
import { useLayoutEffect } from 'react'

import { GeoTiffSource as GeoTiffSourceImpl, type GeoTiffSourceOptions } from '../GeoTiffSource.js'

/** The props of `<GeoTiffSource>`: the options of the vanilla `GeoTiffSource`. */
export type GeoTiffSourceProps = GeoTiffSourceOptions

/**
 * A GeoTIFF draped on the terrain, read by range requests when it is a cloud-optimised one. Goes inside `<Imagery>`. A new
 * file, or new bands or colours, loads its tiles again; keep `data`, `projection` and `createWorker` stable (memoised).
 *
 * @example
 * ```tsx
 * import { Imagery } from '@earthkit/globe/react'
 * import { GeoTiffSource } from '@earthkit/geotiff/react'
 *
 * export const Vegetation = () => (
 *   <Imagery opacity={0.8}>
 *     <GeoTiffSource url="https://example.com/ndvi.tif" colorStops={[[0, '#a50026'], [0.4, '#ffffbf'], [0.9, '#006837']]} />
 *   </Imagery>
 * )
 * ```
 */
export const GeoTiffSource = (props: GeoTiffSourceProps) => {
  const { data, projection, createWorker, attribution, ...values } = props
  const credit = typeof attribution === 'string' ? attribution : attribution?.join('\0')
  const source = useInstance(() => new GeoTiffSourceImpl(props), [data, projection, createWorker, JSON.stringify(values)])

  useLayoutEffect(() => {
    source.setAttribution(attribution)
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- keyed on the credit's value: a list written in the JSX is new on every render
  }, [source, credit])
  useRegisterImagerySource(source, 'GeoTiffSource')

  return null
}
