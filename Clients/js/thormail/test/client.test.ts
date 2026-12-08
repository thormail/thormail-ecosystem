import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { startMockServer, type MockServer, type RecordedRequest } from '@thormail/tooling/mock-server';
import {
    MAX_BATCH_SIZE,
    ThorMailClient,
    ThorMailError,
    VERSION,
    createClient,
    type ThorMailConfig
} from '../src/index.ts';

let server: MockServer;

beforeEach(async () => {
    server = await startMockServer(() => ({ status: 202, body: { id: 'job-1', status: 'accepted' } }));
});

afterEach(async () => {
    await server.close();
});

/** Fast retries, so the tests do not wait. */
function client(extra: Partial<ThorMailConfig> = {}): ThorMailClient {
    return new ThorMailClient({
        baseUrl: server.url,
        workspaceId: 7,
        apiKey: 'key-123',
        retry: { baseDelay: 1, maxDelay: 5 },
        ...extra
    });
}

/** The request that the mock server received first. */
function firstRequest(): RecordedRequest {
    const request = server.requests.at(0);
    assert.ok(request, 'the server should have received a request');
    return request;
}

const MESSAGE = { to: 'person@example.com', subject: 'Hello', body: '<p>Hi</p>' };

async function failure(promise: Promise<unknown>): Promise<ThorMailError> {
    try {
        await promise;
    } catch (error) {
        assert.ok(error instanceof ThorMailError, 'it must be a ThorMailError');
        return error;
    }
    throw new assert.AssertionError({ message: 'it should have failed' });
}

describe('configuration', () => {
    test('needs a configuration, baseUrl, workspaceId and apiKey', () => {
        assert.throws(
            () => new ThorMailClient(undefined as unknown as ThorMailConfig),
            /Configuration object is required/
        );
        assert.throws(
            () => new ThorMailClient({ workspaceId: 1, apiKey: 'k' } as ThorMailConfig),
            /baseUrl is required/
        );
        assert.throws(
            () => new ThorMailClient({ baseUrl: 'http://x', apiKey: 'k' } as ThorMailConfig),
            /workspaceId is required/
        );
        assert.throws(
            () => new ThorMailClient({ baseUrl: 'http://x', workspaceId: 1 } as ThorMailConfig),
            /apiKey is required/
        );
    });

    test('removes trailing slashes and never shows the API key', () => {
        const instance = createClient({ baseUrl: 'https://api.example.com//', workspaceId: 5, apiKey: 'secret-key' });
        assert.equal(instance.baseUrl, 'https://api.example.com');
        assert.equal(instance.workspaceId, '5');
        assert.doesNotMatch(JSON.stringify(instance.getConfig()), /secret-key/);
        assert.equal(instance.getConfig().retry.maxRetries, 3);
    });

    test('configure changes the values and chains', () => {
        const instance = client();
        assert.equal(instance.configure({ timeout: 100, debug: true, retry: { maxRetries: 1 } }), instance);
        assert.equal(instance.timeout, 100);
        assert.equal(instance.getConfig().retry.maxRetries, 1);
        assert.equal(instance.getConfig().retry.baseDelay, 1);
    });
});

describe('send', () => {
    test('posts the message with the credentials and the SDK version', async () => {
        const result = await client().send(MESSAGE);

        assert.deepEqual(result, { id: 'job-1', status: 'accepted' });
        const request = server.requests[0];
        assert.ok(request);
        assert.equal(request.method, 'POST');
        assert.equal(request.path, '/v1/send');
        assert.equal(request.headers['x-workspace-id'], '7');
        assert.equal(request.headers['x-api-key'], 'key-123');
        assert.equal(request.headers['x-client-sdk'], `@thormail/client/${VERSION}`);
        assert.equal(request.headers['content-type'], 'application/json');
        assert.deepEqual(JSON.parse(request.body), MESSAGE);
    });

    test('sends the idempotency key as a header and not in the body', async () => {
        await client().send({ ...MESSAGE, idempotencyKey: 'order-42' });
        const request = firstRequest();
        assert.equal(request.headers['x-idempotency-key'], 'order-42');
        assert.equal('idempotencyKey' in JSON.parse(request.body), false);
    });

    test('checks the message before any request', async () => {
        const instance = client();
        assert.equal((await failure(instance.send(undefined as never))).code, 'VALIDATION_ERROR');
        assert.match((await failure(instance.send({ to: ' ' }))).message, /"to"/);
        assert.match(
            (await failure(instance.send({ to: 'a@b.c', scheduledAt: 'tomorrow-ish' }))).message,
            /scheduledAt/
        );
        assert.match(
            (await failure(instance.send({ to: 'a@b.c', idempotencyKey: 42 as never }))).message,
            /idempotencyKey/
        );
        assert.equal(server.requests.length, 0);
    });
});

describe('sendBatch', () => {
    test('posts the batch to send-batch', async () => {
        server.reply(() => ({ status: 202, body: { status: 'accepted', count: 2, ids: ['1', '2'] } }));
        const result = await client().sendBatch({
            templateId: 3,
            emails: [{ to: 'a@example.com' }, { to: 'b@example.com', data: { n: 1 } }]
        });

        assert.deepEqual(result.ids, ['1', '2']);
        assert.equal(firstRequest().path, '/v1/send-batch');
        assert.equal((JSON.parse(firstRequest().body) as { templateId: number }).templateId, 3);
    });

    test('rejects an invalid batch before any request', async () => {
        const instance = client();
        assert.match((await failure(instance.sendBatch({ emails: [] }))).message, /cannot be empty/);
        assert.match((await failure(instance.sendBatch({} as never))).message, /"emails"/);
        assert.equal(
            (
                await failure(
                    instance.sendBatch({ emails: new Array(MAX_BATCH_SIZE + 1).fill({ to: 'a@b.c' }) as never })
                )
            ).code,
            'BATCH_SIZE_EXCEEDED'
        );
        assert.match((await failure(instance.sendBatch({ emails: [{ to: 'a@b.c' }, { to: '' }] }))).message, /index 1/);
        assert.equal(server.requests.length, 0);
    });
});

describe('status', () => {
    test('reads the status of a job with a GET and no body', async () => {
        server.reply(() => ({
            status: 200,
            body: { status: 'success', response: null, created_at: '2026-12-08T00:00:00Z' }
        }));
        const result = await client().status('abc');

        assert.equal(result.status, 'success');
        assert.equal(firstRequest().method, 'GET');
        assert.equal(firstRequest().path, '/v1/status/abc');
        assert.equal(firstRequest().body, '');
    });

    test('encodes the ID so it cannot change the path', async () => {
        await client().status('1/../../admin?x=1');
        assert.equal(firstRequest().path, '/v1/status/1%2F..%2F..%2Fadmin%3Fx%3D1');
    });

    test('needs an ID', async () => {
        assert.match((await failure(client().status(''))).message, /Job ID is required/);
    });
});

describe('errors of the API', () => {
    const cases: [number, string | undefined, string][] = [
        [400, 'invalid_email', 'isValidationError'],
        [401, undefined, 'isAuthError'],
        [403, 'suppression_list', 'isSuppressed'],
        [404, undefined, 'isNotFound'],
        [409, 'idempotency_key_exists', 'isDuplicate']
    ];

    for (const [status, code, method] of cases) {
        test(`${String(status)} is not retried and ${method} is true`, async () => {
            server.reply(() => ({ status, body: { error: 'Nope', code, id: 'first-job' } }));
            const error = await failure(client().send(MESSAGE));

            assert.equal(error.statusCode, status);
            assert.equal(error.message, 'Nope');
            assert.equal((error as unknown as Record<string, () => boolean>)[method]?.(), true);
            assert.equal(server.requests.length, 1);
        });
    }

    test('a repeated idempotency key gives the ID of the first job', async () => {
        server.reply(() => ({
            status: 409,
            body: { error: 'Job already exists', code: 'idempotency_key_exists', id: 'first-job' }
        }));
        assert.equal((await failure(client().send(MESSAGE))).details?.['id'], 'first-job');
    });

    test('an answer that is not JSON still gives an error', async () => {
        server.reply(() => ({ status: 400, headers: { 'Content-Type': 'text/plain' }, body: 'bad' }));
        assert.equal((await failure(client().send(MESSAGE))).message, 'Request failed with status 400');
    });

    test('the error can be written as JSON', async () => {
        server.reply(() => ({ status: 404, body: { error: 'Job not found' } }));
        const json = (await failure(client().status('9'))).toJSON();
        assert.equal(json['statusCode'], 404);
        assert.equal(json['name'], 'ThorMailError');
    });
});

describe('retries', () => {
    test('a 503 is tried again until it works', async () => {
        let calls = 0;
        server.reply(() =>
            ++calls < 3
                ? { status: 503, body: { error: 'busy', code: 'busy' } }
                : { status: 202, body: { id: 'ok', status: 'accepted' } }
        );

        const result = await client().send(MESSAGE);

        assert.equal(result.id, 'ok');
        assert.equal(calls, 3);
    });

    test('stops after maxRetries and says so', async () => {
        server.reply(() => ({ status: 500, body: { error: 'Boom' } }));
        const error = await failure(client({ retry: { maxRetries: 2, baseDelay: 1, maxDelay: 5 } }).send(MESSAGE));

        assert.equal(error.statusCode, 500);
        assert.equal(server.requests.length, 3);
    });

    test('a 429 waits for Retry-After, limited by maxDelay', async () => {
        let calls = 0;
        server.reply(() =>
            ++calls < 2
                ? { status: 429, headers: { 'Retry-After': '120' }, body: { error: 'Slow down' } }
                : { status: 202, body: { id: 'ok', status: 'accepted' } }
        );
        const started = Date.now();

        await client({ retry: { baseDelay: 1, maxDelay: 50 } }).send(MESSAGE);

        assert.ok(Date.now() - started < 2000, 'Retry-After of 120 s must be cut to maxDelay');
        assert.equal(calls, 2);
    });

    test('a timeout is a TIMEOUT error and is tried again', async () => {
        server.reply(() => ({ status: 202, body: {}, delayMs: 200 }));
        const error = await failure(
            client({ timeout: 30, retry: { maxRetries: 1, baseDelay: 1, maxDelay: 5 } }).send(MESSAGE)
        );

        assert.equal(error.isTimeout(), true);
        assert.equal(error.statusCode, 0);
        assert.equal(server.requests.length, 2);
    });

    test('a server that cannot be reached is a NETWORK_ERROR', async () => {
        const unreachable = new ThorMailClient({
            baseUrl: 'http://127.0.0.1:1',
            workspaceId: 1,
            apiKey: 'k',
            retry: { maxRetries: 1, baseDelay: 1, maxDelay: 5 }
        });
        const error = await failure(unreachable.send(MESSAGE));

        assert.equal(error.isNetworkError(), true);
        assert.equal(error.isRetryable(), true);
    });

    test('retries can be turned off', async () => {
        server.reply(() => ({ status: 503, body: { error: 'busy' } }));
        await failure(client({ retry: { retryOn: [] } }).send(MESSAGE));
        assert.equal(server.requests.length, 1);
    });
});

describe('rate limit', () => {
    test('keeps the limits of the last answer', async () => {
        const instance = client();
        assert.equal(instance.getRateLimitInfo(), null);
        assert.equal(instance.isNearRateLimit(), false);

        server.reply(() => ({
            status: 202,
            headers: { 'X-RateLimit-Limit': '100', 'X-RateLimit-Remaining': '4', 'X-RateLimit-Reset': '1800000000' },
            body: {}
        }));
        await instance.send(MESSAGE);

        assert.deepEqual(instance.getRateLimitInfo(), { limit: 100, remaining: 4, reset: 1_800_000_000 });
        assert.equal(instance.isNearRateLimit(), true);
    });
});

describe('the built package', () => {
    test('has the same exports in ESM and CommonJS', async () => {
        const esm = (await import(new URL('../dist/esm/index.js', import.meta.url).href)) as Record<string, unknown>;
        const cjs = createRequire(import.meta.url)('../dist/cjs/index.js') as Record<string, unknown>;

        for (const name of ['ThorMailClient', 'ThorMailError', 'createClient', 'VERSION', 'MAX_BATCH_SIZE']) {
            assert.equal(typeof esm[name], typeof cjs[name], name);
            assert.notEqual(esm[name], undefined, `${name} in ESM`);
            assert.notEqual(cjs[name], undefined, `${name} in CommonJS`);
        }
    });
});
