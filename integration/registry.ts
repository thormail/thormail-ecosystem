/**
 * A local npm registry for the integration tests. It serves the packages of this repository from the tarballs that
 * `pnpm pack` made, and sends every other request (the dependencies of the adapters) to npmjs.org.
 *
 * The packages of this repository have no provenance here, because they were not published by the workflow. ThorMail
 * will not mark them as verified, and installs them as it does with any package of a third party.
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

interface Packed {
    manifest: Record<string, unknown> & { name: string; version: string };
    file: string;
}

const PACKS = process.env['PACKS'] ?? '/packs';
const ADDRESS = process.env['REGISTRY_URL'] ?? 'http://registry:4873';
const UPSTREAM = 'https://registry.npmjs.org';

const ours = new Map<string, Packed>();
for (const file of readdirSync(PACKS).filter((name) => name.endsWith('.tgz'))) {
    const manifest = JSON.parse(
        execFileSync('tar', ['-xOzf', join(PACKS, file), 'package/package.json'], { encoding: 'utf8' })
    ) as Packed['manifest'];
    ours.set(manifest.name, { manifest, file });
}
console.log(`registry: ${[...ours.values()].map(({ manifest }) => `${manifest.name}@${manifest.version}`).join(', ')}`);

createServer((request, response) => {
    void (async () => {
        const url = decodeURIComponent(request.url ?? '/');
        const [name = '', file] = url.slice(1).split('/-/');
        const packed = ours.get(name);

        if (packed && !file) {
            const { manifest } = packed;
            response.setHeader('content-type', 'application/json');
            response.end(
                JSON.stringify({
                    name,
                    'dist-tags': { latest: manifest.version },
                    time: { [manifest.version]: new Date().toISOString() },
                    versions: {
                        [manifest.version]: {
                            ...manifest,
                            _npmUser: { name: 'integration-tests' },
                            dist: { tarball: `${ADDRESS}/${name}/-/${packed.file}` }
                        }
                    }
                })
            );
            return;
        }
        if (packed && file) {
            response.end(readFileSync(join(PACKS, file)));
            return;
        }
        // No package of this repository has provenance in the tests.
        if (url.startsWith('/-/npm/v1/attestations/') && [...ours.keys()].some((own) => url.includes(own))) {
            response.writeHead(404).end('{}');
            return;
        }

        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk as Buffer);
        const upstream = await fetch(UPSTREAM + url, {
            method: request.method ?? 'GET',
            headers: {
                accept: request.headers['accept'] ?? 'application/json',
                'content-type': request.headers['content-type'] ?? 'application/json'
            },
            ...(chunks.length > 0 && { body: Buffer.concat(chunks) })
        });
        const body = Buffer.from(await upstream.arrayBuffer());
        const type = upstream.headers.get('content-type') ?? 'application/json';
        response.writeHead(upstream.status, { 'content-type': type });
        // The tarballs of the dependencies must come back through this registry, or npm would reach for the real one.
        response.end(type.includes('json') ? body.toString().replaceAll(UPSTREAM, ADDRESS) : body);
    })().catch((error: unknown) => {
        response.writeHead(502).end(String(error));
    });
}).listen(4873, '0.0.0.0');
