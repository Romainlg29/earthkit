// How changesets writes a line of a package's CHANGELOG.md (`changelog` in .changeset/config.json): the changeset's text, then
// a link to the pull request that added it, read from its squash commit's title, so it needs no token and no network.
import { execFileSync } from 'node:child_process'

const repository = 'https://github.com/Romainlg29/earthkit'

const linkToChange = commit => {
  if (!commit) return ''

  const title = execFileSync('git', ['show', '--no-patch', '--format=%s', commit], { encoding: 'utf8' }).trim()
  const pullRequest = /\(#(\d+)\)$/.exec(title)?.[1]

  return pullRequest ? ` ([#${pullRequest}](${repository}/pull/${pullRequest}))` : ` ([${commit.slice(0, 7)}](${repository}/commit/${commit}))`
}

export const getReleaseLine = ({ summary, commit }) => {
  const lines = summary.trim().split(/\r?\n/)
  const link = linkToChange(commit)
  // At the end of the first paragraph: the last line may close a list or a code block
  const paragraphEnd = lines.findIndex((line, index) => index > 0 && line.trim() === '')
  const last = paragraphEnd === -1 && !/^\s*(?:```|[-*|])/.test(lines.at(-1)) ? lines.length - 1 : Math.max(paragraphEnd - 1, 0)

  lines[last] += link

  return `- ${lines.map((line, index) => (index === 0 || line.trim() === '' ? line.trimEnd() : `  ${line.trimEnd()}`)).join('\n')}`
}

export const getDependencyReleaseLine = (_changesets, dependencies) =>
  dependencies.length === 0 ? '' : `- Updated ${dependencies.map(({ name, newVersion }) => `\`${name}\` to ${newVersion}`).join(', ')}`
