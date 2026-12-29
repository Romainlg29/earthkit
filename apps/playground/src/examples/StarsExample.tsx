import type { Earth as EarthImpl } from '@earthkit/globe'
import { starCatalogueUrl } from '@earthkit/stars'
import { Stars, useStarCatalogue } from '@earthkit/stars/react'
import { useState } from 'react'

import { SliderControl, SwitchControl } from './controls'
import { ExampleShell } from './ExampleShell'
import { PlaceSelect } from './PlaceSelect'
import { placesFor } from './places'

const SKIES = placesFor(
  [
    { name: 'Orion from the Pic du Midi', view: { center: [0.1423, 42.9364, 2877], distanceMeters: 30, headingDegrees: 160, pitchDegrees: 28 } },
    { name: 'The pole star', view: { center: [0.1423, 42.9364, 2877], distanceMeters: 30, headingDegrees: 0, pitchDegrees: 40 } },
    { name: 'The Southern Cross from the Atacama', view: { center: [-70.4045, -24.6272, 2635], distanceMeters: 30, headingDegrees: 180, pitchDegrees: 30 } },
  ],
  [{ name: 'Orion over the fixture hills', view: { center: [-90, 0, 3900], distanceMeters: 30, headingDegrees: 180, pitchDegrees: 70 } }],
)

/**
 * `?example=stars`: the real night sky. `<Stars>` draws the 9 096 stars of the Bright Star Catalogue at their places of date
 * in place of the procedural ones, at their magnitudes and in their colours; drag the time bar to watch them turn and fade at dawn.
 */
export const StarsExample = () => {
  const [earth, setEarth] = useState<EarthImpl | null>(null)
  const [real, setReal] = useState(true)
  const [faintest, setFaintest] = useState(6.5)
  const catalogue = useStarCatalogue(starCatalogueUrl)

  return (
    <ExampleShell
      title="Stars"
      description="The 9 096 stars of the Bright Star Catalogue at their apparent places, magnitudes and colours. Drag the time bar to watch the sky turn."
      camera={SKIES[0]!.view}
      openingSolarHours={23}
      onEarth={setEarth}
      panel={
        <>
          <PlaceSelect label="Sky" places={SKIES} earth={earth} />
          <SwitchControl label="Catalogue stars" checked={real} onCheckedChange={setReal} />
          <SliderControl label="Faintest star" value={faintest} min={1} max={7} step={0.5} onValueChange={setFaintest} format={value => `mag ${value}`} />
        </>
      }
    >
      {real ? <Stars catalogue={catalogue} faintestMagnitude={faintest} /> : null}
    </ExampleShell>
  )
}
