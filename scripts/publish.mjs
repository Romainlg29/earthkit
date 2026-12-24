// Publishes every public package whose version is not on npm yet, under the pre-mode tag or `latest`, without its scripts and
// dev dependencies. The Release workflow runs it with `--provenance --built <folder>` in a job that installs nothing: only
// `dist` comes from the build job, everything else from the checkout. `--dry-run` publishes nothing.
import { execFileSync } from 'node:child_process'
import { appendFileSync, cpSync, existsSync, lstatSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
// npm is a .cmd file on Windows, which Node only starts through a shell. Every argument is a plain name, never a
// path (the folder may hold `&`): the commands run in the package's folder.
const shell = process.platform === 'win32'
const dryRun = process.argv.includes('--dry-run')
const provenance = process.argv.includes('--provenance')
const builtArgument = process.argv.indexOf('--built')
const builtDirectory = builtArgument === -1 ? undefined : resolve(process.argv[builtArgument + 1])

const preStatePath = join(root, '.changeset/pre.json')
const preState = existsSync(preStatePath) ? JSON.parse(readFileSync(preStatePath, 'utf8')) : undefined
const distTag = preState?.mode === 'pre' ? preState.tag : 'latest'

const isOnNpm = (name, version) => {
  try {
    const found = execFileSync('npm', ['view', `${name}@${version}`, 'version'], {
      cwd: root,
      shell,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })

    return found.trim() === version
  } catch {
    return false // E404: the package or the version does not exist yet
  }
}

const packages = readdirSync(join(root, 'packages'))
  .map(folder => join(root, 'packages', folder))
  .filter(directory => existsSync(join(directory, 'package.json')))
  .map(directory => ({ directory, manifest: JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) }))
  .filter(({ manifest }) => !manifest.private)

/**
 * Takes a package's `dist` from the build job, and nothing else of what that job sent: it ran the dependencies' code, and npm
 * obeys the package.json it publishes.
 */
const takeBuilt = directory => {
  const source = join(builtDirectory, basename(directory), 'dist')
  const target = join(directory, 'dist')

  if (!lstatSync(source).isDirectory()) throw new Error(`${source} is not a folder: the build job uploads one for each package.`)

  const entries = readdirSync(source, { recursive: true, withFileTypes: true })
  const unexpected = entries.find(entry => !entry.isFile() && !entry.isDirectory())

  if (unexpected) throw new Error(`${join(unexpected.parentPath, unexpected.name)} is a link: a build holds only files.`)

  rmSync(target, { recursive: true, force: true })
  cpSync(source, target, { recursive: true })
}

const versions = new Set(packages.map(({ manifest }) => manifest.version))

if (versions.size !== 1) {
  throw new Error(`The @earthkit packages are versioned in lockstep, but they are at ${[...versions].join(', ')}.`)
}

const [version] = versions

for (const { directory, manifest } of packages) {
  if (builtDirectory) takeBuilt(directory)

  if (!existsSync(join(directory, 'dist'))) throw new Error(`${manifest.name} has no dist folder: run \`pnpm build\` first.`)
}

const published = []

for (const { directory, manifest } of packages) {
  const id = `${manifest.name}@${manifest.version}`

  if (isOnNpm(manifest.name, manifest.version)) {
    console.log(`${id} is already on npm, skipped.`)
    continue
  }

  const manifestPath = join(directory, 'package.json')
  const original = readFileSync(manifestPath, 'utf8')
  const { scripts, devDependencies, ...installable } = manifest
  const packed = JSON.stringify(installable, null, 2)

  if (packed.includes('"workspace:')) throw new Error(`${id} has a workspace: version outside devDependencies: npm publishes it as it is.`)

  const args = ['publish', '--access', 'public', '--tag', distTag, '--ignore-scripts']

  if (provenance) args.push('--provenance')

  if (dryRun) args.push('--dry-run')

  try {
    writeFileSync(manifestPath, `${packed}\n`)
    console.log(`${id}: npm ${args.join(' ')}`)
    execFileSync('npm', args, { cwd: directory, shell, stdio: 'inherit' })
    published.push(id)
  } finally {
    writeFileSync(manifestPath, original)
  }
}

console.log(published.length > 0 ? `Published${dryRun ? ' (dry run)' : ''} under "${distTag}": ${published.join(', ')}` : 'Nothing to publish.')
if (process.env.GITHUB_OUTPUT) {
  // Also when a re-run finds them all on npm: the GitHub release may still be missing
  appendFileSync(process.env.GITHUB_OUTPUT, `published=${!dryRun}\nversion=${version}\n`)
}
