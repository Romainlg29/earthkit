// Checks every package's skills (`pnpm validate:skills`): frontmatter, size, links and packaging, with `intent validate`.
// `pnpm check:examples` typechecks their examples, in seconds: intent reads three.js again for each package, so TypeScript is
// hidden from it here, and it warns that it did not typecheck.
import { registerHooks } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const workspaceDirectory = resolve(import.meta.dirname, '..')
const command = join(workspaceDirectory, 'node_modules/@tanstack/intent/dist/cli.mjs')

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
