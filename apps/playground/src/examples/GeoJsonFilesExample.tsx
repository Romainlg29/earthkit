import type { Earth, GeographicBounds } from '@earthkit/globe'
import { GeoJsonSource, Imagery, MapStyleSource, StyleLayer } from '@earthkit/globe/react'
import type { ShapeTable } from '@earthkit/globe/vector'
import { readGeoJson, writeGeoJson } from '@earthkit/formats/geojson'
import { readGeoJsonTable } from '@earthkit/formats/geojson-table'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import sample from '../../../../packages/formats/test/fixtures/survey.geojson?raw'
import { ActionButton, ActionButtons, ControlStatus } from './controls'
import { rasterBasemapStyle } from './data'
import { ExampleShell } from './ExampleShell'
import { frameFile } from './geoJsonView'

const style = rasterBasemapStyle({ 'raster-saturation': -0.5 }, 'map')

const FileLayer = ({ table }: { table: ShapeTable }) => (
  <GeoJsonSource id="file" data={table}>
    <StyleLayer id="file-areas" type="fill" filter={['==', ['geometry-type'], 'Polygon']} paint={{ 'fill-color': '#0ea5e9', 'fill-opacity': 0.4 }} />
    <StyleLayer id="file-lines" type="line" filter={['!=', ['geometry-type'], 'Point']} paint={{ 'line-color': '#075985', 'line-width': 3 }} />
    <StyleLayer
      id="file-points"
      type="circle"
      filter={['==', ['geometry-type'], 'Point']}
      paint={{ 'circle-radius': 7, 'circle-color': '#e34b24', 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2 }}
    />
  </GeoJsonSource>
)

const download = (blob: Blob, name: string) => {
  const link = document.createElement('a')
  const url = URL.createObjectURL(blob)

  link.href = url
  link.download = name
  link.click()
  // Keep the address alive while the browser starts the download.
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const allowDrop = (event: DragEvent) => event.preventDefault()

const useOperation = () => {
  const [status, setStatus] = useState('Choose a file or try a survey from Prague.')
  const [busy, setBusy] = useState(false)
  const active = useRef<AbortController | null>(null)
  const cancel = useCallback(() => active.current?.abort(), [])
  const run = useCallback(async (task: (signal: AbortSignal) => Promise<string>) => {
    active.current?.abort()
    const controller = new AbortController()

    active.current = controller
    setBusy(true)
    try {
      const message = await task(controller.signal)

      if (!controller.signal.aborted) setStatus(message)
    } catch (error) {
      if (!controller.signal.aborted) setStatus((error as Error).message)
    } finally {
      if (active.current === controller) {
        active.current = null
        setBusy(false)
        if (controller.signal.aborted) setStatus('Cancelled.')
      }
    }
  }, [])

  return { busy, cancel, run, setStatus, status }
}

interface OpenFile {
  file: File
  table: ShapeTable
}

const boundsOf = (table: ShapeTable | undefined): GeographicBounds | null => {
  const limits = table?.bounds

  if (limits == null) return null

  const [westDegrees, southDegrees, eastDegrees, northDegrees] = limits

  return { westDegrees, southDegrees, eastDegrees, northDegrees }
}

const useFile = () => {
  const [result, setResult] = useState<OpenFile | null>(null)
  const { busy, cancel, run, status, setStatus } = useOperation()
  const open = useCallback(
    (file: File) => {
      setStatus(`Reading ${file.name}…`)
      void run(async signal => {
        const { data: table, warnings } = await readGeoJsonTable(file, { signal })

        signal.throwIfAborted()
        setResult({ file, table })

        return `${file.name} · ${table.length} features. ${warnings.join(' ')}`
      })
    },
    [run, setStatus],
  )

  useEffect(() => {
    const drop = (event: DragEvent) => {
      event.preventDefault()
      const file = event.dataTransfer?.files[0]

      if (file !== undefined) open(file)
    }

    window.addEventListener('dragover', allowDrop)
    window.addEventListener('drop', drop)

    return () => {
      window.removeEventListener('dragover', allowDrop)
      window.removeEventListener('drop', drop)
      cancel()
    }
  }, [cancel, open])

  const save = (newlineDelimited: boolean) => {
    if (result === null) return

    setStatus('Writing…')
    void run(async signal => {
      // The table leaves out bbox and other extra members, so the export starts from the file again
      const { data } = await readGeoJson(result.file, { signal })
      const blob = await writeGeoJson(data, { newlineDelimited, signal })

      signal.throwIfAborted()
      download(blob, newlineDelimited ? 'features.ndjson' : 'features.geojson')

      return `Exported ${data.features.length} features.`
    })
  }

  return { busy, cancel, open, result, save, status }
}

/** Drop a file anywhere on the map. Features without a location stay in the export. */
export const GeoJsonFilesExample = () => {
  const [earth, setEarth] = useState<Earth | null>(null)
  const { busy, cancel, open, result, save, status } = useFile()
  const input = useRef<HTMLInputElement>(null)

  const table = result?.table
  const bounds = useMemo(() => boundsOf(table), [table])

  useEffect(() => earth?.setView('2d', { durationSeconds: 0 }), [earth])

  useEffect(() => {
    if (earth !== null && bounds !== null) return frameFile(earth, bounds)
  }, [earth, bounds])

  return (
    <ExampleShell
      title="GeoJSON files"
      description="Drop a GeoJSON or newline-delimited GeoJSON file anywhere on the map. The browser reads it locally and flies to its features."
      camera={{ center: [14.415, 50.08, 0], distanceMeters: 80_000, headingDegrees: 0, pitchDegrees: -90 }}
      exaggeration={0}
      onEarth={setEarth}
      viewSwitch
      panel={
        <>
          <input
            ref={input}
            hidden
            type="file"
            aria-label="GeoJSON file"
            onChange={event => {
              const file = event.currentTarget.files?.[0]

              event.currentTarget.value = ''
              if (file !== undefined) open(file)
            }}
          />
          <ActionButtons>
            <ActionButton onClick={() => input.current?.click()}>Open file</ActionButton>
            <ActionButton onClick={() => open(new File([sample], 'survey.geojson'))}>Try sample</ActionButton>
            {busy ? <ActionButton onClick={cancel}>Cancel</ActionButton> : null}
          </ActionButtons>
          <ActionButtons>
            <ActionButton disabled={busy || result === null} onClick={() => save(false)}>
              Save GeoJSON
            </ActionButton>
            <ActionButton disabled={busy || result === null} onClick={() => save(true)}>
              Save NDJSON
            </ActionButton>
          </ActionButtons>
          <ControlStatus>
            <span role="status">{status}</span>
          </ControlStatus>
        </>
      }
    >
      <Imagery>
        <MapStyleSource style={style}>{table === undefined ? null : <FileLayer table={table} />}</MapStyleSource>
      </Imagery>
    </ExampleShell>
  )
}
