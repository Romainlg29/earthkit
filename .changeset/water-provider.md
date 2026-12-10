---
'@earthkit/globe': minor
'@earthkit/water': minor
'@earthkit/boats': minor
'@earthkit/weather': patch
---

Breaking: `<Water>` is a provider. It makes the `Water` plugin and `useWater(selector)` reads its state (resolved settings, which parts are on, `quality`, `setQuality`, `instance`) from anywhere under it; `<Boat>` and `useWaveProbe`, `useWaveBuoyancy` and `useWavePressure` read the sea from it, so the `water` prop, the `water` argument and `<Water ref>` are gone. The sea's parts are children, each on while mounted: `WaterWaves`, `WaterWaveMesh` and `WaterSeafloor` replace the `waves`, `waveMesh`, `depthFromElevation` and `seafloorFromShore` props, and `BoatWake` and `BoatSpray` replace `<Boat wake spray>`. `@earthkit/globe` gets `QuantizedMeshWaterMask` in place of `<QuantizedMeshSource waterMask>`; a React `QuantizedMeshSource` no longer reads the water mask unless that child is mounted (vanilla keeps `waterMask: true`), and `useStableValue` and `useStableCallback`, so option objects and worker factories compare by value instead of through `JSON.stringify`. In core, `Water` is a `StatefulPlugin` (`getState`, `subscribe`) with `setFeature`, and `QuantizedMeshSource` has `setWaterMask`.

Migration: `<Water ref={setWater} preset="calm" depthFromElevation />` and `<Boat water={water} wake spray />` become `<Water preset="calm"><WaterWaves /><WaterWaveMesh /><WaterSeafloor source="elevation" /><Boat><BoatWake /><BoatSpray /></Boat></Water>`; `<QuantizedMeshSource waterMask>` becomes `<QuantizedMeshSource><QuantizedMeshWaterMask /></QuantizedMeshSource>`; `useWaveBuoyancy(water, hull)` becomes `useWaveBuoyancy(hull)` under `<Water>`; `<Boat longitudeDegrees latitudeDegrees>` becomes `<Boat position={[longitudeDegrees, latitudeDegrees]}>` (and `new Boat({ position })`, `boat.setPosition({ position })`).
