# @earthkit/draw

## 0.1.0-alpha.8

## 0.1.0-alpha.7

### Patch Changes

- cac330b: Fixed the double-click zoom staying switched off after the selected features were deleted, removed with `removeFeatures` or `clear`, or undone away. It now comes back as soon as nothing is selected.
- 2ce3e85: Hovering over a feature no longer copies every ring of its polygon to test the pointer against it, and the gizmo's hit test no longer builds throwaway arrays, so hovering a large polygon is lighter. The select and drawing modes also share small protected helpers for the gizmo size, starting a drag and remembering a tapped height.
- 57c49f1: Hovering a selected feature in the select mode does less work: one hit test input per pointer event and view, and each feature version's vertex and midpoint handles computed once instead of every frame.
- 4ccc353: New in `@earthkit/globe`: allocation-free geodesy helpers on plain numbers, `greatCircleDistanceMeters`, `EARTH_MEAN_RADIUS_METERS`, `geodeticToEarthCentered`, `earthCenteredToGeodetic` (with `GeodeticRadians`), `meridianRadiusOfCurvatureMeters` and `primeVerticalRadiusOfCurvatureMeters`. Draw, geocoder, water and boats now use them instead of their own copies, with the same results (positions differ only in the last floating-point digits, well under a micrometre).

## 0.1.0-alpha.6

## 0.1.0-alpha.5

## 0.1.0-alpha.4

## 0.1.0-alpha.3

## 0.1.0-alpha.2

## 0.1.0-alpha.1

## 0.1.0-alpha.0

### Minor Changes

- 74f8a91: `draw.setSource(geoJsonSource)` (or `new Draw({ source })`) edits a GeoJSON source in place: Draw holds the source's own
  features, with no second copy, writes each change back with `updateData` on release, and hides the feature it edits from
  the source's tiles meanwhile. New `GeoJsonSource.setHiddenFeatureIds`: leaves features out of the tiles while they stay
  in the data, redrawing only around them, with no tiling again. A tap in the select mode now projects only the features
  near it, so selecting stays fast in large data sets.
- 09c98c6: Extrude goes further in edit mode, as Blender's E: a line becomes a wall (pick any of it, A then E), picked edges grow
  faces straight up (a wall's top edges stack another storey), several faces extrude together as one region, and every
  edge or vertex of a face picked picks the face. What extrude made stays picked, with the move gizmo over it. New:
  `extrudeMeshFaces`, `extrudeMeshEdges`.
- 143a0c3: Edit mode picks several elements, as in Blender: Shift+tap adds or removes one, A (`draw.selectAllElements()`) picks
  them all and Alt+A (`draw.clearElementSelection()`) none, and dragging a picked element moves every picked one. What is
  picked shows a move gizmo, so a single vertex of a line, polygon or solid moves straight up, east or north (also G then
  X, Y or Z). Delete removes every picked vertex of a line or polygon. New: `offsetVertices`, `state.pickedElementCount`.
- 8c6e8ee: First release under the `@earthkit` scope: `react-three-earth` is now `@earthkit/globe` (vanilla at the root,
  React at `@earthkit/globe/react`) and `react-three-earth-draw` is now `@earthkit/draw`.
