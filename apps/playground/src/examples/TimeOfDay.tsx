import { Sun } from 'lucide-react'

import type { Earth as EarthImpl } from '@earthkit/globe'

import { cn } from '../lib/utils'
import { Button } from '../ui/button'
import { Slider } from '../ui/slider'

const HOURS_PER_DAY = 24
const DEGREES_PER_HOUR = 360 / HOURS_PER_DAY

/** The local solar time, in hours from 0 to 24, at a longitude: noon is when the sun crosses that meridian. */
export const localSolarHours = (date: Date, longitudeDegrees: number): number => {
  const utcHours = date.getUTCHours() + date.getUTCMinutes() / 60 + date.getUTCSeconds() / 3600

  return wrapHours(utcHours + longitudeDegrees / DEGREES_PER_HOUR)
}

/** The instant, on `day`'s UTC date (the sun barely differs a day either side), when the local solar time at a longitude reads `hours`. */
export const dateAtLocalSolarHours = (hours: number, longitudeDegrees: number, day: Date = new Date()): Date => {
  const utcMinutes = Math.round(wrapHours(hours - longitudeDegrees / DEGREES_PER_HOUR) * 60)

  return new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), 0, utcMinutes))
}

/** The sun's elevation the examples open at on live data: low, warm afternoon light that shades the relief. */
const OPENING_SUN_ELEVATION_DEGREES = 15

/**
 * The afternoon local solar time, hours, when the sun stands at `OPENING_SUN_ELEVATION_DEGREES` at a latitude on a
 * day (Cooper's declination, good to a degree): noon when it never climbs that high, 18:00 when it never sinks that low.
 */
export const afternoonSolarHours = (latitudeDegrees: number, day: Date = new Date()): number => {
  const dayOfYear = (Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate()) - Date.UTC(day.getUTCFullYear(), 0, 0)) / 86_400_000
  const declination = ((23.44 * Math.PI) / 180) * Math.sin((2 * Math.PI * (284 + dayOfYear)) / 365)
  const latitude = (latitudeDegrees * Math.PI) / 180
  const elevation = (OPENING_SUN_ELEVATION_DEGREES * Math.PI) / 180
  const hourAngleCosine = (Math.sin(elevation) - Math.sin(latitude) * Math.sin(declination)) / (Math.cos(latitude) * Math.cos(declination))

  if (!(hourAngleCosine < 1)) return 12

  if (hourAngleCosine <= -1) return 18

  return 12 + (Math.acos(hourAngleCosine) * 12) / Math.PI
}

/** `HH:MM` (or `H:MM`) as hours, or null when it is not a time of day. */
export const parseTimeOfDay = (text: string | null): number | null => {
  const match = text?.match(/^(\d{1,2}):(\d{2})$/)

  if (!match) return null

  const hours = Number(match[1])
  const minutes = Number(match[2])

  if (hours > 23 || minutes > 59) return null

  return hours + minutes / 60
}

/** Hours as `HH:MM`. */
export const formatTimeOfDay = (hours: number): string => {
  const totalMinutes = Math.round(hours * 60) % (HOURS_PER_DAY * 60)

  return `${String(Math.floor(totalMinutes / 60)).padStart(2, '0')}:${String(totalMinutes % 60).padStart(2, '0')}`
}

const wrapHours = (hours: number): number => {
  return ((hours % HOURS_PER_DAY) + HOURS_PER_DAY) % HOURS_PER_DAY
}

export interface TimeOfDayProps {
  /** The sun's time now shown. */
  date: Date
  onChange: (date: Date) => void
  /** Where the camera looks: the slider reads local solar time there. */
  longitudeDegrees: number
  /** `bar`: a bar of its own at the bottom of the map. `row`: a row in the sidebar (on a phone). Default: `bar`. */
  variant?: 'bar' | 'row'
}

/**
 * The time-of-day slider every example shares: local solar time where the camera looks, so 12:00 puts the sun
 * overhead on the map's meridian and 21:00 shows the night side, wherever the example is.
 */
export const TimeOfDay = ({ date, onChange, longitudeDegrees, variant = 'bar' }: TimeOfDayProps) => {
  const hours = localSolarHours(date, longitudeDegrees)
  const text = formatTimeOfDay(hours)

  return (
    <div
      role="group"
      aria-label="Time of day"
      className={cn(
        'example-time flex items-center gap-3',
        variant === 'bar'
          ? 'example-time-bar absolute bottom-[calc(30px+env(safe-area-inset-bottom))] left-1/2 z-10 h-11 w-[min(440px,calc(100vw-260px))] -translate-x-1/2 rounded-xl border bg-panel pr-1.5 pl-3.5 shadow-2xl shadow-black/50 backdrop-blur-xl'
          : 'mt-3 border-t pt-3',
      )}
    >
      <Sun className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <Slider
        className="min-w-0 flex-1"
        min={0}
        max={23.75}
        step={0.25}
        value={[(Math.round(hours * 4) / 4) % HOURS_PER_DAY]}
        thumbLabel="Time of day"
        thumbValueText={`${text} local solar time`}
        onValueChange={([value]) => onChange(dateAtLocalSolarHours(value ?? 0, longitudeDegrees, date))}
      />
      <output className="min-w-[3.2em] font-mono text-xs font-medium tabular-nums">{text}</output>
      {variant === 'bar' ? <span className="hidden text-[11.5px] text-muted-foreground sm:inline">local solar</span> : null}
      <Button
        variant="outline"
        size="sm"
        className="example-time-now h-7 px-2.5 text-xs"
        aria-label="Set the time of day to now"
        onClick={() => onChange(new Date())}
      >
        Now
      </Button>
    </div>
  )
}

/** The longitude the camera looks at, or `fallbackDegrees` before the first frame. */
export const cameraLongitude = (earth: EarthImpl | null, fallbackDegrees: number): number => {
  return earth?.camera.ready === true ? earth.camera.getView().center[0] : fallbackDegrees
}
