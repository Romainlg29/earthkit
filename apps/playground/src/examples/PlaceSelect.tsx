import type { Earth as EarthImpl } from '@earthkit/globe'
import { useState } from 'react'

import { SelectControl } from './controls'
import { flyToPlace, type Place } from './places'

/** A select of places: choosing one flies the camera there. The first place is the one the camera starts on. */
export const PlaceSelect = ({ label, places, earth }: { label: string; places: readonly Place[]; earth: EarthImpl | null }) => {
  const [current, setCurrent] = useState(places[0]!)

  return (
    <SelectControl
      label={label}
      value={current.name}
      options={places.map(place => ({ value: place.name, label: place.name }))}
      onValueChange={name => {
        const place = places.find(candidate => candidate.name === name)!

        setCurrent(place)
        flyToPlace(earth, place)
      }}
    />
  )
}
