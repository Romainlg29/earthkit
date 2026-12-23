// Checks a package's skills (`pnpm validate:skills`, run from the package): `intent validate`, which only warns when it cannot
// typecheck their examples, made to fail then. It needs TypeScript 7.0 or 6 in the package: 7.1 moved the API it reads.
import { spawnSync } from 'node:child_process'

const { status, stdout, stderr, error } = spawnSync('intent validate skills', { encoding: 'utf8', shell: true })

process.stdout.write(stdout ?? '')
process.stderr.write(stderr ?? '')

if (error !== undefined) throw error

if (`${stdout}${stderr}`.includes('were not typechecked')) {
  console.error("The skills' examples were not typechecked: see the warning above.")
  process.exit(1)
}

process.exit(status ?? 1)
