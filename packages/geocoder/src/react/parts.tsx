import { useCallback, type ChangeEvent, type ComponentProps, type FocusEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'

import type { GeocoderResult } from '../types.js'
import { useGeocoder, useGeocoderIds } from './store.js'

/** The props of `<GeocoderInput>`: those of an `<input>`; the combobox ones (role, value, ARIA) are set for you. */
export type GeocoderInputProps = Omit<ComponentProps<'input'>, 'value' | 'defaultValue' | 'role' | 'type'>

/**
 * The search box: an `<input role="combobox">` wired to the nearest `<GeocoderProvider>`: typing searches, the arrow
 * keys, Enter and Escape work, focus opens the list and blur closes it. Unstyled; pass `className` and the rest of an
 * input's props (your own `onChange` and the other handlers run first).
 * @example
 * ```tsx
 * import { GeocoderInput } from '@earthkit/geocoder/react'
 * const Search = () => <GeocoderInput placeholder="Search places" className="search" />
 * ```
 */
export const GeocoderInput = ({ onChange, onKeyDown, onFocus, onBlur, ...rest }: GeocoderInputProps): ReactNode => {
  const geocoder = useGeocoder()
  const [query, activeIndex, open, hasResults, status] = useGeocoder(
    state => [state.query, state.activeIndex, state.open, state.results.length > 0, state.status] as const,
  )
  const { inputId, listboxId, optionId } = useGeocoderIds('GeocoderInput')
  const listShown = open && hasResults
  const handleChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      onChange?.(event)
      geocoder.setQuery(event.target.value)
    },
    [geocoder, onChange],
  )
  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      onKeyDown?.(event)
      void geocoder.handleKeyDown(event)
    },
    [geocoder, onKeyDown],
  )
  const handleFocus = useCallback(
    (event: FocusEvent<HTMLInputElement>) => {
      onFocus?.(event)
      geocoder.open()
    },
    [geocoder, onFocus],
  )
  const handleBlur = useCallback(
    (event: FocusEvent<HTMLInputElement>) => {
      onBlur?.(event)
      geocoder.close()
    },
    [geocoder, onBlur],
  )

  return (
    <input
      id={inputId}
      {...rest}
      type="search"
      role="combobox"
      value={query}
      autoComplete="off"
      spellCheck={false}
      aria-autocomplete="list"
      aria-expanded={listShown}
      aria-controls={listboxId}
      aria-activedescendant={listShown && activeIndex >= 0 ? optionId(activeIndex) : undefined}
      aria-busy={status === 'loading'}
      onChange={handleChange}
      onKeyDown={handleKeyDown}
      onFocus={handleFocus}
      onBlur={handleBlur}
    />
  )
}

/** What `<GeocoderResults>` tells its render prop about one result. */
export interface GeocoderResultState {
  index: number
  /** True for the result the arrow keys or the pointer picked. */
  active: boolean
}

/** The props of `<GeocoderResults>`: those of a `<ul>`, and a render prop for the content of each result. */
export interface GeocoderResultsProps extends Omit<ComponentProps<'ul'>, 'children' | 'role' | 'hidden'> {
  /** Called for each result, and renders what goes inside its `<li role="option">`. */
  children: (result: GeocoderResult, state: GeocoderResultState) => ReactNode
}

/**
 * The list of results: a `<ul role="listbox">` of `<li role="option">`, hidden while closed or empty. The render prop draws
 * each result's content; clicks, hover and `aria-selected` are handled. Unstyled: style the active one with `[aria-selected="true"]`.
 * @example
 * ```tsx
 * import { GeocoderResults } from '@earthkit/geocoder/react'
 * const Results = () => (
 *   <GeocoderResults className="results">
 *     {result => <><strong>{result.name}</strong> {result.description}</>}
 *   </GeocoderResults>
 * )
 * ```
 */
export const GeocoderResults = ({ children, ...rest }: GeocoderResultsProps): ReactNode => {
  const [results, activeIndex, open] = useGeocoder(state => [state.results, state.activeIndex, state.open] as const)
  const { listboxId } = useGeocoderIds('GeocoderResults')

  // A listbox is the WAI-ARIA combobox pattern's popup; the rule does not know a <ul> can be one.
  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-to-interactive-role
    <ul {...rest} id={listboxId} role="listbox" hidden={!(open && results.length > 0)}>
      {results.map((result, index) => (
        <GeocoderOption key={result.id} result={result} index={index} active={index === activeIndex} render={children} />
      ))}
    </ul>
  )
}

interface GeocoderOptionProps {
  result: GeocoderResult
  index: number
  active: boolean
  render: GeocoderResultsProps['children']
}

const GeocoderOption = ({ result, index, active, render }: GeocoderOptionProps): ReactNode => {
  const geocoder = useGeocoder()
  const { optionId } = useGeocoderIds('GeocoderResults')
  // Keeps the focus in the input, so its blur does not close the list before the click lands.
  const keepFocus = useCallback((event: MouseEvent) => event.preventDefault(), [])
  const activate = useCallback(() => {
    if (geocoder.getState().activeIndex !== index) geocoder.setActiveIndex(index)
  }, [geocoder, index])
  const choose = useCallback(() => void geocoder.select(index), [geocoder, index])

  // The keyboard lives on the combobox input (aria-activedescendant), as in the WAI-ARIA pattern, so options take no key events.
  /* oxlint-disable jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-to-interactive-role */
  return (
    <li id={optionId(index)} role="option" aria-selected={active} onMouseDown={keepFocus} onMouseMove={activate} onClick={choose}>
      {render(result, { index, active })}
    </li>
  )
  /* oxlint-enable jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-to-interactive-role */
}
