import { bakedAtmosphereTexturesUrl } from '@earthkit/baked-atmosphere'
import type { Earth as EarthImpl } from '@earthkit/globe'
import { useEffect, useRef, useState } from 'react'

/** The atmosphere's state, read from the vanilla object a few times a second. */
export interface AtmosphereStatus {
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

export interface LoadingOptions {
  standInSky: boolean
  cache: boolean
  bakedFile: ArrayBuffer | null
  useBakedFile: boolean
  useDefaultBakedFile: boolean
  restarts: number
}

/** The cache is read before a baked file: off while a file is used, so the file is what loads. */
export const resolveLoading = ({ standInSky, cache, bakedFile, useBakedFile, useDefaultBakedFile, restarts }: LoadingOptions) => {
  const anyBakedFile = useBakedFile || useDefaultBakedFile
  const cacheOn = cache && !anyBakedFile
  const precomputedTextures = useBakedFile && bakedFile !== null ? bakedFile : useDefaultBakedFile ? bakedAtmosphereTexturesUrl : undefined

  return { anyBakedFile, cacheOn, precomputedTextures, loadKey: `${standInSky}-${cacheOn}-${useBakedFile}-${useDefaultBakedFile}-${restarts}` }
}

/**
 * A switch or Restart loads the sky again in place (`atmosphere.reload`): no remount, so no lit shader compiles and the
 * frame never stalls. The options are read through a ref, so that a new export applies at the next restart, not at once.
 */
export const useAtmosphereReload = (earth: EarthImpl | null, loading: ReturnType<typeof resolveLoading>) => {
  const { cacheOn, precomputedTextures, loadKey } = loading
  const loadingRef = useRef({ cache: cacheOn, precomputedTextures: precomputedTextures ?? null })

  loadingRef.current = { cache: cacheOn, precomputedTextures: precomputedTextures ?? null }
  const loadedKeyRef = useRef(loadKey)

  useEffect(() => {
    if (loadedKeyRef.current === loadKey) return

    loadedKeyRef.current = loadKey
    // `keepSky: false`: refilled in place, so each load shows as on a first visit (the stand-in, or no sky).
    earth?.atmosphere?.reload({ ...loadingRef.current, keepSky: false })
  }, [earth, loadKey])
}

const sameStatus = (previous: AtmosphereStatus | null, next: AtmosphereStatus | null) =>
  previous !== null &&
  next !== null &&
  previous.generating === next.generating &&
  previous.milliseconds === next.milliseconds &&
  previous.source === next.source

/** The atmosphere's state, polled four times a second; the same object while nothing changed, so a change alone renders. */
export const useAtmosphereStatus = (earth: EarthImpl | null, useDefaultBakedFile: boolean) => {
  const [status, setStatus] = useState<AtmosphereStatus | null>(null)

  useEffect(() => {
    const poll = () =>
      setStatus(previous => {
        const next = readStatus(earth, useDefaultBakedFile)

        return sameStatus(previous, next) ? previous : next
      })
    const timer = setInterval(poll, 250)

    return () => clearInterval(timer)
  }, [earth, useDefaultBakedFile])

  return status
}

/** Exports the generated textures as a baked file, and downloads it. */
export const useTextureExport = (earth: EarthImpl | null) => {
  const [bakedFile, setBakedFile] = useState<ArrayBuffer | null>(null)
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState<string | null>(null)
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

  return { bakedFile, exporting, exportError, exportTextures, download }
}
