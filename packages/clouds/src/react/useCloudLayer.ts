import { useInstallPlugin } from '@earthkit/globe/react'
import { useImperativeHandle, useLayoutEffect, type Ref } from 'react'

import type { Clouds } from '../Clouds.js'
import type { CloudSettings } from '../cloudSettings.js'

/**
 * Installs a cloud layer while mounted, and applies its settings as their values change.
 *
 * @internal
 */
export const useCloudLayer = <Layer extends Clouds>(clouds: Layer, settings: CloudSettings, ref: Ref<Layer> | undefined): void => {
  useInstallPlugin(clouds)
  const key = JSON.stringify(settings)

  useLayoutEffect(() => {
    // `shadows` belongs to <CloudShadows>, which mounted first.
    clouds.setSettings({ ...settings, shadows: clouds.state.shadows })
    // oxlint-disable-next-line react/exhaustive-deps -- `key` is the settings by value: the object is new at each render.
  }, [clouds, key])
  useImperativeHandle(ref, () => clouds, [clouds])
}
