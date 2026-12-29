import type { Earth as EarthImpl } from '@earthkit/globe'
import { createRandomStarCatalogue, StarCatalogue } from '@earthkit/stars'
import { Stars, useStarCatalogue } from '@earthkit/stars/react'
import { useState } from 'react'

import { BRIGHT_STARS } from './brightStars'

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

/** The brightest stars, built in: the package ships no catalogue. `?catalogue=<url>` loads a full file instead, `?sky=random` opens on the made-up sky. */
const brightCatalogue = StarCatalogue.fromStars(BRIGHT_STARS)
let randomCatalogue: StarCatalogue | null = null
/** A made-up sky to the naked eye's limit, made the first time it is shown. */
const getRandomCatalogue = (): StarCatalogue => (randomCatalogue ??= createRandomStarCatalogue({ seed: 7 }))
const query = new URLSearchParams(location.search)
const catalogueUrl = query.get('catalogue')

const LoadedStars = ({ url, faintestMagnitude }: { url: string; faintestMagnitude: number }) => (
  <Stars catalogue={useStarCatalogue(url)} faintestMagnitude={faintestMagnitude} />
)

/**
 * `?example=stars`: the real night sky. `<Stars>` draws the brightest stars at their places of date in place of the procedural
 * ones, at their magnitudes and in their colours, or a made-up sky to the naked eye's limit; drag the time bar to watch them turn and fade at dawn.
 */
export const StarsExample = () => {
  const [earth, setEarth] = useState<EarthImpl | null>(null)
  const [real, setReal] = useState(true)
  const [madeUp, setMadeUp] = useState(query.get('sky') === 'random')
  const [faintest, setFaintest] = useState(6.5)

  return (
    <ExampleShell
      title="Stars"
      description="The brightest stars at their apparent places, magnitudes and colours (a full catalogue file with ?catalogue=<url>). Drag the time bar to watch the sky turn."
      camera={SKIES[0]!.view}
      openingSolarHours={23}
      onEarth={setEarth}
      panel={
        <>
          <PlaceSelect label="Sky" places={SKIES} earth={earth} />
          <SwitchControl label="Catalogue stars" checked={real} onCheckedChange={setReal} />
          {catalogueUrl === null ? <SwitchControl label="Made-up sky" checked={madeUp} onCheckedChange={setMadeUp} /> : null}
          <SliderControl label="Faintest star" value={faintest} min={1} max={7} step={0.5} onValueChange={setFaintest} format={value => `mag ${value}`} />
        </>
      }
    >
      {real && catalogueUrl !== null ? <LoadedStars url={catalogueUrl} faintestMagnitude={faintest} /> : null}
      {real && catalogueUrl === null ? <Stars catalogue={madeUp ? getRandomCatalogue() : brightCatalogue} faintestMagnitude={faintest} /> : null}
    </ExampleShell>
  )
}
