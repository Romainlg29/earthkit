// The public packages, and where `pack.mjs` leaves their tarballs for `publish.mjs`.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const root = fileURLToPath(new URL('..', import.meta.url))
export const releaseDirectory = join(root, 'release')

// npm and pnpm are .cmd files on Windows, which Node only starts through a shell. Every argument is a plain name, never an
// absolute path (the folder may hold `&`): the commands run in the folder they work on.
export const shell = process.platform === 'win32'

export const packages = readdirSync(join(root, 'packages'))
  .map(folder => join(root, 'packages', folder))
  .filter(directory => existsSync(join(directory, 'package.json')))
  .map(directory => ({ directory, manifest: JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) }))
  .filter(({ manifest }) => !manifest.private)
  .map(entry => ({ ...entry, tarball: `${entry.manifest.name.replace('@', '').replace('/', '-')}-${entry.manifest.version}.tgz` }))

/** What npm gets of a package.json: scripts would run on the machines that install it, and dev dependencies are of no use there. */
export const toPublishedManifest = ({ scripts, devDependencies, ...manifest }) => manifest
