import type { GeographicPosition } from '@earthkit/globe'
import { Imagery, MapStyleSource, useEarthEvent } from '@earthkit/globe/react'
import { useMemo, useState } from 'react'

import { selectionGlow } from '../effects/selectionGlow'
import { vignette } from '../effects/vignette'
import { ActionButton, ActionButtons, ControlStatus, SliderControl } from './controls'
import { rasterBasemapStyle, useFixtures } from './data'
import { pluginProvider } from '../PluginProvider'
import { ExampleShell } from './ExampleShell'

// Module scope: the plugins are created once and installed on the earth for the page's life.
const vignettePlugin = vignette()
const glowPlugin = selectionGlow({ color: '#f5f5f5', radiusMeters: 4000 })
const provider = pluginProvider([vignettePlugin, glowPlugin])

const VIEW = useFixtures
  ? { longitudeDegrees: -90, latitudeDegrees: 0, heightMeters: 0, distanceMeters: 60_000, headingDegrees: 0, pitchDegrees: -50 }
  : { longitudeDegrees: 6.865, latitudeDegrees: 45.83, heightMeters: 2000, distanceMeters: 60_000, headingDegrees: 0, pitchDegrees: -40 }

/** A click on the map moves the glow there; a click on the sky leaves it. */
const SelectOnClick = ({ onSelect }: { onSelect: (position: GeographicPosition) => void }) => {
  useEarthEvent('click', event => {
    const position = event.geographic
    if (position === null) return
    glowPlugin.select(position)
    onSelect(position)
  })
  return null
}

/**
 * `?example=effects`: the render pass and draped layer example plugins (src/effects/). A vignette in the `display`
 * stage, a highlight lift in the `radiance` stage, and a glow draped on the terrain around the place clicked.
 */
export const RenderPassesExample = () => {
  const [strength, setStrength] = useState(vignettePlugin.strength.value)
  const [selected, setSelected] = useState<GeographicPosition | null>(glowPlugin.selected)
  const style = useMemo(() => rasterBasemapStyle({ 'raster-saturation': -0.3 }), [])
  return (
    <ExampleShell
      title="Render passes"
      description="Plugins that add render passes and draped layers: a vignette over the finished picture, a lift of the brightest highlights, and a glow draped on the terrain. Click the map to move the glow."
      camera={VIEW}
      provider={provider}
      panel={
        <>
          <SliderControl
            label="Vignette"
            value={strength}
            min={0}
            max={1}
            step={0.05}
            format={value => `${Math.round(value * 100)}%`}
            onValueChange={value => {
              // A uniform: the pipeline is not rebuilt.
              vignettePlugin.strength.value = value
              setStrength(value)
            }}
          />
          <ActionButtons label="Glow">
            <ActionButton
              disabled={selected === null}
              onClick={() => {
                glowPlugin.select(null)
                setSelected(null)
              }}
            >
              Clear the glow
            </ActionButton>
          </ActionButtons>
          <ControlStatus>{selected === null ? 'Click the map to place the glow.' : `Glow at ${selected.latitudeDegrees.toFixed(3)}°, ${selected.longitudeDegrees.toFixed(3)}°`}</ControlStatus>
        </>
      }
    >
      <Imagery>
        <MapStyleSource style={style} />
      </Imagery>
      <SelectOnClick onSelect={setSelected} />
    </ExampleShell>
  )
}
