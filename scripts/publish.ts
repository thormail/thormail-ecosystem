/**
 * Publishes every package whose version is not on npm yet, then tags the versions.
 *
 * It runs `npm publish` itself, so the output of npm is in the log and an error fails the workflow with its message.
 * npm needs 11.5.1 or later for Trusted Publishing: the workflow authenticates with OIDC, with no token. The tarball
 * comes from `pnpm pack`, which replaces the `workspace:` ranges of the manifest by real versions.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

interface Manifest {
    name: string;
    version: string;
    private?: boolean;
}

const FOLDERS = ['Adapters', 'Clients/js'];

function run(command: string, args: string[], cwd: string, show: boolean): { status: number; out: string } {
    const result = spawnSync(command, args, { cwd, encoding: 'utf8', stdio: show ? 'inherit' : 'pipe' });
    return { status: result.status ?? 1, out: `${result.stdout}${result.stderr}` };
}

function packagesToPublish(): { dir: string; manifest: Manifest }[] {
    return FOLDERS.flatMap((folder) =>
        readdirSync(folder, { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
            .map((entry) => join(folder, entry.name))
            .flatMap((dir) => {
                let manifest: Manifest;
                try {
                    manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Manifest;
                } catch {
                    return []; // Not a package, such as the WordPress plugin.
                }
                return manifest.private ? [] : [{ dir, manifest }];
            })
    );
}

/** @returns Whether the version is on npm. Any answer but "not found" is an error, so a registry that fails publishes nothing. */
function isPublished({ name, version }: Manifest): boolean {
    const { status, out } = run('npm', ['view', `${name}@${version}`, 'version'], '.', false);
    if (status === 0) return out.trim() === version;
    if (/E404|404 Not Found/.test(out)) return false;
    throw new Error(`Cannot ask npm about ${name}@${version}: ${out.trim()}`);
}

const npmVersion = run('npm', ['--version'], '.', false).out.trim();
console.log(`npm ${npmVersion}`);
const [major = 0, minor = 0] = npmVersion.split('.').map(Number);
if (major < 11 || (major === 11 && minor < 5))
    throw new Error(`npm ${npmVersion} cannot publish with Trusted Publishing: 11.5.1 or later is needed.`);

const folder = mkdtempSync(join(tmpdir(), 'tarballs-'));
const failed: string[] = [];
for (const { dir, manifest } of packagesToPublish()) {
    const label = `${manifest.name}@${manifest.version}`;
    if (isPublished(manifest)) {
        console.log(`${label} is on npm already`);
        continue;
    }
    const pack = run('pnpm', ['pack', '--pack-destination', folder], dir, true);
    const tarball = readdirSync(folder).find((file) =>
        file.startsWith(manifest.name.replace('@', '').replace('/', '-') + '-' + manifest.version)
    );
    if (pack.status !== 0 || !tarball) {
        failed.push(label);
        continue;
    }
    const publish = run('npm', ['publish', join(folder, tarball), '--access', 'public', '--provenance'], dir, false);
    process.stdout.write(publish.out);
    // The registry answers from a cache for some minutes, so `npm view` can miss a version that exists. npm itself never
    // lets a version be published twice, and that answer means that it is there already: the run can be repeated safely.
    if (/cannot publish over the previously published/i.test(publish.out)) {
        console.log(`${label} is on npm already`);
    } else if (publish.status !== 0) {
        console.error(`::error::${label} was not published`);
        failed.push(label);
    } else {
        console.log(`Published ${label}`);
    }
}

// Each version gets its tag, and the action of Changesets makes a release of GitHub from every "New tag" line.
const tag = run('pnpm', ['exec', 'changeset', 'tag'], '.', true);
if (failed.length > 0 || tag.status !== 0) {
    console.error(`Not published: ${failed.join(', ') || 'none'}`);
    process.exit(1);
}
