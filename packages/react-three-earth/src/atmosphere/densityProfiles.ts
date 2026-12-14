import { exp, float, max, select } from 'three/tsl'
import type { Node } from 'three/webgpu'

import type { AtmosphereParameters } from './AtmosphereParameters.js'
import {
  DRY_AIR_GAS_CONSTANT_JOULES_PER_KILOGRAM_KELVIN,
  SEA_LEVEL_TEMPERATURE_KELVIN,
  STANDARD_ATMOSPHERE_LAYERS,
  STANDARD_GRAVITY_METERS_PER_SECOND_SQUARED,
} from './standardAtmosphere.js'

type FloatNode = Node<'float'>

/**
 * `AtmosphereModel.standardAtmosphereDensity`: the International Standard Atmosphere's density as a share of sea level's,
 * from an altitude in metres, with the day's temperature offset, branch-free (the altitude's layer constants are
 * selected, then one power and one exponential give the pressure).
 */
export const standardAtmosphereDensityNode = (parameters: AtmosphereParameters, altitudeMeters: FloatNode): FloatNode => {
  const hydrostatic = STANDARD_GRAVITY_METERS_PER_SECOND_SQUARED / DRY_AIR_GAS_CONSTANT_JOULES_PER_KILOGRAM_KELVIN
  // Layers based above the top of the atmosphere are never reached.
  const layers = STANDARD_ATMOSPHERE_LAYERS.filter(layer => layer.baseAltitudeMeters < parameters.topRadiusMeters - parameters.bottomRadiusMeters)
  const height = max(altitudeMeters, 0).toConst()
  const first = layers[0]!
  const constants = (layer: (typeof layers)[number]): Record<'base' | 'lapse' | 'temperature' | 'pressure' | 'exponent' | 'isothermal', FloatNode> => {
    const lapse = layer.lapseRateKelvinPerMeter

    return {
      base: float(layer.baseAltitudeMeters),
      lapse: float(lapse),
      temperature: float(layer.baseTemperatureKelvin),
      pressure: float(layer.basePressureRatio),
      exponent: float(lapse === 0 ? 0 : -hydrostatic / lapse),
      isothermal: float(lapse === 0 ? hydrostatic / layer.baseTemperatureKelvin : 0),
    }
  }
  let selected = constants(first)

  for (const layer of layers.slice(1)) {
    const next = constants(layer)
    const above = height.greaterThanEqual(layer.baseAltitudeMeters)

    selected = {
      base: select(above, next.base, selected.base),
      lapse: select(above, next.lapse, selected.lapse),
      temperature: select(above, next.temperature, selected.temperature),
      pressure: select(above, next.pressure, selected.pressure),
      exponent: select(above, next.exponent, selected.exponent),
      isothermal: select(above, next.isothermal, selected.isothermal),
    }
  }

  const rise = height.sub(selected.base).toConst()
  const temperature = selected.temperature.add(selected.lapse.mul(rise)).toConst()
  const pressure = selected.pressure.mul(temperature.div(selected.temperature).pow(selected.exponent)).mul(exp(selected.isothermal.mul(rise).negate()))
  const dayTemperature = max(temperature.add(parameters.temperatureOffsetKelvin), 1)

  return pressure.mul(SEA_LEVEL_TEMPERATURE_KELVIN).div(dayTemperature)
}
