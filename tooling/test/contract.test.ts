import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { assertAdapterContract, manifestProblems } from '../src/contract.ts';
import { startMockServer } from '../src/mock-server.ts';

const GOOD_MANIFEST = {
    name: 'thormail-adapter-fake',
    type: 'module',
    main: './dist/index.js',
    exports: './dist/index.js',
    types: './dist/index.d.ts',
    license: 'MIT',
    files: ['dist', 'README.md', 'LICENSE'],
    keywords: ['thormail', 'thormail-adapter'],
    engines: { node: '>=24' },
    publishConfig: { access: 'public' }
};

function fakePackage(manifest: object, source: string): string {
    const folder = mkdtempSync(join(tmpdir(), 'thormail-contract-'));
    mkdirSync(join(folder, 'dist'));
    writeFileSync(join(folder, 'package.json'), JSON.stringify(manifest));
    writeFileSync(join(folder, 'dist', 'index.js'), source);
    return folder;
}

const GOOD_SOURCE = `export default class Fake {
    static getMetadata() { return { name: 'Fake' }; }
    static getConfigSchema() { return [{ name: 'apiKey', label: 'API key', type: 'password' }]; }
    async validateConfig() { return { success: true, canValidate: false }; }
    async sendMail() { return { success: true, id: '1' }; }
    async webhook() { return null; }
}`;

test('a package that follows the contract passes', async () => {
    await assertAdapterContract(fakePackage(GOOD_MANIFEST, GOOD_SOURCE));
});

test('the manifest check lists every problem at once', () => {
    const problems = manifestProblems({ name: 'my-adapter', license: 'ISC', scripts: { postinstall: 'node x.js' } });
    assert.ok(problems.length >= 5);
    assert.ok(problems.some((problem) => problem.includes('postinstall')));
});

test('an unknown field type is rejected', async () => {
    const source = GOOD_SOURCE.replace("type: 'password'", "type: 'color'");
    await assert.rejects(assertAdapterContract(fakePackage(GOOD_MANIFEST, source)), /unknown type/);
});

test('a missing sendMail is rejected', async () => {
    const source = GOOD_SOURCE.replace("async sendMail() { return { success: true, id: '1' }; }", '');
    await assert.rejects(assertAdapterContract(fakePackage(GOOD_MANIFEST, source)), /sendMail/);
});

test('the mock server records requests and answers', async () => {
    const server = await startMockServer(() => ({ status: 201, body: { ok: true } }));
    try {
        const response = await fetch(`${server.url}/messages`, { method: 'POST', body: 'hello' });
        assert.equal(response.status, 201);
        assert.deepEqual(await response.json(), { ok: true });
        assert.equal(server.requests.at(0)?.path, '/messages');
        assert.equal(server.requests.at(0)?.body, 'hello');
    } finally {
        await server.close();
    }
});
