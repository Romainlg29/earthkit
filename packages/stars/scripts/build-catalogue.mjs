#!/usr/bin/env node
// Writes a star catalogue file for loadStarCatalogue from the Yale Bright Star Catalogue, 5th edition (CDS V/50 catalog.gz),
// which the app obtains under its own terms: the package ships no star data. Usage: earthkit-stars-catalogue catalog.gz [stars.bin.gz].
// The format is the one StarCatalogue.serialize writes.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'

const [input, output = 'stars.bin.gz'] = process.argv.slice(2)

if (input === undefined) {
  console.error('Give the path of the Bright Star Catalogue (catalog or catalog.gz from CDS V/50).')
  process.exit(1)
}

const raw = readFileSync(input)
const text = (raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw).toString('latin1')
/** Bytes `first` to `last` of a line, counted from 1 as the catalogue's ReadMe does, trimmed. */
const field = (line, first, last) => line.slice(first - 1, last).trim()
const stars = []

for (const line of text.split('\n')) {
  const hours = field(line, 76, 77)
  const magnitude = field(line, 103, 107)

  // Removed entries (novae, galaxies, duplicates) have no J2000 position.
  if (hours === '' || magnitude === '') continue

  const rightAscensionHours = Number(hours) + Number(field(line, 78, 79)) / 60 + Number(field(line, 80, 83)) / 3600
  const sign = field(line, 84, 84) === '-' ? -1 : 1
  const declinationDegrees = sign * (Number(field(line, 85, 86)) + Number(field(line, 87, 88)) / 60 + Number(field(line, 89, 90)) / 3600)
  const colorIndex = field(line, 110, 114)
  const properMotionRightAscension = field(line, 149, 154)
  const properMotionDeclination = field(line, 155, 160)

  stars.push({
    number: Number(field(line, 1, 4)),
    rightAscension: (rightAscensionHours * 15 * Math.PI) / 180,
    declination: (declinationDegrees * Math.PI) / 180,
    magnitude: Number(magnitude),
    colorIndex: colorIndex === '' ? Number.NaN : Number(colorIndex),
    // Arcseconds a year in the catalogue (the one in right ascension already times cos δ); milliarcseconds in the file.
    properMotionRightAscension: properMotionRightAscension === '' ? 0 : Number(properMotionRightAscension) * 1000,
    properMotionDeclination: properMotionDeclination === '' ? 0 : Number(properMotionDeclination) * 1000,
  })
}

stars.sort((left, right) => left.magnitude - right.magnitude)

const count = stars.length
const buffer = Buffer.alloc(16 + count * 28)
let offset = 16

buffer.write('EKST', 0, 'latin1')
buffer.writeUInt32LE(1, 4)
buffer.writeUInt32LE(count, 8)
buffer.writeFloatLE(2000, 12)
for (const star of stars) {
  offset = buffer.writeFloatLE(Math.cos(star.declination) * Math.cos(star.rightAscension), offset)
  offset = buffer.writeFloatLE(Math.cos(star.declination) * Math.sin(star.rightAscension), offset)
  offset = buffer.writeFloatLE(Math.sin(star.declination), offset)
}

for (const star of stars) {
  offset = buffer.writeFloatLE(star.properMotionRightAscension, offset)
  offset = buffer.writeFloatLE(star.properMotionDeclination, offset)
}

for (const star of stars) offset = buffer.writeUInt32LE(star.number, offset)

for (const star of stars) offset = buffer.writeInt16LE(Math.round(star.magnitude * 1000), offset)

for (const star of stars) offset = buffer.writeInt16LE(Number.isNaN(star.colorIndex) ? -32_768 : Math.round(star.colorIndex * 1000), offset)

const compressed = gzipSync(buffer, { level: 9 })

mkdirSync(dirname(output), { recursive: true })
writeFileSync(output, compressed)
console.log(`${count} stars, ${buffer.length} bytes, ${compressed.length} gzipped.`)
