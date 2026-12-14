import type { AnchorHtml as AnchorHtmlImpl } from '@earthkit/globe'
import { AnchorHtml, useAnchorDrag } from '@earthkit/globe/react'
import { useState, type CSSProperties } from 'react'

declare global {
  interface Window {
    /** The placed elements, for the browser checks. */
    anchors?: Record<string, AnchorHtmlImpl | null>
    dragEnds?: [number, number][]
    selectedPlace?: string | null
  }
}

const PIN_STYLE: CSSProperties = {
  display: 'block',
  width: 22,
  height: 30,
  padding: 0,
  border: '2px solid #fff',
  borderRadius: '50% 50% 50% 0',
  transform: 'rotate(-45deg) scale(0.8)',
  cursor: 'pointer',
}
const POPUP_STYLE: CSSProperties = {
  padding: '8px 10px',
  background: '#fff',
  color: '#222',
  borderRadius: 6,
  font: '13px system-ui',
  boxShadow: '0 1px 4px rgba(0,0,0,0.3)',
}

const Pin = ({ label, color, onClick }: { label: string; color: string; onClick?: () => void }) => {
  return <button type="button" className="demo-pin" aria-label={label} onClick={onClick} style={{ ...PIN_STYLE, background: color }} />
}

/** A pin the user drags; the place is kept in the app's state. */
const DraggablePin = ({ onDragEnd }: { onDragEnd: (position: [number, number]) => void }) => {
  const { dragging, handlers } = useAnchorDrag({ onDragEnd })

  return (
    <button
      type="button"
      className="demo-pin"
      aria-label="Draggable pin"
      {...handlers}
      style={{ ...PIN_STYLE, background: '#e8590c', cursor: dragging ? 'grabbing' : 'grab', touchAction: 'none' }}
    />
  )
}

/**
 * Anchored elements for `?anchors`. With fixtures: a pin on the highest hill (3900 m at -90°, 0°), a label buried under
 * it (height 0, so the hill hides it), two more pins, and a draggable one. Clicking a pin shows its popup, which is
 * another `<AnchorHtml>` the app renders: one selected place at a time. Otherwise the same around Fuji.
 */
export const AnchorsDemo = ({ fixtures }: { fixtures: boolean }) => {
  const peak = fixtures
    ? { longitude: -90, latitude: 0, name: 'Fixture peak', heightMeters: 3900 }
    : { longitude: 138.7274, latitude: 35.3606, name: 'Mount Fuji', heightMeters: 3776 }
  const [dragged, setDragged] = useState<[number, number]>([peak.longitude + 0.05, peak.latitude - 0.05])
  const anchors = (window.anchors ??= {})
  const [selected, setSelected] = useState<string | null>(null)

  window.selectedPlace = selected
  const places = [
    { id: 'peak', name: peak.name, position: [peak.longitude, peak.latitude] as [number, number], color: '#3fb1ce', detail: `${peak.heightMeters} m` },
    { id: 'east', name: 'Place east', position: [peak.longitude + 0.08, peak.latitude + 0.02] as [number, number], color: '#7048e8', detail: '' },
    { id: 'west', name: 'Place west', position: [peak.longitude - 0.06, peak.latitude - 0.04] as [number, number], color: '#7048e8', detail: '' },
  ]
  const open = places.find(place => place.id === selected)

  return (
    <>
      {places.map(place => (
        <AnchorHtml key={place.id} position={place.position} anchor="bottom" ref={anchor => void (anchors[place.id] = anchor)}>
          <Pin label={place.name} color={place.color} onClick={() => setSelected(selected === place.id ? null : place.id)} />
        </AnchorHtml>
      ))}
      {open === undefined ? null : (
        <AnchorHtml position={open.position} anchor="bottom" offsetPixels={{ xPixels: 0, yPixels: -30 }} ref={anchor => void (anchors.popup = anchor)}>
          <div role="dialog" aria-label={open.name} className="demo-popup" style={POPUP_STYLE}>
            <strong>{open.name}</strong>
            {open.detail === '' ? null : <div>{open.detail}</div>}
          </div>
        </AnchorHtml>
      )}
      <AnchorHtml position={[peak.longitude - 0.1, peak.latitude + 0.1, 0]} ref={anchor => void (anchors.buried = anchor)}>
        <div style={{ ...POPUP_STYLE, padding: '2px 6px', font: '12px system-ui' }}>sea level</div>
      </AnchorHtml>
      <AnchorHtml position={dragged} anchor="bottom" ref={anchor => void (anchors.draggable = anchor)}>
        <DraggablePin
          onDragEnd={position => {
            // Without the height, the element keeps following the terrain.
            setDragged(position)
            ;(window.dragEnds ??= []).push(position)
          }}
        />
      </AnchorHtml>
    </>
  )
}
