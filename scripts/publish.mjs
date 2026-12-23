// Publishes the tarballs `pack.mjs` left in release/ whose version is not on npm yet, under the pre-mode tag or `latest`.
// The Release workflow runs it with `--provenance` in a job that installs nothing, so it uses Node's own modules only and
// checks each tarball against the repository first. `--dry-run` checks and publishes nothing.
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import { packages, releaseDirectory, root, shell, toPublishedManifest } from './releasePackages.mjs'

const dryRun = process.argv.includes('--dry-run')
const provenance = process.argv.includes('--provenance')

const preStatePath = join(root, '.changeset/pre.json')
const preState = existsSync(preStatePath) ? JSON.parse(readFileSync(preStatePath, 'utf8')) : undefined
const distTag = preState?.mode === 'pre' ? preState.tag : 'latest'

const isOnNpm = (name, version) => {
  try {
    const published = execFileSync('npm', ['view', `${name}@${version}`, 'version'], {
      cwd: root,
      shell,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })

    return published.trim() === version
  } catch {
    return false // E404: the package or the version does not exist yet
  }
}

const readTarball = (options, tarball, ...members) =>
  execFileSync('tar', [options, tarball, ...members], { cwd: releaseDirectory, shell, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })

/**
 * Throws when a tarball is not the package the repository describes. npm obeys the packed package.json (`publishConfig` can
 * send the publish elsewhere) and takes the last one it finds under any folder, so the paths are checked too.
 */
const checkTarball = ({ manifest, tarball }) => {
  const paths = readTarball('-tzf', tarball).trim().split(/\r?\n/)
  // The first letter of each line is the entry's type: `-` for a file
  const hasOnlyFiles = readTarball('-tvzf', tarball)
    .trim()
    .split(/\r?\n/)
    .every(line => line.startsWith('-'))
  const isUnexpected = path => !/^package\/[\w./@-]+$/.test(path) || /(^|\/)(\.\.?|node_modules)\//.test(path) || path.endsWith('.gyp')

  if (!hasOnlyFiles || paths.some(path => isUnexpected(path)) || new Set(paths.map(path => path.toLowerCase())).size !== paths.length) {
    throw new Error(`${tarball} holds links, repeated paths, bundled dependencies, a native build or files outside package/.`)
  }

  const packed = JSON.parse(readTarball('-xOzf', tarball, 'package/package.json'))

  if (!isDeepStrictEqual(packed, toPublishedManifest(manifest))) {
    throw new Error(`The package.json in ${tarball} is not the repository's, without its scripts and devDependencies.`)
  }
}

const versions = new Set(packages.map(({ manifest }) => manifest.version))

if (versions.size !== 1) {
  throw new Error(`The @earthkit packages are versioned in lockstep, but they are at ${[...versions].join(', ')}.`)
}

const [version] = versions
const tarballs = existsSync(releaseDirectory) ? readdirSync(releaseDirectory) : []
const expected = new Set(packages.map(({ tarball }) => tarball))
const missing = [...expected].filter(tarball => !tarballs.includes(tarball))
const unexpected = tarballs.filter(tarball => !expected.has(tarball))

if (missing.length > 0) throw new Error(`release/ lacks ${missing.join(', ')}: run \`node scripts/pack.mjs\` first.`)

if (unexpected.length > 0) throw new Error(`release/ holds files that are no package of this version: ${unexpected.join(', ')}.`)

// Every tarball is checked before the first is published
for (const entry of packages) checkTarball(entry)

const published = []

for (const { manifest, tarball } of packages) {
  const id = `${manifest.name}@${manifest.version}`

  if (isOnNpm(manifest.name, manifest.version)) {
    console.log(`${id} is already on npm, skipped.`)
    continue
  }

  const args = ['publish', tarball, '--access', 'public', '--tag', distTag, '--ignore-scripts', '--registry', 'https://registry.npmjs.org/']

  if (provenance) args.push('--provenance')

  if (dryRun) args.push('--dry-run')

  console.log(`npm ${args.join(' ')}`)
  execFileSync('npm', args, { cwd: releaseDirectory, shell, stdio: 'inherit' })
  published.push(id)
}

console.log(published.length > 0 ? `Published${dryRun ? ' (dry run)' : ''} under "${distTag}": ${published.join(', ')}` : 'Nothing to publish.')
if (process.env.GITHUB_OUTPUT) {
  // Also when a re-run finds them all on npm: the GitHub release may still be missing
  appendFileSync(process.env.GITHUB_OUTPUT, `published=${!dryRun}\nversion=${version}\n`)
}
