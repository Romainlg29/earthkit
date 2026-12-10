// Publishes every public package in packages/ whose version is not on npm yet. Used by the Release workflow
// (`--provenance`, through npm trusted publishing) and, once, by hand for the very first version, before trusted
// publishing can be set on packages that exist (see .changeset/README.md).
//
// Each package is packed by pnpm, which turns `workspace:*` into the version it is at, then published by npm from the
// tarball, without its scripts and dev dependencies. The dist-tag is changesets' prerelease tag while in pre mode
// (`alpha`), otherwise `latest`. `--dry-run` packs and checks without publishing.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
// npm and pnpm are .cmd files on Windows, which Node only starts through a shell. Every argument is a plain name, never a
// path (the folder may hold `&`): the commands run in the package's folder.
const shell = process.platform === 'win32';
const dryRun = process.argv.includes('--dry-run');
const provenance = process.argv.includes('--provenance');

const preStatePath = join(root, '.changeset/pre.json');
const preState = existsSync(preStatePath) ? JSON.parse(readFileSync(preStatePath, 'utf8')) : undefined;
const distTag = preState?.mode === 'pre' ? preState.tag : 'latest';

const run = (command, args, cwd, quiet = false) => {
  return execFileSync(command, args, { cwd, shell, encoding: 'utf8', stdio: ['ignore', 'pipe', quiet ? 'ignore' : 'inherit'] });
};

const isOnNpm = (name, version) => {
  try {
    return run('npm', ['view', `${name}@${version}`, 'version'], root, true).trim() === version;
  } catch {
    return false; // E404: the package or the version does not exist yet
  }
};

const packages = readdirSync(join(root, 'packages'))
  .map((folder) => join(root, 'packages', folder))
  .filter((directory) => existsSync(join(directory, 'package.json')))
  .map((directory) => ({ directory, manifest: JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) }))
  .filter(({ manifest }) => !manifest.private);

const versions = new Set(packages.map(({ manifest }) => manifest.version));
if (versions.size !== 1) {
  throw new Error(`The @earthkit packages are versioned in lockstep, but they are at ${[...versions].join(', ')}.`);
}
const [version] = versions;

const published = [];
for (const { directory, manifest } of packages) {
  const id = `${manifest.name}@${manifest.version}`;
  if (isOnNpm(manifest.name, manifest.version)) {
    console.log(`${id} is already on npm, skipped.`);
    continue;
  }

  const manifestPath = join(directory, 'package.json');
  const original = readFileSync(manifestPath, 'utf8');
  let tarball;
  try {
    const { scripts, devDependencies, ...installable } = manifest;
    writeFileSync(manifestPath, `${JSON.stringify(installable, null, 2)}\n`);
    tarball = basename(JSON.parse(run('pnpm', ['pack', '--json'], directory)).filename);
    const packed = run('tar', ['-xOzf', tarball, 'package/package.json'], directory);
    if (packed.includes('"workspace:')) throw new Error(`The packed package.json of ${id} still names a workspace: version.`);

    const args = ['publish', tarball, '--access', 'public', '--tag', distTag, '--ignore-scripts'];
    if (provenance) args.push('--provenance');
    if (dryRun) args.push('--dry-run');
    console.log(`npm ${args.join(' ')}`);
    execFileSync('npm', args, { cwd: directory, shell, stdio: 'inherit' });
    published.push(id);
  } finally {
    writeFileSync(manifestPath, original);
    if (tarball) rmSync(join(directory, tarball), { force: true });
  }
}

console.log(published.length > 0 ? `Published${dryRun ? ' (dry run)' : ''} under "${distTag}": ${published.join(', ')}` : 'Nothing to publish.');
if (process.env.GITHUB_OUTPUT) {
  appendFileSync(process.env.GITHUB_OUTPUT, `published=${published.length > 0 && !dryRun}\nversion=${version}\n`);
}
