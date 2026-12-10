import { useId, type ComponentProps, type CSSProperties, type ReactNode } from 'react'

import { cn } from '../lib/utils'
import { Button } from '../ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'
import { Switch } from '../ui/switch'

/**
 * The controls the examples build their panels from, on shadcn/ui, so every panel reads the same way: a small label
 * over each control, in this order of preference:
 *
 * - `SelectControl` for a list to pick one from (places, views, presets: more than three, or long names);
 * - `SegmentedControl` for two or three modes side by side (one pressed button each, as shadcn's toggle group);
 * - `SwitchControl` for something on or off;
 * - `SliderControl` for a number;
 * - `ActionButtons` with `Button`s for one-off actions (fly, play, clear).
 */

export interface Option<Value extends string> {
  value: Value
  label: ReactNode
  /** The accessible name, when the visible label is shortened to fit (the browser checks find buttons by name). */
  name?: string
  disabled?: boolean
}

/** A label over a control, the group every panel is made of. */
export const ControlGroup = ({ label, children, className, labelFor }: { label?: ReactNode; children: ReactNode; className?: string; labelFor?: string }) => {
  return (
    <div className={cn('mt-4 first:mt-3', className)}>
      {label === undefined ? null : labelFor === undefined ? (
        <div className="mb-1.5 text-[12px] font-medium text-muted-foreground">{label}</div>
      ) : (
        <label htmlFor={labelFor} className="mb-1.5 block text-[12px] font-medium text-muted-foreground">
          {label}
        </label>
      )}
      {children}
    </div>
  )
}

/** One value from a list, in shadcn's select. The trigger is named after `label` for screen readers and tests. */
export const SelectControl = <Value extends string>({
  label,
  value,
  options,
  onValueChange,
  disabled,
  placeholder,
}: {
  label: string
  value: Value | ''
  options: readonly Option<Value>[]
  onValueChange: (value: Value) => void
  disabled?: boolean
  placeholder?: string
}) => {
  const id = useId()

  return (
    <ControlGroup label={label} labelFor={id}>
      <Select value={value} onValueChange={next => onValueChange(next as Value)} disabled={disabled}>
        <SelectTrigger id={id} size="sm" aria-label={label}>
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          {options.map(option => (
            <SelectItem key={option.value} value={option.value} disabled={option.disabled}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </ControlGroup>
  )
}

/**
 * Two or three modes side by side, the chosen one filled. Each is a `<button aria-pressed>`, found by its name (the
 * browser checks press them with `getByRole('button', { name })`).
 */
export const SegmentedControl = <Value extends string>({
  label,
  value,
  options,
  onValueChange,
}: {
  label?: string
  value: Value
  options: readonly Option<Value>[]
  onValueChange: (value: Value) => void
}) => {
  return (
    <ControlGroup label={label}>
      {/* More than four options wrap into two rows (at most four a row), a tool palette */}
      <div
        role="group"
        aria-label={label}
        className={cn('rounded-lg bg-background/60 p-0.5 ring-1 ring-border', options.length > 4 ? 'grid gap-0.5' : 'flex')}
        style={options.length > 4 ? { gridTemplateColumns: `repeat(${Math.min(4, Math.ceil(options.length / 2))}, minmax(0, 1fr))` } : undefined}
      >
        {options.map(option => (
          <button
            key={option.value}
            type="button"
            aria-pressed={option.value === value}
            aria-label={option.name}
            title={option.name ?? (typeof option.label === 'string' ? option.label : undefined)}
            disabled={option.disabled}
            onClick={() => onValueChange(option.value)}
            className="h-7 min-w-0 flex-1 truncate rounded-md px-2 text-[12.5px] font-medium text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50 aria-pressed:bg-primary aria-pressed:text-primary-foreground aria-pressed:shadow-sm"
          >
            {option.label}
          </button>
        ))}
      </div>
    </ControlGroup>
  )
}

/** Something on or off: a row with its name and shadcn's switch (`role="switch"`, named after `label`). */
export const SwitchControl = ({
  label,
  checked,
  onCheckedChange,
  disabled,
  description,
}: {
  label: string
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  disabled?: boolean
  description?: ReactNode
}) => {
  const id = useId()

  return (
    <div className="mt-3 flex items-center justify-between gap-3">
      <label htmlFor={id} className={cn('min-w-0 text-[13px]', disabled && 'opacity-50')}>
        {label}
        {description === undefined ? null : <span className="block text-[12px] text-muted-foreground">{description}</span>}
      </label>
      <Switch id={id} checked={checked} onCheckedChange={onCheckedChange} disabled={disabled} />
    </div>
  )
}

/**
 * A number: the label and the value over a slider. A native range input, styled as shadcn's slider, so the browser
 * checks can `fill()` it and find it with `getByRole('slider', { name: label })`.
 */
export const SliderControl = ({
  label,
  value,
  min,
  max,
  step,
  onValueChange,
  format = String,
  disabled,
}: {
  label: string
  value: number
  min: number
  max: number
  step: number
  onValueChange: (value: number) => void
  format?: (value: number) => ReactNode
  disabled?: boolean
}) => {
  const id = useId()

  return (
    <div className="example-slider mt-4">
      <div className="mb-1 flex items-baseline justify-between text-[12px] font-medium text-muted-foreground">
        <label htmlFor={id}>{label}</label>
        <output htmlFor={id} className="font-mono text-[11.5px] text-foreground tabular-nums">
          {format(value)}
        </output>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={event => onValueChange(Number(event.target.value))}
        className="w-full"
        style={{ '--fill': `${((value - min) / (max - min)) * 100}%` } as CSSProperties}
      />
    </div>
  )
}

/** A row of one-off actions. */
export const ActionButtons = ({ label, children }: { label?: string; children: ReactNode }) => {
  return (
    <ControlGroup label={label}>
      <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
        {children}
      </div>
    </ControlGroup>
  )
}

/** An action in `ActionButtons`: shadcn's outline button, small. `pressed` makes it a toggle (`aria-pressed`). */
export const ActionButton = ({ pressed, className, ...props }: ComponentProps<'button'> & { pressed?: boolean }) => {
  return (
    <Button
      type="button"
      variant={pressed ? 'default' : 'outline'}
      size="sm"
      aria-pressed={pressed}
      className={cn('h-8 px-3 text-[12.5px]', className)}
      {...props}
    />
  )
}

/** A line of status under the controls (a count, what is being drawn). */
export const ControlStatus = ({ children }: { children: ReactNode }) => {
  return <p className="example-status mt-3 text-[12.5px] text-muted-foreground">{children}</p>
}
