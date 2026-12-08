import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { startMockServer, type MockServer, type RecordedRequest } from '@thormail/tooling/mock-server';
import * as api from '../src/index.ts';
import { ThorMailClient, ThorMailError, type ThorMailConfig } from '../src/index.ts';

/**
 * What 2.1 adds. Everything here is optional, and `client.test.ts` is the proof that nothing that 2.0 did has changed:
 * it must pass without edits.
 */

let server: MockServer;
const OK = { status: 202, body: { id: 'job-1', status: 'accepted' } };
const MESSAGE = { to: 'person@example.com', subject: 'Hello', body: '<p>Hi</p>' };

beforeEach(async () => {
    server = await startMockServer(() => OK);
});
afterEach(async () => {
    await server.close();
});

function client(extra: Partial<ThorMailConfig> = {}): ThorMailClient {
    return new ThorMailClient({
        baseUrl: server.url,
        workspaceId: 7,
        apiKey: 'key-123',
        retry: { baseDelay: 1, maxDelay: 5 },
        ...extra
    });
}

async function failure(promise: Promise<unknown>): Promise<ThorMailError> {
    try {
        await promise;
    } catch (error) {
        assert.ok(error instanceof ThorMailError, 'it must be a ThorMailError');
        return error;
    }
    throw new assert.AssertionError({ message: 'it should have failed' });
}

const keyOf = (request: RecordedRequest): string | string[] | undefined => request.headers['x-idempotency-key'];

describe('compatibility with 2.0', () => {
    test('everything that 2.0 exported is still there', () => {
        for (const name of ['ThorMailClient', 'ThorMailError', 'createClient', 'VERSION', 'MAX_BATCH_SIZE']) {
            assert.notEqual((api as Record<string, unknown>)[name], undefined, name);
        }
        assert.deepEqual(Object.keys(api.default).sort(), ['ThorMailClient', 'ThorMailError', 'createClient']);
        for (const method of [
            'send',
            'sendBatch',
            'status',
            'configure',
            'getRateLimitInfo',
            'isNearRateLimit',
            'getConfig'
        ]) {
            assert.equal(typeof (ThorMailClient.prototype as unknown as Record<string, unknown>)[method], 'function');
        }
        for (const method of [
            'isRateLimited',
            'isValidationError',
            'isAuthError',
            'isForbidden',
            'isSuppressed',
            'isNotFound',
            'isDuplicate',
            'isServerError',
            'isTimeout',
            'isNetworkError',
            'isRetryable',
            'toJSON'
        ]) {
            assert.equal(typeof (ThorMailError.prototype as unknown as Record<string, unknown>)[method], 'function');
        }
    });

    test('the error of 2.0 has the same JSON, with the new fields only when they have a value', () => {
        const json = new ThorMailError('x', 400, 'c').toJSON();
        assert.deepEqual(Object.keys(json).sort(), [
            'code',
            'details',
            'message',
            'name',
            'retryAfter',
            'statusCode',
            'timestamp'
        ]);
    });
});

describe('idempotency of the retries', () => {
    test('a send has its own key, and every retry repeats it', async () => {
        let calls = 0;
        server.reply(() => (++calls < 3 ? { status: 503, body: { error: 'busy', code: 'busy' } } : OK));
        await client().send(MESSAGE);

        const keys = server.requests.map(keyOf);
        assert.equal(keys.length, 3);
        assert.match(String(keys[0]), /^[0-9a-f-]{36}$/);
        assert.deepEqual(keys, [keys[0], keys[0], keys[0]]);
    });

    test('two sends never share a key', async () => {
        const instance = client();
        await instance.send(MESSAGE);
        await instance.send(MESSAGE);
        assert.notEqual(keyOf(server.requests[0] as RecordedRequest), keyOf(server.requests[1] as RecordedRequest));
    });

    test('the key of the caller is used as it is', async () => {
        await client().send({ ...MESSAGE, idempotencyKey: 'order-42' });
        assert.equal(keyOf(server.requests[0] as RecordedRequest), 'order-42');
    });

    test('idempotency "off" sends no key, as 2.0 did', async () => {
        await client({ idempotency: 'off' }).send(MESSAGE);
        assert.equal(keyOf(server.requests[0] as RecordedRequest), undefined);
    });

    test('a 409 on a retry of an automatic key means that the first try was saved', async () => {
        let calls = 0;
        server.reply(() =>
            ++calls === 1
                ? { status: 500, body: { error: 'lost' } }
                : { status: 409, body: { error: 'exists', code: 'idempotency_key_exists', id: 'first-job' } }
        );
        assert.deepEqual(await client().send(MESSAGE), { id: 'first-job', status: 'accepted' });
        assert.equal(calls, 2);
    });

    test('a 409 on the first try is an error, as in 2.0', async () => {
        server.reply(() => ({ status: 409, body: { error: 'exists', code: 'idempotency_key_exists', id: 'old' } }));
        const error = await failure(client().send(MESSAGE));
        assert.equal(error.isDuplicate(), true);
        assert.equal(error.details?.['id'], 'old');
    });

    test('a 409 with the key of the caller is an error, even on a retry', async () => {
        let calls = 0;
        server.reply(() =>
            ++calls === 1
                ? { status: 500, body: { error: 'lost' } }
                : { status: 409, body: { error: 'exists', code: 'idempotency_key_exists', id: 'first-job' } }
        );
        const error = await failure(client().send({ ...MESSAGE, idempotencyKey: 'mine' }));
        assert.equal(error.isDuplicate(), true);
    });

    test('a batch also has a key for its retries, and a 409 on a retry stays an error with the first job', async () => {
        let calls = 0;
        server.reply(() =>
            ++calls === 1
                ? { status: 502, body: { error: 'lost' } }
                : { status: 409, body: { error: 'exists', code: 'idempotency_key_exists', id: 'first-job' } }
        );
        const error = await failure(client().sendBatch({ emails: [{ to: 'a@example.com' }] }));
        assert.equal(error.isDuplicate(), true);
        assert.equal(error.details?.['id'], 'first-job');
        assert.deepEqual(server.requests.map(keyOf).length, 2);
        assert.equal(keyOf(server.requests[0] as RecordedRequest), keyOf(server.requests[1] as RecordedRequest));
    });
});

describe('errors', () => {
    test('a batch error keeps the index and the recipient of the invalid message', async () => {
        server.reply(() => ({
            status: 400,
            body: { error: 'Invalid email', code: 'invalid_email', index: 2, recipient: 'bad' }
        }));
        const error = await failure(client().sendBatch({ emails: [{ to: 'a@b.c' }, { to: 'b@b.c' }, { to: 'bad' }] }));
        assert.equal(error.details?.['index'], 2);
        assert.equal(error.details['recipient'], 'bad');
    });

    test('the request ID of the server and the cause are kept', async () => {
        server.reply(() => ({ status: 500, headers: { 'X-Request-Id': 'req-9' }, body: { error: 'Boom' } }));
        const error = await failure(client({ retry: { maxRetries: 0 } }).send(MESSAGE));
        assert.equal(error.requestId, 'req-9');
        assert.equal(error.toJSON()['requestId'], 'req-9');

        const unreachable = new ThorMailClient({
            baseUrl: 'http://127.0.0.1:1',
            workspaceId: 1,
            apiKey: 'k',
            retry: { maxRetries: 0 }
        });
        const network = await failure(unreachable.send(MESSAGE));
        assert.ok(network.cause instanceof Error);
        assert.equal(network.requestId, null);
    });
});

describe('waits', () => {
    test('maxRetryAfter lets a 429 wait longer than maxDelay', async () => {
        let calls = 0;
        server.reply(() =>
            ++calls < 2 ? { status: 429, headers: { 'Retry-After': '1' }, body: { error: 'Slow' } } : OK
        );
        const started = Date.now();
        await client({ retry: { baseDelay: 1, maxDelay: 5, maxRetryAfter: 1000 } }).send(MESSAGE);
        assert.ok(Date.now() - started >= 900, 'it must wait for the second that the server asked for');
    });

    test('totalTimeout stops the retries', async () => {
        server.reply(() => ({ status: 503, body: { error: 'busy' } }));
        const started = Date.now();
        const error = await failure(
            client({ totalTimeout: 150, retry: { maxRetries: 50, baseDelay: 40, maxDelay: 40 } }).send(MESSAGE)
        );
        assert.equal(error.code, 'TOTAL_TIMEOUT');
        assert.equal(error.isRetryable(), false);
        assert.ok(Date.now() - started < 1000);
    });

    test('a signal cancels the request and the wait between retries', async () => {
        server.reply(() => ({ status: 503, body: { error: 'busy' } }));
        const controller = new AbortController();
        setTimeout(() => {
            controller.abort();
        }, 30);
        const error = await failure(
            client({ retry: { maxRetries: 50, baseDelay: 500, maxDelay: 500 } }).send(MESSAGE, {
                signal: controller.signal
            })
        );
        assert.equal(error.code, 'ABORTED');
        assert.equal(error.isAborted(), true);
        assert.equal(error.isRetryable(), false);
    });

    test('a signal that is already aborted sends nothing', async () => {
        const error = await failure(client().send(MESSAGE, { signal: AbortSignal.abort() }));
        assert.equal(error.code, 'ABORTED');
        assert.equal(server.requests.length, 0);
    });

    test('the timeout of one call can be changed', async () => {
        server.reply(() => ({ ...OK, delayMs: 200 }));
        const error = await failure(client({ retry: { maxRetries: 0 } }).send(MESSAGE, { timeout: 30 }));
        assert.equal(error.isTimeout(), true);
    });
});

describe('options of the connection', () => {
    test('a fetch of the caller, extra headers and a user agent', async () => {
        const seen: { url: string; headers: Record<string, string> }[] = [];
        const instance = client({
            fetch: (url, init) => {
                seen.push({
                    url: typeof url === 'string' ? url : 'other',
                    headers: init?.headers as Record<string, string>
                });
                return Promise.resolve(Response.json({ id: 'x', status: 'accepted' }, { status: 202 }));
            },
            headers: { 'X-Team': 'billing', 'X-API-Key': 'nope' },
            userAgent: 'my-app/1.0'
        });
        await instance.send(MESSAGE);

        assert.equal(server.requests.length, 0);
        const headers: Record<string, string> = seen[0]?.headers ?? {};
        assert.equal(headers['X-Team'], 'billing');
        assert.equal(headers['User-Agent'], 'my-app/1.0');
        assert.equal(headers['X-API-Key'], 'key-123', 'an extra header cannot replace the credentials');
    });

    test('a logger gets the events, and never the API key', async () => {
        const lines: string[] = [];
        const logger = {
            debug: (message: string, data?: Record<string, unknown>) => lines.push(`${message} ${JSON.stringify(data)}`)
        };
        await client({ logger }).send(MESSAGE);
        assert.ok(lines.length > 0);
        assert.doesNotMatch(lines.join('\n'), /key-123/);
    });

    test('onRetry says why and how long', async () => {
        let calls = 0;
        server.reply(() => (++calls < 2 ? { status: 503, body: { error: 'busy' } } : OK));
        const events: { attempt: number; delay: number; status: number }[] = [];
        await client({
            onRetry: ({ attempt, delay, error }) => events.push({ attempt, delay, status: error.statusCode })
        }).send(MESSAGE);
        assert.equal(events.length, 1);
        assert.deepEqual(events[0] && [events[0].attempt, events[0].status], [1, 503]);
    });

    test('withOptions makes another client and leaves the first as it was', async () => {
        const first = client();
        const second = first.withOptions({ workspaceId: 99, timeout: 1234 });
        assert.equal(first.workspaceId, '7');
        assert.equal(second.workspaceId, '99');
        assert.equal(second.timeout, 1234);
        await second.send(MESSAGE);
        assert.equal((server.requests[0] as RecordedRequest).headers['x-api-key'], 'key-123');
    });

    test('a Date is a valid scheduledAt', async () => {
        const when = new Date('2030-01-02T03:04:05.000Z');
        await client().send({ ...MESSAGE, scheduledAt: when });
        assert.equal(
            (JSON.parse((server.requests[0] as RecordedRequest).body) as { scheduledAt: string }).scheduledAt,
            when.toISOString()
        );
        await failure(client().send({ ...MESSAGE, scheduledAt: new Date('nope') }));
    });
});

describe('new methods', () => {
    test('fromEnv reads the three variables and says which one is missing', () => {
        const env = {
            THORMAIL_BASE_URL: 'https://api.example.com/',
            THORMAIL_WORKSPACE_ID: '5',
            THORMAIL_API_KEY: 'k'
        };
        const instance = ThorMailClient.fromEnv({}, env);
        assert.equal(instance.baseUrl, 'https://api.example.com');
        assert.equal(instance.workspaceId, '5');
        assert.throws(
            () => ThorMailClient.fromEnv({}, { THORMAIL_BASE_URL: 'x' }),
            /THORMAIL_WORKSPACE_ID, THORMAIL_API_KEY/
        );
    });

    test('health reads /health', async () => {
        server.reply(() => ({ status: 200, body: { status: 'ok' } }));
        assert.deepEqual(await client().health(), { status: 'ok' });
        assert.equal((server.requests[0] as RecordedRequest).path, '/health');
        assert.equal((server.requests[0] as RecordedRequest).method, 'GET');
    });

    test('waitFor polls until the job ends', async () => {
        const states = ['pending', 'processing', 'success'];
        server.reply(() => ({ status: 200, body: { status: states.shift(), response: null, created_at: 'now' } }));
        const job = await client().waitFor('job-1', { interval: 5 });
        assert.equal(job.status, 'success');
        assert.equal(server.requests.length, 3);
    });

    test('waitFor gives up at its timeout and says the last status', async () => {
        server.reply(() => ({ status: 200, body: { status: 'pending', response: null, created_at: 'now' } }));
        const error = await failure(client().waitFor('job-1', { interval: 5, timeout: 40 }));
        assert.equal(error.code, 'WAIT_TIMEOUT');
        assert.equal(error.details?.['lastStatus'], 'pending');
    });

    test('sendAndWait sends and waits', async () => {
        server.reply((request) =>
            request.path === '/v1/send'
                ? OK
                : { status: 200, body: { status: 'success', response: null, created_at: 'now' } }
        );
        const result = await client().sendAndWait(MESSAGE, { interval: 5 });
        assert.equal(result.id, 'job-1');
        assert.equal(result.job.status, 'success');
    });

    test('sendMany splits in batches of 100 with derived keys, and joins the IDs', async () => {
        let batch = 0;
        server.reply((request) => {
            const { emails } = JSON.parse(request.body) as { emails: unknown[] };
            batch++;
            return {
                status: 202,
                body: {
                    status: 'accepted',
                    count: emails.length,
                    ids: emails.map((_, i) => `b${String(batch)}-${String(i)}`)
                }
            };
        });
        const messages = Array.from({ length: 250 }, (_, i) => ({ to: `u${String(i)}@example.com` }));
        const result = await client().sendMany(messages, { defaults: { templateId: 3 }, idempotencyKey: 'import-1' });

        assert.equal(result.count, 250);
        assert.equal(result.ids.length, 250);
        assert.equal(result.batches, 3);
        assert.deepEqual(server.requests.map(keyOf), ['import-1:0', 'import-1:1', 'import-1:2']);
        assert.equal(
            (JSON.parse((server.requests[2] as RecordedRequest).body) as { emails: unknown[] }).emails.length,
            50
        );
        assert.equal(
            (JSON.parse((server.requests[0] as RecordedRequest).body) as { templateId: number }).templateId,
            3
        );
    });

    test('sendMany stops at the first failed batch and says what was accepted before', async () => {
        let calls = 0;
        server.reply(() =>
            ++calls === 2
                ? { status: 400, body: { error: 'Invalid email', code: 'invalid_email', index: 4, recipient: 'bad' } }
                : {
                      status: 202,
                      body: {
                          status: 'accepted',
                          count: 100,
                          ids: Array.from({ length: 100 }, (_, i) => `id${String(i)}`)
                      }
                  }
        );
        const messages = Array.from({ length: 250 }, (_, i) => ({ to: `u${String(i)}@example.com` }));
        const error = await failure(client().sendMany(messages));
        assert.equal(error.statusCode, 400);
        assert.equal(error.details?.['batch'], 1);
        assert.equal(error.details['offset'], 100);
        assert.equal((error.details['accepted'] as string[]).length, 100);
        assert.equal(error.details['index'], 4);
    });
});
