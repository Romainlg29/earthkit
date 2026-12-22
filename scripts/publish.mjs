// Publishes the tarballs `pack.mjs` left in release/ whose version is not on npm yet, under the pre-mode tag or `latest`.
// The Release workflow runs it with `--provenance` in a job that installs nothing, so it uses Node's own modules only and
// checks each tarball against the repository first. `--dry-run` checks and publishes nothing.
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { packages, readPackedManifest, releaseDirectory, root, shell } from './releasePackages.mjs'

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

/** Throws when a tarball is not the repository's package: another name or version, scripts, or dependencies it does not declare. */
const checkTarball = ({ manifest, tarball }) => {
  const packed = readPackedManifest(tarball)

  if (packed.name !== manifest.name || packed.version !== manifest.version) {
    throw new Error(`${tarball} holds ${packed.name}@${packed.version}, not ${manifest.name}@${manifest.version}.`)
  }

  if (packed.scripts !== undefined) throw new Error(`${tarball} has scripts, which would run on the machines that install it.`)

  for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
    const declared = manifest[field] ?? {}
    const found = packed[field] ?? {}

    for (const name of new Set([...Object.keys(declared), ...Object.keys(found)])) {
      const isWorkspaceRange = declared[name]?.startsWith('workspace:') && found[name] !== undefined && !found[name].startsWith('workspace:')

      if (found[name] !== declared[name] && !isWorkspaceRange) {
        throw new Error(`${tarball} has ${name}@${found[name]} in its ${field}, and the repository ${declared[name]}.`)
      }
    }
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

  const args = ['publish', tarball, '--access', 'public', '--tag', distTag, '--ignore-scripts']

  if (provenance) args.push('--provenance')

  if (dryRun) args.push('--dry-run')

  console.log(`npm ${args.join(' ')}`)
  execFileSync('npm', args, { cwd: releaseDirectory, shell, stdio: 'inherit' })
  published.push(id)
}

console.log(published.length > 0 ? `Published${dryRun ? ' (dry run)' : ''} under "${distTag}": ${published.join(', ')}` : 'Nothing to publish.')
if (process.env.GITHUB_OUTPUT) {
  appendFileSync(process.env.GITHUB_OUTPUT, `published=${published.length > 0 && !dryRun}\nversion=${version}\n`)
}
