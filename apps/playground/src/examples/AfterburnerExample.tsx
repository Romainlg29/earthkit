import { useEffect, useState } from 'react'

import { AfterburnerCanvas } from '../AfterburnerDemo'
import { SliderControl, SwitchControl } from './controls'
import { ExampleSidebar } from './ExampleSidebar'
import './examples.css'

/**
 * `?example=afterburner`: a jet engine's plume from @aeronautic, drawn in its own volume pass over the globe, lit by
 * the atmosphere's sun and sky at the nozzle and hazed by the air in front of it. The scene owns its render pipeline,
 * so it keeps its own canvas (`AfterburnerCanvas`) and shows the gallery's sidebar beside it.
 */
export function AfterburnerExample() {
  const [throttle, setThrottle] = useState(1.1)
  const [plume, setPlume] = useState(true)
  useEffect(() => {
    document.title = 'Afterburner · earthkit playground'
  }, [])
  return (
    <div className="example-canvas">
      <AfterburnerCanvas throttle={throttle} plume={plume} />
      <ExampleSidebar
        title="Afterburner"
        description="An engine's exhaust 3 km above the ground west of Fuji, drawn by another library's volume pass. The atmosphere lights it with the sun and sky at the nozzle and hazes it with the air in front of it."
        panel={
          <>
            <SwitchControl label="Plume" checked={plume} onCheckedChange={setPlume} />
            <SliderControl label="Throttle" value={throttle} min={0.6} max={1.3} step={0.05} format={value => `${Math.round(value * 100)}%`} disabled={!plume} onValueChange={setThrottle} />
          </>
        }
      />
    </div>
  )
}
