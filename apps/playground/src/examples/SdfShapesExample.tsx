import type { CameraView, ElevatedTuple, Earth as EarthImpl } from '@earthkit/globe'
import { Imagery, MapStyleSource } from '@earthkit/globe/react'
import { useMemo, useState } from 'react'

import { capsule, roundedBox, smoothUnion, sphere, subtract, torus, translate, union, type DistanceFunction } from '../sdf/distance'
import { SdfShape } from '../sdf/SdfShape'
import { sdfShapes } from '../sdf/sdfShapes'
import { ActionButton, ActionButtons, SegmentedControl, SelectControl } from './controls'
import { rasterBasemapStyle, useFixtures } from './data'
import { pluginProvider } from '../PluginProvider'
import { ExampleShell } from './ExampleShell'

// Module scope: the plugin is created once and installed on the earth for the page's life.
const plugin = sdfShapes()
const provider = pluginProvider([plugin])

/** The summit the shape stands on, its lower half in the mountain: the fixture's highest hill, or Fuji. */
const PEAK: ElevatedTuple = useFixtures ? [-90, 0, 3900] : [138.7274, 35.3606, 3776]

/** Distance functions built from the example's primitives, each traced in a box of the same size. */
const SHAPES: Record<string, { label: string; distanceFunction: DistanceFunction }> = {
  beacon: {
    label: 'Beacon',
    distanceFunction: union(smoothUnion(sphere(260), translate(capsule(90, 450), [0, 0, -450]), 120), translate(torus(420, 50), [0, 0, 100])),
  },
  rings: {
    label: 'Rings',
    distanceFunction: union(translate(torus(400, 45), [0, 0, 300]), translate(torus(300, 45), [0, 0, 0]), translate(torus(200, 45), [0, 0, -300])),
  },
  carved: { label: 'Carved cube', distanceFunction: subtract(roundedBox([320, 320, 320], 40), sphere(400)) },
}

type ShapeName = keyof typeof SHAPES

/** The starting view: the summit from the south-west, close enough to see the shape cut into it. */
const VIEW: CameraView = { center: PEAK, distanceMeters: 4500, headingDegrees: 30, pitchDegrees: -20 }

const COLORS = { orange: '#ff5a1f', white: '#f5f5f5', blue: '#2f7fd8' }

type ColorName = keyof typeof COLORS

/**
 * `?example=sdf`: an example plugin that raymarches signed-distance shapes on the globe (src/sdf/). Each shape writes
 * its true depth, so the mountain hides its lower half, it hides the mountain, and the atmosphere hazes it.
 */
export const SdfShapesExample = () => {
  const [earth, setEarth] = useState<EarthImpl | null>(null)
  const [shape, setShape] = useState<ShapeName>('beacon')
  const [color, setColor] = useState<ColorName>('orange')
  const style = useMemo(() => rasterBasemapStyle(), [])

  return (
    <ExampleShell
      title="SDF shapes"
      description="A plugin that draws raymarched signed-distance shapes, lit by the sun and sky. The shape stands half buried in the summit: terrain and shape hide each other pixel by pixel."
      camera={VIEW}
      onEarth={setEarth}
      provider={provider}
      panel={
        <>
          <SelectControl
            label="Shape"
            value={shape}
            options={Object.entries(SHAPES).map(([value, { label }]) => ({ value: value as ShapeName, label }))}
            onValueChange={setShape}
          />
          <SegmentedControl
            label="Colour"
            value={color}
            options={(Object.keys(COLORS) as ColorName[]).map(name => ({ value: name, label: name[0]!.toUpperCase() + name.slice(1) }))}
            onValueChange={setColor}
          />
          <ActionButtons label="View">
            <ActionButton onClick={() => void earth?.camera.flyTo(VIEW)}>Close up</ActionButton>
            <ActionButton onClick={() => void earth?.camera.flyTo({ ...VIEW, distanceMeters: 30_000, pitchDegrees: -30 })}>From afar</ActionButton>
          </ActionButtons>
        </>
      }
    >
      <Imagery>
        <MapStyleSource style={style} />
      </Imagery>
      <SdfShape plugin={plugin} position={PEAK} halfSizeMeters={[480, 480, 1000]} distanceFunction={SHAPES[shape]!.distanceFunction} color={COLORS[color]} />
    </ExampleShell>
  )
}
