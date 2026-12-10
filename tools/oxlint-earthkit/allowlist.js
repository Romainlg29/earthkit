import { readFileSync } from 'node:fs'
import { dirname, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const allowlist = JSON.parse(readFileSync(new URL('./allowlist.json', import.meta.url), 'utf8'))
const listed = new Map(Object.entries(allowlist).map(([rule, counts]) => [rule, new Set(Object.keys(counts))]))

/** Set to `1` to report allowlisted files too: `check-allowlist.mjs` uses it to find entries that no longer need one. */
const ignoreAllowlist = process.env.EARTHKIT_LINT_IGNORE_ALLOWLIST === '1'

/** The path of a file from the repository root, with forward slashes on every system. */
export const repositoryPath = (filename) => relative(root, filename).split(sep).join('/')

/** Whether `rule` skips this file because the file is on the shrinking allowlist. */
export const isAllowlisted = (rule, filename) => !ignoreAllowlist && (listed.get(rule)?.has(repositoryPath(filename)) ?? false)
