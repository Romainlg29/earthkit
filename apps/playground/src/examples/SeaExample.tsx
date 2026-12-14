import type { Earth as EarthImpl } from '@earthkit/globe'
import { Imagery, MapStyleSource } from '@earthkit/globe/react'
import { Water } from '@earthkit/water/react'
import { createContext, use, useMemo, useState, type ReactNode } from 'react'

import { rasterBasemapStyle } from './data'
import { SeaParts, seaTerrain } from './SeaParts'
import { ExampleShell } from './ExampleShell'
import { Boat } from './SeaBoat'
import { COASTS, SeaPanel, useSeaControls, type SeaSettings } from './SeaPanel'

/** A gale's light: dim, as under thick cloud (the atmosphere's default exposure is 10). */
const STORM_EXPOSURE = 4

/**
 * `?example=sea`: `@earthkit/water` on Terrarium elevation, whose heights below sea level say where the sea is. Pick a
 * preset or set the wind: the colour comes from the water's optics, the gloss, waves and whitecaps from the wind. Under
 * WebGPU the waves run in compute shaders, with foam on the crests that break, a displaced mesh near the camera and a
 * boat floating on it (a wave probe).
 */
export const SeaExample = () => {
  const [earth, setEarth] = useState<EarthImpl | null>(null)
  const sea = useSeaControls(earth)
  const style = useMemo(() => rasterBasemapStyle(), [])

  return (
    <SeaSettingsContext value={sea.settings}>
      <ExampleShell
        provider={SeaWater}
        title="Sea"
        description="A physically based sea: its colour from the water's optics, its gloss, waves and whitecaps from the wind. Fly low over the water to see the waves."
        camera={COASTS[0]!.view}
        atmosphereExposure={sea.preset === 'storm' ? STORM_EXPOSURE : undefined}
        onEarth={setEarth}
        terrain={seaTerrain}
        panel={<SeaPanel sea={sea} />}
      >
        <Imagery>
          <MapStyleSource style={style} />
        </Imagery>
        <Boat key={sea.coast.name} longitudeDegrees={sea.coast.view.center[0]} latitudeDegrees={sea.coast.view.center[1]} headingDegrees={sea.windDirection} />
      </ExampleShell>
    </SeaSettingsContext>
  )
}

const SeaSettingsContext = createContext<SeaSettings | null>(null)

/** The sea the example's panel and map share: its settings come from the example's state. */
const SeaWater = ({ children }: { children?: ReactNode }) => {
  const { settings, elevationSeafloor } = use(SeaSettingsContext)!

  return (
    <Water {...settings}>
      <SeaParts elevationSeafloor={elevationSeafloor} />
      {children}
    </Water>
  )
}
