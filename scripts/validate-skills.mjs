// Checks every package's skills (`pnpm validate:skills`): frontmatter, size, links and packaging, with `intent validate`.
// `pnpm check:examples` typechecks their examples, in seconds: intent reads three.js again for each package, so TypeScript is
// hidden from it here, and it warns that it did not typecheck.
import { existsSync, globSync, readdirSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const workspaceDirectory = resolve(import.meta.dirname, '..')
const command = join(workspaceDirectory, 'node_modules/@tanstack/intent/dist/cli.mjs')
const withoutSkills = readdirSync(join(workspaceDirectory, 'packages')).filter(
  folder =>
    existsSync(join(workspaceDirectory, 'packages', folder, 'package.json')) &&
    globSync('skills/**/SKILL.md', { cwd: join(workspaceDirectory, 'packages', folder) }).length === 0,
)

if (withoutSkills.length > 0) throw new Error(`Packages without a skills/<name>/SKILL.md: ${withoutSkills.join(', ')}. Each one ships its skills.`)

registerHooks({
  resolve: (specifier, context, nextResolve) => {
    if (/^(?:@typescript\/)?typescript/.test(specifier)) throw new Error('Hidden by scripts/validate-skills.mjs.')

    return nextResolve(specifier, context)
  },
})
process.chdir(workspaceDirectory)

const { main } = await import(pathToFileURL(command).href)

process.exitCode = await main(['validate'])
console.log('`pnpm check:examples` typechecks the examples.')
