// Packs every public package into release/ (Release workflow; by hand for a first version, see .changeset/README.md).
// pnpm packs, without scripts and dev dependencies. Run `pnpm build` first.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { packages, releaseDirectory, shell, toPublishedManifest } from './releasePackages.mjs'

rmSync(releaseDirectory, { recursive: true, force: true })
mkdirSync(releaseDirectory)

for (const { directory, manifest, tarball } of packages) {
  const manifestPath = join(directory, 'package.json')
  const original = readFileSync(manifestPath, 'utf8')

  if (!existsSync(join(directory, 'dist'))) throw new Error(`${manifest.name} has no dist folder: run \`pnpm build\` first.`)

  try {
    writeFileSync(manifestPath, `${JSON.stringify(toPublishedManifest(manifest), null, 2)}\n`)
    execFileSync('pnpm', ['pack', '--pack-destination', '../../release'], { cwd: directory, shell, stdio: ['ignore', 'ignore', 'inherit'] })
    console.log(`Packed ${tarball}`)
  } finally {
    writeFileSync(manifestPath, original)
  }
}
