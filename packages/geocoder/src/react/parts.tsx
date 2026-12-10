import type { ComponentProps, ReactNode } from 'react'

import type { GeocoderResult } from '../types.js'
import { useGeocoder, useGeocoderIds } from './store.js'

/** The props of `<GeocoderInput>`: those of an `<input>`; the combobox ones (role, value, ARIA) are set for you. */
export type GeocoderInputProps = Omit<ComponentProps<'input'>, 'value' | 'defaultValue' | 'role' | 'type'>

/**
 * The search box: an `<input role="combobox">` wired to the nearest `<GeocoderProvider>`: typing searches, the arrow
 * keys, Enter and Escape work, focus opens the list and blur closes it. Unstyled; pass `className` and the rest of an
 * input's props (your own `onChange` and the other handlers run first).
 * @example <GeocoderInput placeholder="Search places" className="search" />
 */
export const GeocoderInput = ({ onChange, onKeyDown, onFocus, onBlur, ...rest }: GeocoderInputProps): ReactNode => {
  const geocoder = useGeocoder()
  const [query, activeIndex, open, hasResults, status] = useGeocoder(state => [state.query, state.activeIndex, state.open, state.results.length > 0, state.status] as const)
  const { inputId, listboxId, optionId } = useGeocoderIds('GeocoderInput')
  const listShown = open && hasResults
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
      onChange={event => {
        onChange?.(event)
        geocoder.setQuery(event.target.value)
      }}
      onKeyDown={event => {
        onKeyDown?.(event)
        void geocoder.handleKeyDown(event)
      }}
      onFocus={event => {
        onFocus?.(event)
        geocoder.open()
      }}
      onBlur={event => {
        onBlur?.(event)
        geocoder.close()
      }}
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
 * <GeocoderResults className="results">
 *   {result => <><strong>{result.name}</strong> {result.description}</>}
 * </GeocoderResults>
 */
export const GeocoderResults = ({ children, ...rest }: GeocoderResultsProps): ReactNode => {
  const geocoder = useGeocoder()
  const [results, activeIndex, open] = useGeocoder(state => [state.results, state.activeIndex, state.open] as const)
  const { listboxId, optionId } = useGeocoderIds('GeocoderResults')
  return (
    <ul {...rest} id={listboxId} role="listbox" hidden={!(open && results.length > 0)}>
      {results.map((result, index) => (
        <li
          key={result.id}
          id={optionId(index)}
          role="option"
          aria-selected={index === activeIndex}
          // Keeps the focus in the input, so its blur does not close the list before the click lands.
          onMouseDown={event => event.preventDefault()}
          onMouseMove={() => {
            if (geocoder.getState().activeIndex !== index) geocoder.setActiveIndex(index)
          }}
          onClick={() => void geocoder.select(index)}
        >
          {children(result, { index, active: index === activeIndex })}
        </li>
      ))}
    </ul>
  )
}
