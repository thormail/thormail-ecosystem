import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** The types that the dashboard knows how to draw. From the adapter interface of the ThorMail core. */
const FIELD_TYPES = ['text', 'password', 'number', 'boolean', 'select', 'textarea', 'json-template'];
const LOAD_LIMIT_MS = 5000;
const PACKAGE_NAME = /^thormail-adapter-[a-z0-9-]+$/;

interface Field {
    name?: unknown;
    label?: unknown;
    type?: unknown;
    options?: unknown;
}

interface AdapterClass {
    new (config: Record<string, unknown>): Record<string, unknown>;
    getMetadata?: () => { name?: unknown; description?: unknown; type?: unknown };
    getConfigSchema?: () => Field[];
}

interface Manifest {
    name?: string;
    version?: string;
    type?: string;
    main?: string;
    exports?: unknown;
    types?: string;
    license?: string;
    files?: string[];
    keywords?: string[];
    engines?: { node?: string };
    scripts?: Record<string, string>;
    publishConfig?: { access?: string };
}

/** Reads the `package.json` of a package folder. */
export function readManifest(packageFolder: string): Manifest {
    return JSON.parse(readFileSync(join(packageFolder, 'package.json'), 'utf8')) as Manifest;
}

/**
 * The rules of `docs/contracts/adapters/adapter-package.md` that a `package.json` can prove.
 * Returns the problems found, so a test can show all of them at once.
 */
export function manifestProblems(manifest: Manifest): string[] {
    const problems: string[] = [];
    const check = (ok: boolean, problem: string): void => {
        if (!ok) problems.push(problem);
    };
    check(
        PACKAGE_NAME.test(manifest.name ?? ''),
        'name must be thormail-adapter- and lowercase letters, numbers and dashes'
    );
    check(manifest.type === 'module', 'type must be "module"');
    check(manifest.main === './dist/index.js', 'main must be ./dist/index.js');
    check(
        ((JSON.stringify(manifest.exports) as string | undefined) ?? '').includes('./dist/index.js'),
        'exports must point to ./dist/index.js'
    );
    check(manifest.types === './dist/index.d.ts', 'types must be ./dist/index.d.ts');
    check(manifest.license === 'MIT', 'license must be MIT');
    check(Boolean(manifest.files?.includes('dist')), 'files must include dist');
    check(!manifest.files?.some((file) => /^src|test/.test(file)), 'files must not publish src or test');
    check(
        Boolean(manifest.keywords?.includes('thormail') && manifest.keywords.includes('thormail-adapter')),
        'keywords need thormail and thormail-adapter'
    );
    check(manifest.engines?.node === '>=24', 'engines.node must be >=24');
    check(manifest.publishConfig?.access === 'public', 'publishConfig.access must be public');
    for (const script of ['preinstall', 'install', 'postinstall']) {
        check(
            manifest.scripts?.[script] === undefined,
            `${script} script is not allowed: ThorMail installs with --ignore-scripts`
        );
    }
    return problems;
}

/** Loads the built package the way the core does: resolve its package.json, import it, take the default export. */
export async function loadAdapter(packageFolder: string): Promise<AdapterClass> {
    const started = Date.now();
    const manifest = readManifest(packageFolder);
    const entry = join(packageFolder, manifest.main ?? 'dist/index.js');
    const loaded = (await import(pathToFileURL(entry).href)) as { default?: unknown };
    assert.ok(Date.now() - started < LOAD_LIMIT_MS, `the package must load in less than ${String(LOAD_LIMIT_MS)} ms`);
    assert.equal(typeof loaded.default, 'function', 'the package must have a default export that is a class');
    return loaded.default as AdapterClass;
}

/**
 * The shared contract test: what the core needs from every adapter, whatever the provider is.
 * It checks the shape of the class and of its configuration form. Behavior against a provider is tested by each package.
 */
export async function assertAdapterContract(
    packageFolder: string,
    sampleConfig: Record<string, unknown> = {}
): Promise<void> {
    assert.deepEqual(manifestProblems(readManifest(packageFolder)), []);

    const Adapter = await loadAdapter(packageFolder);

    const metadata = Adapter.getMetadata?.();
    assert.ok(metadata, 'getMetadata() is required');
    assert.equal(typeof metadata.name, 'string', 'getMetadata().name is required');
    assert.ok((metadata.name as string).length > 0);
    if (metadata.type !== undefined) assert.equal(typeof metadata.type, 'string', 'getMetadata().type is a string');

    const schema = Adapter.getConfigSchema?.();
    assert.ok(Array.isArray(schema), 'getConfigSchema() must return a list');
    const names = new Set<string>();
    for (const field of schema) {
        assert.equal(typeof field.name, 'string', 'every field needs a name');
        assert.equal(typeof field.label, 'string', `field ${String(field.name)} needs a label`);
        assert.ok(FIELD_TYPES.includes(field.type as string), `field ${String(field.name)} has an unknown type`);
        if (field.type === 'select')
            assert.ok(
                Array.isArray(field.options) && field.options.length > 0,
                `select ${String(field.name)} needs options`
            );
        assert.ok(!names.has(field.name as string), `field ${String(field.name)} is repeated`);
        names.add(field.name as string);
    }

    // The core builds an adapter for each webhook and each test of credentials: the constructor must not need the network.
    const adapter = new Adapter(sampleConfig);
    for (const method of ['validateConfig', 'sendMail', 'webhook']) {
        assert.equal(typeof adapter[method], 'function', `${method}() is required`);
    }
}
