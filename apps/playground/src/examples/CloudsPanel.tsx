import type { Earth as EarthImpl } from '@earthkit/globe'
import type { CloudQuality, CloudType } from '@earthkit/clouds'

import { SegmentedControl, SelectControl, SliderControl, SwitchControl } from './controls'
import { type Place } from './places'
import { PlaceSelect } from './PlaceSelect'

/** From orbit down to under the clouds: the same shell is seen from above, across and below. */
export const VIEWS: Place[] = [
  { name: 'From orbit', view: { center: [-30, 25, 0], distanceMeters: 12_000_000, headingDegrees: 0, pitchDegrees: -90 } },
  { name: 'A region', view: { center: [-5, 45, 0], distanceMeters: 900_000, headingDegrees: 20, pitchDegrees: -45 } },
  { name: 'Above the clouds', view: { center: [2.35, 48.85, 0], distanceMeters: 40_000, headingDegrees: 250, pitchDegrees: -12 } },
  { name: 'Under the clouds', view: { center: [2.35, 48.85, 0], distanceMeters: 400, headingDegrees: 250, pitchDegrees: -2 } },
]

export interface CloudSettings {
  coverage: number
  altitudeMeters: number
  densityScale: number
  thicknessMeters: number
  windMetersPerSecond: number
  mapped: boolean
  shadows: boolean
  cloudType: CloudType | 'varied'
  layersAbove: boolean
  quality: CloudQuality | 'auto'
}

interface CloudsPanelProps {
  earth: EarthImpl | null
  settings: CloudSettings
  /** The quality the low layer draws at, with `'auto'` resolved. */
  quality: CloudQuality
  onChange: (changes: Partial<CloudSettings>) => void
}

const CLOUD_TYPE_OPTIONS = [
  { value: 'varied', label: 'Varied' },
  { value: 'cirrus', label: 'Cirrus' },
  { value: 'stratus', label: 'Stratus' },
  { value: 'stratocumulus', label: 'Stratocumulus' },
  { value: 'cumulus', label: 'Cumulus' },
]

/** The view, where the coverage comes from, the cloud type and the switches. */
export const CloudsChoices = ({ earth, settings, quality, onChange }: CloudsPanelProps) => {
  return (
    <>
      <PlaceSelect label="View" places={VIEWS} earth={earth} />
      <SegmentedControl
        label="Coverage from"
        value={settings.mapped ? 'map' : 'procedural'}
        options={[
          { value: 'procedural', label: 'Procedural' },
          { value: 'map', label: 'Coverage map' },
        ]}
        onValueChange={value => onChange({ mapped: value === 'map' })}
      />
      <SelectControl
        label="Cloud type"
        value={settings.cloudType}
        options={CLOUD_TYPE_OPTIONS}
        onValueChange={value => onChange({ cloudType: value as CloudType | 'varied' })}
      />
      <SwitchControl
        label="Layers above (altocumulus 5.5 km, cirrus 9 km)"
        checked={settings.layersAbove}
        onCheckedChange={layersAbove => onChange({ layersAbove })}
      />
      <SwitchControl label="Shadows on the ground" checked={settings.shadows} onCheckedChange={shadows => onChange({ shadows })} />
      <SegmentedControl
        label="Quality"
        value={quality}
        options={[
          { value: 'low', label: 'Low' },
          { value: 'high', label: 'High' },
          { value: 'ultra', label: 'Ultra' },
        ]}
        onValueChange={value => onChange({ quality: value as CloudQuality })}
      />
    </>
  )
}

/** The sliders of the layer: coverage, altitude, thickness, density and wind. */
export const CloudsSliders = ({ settings, onChange }: Pick<CloudsPanelProps, 'settings' | 'onChange'>) => (
  <>
    <SliderControl
      label="Coverage"
      value={settings.coverage}
      min={0}
      max={1}
      step={0.05}
      onValueChange={coverage => onChange({ coverage })}
      format={value => `${Math.round(value * 100)} %`}
    />
    <SliderControl
      label="Altitude"
      value={settings.altitudeMeters}
      min={500}
      max={12_000}
      step={100}
      onValueChange={altitudeMeters => onChange({ altitudeMeters })}
      format={value => `${(value / 1000).toFixed(1)} km`}
    />
    <SliderControl
      label="Thickness"
      value={settings.thicknessMeters}
      min={0}
      max={5000}
      step={100}
      onValueChange={thicknessMeters => onChange({ thicknessMeters })}
      format={value => `${(value / 1000).toFixed(1)} km`}
    />
    <SliderControl
      label="Density"
      value={settings.densityScale}
      min={0.1}
      max={3}
      step={0.1}
      onValueChange={densityScale => onChange({ densityScale })}
      format={value => `${value.toFixed(1)}×`}
    />
    <SliderControl
      label="Wind"
      value={settings.windMetersPerSecond}
      min={-60}
      max={60}
      step={5}
      onValueChange={windMetersPerSecond => onChange({ windMetersPerSecond })}
      format={value => `${value} m/s`}
    />
  </>
)
