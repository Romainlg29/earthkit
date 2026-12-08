import type { Earth as EarthImpl } from '@earthkit/globe'
import { Imagery, MapStyleSource, useEarthLoaded } from '@earthkit/globe/react'
import { useEffect, useMemo, useState } from 'react'

import { ActionButton, ActionButtons, ControlStatus, SwitchControl } from './controls'
import { rasterBasemapStyle } from './data'
import { ExampleShell } from './ExampleShell'
import type { Place } from './places'

const VIEW: Place = { name: 'Lake Geneva', view: { longitudeDegrees: 6.6, latitudeDegrees: 46.25, heightMeters: 0, distanceMeters: 90_000, headingDegrees: 120, pitchDegrees: -12 } }

/** The atmosphere's state, read from the vanilla object a few times a second. */
interface AtmosphereStatus {
  generating: boolean
  milliseconds: number | null
  source: 'generated' | 'the cache' | 'the baked file'
}

function readStatus(earth: EarthImpl | null): AtmosphereStatus | null {
  const atmosphere = earth?.atmosphere
  if (atmosphere == null) return null
  const source = atmosphere.loadedFromPrecomputed ? 'the baked file' : atmosphere.loadedFromCache ? 'the cache' : 'generated'
  return { generating: atmosphere.generating, milliseconds: atmosphere.generationTimeMilliseconds, source }
}

/** `useEarthLoaded()` inside `<Earth>`: true once the first view has loaded (tiles, imagery, shaders and the sky). */
function MapLoaded({ onLoaded }: { onLoaded: (milliseconds: number) => void }) {
  const loaded = useEarthLoaded()
  useEffect(() => {
    if (loaded) onLoaded(performance.now())
  }, [loaded, onLoaded])
  return null
}

/**
 * `?example=loading`: the atmosphere's loading options side by side. The stand-in sky shows from the first frame while
 * the lookup textures generate; the textures can be exported once and given back as a baked file, which skips
 * generation; the cache keeps them between visits. Restart replays the load with the chosen options.
 */
export function LoadingExample() {
  const [earth, setEarth] = useState<EarthImpl | null>(null)
  const [standInSky, setStandInSky] = useState(true)
  // Off by default here, so that each restart shows a load rather than a cache hit.
  const [cache, setCache] = useState(false)
  const [bakedFile, setBakedFile] = useState<ArrayBuffer | null>(null)
  const [useBakedFile, setUseBakedFile] = useState(false)
  const [restarts, setRestarts] = useState(0)
  const [loadedAt, setLoadedAt] = useState<number | null>(null)
  const [status, setStatus] = useState<AtmosphereStatus | null>(null)
  const [exporting, setExporting] = useState(false)
  const style = useMemo(() => rasterBasemapStyle(), [])

  const atmosphereKey = `${standInSky}-${cache}-${useBakedFile}-${restarts}`
  useEffect(() => {
    const timer = setInterval(() => setStatus(readStatus(earth)), 250)
    return () => clearInterval(timer)
  }, [earth])

  const exportTextures = async () => {
    if (earth?.atmosphere == null) return
    setExporting(true)
    try {
      setBakedFile(await earth.atmosphere.exportTextures())
    } finally {
      setExporting(false)
    }
  }
  const download = () => {
    if (bakedFile === null) return
    const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([bakedFile])), download: 'atmosphere.bin' })
    link.click()
    URL.revokeObjectURL(link.href)
  }

  const seconds = (milliseconds: number) => `${(milliseconds / 1000).toFixed(2)} s`
  const atmosphereLine =
    status === null
      ? 'Atmosphere: starting'
      : status.generating || status.milliseconds === null
        ? `Atmosphere: loading${standInSky ? ', the stand-in sky shows meanwhile' : ', no sky yet'}`
        : `Atmosphere: ready in ${seconds(status.milliseconds)}, ${status.source === 'generated' ? 'generated' : `from ${status.source}`}`

  return (
    <ExampleShell
      title="Fast loading"
      description={
        <>
          The sky's lookup textures take a few seconds to generate on a first visit. A <code>standInSky</code> shows an approximate sky
          meanwhile; a baked file (<code>exportTextures()</code>, then <code>precomputedTextures</code>) skips generation; the cache skips it
          on later visits. <code>useEarthLoaded()</code> tells when the whole view has loaded.
        </>
      }
      camera={VIEW.view}
      onEarth={setEarth}
      atmosphereKey={atmosphereKey}
      atmosphereLoading={{ standInSky, cache, precomputedTextures: useBakedFile && bakedFile !== null ? bakedFile : undefined }}
      panel={
        <>
          <SwitchControl label="Stand-in sky" checked={standInSky} onCheckedChange={setStandInSky} description="An approximate sky from the first frame, faded into the real one." />
          <SwitchControl label="Cache (IndexedDB)" checked={cache} onCheckedChange={setCache} description="Keeps the textures for the next visit." />
          <SwitchControl
            label="Baked file"
            checked={useBakedFile}
            onCheckedChange={setUseBakedFile}
            disabled={bakedFile === null}
            description={bakedFile === null ? 'Export the textures first.' : `The exported file (${(bakedFile.byteLength / 1e6).toFixed(1)} MB) instead of generating.`}
          />
          <ActionButtons label="Load">
            <ActionButton onClick={() => setRestarts(count => count + 1)}>Restart the sky</ActionButton>
            <ActionButton onClick={() => void exportTextures()} disabled={exporting || status === null || status.generating}>
              {exporting ? 'Exporting…' : 'Export textures'}
            </ActionButton>
            <ActionButton onClick={download} disabled={bakedFile === null}>
              Download atmosphere.bin
            </ActionButton>
          </ActionButtons>
          <ControlStatus>
            {atmosphereLine}
            <br />
            {loadedAt === null ? 'Map: loading the first view' : `Map: first view loaded at ${seconds(loadedAt)} after the page opened`}
          </ControlStatus>
        </>
      }
    >
      <MapLoaded onLoaded={setLoadedAt} />
      <Imagery>
        <MapStyleSource style={style} />
      </Imagery>
    </ExampleShell>
  )
}
