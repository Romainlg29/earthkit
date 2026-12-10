---
name: anchors
description: >
  Use when an app needs something pinned to a place on the globe or flat map in @earthkit/globe: HTML
  (pins, labels, a popup the app draws itself) at a longitude and latitude with <AnchorHtml>, three.js
  children placed east-north-up on the ground with <Anchor>, a draggable pin with useAnchorDrag, or
  elements that hide behind the horizon or terrain.
metadata:
  purpose: 'Documents <AnchorHtml>, <Anchor>, useAnchorDrag and the vanilla AnchorHtml and Anchor: tuple positions, terrain height, occlusion, dragging, popups the app renders itself, accessibility and the Earth update event.'
  type: framework
  framework: 'react'
  library: '@earthkit/globe'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/Anchor.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/AnchorHtml.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/anchorLayout.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/ScreenOverlay.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/events.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/react/Anchor.tsx'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/react/AnchorHtml.tsx'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/react/useAnchorDrag.ts'
  - 'Romainlg29/earthkit:apps/playground/src/AnchorsDemo.tsx'
requires:
  - getting-started
---

# Anchors

Read `getting-started` first. An anchor puts something at a place on the earth, on the globe (`view="3d"`) and the
flat map (`view="2d"`). The library draws nothing and ships no CSS: the markup, the styles and the state are yours.

- `<AnchorHtml position>` is your HTML over the canvas: pins, labels, and popups (a popup is an `<AnchorHtml>` you
  render while something is selected).
- `<Anchor position>` holds three.js children in the anchor's east-north-up frame (x east, y north, z up, metres).

`position` is a tuple, `[longitudeDegrees, latitudeDegrees, heightMeters]`, compared by value, so an inline array costs
nothing. The vanilla classes take the same tuples (`earth.createAnchor(position)`, `anchorHtml.setPosition(position)`).

AnchorHtml elements are DOM: fine for tens to a few hundred places. Draw thousands as map symbols.

## Setup

Place them anywhere inside `<Earth>`. An `<AnchorHtml>` renders into a layer over the canvas (the element around the
`<Canvas>`, made `position: relative` while it is static). Nothing is injected: no stylesheet, no class names. The
wrapper has `data-earthkit-anchor`, `data-visibility` and inline `position`, `transform` and `visibility`, and nothing else.

## Core Patterns

### A pin that opens a popup of your own

```tsx
import { AnchorHtml, Earth, EarthControls, EarthProvider } from '@earthkit/globe/react'
import { Canvas } from '@react-three/fiber'
import { useState } from 'react'

const PEAK: [number, number] = [138.7274, 35.3606]

export function Peak() {
  const [open, setOpen] = useState(false)
  return (
    <EarthProvider>
      <Canvas>
        <Earth>
          <EarthControls />
          <AnchorHtml position={PEAK} anchor="bottom">
            <button type="button" aria-label="Mount Fuji" aria-expanded={open} onClick={() => setOpen(!open)} />
          </AnchorHtml>
          {open ? (
            <AnchorHtml position={PEAK} anchor="bottom" offsetPixels={{ xPixels: 0, yPixels: -32 }}>
              <div role="dialog" aria-label="Mount Fuji">
                <strong>Mount Fuji</strong>
                <div>3776 m</div>
              </div>
            </AnchorHtml>
          ) : null}
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
```

The children are real React in the page's DOM (`useEarth`, context and hooks work inside). Closing on a map click is
`useEarthEvent('click', () => setOpen(false))`. Keyboard access, focus and the dialog roles are the app's: use a real
`<button>`, give it an accessible name, and name the dialog.

### Placement props

```tsx
import { AnchorHtml } from '@earthkit/globe/react'

export function Label() {
  return (
    <AnchorHtml
      position={[2.3522, 48.8566, 0]}
      anchor="bottom-left"
      offsetPixels={{ xPixels: 6, yPixels: -6 }}
      rotationDegrees={-15}
      rotationAlignment="map"
      occludedOpacity={0}
      className="label"
    >
      Paris
    </AnchorHtml>
  )
}
```

- The height is a number (ellipsoidal metres) or `'terrain'`, the default when the tuple has two elements: the element
  sits on the loaded terrain (0 until a tile is there), read again a few times a second as finer tiles arrive.
- `anchor` is the point of the element on the position: `'center'` (default), `'top'`, `'bottom'`, `'left'`, `'right'`,
  `'top-left'` and the other corners. `offsetPixels` shifts it after anchoring, in CSS pixels.
- `rotationDegrees` turns it clockwise; `rotationAlignment="map"` turns it with the map's heading and
  `pitchAlignment="map"` lays it on the ground as the camera tilts. Both default to `'viewport'`.
- `occludedOpacity` (default 0.2) is the opacity while terrain hides it; 0 hides it fully. Behind the globe's horizon it
  is always hidden (inline `visibility: hidden`).
- `className` goes on the wrapper `div`. `data-visibility` there is `'visible'`, `'occluded'` or `'hidden'`, for your CSS.

### Draggable pins: store the new position

```tsx
import { AnchorHtml, useAnchorDrag } from '@earthkit/globe/react'
import { useState } from 'react'

const Pin = ({ onDragEnd }: { onDragEnd: (position: [number, number]) => void }) => {
  const { dragging, handlers } = useAnchorDrag({ onDragEnd })
  return <button type="button" aria-label="Meeting point" {...handlers} style={{ cursor: dragging ? 'grabbing' : 'grab', touchAction: 'none' }} />
}

export function MeetingPoint() {
  const [place, setPlace] = useState<[number, number]>([138.75, 35.3])
  // Without the height, the pin keeps following the terrain.
  return (
    <AnchorHtml position={place} anchor="bottom">
      <Pin onDragEnd={position => setPlace([position[0], position[1]])} />
    </AnchorHtml>
  )
}
```

Call `useAnchorDrag` inside the `<AnchorHtml>` or `<Anchor>` to drag and spread `handlers` on the element or mesh the
user grabs. The anchor follows the pointer on the ground (terrain included); `onDragStart`, `onDrag` (every pointer move)
and `onDragEnd` give `[longitudeDegrees, latitudeDegrees]`: keep your own height (leave it out and an `<AnchorHtml>` follows the terrain). The click that follows a drag is dropped, and `touch-action: none` is set while the hook is on. A drag does not move the camera. An element that did not call the hook pans
the map when dragged, and a press that moves less than a few pixels stays a click. An `<AnchorHtml>` is marked
`data-draggable` while the hook is on, so touch drags move it under cooperative gestures.

### three.js children

```tsx
import { Anchor } from '@earthkit/globe/react'

export function Beacon() {
  return (
    <Anchor position={[138.7274, 35.3606, 3776]} headingDegrees={30}>
      <mesh position={[0, 0, 50]}>
        <cylinderGeometry args={[5, 5, 100]} />
        <meshStandardMaterial color="orange" />
      </mesh>
    </Anchor>
  )
}
```

The anchor keeps its children on their spot through the globe-to-map morph, at the map's scale. `headingDegrees` turns
the frame clockwise from north. `ref` gives the vanilla `Anchor`; `useAnchorDrag` works inside with the mesh's pointer
events.

### Reading the element

`ref` on `<AnchorHtml>` gives the vanilla `AnchorHtml`: `getPosition()` (a tuple with the terrain's last read height),
`visibility`, `screenPosition`, `element`. `visibility` is a plain field, not React state: read it in a frame callback
and keep it in state only when it changes. An `AnchorHtml` or an `Anchor` can be followed by the camera:
`earth.camera.follow(anchor, { zoom: 15 })`.

### Vanilla

```ts
import { AnchorHtml, type Earth } from '@earthkit/globe'

declare const earth: Earth
declare const canvas: HTMLCanvasElement

const element = document.createElement('div')
element.textContent = 'Mount Fuji'
const anchor = new AnchorHtml({ element, position: [138.7274, 35.3606], anchor: 'bottom' })
anchor.addTo(earth, canvas.parentElement!) // the element the canvas fills

anchor.setPosition([138.75, 35.3]) // setters return `this` and re-place the element at once
anchor.remove() // off the map, can be added again
anchor.dispose() // for good

const group = earth.createAnchor([138.7274, 35.3606, 3776], { headingDegrees: 30 }) // an Object3D
earth.add(group)
```

### Visibility and the `update` event

`visibility` is `'visible'`, `'occluded'` (terrain is between the camera and the element; faded to `occludedOpacity`) or
`'hidden'` (behind the camera, or beyond the globe's horizon). Anchored elements place themselves in the Earth's `update`
event, fired at the end of every `earth.update`, so they sit in the frame that draws. All of an earth's anchored
elements share one overlay with a budget of 4 terrain raycasts a frame (height reads and occlusion tests), served in turn
so every element gets its checks however many there are; each re-checks at most every 250 ms, and only after the camera
moved or tiles loaded. With `frameloop="demand"` the overlay asks for a frame when a check had to wait.

## Common Mistakes

### HIGH: Not storing the dragged position

`position` is controlled by your props. If `onDragEnd` does not update the state behind it, the anchor stays where it was
dropped only until the prop changes, then jumps back where the props say.

### HIGH: `useAnchorDrag` outside an anchor

It throws: call it in a component rendered inside `<AnchorHtml>` or `<Anchor>`, not next to it.

### HIGH: The wrong container (vanilla)

`addTo(earth, container)` needs the element the canvas fills. Positions are measured from its top-left corner. In React the
default (the canvas's parent) is right.

### MEDIUM: Expecting a look

There is none: no pin, no popup box, no close button, no focus ring. An `<AnchorHtml>` with text alone shows the text.

### MEDIUM: Thousands of elements

Each one is a DOM element placed every frame. Past a few hundred, draw the places as map symbols (vector style symbol
layers, see `map-styles`) and use anchors for the few the user interacts with.

### MEDIUM: Moving the camera after `earth.update`

Anchored elements place themselves at the end of `earth.update`. Move the camera before it (as `EarthControls` does), or they
show it one frame late. `jumpTo` and the controls are already safe.

### MEDIUM: Expecting terrain occlusion everywhere

Terrain hides an element only on the globe at rest. On the flat map the tiles are moved on the GPU, so the meshes do not
match what is drawn, and during the morph the test is skipped; there they are only `'hidden'` or `'visible'`. Occluded
elements still take clicks.

### MEDIUM: An element on the terrain before tiles load

A height of `'terrain'` reads 0 until a tile covers the place, then moves up. Pass a number when you know the height, or
accept the settle.

## Completion

- The element's anchor point sits on `earth.project(position)` within 1 px while the camera moves.
- A dragged anchor stays where it was dropped after a re-render, and the camera did not move.
- An element beyond the horizon or behind a ridge has `visibility` `'hidden'` or `'occluded'`.
- No stylesheet was added to the page by the library.
