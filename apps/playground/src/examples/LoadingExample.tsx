import { bakedAtmosphereTexturesUrl } from '@earthkit/baked-atmosphere'
import type { Earth as EarthImpl } from '@earthkit/globe'
import { Imagery, MapStyleSource, useEarthLoaded } from '@earthkit/globe/react'
import { useEffect, useMemo, useRef, useState } from 'react'

import { ActionButton, ActionButtons, ControlStatus, SwitchControl } from './controls'
import { rasterBasemapStyle } from './data'
import { ExampleShell } from './ExampleShell'
import type { Place } from './places'

/** Read when the atmosphere mounts; the switches below load the sky again in place (`atmosphere.reload`). */
const INITIAL_LOADING = { initialCache: false }

const VIEW: Place = { name: 'Lake Geneva', view: { center: [6.6, 46.25, 0], distanceMeters: 90_000, headingDegrees: 120, pitchDegrees: -12 } }

/** The atmosphere's state, read from the vanilla object a few times a second. */
interface AtmosphereStatus {
  generating: boolean
  milliseconds: number | null
  source: 'generated' | 'the cache' | 'the baked file' | 'the default baked file'
}

const readStatus = (earth: EarthImpl | null, fromDefaultFile: boolean): AtmosphereStatus | null => {
  const atmosphere = earth?.atmosphere

  if (atmosphere == null) return null

  const file = fromDefaultFile ? 'the default baked file' : 'the baked file'
  const source = atmosphere.loadedFromPrecomputed ? file : atmosphere.loadedFromCache ? 'the cache' : 'generated'

  return { generating: atmosphere.generating, milliseconds: atmosphere.generationTimeMilliseconds, source }
}

/** `useEarthLoaded()` inside `<Earth>`: true once the first view has loaded (tiles, imagery, shaders and the sky). */
const MapLoaded = ({ onLoaded }: { onLoaded: (milliseconds: number) => void }) => {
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
export const LoadingExample = () => {
  const [earth, setEarth] = useState<EarthImpl | null>(null)
  const [standInSky, setStandInSky] = useState(true)
  // Off by default here, so that each restart shows a load rather than a cache hit.
  const [cache, setCache] = useState(false)
  const [bakedFile, setBakedFile] = useState<ArrayBuffer | null>(null)
  const [useBakedFile, setUseBakedFile] = useState(false)
  // `@earthkit/baked-atmosphere`: the default parameters' textures, baked and shipped as a file.
  const [useDefaultBakedFile, setUseDefaultBakedFile] = useState(false)
  const [restarts, setRestarts] = useState(0)
  const [loadedAt, setLoadedAt] = useState<number | null>(null)
  const [status, setStatus] = useState<AtmosphereStatus | null>(null)
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState<string | null>(null)
  const style = useMemo(() => rasterBasemapStyle(), [])

  // The cache is read before a baked file: off while the file is used, so the file is what loads.
  const anyBakedFile = useBakedFile || useDefaultBakedFile
  const cacheOn = cache && !anyBakedFile
  const loadKey = `${standInSky}-${cacheOn}-${useBakedFile}-${useDefaultBakedFile}-${restarts}`
  const precomputedTextures = useBakedFile && bakedFile !== null ? bakedFile : useDefaultBakedFile ? bakedAtmosphereTexturesUrl : undefined
  // A switch or Restart loads the sky again in place (`atmosphere.reload`): no remount, so no lit shader compiles and the
  // frame never stalls. Read through a ref, so that a new export applies at the next restart, not at once.
  const loadingRef = useRef({ cache: cacheOn, precomputedTextures: precomputedTextures ?? null })

  loadingRef.current = { cache: cacheOn, precomputedTextures: precomputedTextures ?? null }
  const loadedKeyRef = useRef(loadKey)

  useEffect(() => {
    if (loadedKeyRef.current === loadKey) return

    loadedKeyRef.current = loadKey
    // `keepSky: false`: refilled in place, so each load shows as on a first visit (the stand-in, or no sky).
    earth?.atmosphere?.reload({ ...loadingRef.current, keepSky: false })
  }, [earth, loadKey])
  useEffect(() => {
    // Keeps the same object while nothing changed, so the example renders only on a change.
    const poll = () =>
      setStatus(previous => {
        const next = readStatus(earth, useDefaultBakedFile)
        const same =
          previous !== null &&
          next !== null &&
          previous.generating === next.generating &&
          previous.milliseconds === next.milliseconds &&
          previous.source === next.source

        return same ? previous : next
      })
    const timer = setInterval(poll, 250)

    return () => clearInterval(timer)
  }, [earth, useDefaultBakedFile])

  const exportTextures = async () => {
    if (earth?.atmosphere == null) return

    setExporting(true)
    setExportError(null)
    try {
      setBakedFile(await earth.atmosphere.exportTextures())
    } catch (error) {
      // WebGL 2 may not read half floats back, and a restart during the export cancels it.
      setExportError(error instanceof Error ? error.message : String(error))
    } finally {
      setExporting(false)
    }
  }
  const download = () => {
    if (bakedFile === null) return

    const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([bakedFile])), download: 'atmosphere.bin.gz' })

    link.click()
    // Later: some browsers read the URL after the click returns.
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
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
          The sky&apos;s lookup textures take a few seconds to generate on a first visit. A <code>standInSky</code> shows an approximate sky meanwhile; a baked
          file (<code>exportTextures()</code>, then <code>precomputedTextures</code>) skips generation; the cache skips it on later visits.{' '}
          <code>useEarthLoaded()</code> tells when the whole view has loaded.
        </>
      }
      camera={VIEW.view}
      onEarth={setEarth}
      standInSky={standInSky}
      atmosphereLoading={INITIAL_LOADING}
      panel={
        <>
          <SwitchControl
            label="Stand-in sky"
            checked={standInSky}
            onCheckedChange={setStandInSky}
            description="An approximate sky from the first frame, faded into the real one."
          />
          <SwitchControl
            label="Cache (IndexedDB)"
            checked={cache}
            onCheckedChange={setCache}
            description={anyBakedFile ? 'Off while a baked file is used: the cache is read first.' : 'Keeps the textures for the next visit.'}
          />
          <SwitchControl
            label="Baked file"
            checked={useBakedFile}
            onCheckedChange={checked => {
              setUseBakedFile(checked)
              if (checked) setUseDefaultBakedFile(false)
            }}
            disabled={bakedFile === null}
            description={
              bakedFile === null
                ? 'Export the textures first.'
                : `The exported file (${(bakedFile.byteLength / 1e6).toFixed(1)} MB) instead of generating; a new export applies at the next restart.`
            }
          />
          <SwitchControl
            label="Default baked file"
            checked={useDefaultBakedFile}
            onCheckedChange={checked => {
              setUseDefaultBakedFile(checked)
              if (checked) setUseBakedFile(false)
            }}
            description="@earthkit/baked-atmosphere: the default sky, 3 MB, downloaded instead of generating."
          />
          <ActionButtons label="Load">
            <ActionButton onClick={() => setRestarts(count => count + 1)}>Restart the sky</ActionButton>
            <ActionButton onClick={() => void exportTextures()} disabled={exporting || status === null || status.generating}>
              {exporting ? 'Exporting…' : 'Export textures'}
            </ActionButton>
            <ActionButton onClick={download} disabled={bakedFile === null}>
              Download atmosphere.bin.gz
            </ActionButton>
          </ActionButtons>
          <ControlStatus>
            {atmosphereLine}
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
      }
    >
      <MapLoaded onLoaded={setLoadedAt} />
      <Imagery>
        <MapStyleSource style={style} />
      </Imagery>
    </ExampleShell>
  )
}
