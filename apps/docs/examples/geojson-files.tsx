import { readGeoJson, writeGeoJson } from '@earthkit/formats/geojson'
import { useEffect, useState } from 'react'

const example = new Blob(['{"type":"Point","coordinates":[14.414,50.085,245.25]}'])

/** A local file converter. Choosing another file stops the previous conversion and releases its download URL. */
export default function GeoJsonFiles() {
  const [file, setFile] = useState(example)
  const [status, setStatus] = useState('')
  const [url, setUrl] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let download = ''
    const convert = async () => {
      const { data, warnings } = await readGeoJson(file, { signal })
      const blob = await writeGeoJson(data, { newlineDelimited: true, signal })

      signal.throwIfAborted()
      download = URL.createObjectURL(blob)
      setUrl(download)
      setStatus(`${data.features.length} records · ${blob.size} bytes. ${warnings.join(' ')}`)
    }

    setUrl('')
    setStatus('Converting…')
    void convert().catch((error: unknown) => {
      if (!signal.aborted) setStatus((error as Error).message)
    })

    return () => {
      controller.abort()
      if (download !== '') URL.revokeObjectURL(download)
    }
  }, [file])

  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 overflow-auto bg-neutral-950 p-6 text-center text-sm text-neutral-100">
      <strong className="text-lg">Convert to newline-delimited GeoJSON</strong>
      <label className="max-w-full">
        Choose a file or keep the sample point
        <input
          className="mt-2 block max-w-full file:mr-2 file:rounded-md file:bg-neutral-700 file:px-3 file:py-2"
          type="file"
          onChange={event => setFile(event.currentTarget.files?.[0] ?? example)}
        />
      </label>
      <p className="text-neutral-300" role="status">
        {status}
      </p>
      {url === '' ? null : (
        <a className="rounded-md bg-white px-4 py-2 text-black" href={url} download="features.ndjson">
          Download NDJSON
        </a>
      )}
    </div>
  )
}
