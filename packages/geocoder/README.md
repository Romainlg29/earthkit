# @earthkit/geocoder

[![npm](https://img.shields.io/npm/v/@earthkit/geocoder/alpha?label=npm&color=cb3837)](https://www.npmjs.com/package/@earthkit/geocoder)
![status: alpha](https://img.shields.io/badge/status-alpha-orange)
[![docs](https://img.shields.io/badge/docs-earthkit-blue)](https://romainlg29.github.io/earthkit/)

> **Alpha:** APIs, defaults and behaviour may change between `0.1.0-alpha.*` releases without a deprecation period.
> Pin an exact version and read the [release notes](https://github.com/Romainlg29/earthkit/releases) before upgrading. [Docs](https://romainlg29.github.io/earthkit/) · [Playground](https://romainlg29.github.io/earthkit/playground/) ·
> [Report an issue](https://github.com/Romainlg29/earthkit/issues)

Headless place search for [`@earthkit/globe`](https://github.com/Romainlg29/earthkit): the user types
"Chamonix", picks a result with the arrow keys or a tap, and the camera flies there. A plugin built only on the
library's public API, with no UI and no CSS: your app renders the search box, and `useGeocoder` hands it the props of
an accessible combobox.

```sh
pnpm add -E @earthkit/geocoder@alpha @earthkit/globe@alpha three@0.187.0
```

```tsx no-check
import { Geocoder, PhotonProvider } from '@earthkit/geocoder'
import { useGeocoder } from '@earthkit/geocoder/react'
import { Canvas } from '@react-three/fiber'
import { Earth, EarthProvider, createPluginStore } from '@earthkit/globe/react'

const { Provider: GeocoderProvider, usePluginStore: useGeocoderPlugin } = createPluginStore({
  name: 'Geocoder',
  create: () => new Geocoder({ provider: new PhotonProvider({ url: 'https://photon.komoot.io' }), marker: true }),
})

function SearchBox() {
  const geocoder = useGeocoderPlugin()
  const { inputProps, listboxProps, getOptionProps, results } = useGeocoder(geocoder)
  return (
    <>
      <input {...inputProps} aria-label="Search places" />
      <ul {...listboxProps}>
        {results.map((result, index) => <li key={result.id} {...getOptionProps(index)}>{result.name}</li>)}
      </ul>
    </>
  )
}

function App() {
  return (
    <EarthProvider>
      <GeocoderProvider>
        <SearchBox />
        <Canvas>
          <Earth>{/* sources and layers */}</Earth>
        </Canvas>
      </GeocoderProvider>
    </EarthProvider>
  )
}
```

Vanilla three.js: `earth.addPlugin(geocoder)`, then `geocoder.setQuery(input.value)` and `geocoder.handleKeyDown(event)`.

- **Providers**: Nominatim, Photon, Pelias, MapTiler (and Mapbox v5), the app's own GeoJSON searched in memory, or
  your own `GeocoderProvider`. Every URL comes from the app; there is no default service.
- **Search as you type**: debounced, older answers dropped and their requests aborted, answers cached, the view's
  centre sent as proximity. The public Nominatim server is asked only on Enter, as its policy requires.
- **Selection**: fits the camera to the place's extent or flies to its point, and can drop a `Marker`.
- **Reverse geocoding**: `reverseOnClick` names what is under each click.

## Agent skills

| Skill | Use when |
| --- | --- |
| `@earthkit/geocoder#geocode-places` | an app needs a place search box, providers, or reverse geocoding |

Load it with `npx @tanstack/intent@latest load @earthkit/geocoder#geocode-places`.

## License

MIT
