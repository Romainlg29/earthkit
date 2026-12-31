// Writes the Guides pages from the Agent Skills the packages ship, so the docs and what a coding agent reads say the
// same thing and cannot drift apart. Runs before every docs build and dev server; the pages are not committed.

import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

interface Section {
  /** The package's folder under packages/. */
  packageFolder: string
  /** The docs section under content/docs/. */
  section: string
  /** The npm name, for `@earthkit/globe#map-styles` style references between skills. */
  packageName: string
  /** The skills in sidebar order; skills left out are not written. */
  order: string[]
}

const SECTIONS: Section[] = [
  {
    packageFolder: 'react-three-earth',
    section: 'globe',
    packageName: '@earthkit/globe',
    // getting-started is the Start here pages
    order: [
      'terrain-and-imagery-sources',
      'edit-terrain',
      'satellite-and-relief-styles',
      'map-styles',
      '3d-buildings',
      'cities-at-night',
      '3d-tiles',
      'map-labels',
      'shape-tables',
      'heatmap-layers',
      'anchors',
      'query-features-and-layer-events',
      'query-positions-in-a-volume',
      'camera-and-events',
      'map-controls',
      'flat-map-2d',
      'atmosphere-and-sun',
      'customize-terrain-shading',
      'coordinates-and-units',
      'react-hooks-and-frame-loop',
      'inspect-and-debug',
      'write-a-plugin',
    ],
  },
  { packageFolder: 'draw', section: 'draw', packageName: '@earthkit/draw', order: ['draw-features', 'edit-shapes', 'edit-geojson-sources'] },
  { packageFolder: 'measure', section: 'measure', packageName: '@earthkit/measure', order: ['measure-distances-and-areas'] },
  { packageFolder: 'geocoder', section: 'geocoder', packageName: '@earthkit/geocoder', order: ['geocode-places'] },
  { packageFolder: 'compare', section: 'compare', packageName: '@earthkit/compare', order: ['compare-maps'] },
  { packageFolder: 'tracks', section: 'tracks', packageName: '@earthkit/tracks', order: ['show-moving-objects'] },
  { packageFolder: 'data-layers', section: 'data-layers', packageName: '@earthkit/data-layers', order: ['draw-data-layers', 'show-wind-and-currents'] },
  { packageFolder: 'analysis', section: 'analysis', packageName: '@earthkit/analysis', order: ['analyse-terrain'] },
  {
    packageFolder: 'formats',
    section: 'formats',
    packageName: '@earthkit/formats',
    order: ['read-write-geojson', 'read-write-csv', 'read-write-gpx', 'read-write-kml', 'read-flatgeobuf', 'read-shapefile', 'read-geoparquet'],
  },
  { packageFolder: 'geotiff', section: 'geotiff', packageName: '@earthkit/geotiff', order: ['show-geotiff-imagery'] },
  { packageFolder: 'terrain-style', section: 'terrain-style', packageName: '@earthkit/terrain-style', order: ['style-terrain'] },
  { packageFolder: 'water', section: 'water', packageName: '@earthkit/water', order: ['water', 'rivers-and-lakes'] },
  { packageFolder: 'boats', section: 'boats', packageName: '@earthkit/boats', order: ['boats'] },
  { packageFolder: 'physics', section: 'physics', packageName: '@earthkit/physics', order: ['ground-collision'] },
  { packageFolder: 'clouds', section: 'clouds', packageName: '@earthkit/clouds', order: ['clouds', 'place-storms'] },
  { packageFolder: 'scatter', section: 'scatter', packageName: '@earthkit/scatter', order: ['scatter', 'scatter-rendering', 'scatter-objects', 'grass'] },
  { packageFolder: 'weather', section: 'weather', packageName: '@earthkit/weather', order: ['weather', 'grow-storms', 'place-fronts'] },
  { packageFolder: 'controls', section: 'controls', packageName: '@earthkit/controls', order: ['custom-camera-controller'] },
  { packageFolder: 'postprocessing', section: 'postprocessing', packageName: '@earthkit/postprocessing', order: ['add-screen-effects'] },
  { packageFolder: 'stars', section: 'stars', packageName: '@earthkit/stars', order: ['show-stars'] },
  { packageFolder: 'moon', section: 'moon', packageName: '@earthkit/moon', order: ['show-moon'] },
  { packageFolder: 'baked-atmosphere', section: 'baked-atmosphere', packageName: '@earthkit/baked-atmosphere', order: ['use-baked-atmosphere'] },
]

const root = (path: string) => fileURLToPath(new URL(`../../../${path}`, import.meta.url))
const docs = (path: string) => fileURLToPath(new URL(`../content/docs/${path}`, import.meta.url))
const repository = 'https://github.com/Romainlg29/earthkit'

interface Skill {
  name: string
  title: string
  purpose: string
  body: string
}

/** A skill's frontmatter fields this script needs, and its body. */
const readSkill = (path: string, name: string): Skill => {
  // Line endings normalised, for a Windows checkout with CRLF
  const text = readFileSync(path, 'utf8').replaceAll('\r\n', '\n')
  const match = text.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/)

  if (!match) throw new Error(`${path} has no frontmatter`)

  const [, frontmatter, rest] = match as unknown as [string, string, string]
  const purpose = frontmatter.match(/^\s+purpose:\s*'((?:[^']|'')*)'/m)?.[1]?.replaceAll("''", "'") ?? ''
  const heading = rest.match(/^# (.+)$/m)

  if (!heading) throw new Error(`${path} has no title`)

  return { name, title: heading[1]!.trim(), purpose, body: rest.slice((heading.index ?? 0) + heading[0].length) }
}

/** Where every skill's guide is, by its name and by `package#name`, relative to the guides folder. */
const guideLinks = (): Map<string, { title: string; section: string }> => {
  const links = new Map<string, { title: string; section: string }>()

  for (const section of SECTIONS) {
    for (const name of section.order) {
      const { title } = readSkill(root(`packages/${section.packageFolder}/skills/${name}/SKILL.md`), name)

      links.set(`${section.packageName}#${name}`, { title, section: section.section })
    }
  }

  return links
}

/** The body as a docs page: no agent checklist, plain headings, and other skills' names as links. */
const toPage = (skill: Skill, section: Section, links: Map<string, { title: string; section: string }>): string => {
  let body = skill.body

  // "Completion" is the agent's checklist for its own work
  body = body.replace(/\n## Completion\n[\s\S]*?(?=\n## |$)/, '\n')
  body = body.replace(/^## Core Patterns$/m, '## Patterns').replace(/^## Common Mistakes$/m, '## Common mistakes')
  body = body.replaceAll(/^(###) (?:CRITICAL|HIGH|MEDIUM|LOW): /gm, '$1 ')
  // Code fence flags for the skills validator
  body = body.replaceAll(/^```(\w+) no-check$/gm, '```$1')

  const linkOutsideCode = (text: string) =>
    text.replaceAll(/`((?:@earthkit\/[\w-]+#)?[a-z0-9]+(?:-[a-z0-9]+)+|getting-started)`/g, (whole, reference: string) => {
      const key = reference.includes('#') ? reference : `${section.packageName}#${reference}`

      if (key === `${section.packageName}#getting-started`) return `[Quick start](../start/quick-start.mdx)`

      const target = links.get(key)

      if (!target) return whole

      const name = key.split('#')[1]
      const path = target.section === section.section ? `./${name}.md` : `../../${target.section}/guides/${name}.md`

      return `[${target.title}](${path})`
    })

  // Leave code blocks alone
  body = body
    .split(/(^```[\s\S]*?^```$)/m)
    .map((part, index) => (index % 2 === 1 ? part : linkOutsideCode(part)))
    .join('')

  const source = `${repository}/blob/master/packages/${section.packageFolder}/skills/${skill.name}/SKILL.md`
  const footer = `\n---\n\nThis guide is the [\`${skill.name}\` skill](${source}) that ships in \`${section.packageName}\`, so a coding agent working in your app reads the same thing.\n`
  // "Documents the plugin API…" reads as a description once the verb goes
  const description = skill.purpose.replace(/^(?:Documents|Covers|Explains|Gives) /, '')
  const capitalised = description.charAt(0).toUpperCase() + description.slice(1)
  const frontmatter = `---\ntitle: ${JSON.stringify(skill.title)}\ndescription: ${JSON.stringify(capitalised)}\n---\n`

  return `${frontmatter}${body.trim()}\n${footer}`
}

const links = guideLinks()

for (const section of SECTIONS) {
  const folder = docs(`${section.section}/guides`)

  rmSync(folder, { recursive: true, force: true })
  mkdirSync(folder, { recursive: true })
  const skillsFolder = root(`packages/${section.packageFolder}/skills`)
  const available = new Set(readdirSync(skillsFolder))

  for (const name of section.order) {
    if (!available.has(name)) throw new Error(`No skill ${name} in ${skillsFolder}: update SECTIONS in scripts/guides.ts`)

    const skill = readSkill(`${skillsFolder}/${name}/SKILL.md`, name)

    writeFileSync(`${folder}/${name}.md`, toPage(skill, section, links))
  }

  writeFileSync(`${folder}/meta.json`, `${JSON.stringify({ title: 'Guides', pages: section.order }, null, 2)}\n`)
}
