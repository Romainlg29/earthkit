---
'@earthkit/globe': patch
---

Refactor the atmosphere and the tile plugins for the strict lint rules, with the same shaders, lookup textures and stand-in sky. Signatures that took more than four parameters take one object:

- `new AerialPerspectiveNode(context, color, depth, camera, options)` → `new AerialPerspectiveNode(context, color, depth, { camera, ...options })` (`AerialPerspectiveNodeOptions`, exported from `@earthkit/globe/nodes`).
- `AtmosphereModel.getTransmittance(texture, radius, viewZenithCosine, distance, rayIntersectsGround)` → `getTransmittance(texture, ray)` (`TransmittanceRay`).
- `AtmosphereModel.getSkyRadiance(textures, cameraPosition, viewDirection, sunDirection, viewCamera)` → `getSkyRadiance(textures, ray, viewCamera)` (`SkyRay`).
- `AtmosphereModel.getSunAndSkyIrradiance(textures, pointPosition, normal, sunDirection, up)` → `getSunAndSkyIrradiance(textures, surface)` (`IrradianceSurface`).
- `NightSky.getMoonRadiance(...)` → `getMoonRadiance(ray)` (`MoonRay`); `NightSky.getAirglowRadiance(...)` → `getAirglowRadiance(ray)` (`AirglowRay`).
- `SunShadowMap.update(renderer, camera, registry, cameraPositionMeters, sunDirection, altitudeKilometers)` and `SkyLayerMap.update(renderer, camera, registry, cameraPositionMeters, altitudeKilometers)` → `update(renderer, camera, registry, view)` (`AtmosphereMapView`, exported from `@earthkit/globe/atmosphere`).
- `getSunEclipticCoordinates` and `getMoonEclipticCoordinates` take an optional `target` (a new object when it is left out, as before).

Protected members for subclasses:

- `AerialPerspectiveNode.fogged(light, cameraNodes, worldDirection, distanceKilometers, coverage)` → `fogged(light, ray, coverage)`; the pass is built by the new protected `createPixel`, `shade`, `shadeGeometry`, `shadeBackground`, `overSky` and `blendStandInSky`.
- `AtmosphereModel.viewCoordinates(camera, radius, radiusTimesCosine, viewDirection, sunDirection)` → `viewCoordinates(viewRay, sunDirection)`; added `scatteringMapping`, `skyRadianceSteps` and `sunZenithLimitUnit`, whose steps still dispatch through the model.
- `AtmosphereTextures`: every protected method stays; added the steps `prepareUnits`, `preparePrecomputedUnits`, `storeAfterGenerating`, `copyPassContext`, `measureWaiterLatency`, `runTimedBatch`, `runUntimedBatch` and `timedBatchCount`.
- `HeightFog`: added `fogSpan`, `integrateFog` and `fogLight`.
- `StandInSky` delegates its CPU tables to a protected `tables` (`StandInSkyTables`): `densities` → `tables.densities`, `transmittances` → `tables.transmittances`, `rowSamples` → `tables.rowSamples`, `sunTransmittanceScratch` → `tables.sunTransmittance`, `scatteredScratch` → `tables.scattered`, `densityOffset` → `tables.densityOffset`, `tabulateDensities` → `tables.tabulateDensities`, `tabulateTransmittances` → `tables.tabulateTransmittances`, `horizonCosine` → `tables.horizonCosine`, `lookUpTransmittanceToSun` → `tables.lookUpTransmittanceToSun`, `scatterAlongRow(transmittances, radialSun, viewSunCosine, rayleighPhase, miePhase)` → `tables.scatterAlongRow(transmittances)` (the angle in `tables.column`). `fill` stays on `StandInSky`.
- `RasterDemTerrainPlugin.createTile(x, y, z, ...)` → `createTile({ x, y, z }, ...)`, `fetchAncestor(url, x, y, z, ...)` → `fetchAncestor(url, { x, y, z }, ...)`, `parseDemTile(buffer, tile, info, url, abortSignal)` → `parseDemTile(buffer, tile, url, abortSignal)` (the info read from the tile).
- `EarthTilesRenderer`: added `measureFlatBox`.
- `TilesFadePlugin` keeps 3DTilesRenderer's own fade material manager and replaces its `prepareMaterial` for node materials, instead of a subclass of it.
