import type { Earth as EarthImpl } from '@earthkit/globe'
import { Imagery, MapStyleSource, useEarthLoaded } from '@earthkit/globe/react'
import { useEffect, useMemo, useState } from 'react'

import { ActionButton, ActionButtons, ControlStatus, SwitchControl } from './controls'
import { rasterBasemapStyle } from './data'
import { ExampleShell } from './ExampleShell'
import { resolveLoading, useAtmosphereReload, useAtmosphereStatus, useTextureExport, type AtmosphereStatus, type LoadingOptions } from './loadingHooks'
import type { Place } from './places'

/** Read when the atmosphere mounts; the switches below load the sky again in place (`atmosphere.reload`). */
const INITIAL_LOADING = { initialCache: false }

const VIEW: Place = { name: 'Lake Geneva', view: { center: [6.6, 46.25, 0], distanceMeters: 90_000, headingDegrees: 120, pitchDegrees: -12 } }

/** `useEarthLoaded()` inside `<Earth>`: true once the first view has loaded (tiles, imagery, shaders and the sky). */
const MapLoaded = ({ onLoaded }: { onLoaded: (milliseconds: number) => void }) => {
  const loaded = useEarthLoaded()

  useEffect(() => {
    if (loaded) onLoaded(performance.now())
  }, [loaded, onLoaded])

  return null
}

const seconds = (milliseconds: number) => `${(milliseconds / 1000).toFixed(2)} s`

const describeAtmosphere = (status: AtmosphereStatus | null, standInSky: boolean) => {
  if (status === null) return 'Atmosphere: starting'

  if (status.generating || status.milliseconds === null) return `Atmosphere: loading${standInSky ? ', the stand-in sky shows meanwhile' : ', no sky yet'}`

  return `Atmosphere: ready in ${seconds(status.milliseconds)}, ${status.source === 'generated' ? 'generated' : `from ${status.source}`}`
}

interface LoadingPanelProps {
  options: LoadingOptions
  anyBakedFile: boolean
  status: AtmosphereStatus | null
  loadedAt: number | null
  textures: ReturnType<typeof useTextureExport>
  onChange: (changes: Partial<LoadingOptions>) => void
}

/** The switches and buttons that choose how the sky loads, and what the load took. */
const LoadingPanel = ({ options, anyBakedFile, status, loadedAt, textures, onChange }: LoadingPanelProps) => {
  const { bakedFile, exporting, exportError, exportTextures, download } = textures

  return (
    <>
      <SwitchControl
        label="Stand-in sky"
        checked={options.standInSky}
        onCheckedChange={standInSky => onChange({ standInSky })}
        description="An approximate sky from the first frame, faded into the real one."
      />
      <SwitchControl
        label="Cache (IndexedDB)"
        checked={options.cache}
        onCheckedChange={cache => onChange({ cache })}
        description={anyBakedFile ? 'Off while a baked file is used: the cache is read first.' : 'Keeps the textures for the next visit.'}
      />
      <SwitchControl
        label="Baked file"
        checked={options.useBakedFile}
        onCheckedChange={checked => onChange(checked ? { useBakedFile: true, useDefaultBakedFile: false } : { useBakedFile: false })}
        disabled={bakedFile === null}
        description={
          bakedFile === null
            ? 'Export the textures first.'
            : `The exported file (${(bakedFile.byteLength / 1e6).toFixed(1)} MB) instead of generating; a new export applies at the next restart.`
        }
      />
      <SwitchControl
        label="Default baked file"
        checked={options.useDefaultBakedFile}
        onCheckedChange={checked => onChange(checked ? { useDefaultBakedFile: true, useBakedFile: false } : { useDefaultBakedFile: false })}
        description="@earthkit/baked-atmosphere: the default sky, 3 MB, downloaded instead of generating."
      />
      <ActionButtons label="Load">
        <ActionButton onClick={() => onChange({ restarts: options.restarts + 1 })}>Restart the sky</ActionButton>
        <ActionButton onClick={() => void exportTextures()} disabled={exporting || status === null || status.generating}>
          {exporting ? 'Exporting…' : 'Export textures'}
        </ActionButton>
        <ActionButton onClick={download} disabled={bakedFile === null}>
          Download atmosphere.bin.gz
        </ActionButton>
      </ActionButtons>
      <ControlStatus>
        {describeAtmosphere(status, options.standInSky)}
        <br />
        {loadedAt === null ? 'Map: loading the first view' : `Map: first view loaded at ${seconds(loadedAt)} after the page opened`}
        {exportError === null ? null : (
          <>
            <br />
            Export failed: {exportError}
          </>
        )}
      </ControlStatus>
    </>
  )
}

/**
 * `?example=loading`: the atmosphere's loading options side by side. The stand-in sky shows from the first frame while
 * the lookup textures generate; the textures can be exported once and given back as a baked file, which skips
 * generation; the cache keeps them between visits. Restart replays the load with the chosen options.
 */
export const LoadingExample = () => {
  const [earth, setEarth] = useState<EarthImpl | null>(null)
  // The cache is off by default here, so that each restart shows a load rather than a cache hit.
  const [choices, setChoices] = useState({ standInSky: true, cache: false, useBakedFile: false, useDefaultBakedFile: false, restarts: 0 })
  const [loadedAt, setLoadedAt] = useState<number | null>(null)
  const textures = useTextureExport(earth)
  const options: LoadingOptions = { ...choices, bakedFile: textures.bakedFile }
  const loading = resolveLoading(options)
  const status = useAtmosphereStatus(earth, options.useDefaultBakedFile)
  const style = useMemo(() => rasterBasemapStyle(), [])

  useAtmosphereReload(earth, loading)

  return (
    <ExampleShell
      title="Fast loading"
      description={
        <>
          The sky&apos;s lookup textures take a few seconds to generate on a first visit. A <code>standInSky</code> shows an approximate sky meanwhile; a baked
          file (<code>exportTextures()</code>, then <code>precomputedTextures</code>) skips generation; the cache skips it on later visits.{' '}
          <code>useEarthLoaded()</code> tells when the whole view has loaded.
        </>
      }
      camera={VIEW.view}
      onEarth={setEarth}
      standInSky={options.standInSky}
      atmosphereLoading={INITIAL_LOADING}
      panel={
        <LoadingPanel
          options={options}
          anyBakedFile={loading.anyBakedFile}
          status={status}
          loadedAt={loadedAt}
          textures={textures}
          onChange={changes => setChoices(previous => ({ ...previous, ...changes }))}
        />
      }
    >
      <MapLoaded onLoaded={setLoadedAt} />
      <Imagery>
        <MapStyleSource style={style} />
      </Imagery>
    </ExampleShell>
  )
}
