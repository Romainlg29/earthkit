import { use, useImperativeHandle, useLayoutEffect, type Ref } from 'react'

import { ImageSource as ImageSourceImpl, VideoSource as VideoSourceImpl, type ImageSourceOptions, type VideoSourceOptions } from '../core/sources.js'
import { ImagerySourceContext, useRegisterSource } from './context.js'
import { useAttribution } from './sources.js'
import { useInstance } from './useInstance.js'

/**
 * The props of `<ImageSource>`: the options of the vanilla `ImageSource`.
 */
export type ImageSourceProps = ImageSourceOptions

/**
 * A picture stretched over four geographic `coordinates` (top-left, top-right, bottom-right, bottom-left), draped
 * on the terrain. New `coordinates` move it and a new `url` swaps it, both redrawing only the terrain they touch.
 * Goes inside `<Imagery>`. Wraps the vanilla `ImageSource`.
 *
 * @example
 * ```tsx
 * import { Imagery, ImageSource } from '@earthkit/globe/react'
 *
 * export const Survey = () => (
 *   <Imagery>
 *     <ImageSource
 *       url="https://example.com/survey.png"
 *       coordinates={[
 *         [-80.425, 46.437],
 *         [-71.516, 46.437],
 *         [-71.516, 37.936],
 *         [-80.425, 37.936],
 *       ]}
 *     />
 *   </Imagery>
 * )
 * ```
 */
export const ImageSource = ({ url, coordinates, attribution }: ImageSourceProps) => {
  // The corners are applied below without rebuilding; the key is by value, so an inline array does not rebuild.
  const source = useInstance(() => new ImageSourceImpl({ url, coordinates, attribution }), [])
  const cornersKey = JSON.stringify(coordinates)

  useLayoutEffect(() => {
    source.setUrl(url)
  }, [source, url])
  // By value: an inline array of corners is a new array each render.
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- cornersKey stands for coordinates
  useLayoutEffect(() => source.setCoordinates(coordinates), [source, cornersKey])
  useAttribution(source, attribution)
  useRegisterSource(use(ImagerySourceContext), source, 'ImageSource', 'Imagery')

  return null
}

/**
 * The props of `<VideoSource>`: the options of the vanilla `VideoSource`, and a ref to it.
 */
export interface VideoSourceProps extends VideoSourceOptions {
  /** Receives the vanilla `VideoSource`: `play()`, `pause()` and its `video` element. */
  ref?: Ref<VideoSourceImpl>
}

/**
 * A video stretched over four geographic `coordinates`, draped on the terrain; only the terrain it covers is
 * redrawn, per decoded frame. Goes inside `<Imagery>`. Wraps the vanilla `VideoSource`.
 *
 * @example
 * ```tsx
 * import { Imagery, VideoSource } from '@earthkit/globe/react'
 *
 * export const Loop = () => (
 *   <Imagery>
 *     <VideoSource
 *       urls={['https://example.com/loop.mp4']}
 *       coordinates={[
 *         [-122.51, 37.77],
 *         [-122.51, 37.7],
 *         [-122.38, 37.7],
 *         [-122.38, 37.77],
 *       ]}
 *     />
 *   </Imagery>
 * )
 * ```
 */
export const VideoSource = ({ ref, urls, coordinates, autoplay, loop, attribution }: VideoSourceProps) => {
  const urlsKey = Array.isArray(urls) ? urls.join('\0') : ''
  const source = useInstance(
    () => new VideoSourceImpl({ urls, coordinates, ...(autoplay !== undefined ? { autoplay } : {}), ...(loop !== undefined ? { loop } : {}), attribution }),
    [urlsKey, autoplay, loop],
  )
  const cornersKey = JSON.stringify(coordinates)

  // By value: an inline array of corners is a new array each render.
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- cornersKey stands for coordinates
  useLayoutEffect(() => source.setCoordinates(coordinates), [source, cornersKey])
  useAttribution(source, attribution)
  useImperativeHandle(ref, () => source, [source])
  useRegisterSource(use(ImagerySourceContext), source, 'VideoSource', 'Imagery')

  return null
}
