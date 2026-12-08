import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import { afterEach, mock, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { assertAdapterContract } from '@thormail/tooling/contract';
import OneSignalAdapter, { type OneSignalConfig } from '../src/index.ts';

const PACKAGE = dirname(dirname(fileURLToPath(import.meta.url)));
const UUID = '123e4567-e89b-42d3-a456-426614174000';

interface Call {
    url: string;
    init: RequestInit;
}

const calls: Call[] = [];

function mockFetch(handler: () => Response | Promise<Response>): void {
    calls.length = 0;
    mock.method(globalThis, 'fetch', (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return handler();
    });
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
    return new Response(JSON.stringify(body), { status, headers });
}

function sentBody(): Record<string, unknown> {
    const raw = calls[0]?.init.body;
    assert.equal(typeof raw, 'string');
    return JSON.parse(raw as string) as Record<string, unknown>;
}

function adapter(extra: Partial<OneSignalConfig> = {}): OneSignalAdapter {
    return new OneSignalAdapter({ appId: 'app-1', apiKey: 'secret-key', fromEmail: 'a@b.com', ...extra });
}

const params = { to: 'x@y.com', subject: 'Hi', body: 'Hello', data: {}, idempotencyKey: UUID };

afterEach(() => {
    mock.restoreAll();
});

test('follows the adapter contract', async () => {
    await assertAdapterContract(PACKAGE, { appId: 'a', apiKey: 'k', fromEmail: 'a@b.com' });
});

test('sendMail succeeds and builds the payload', async () => {
    mockFetch(() => json({ id: 'n-1' }));
    const result = await adapter({ fromName: 'Me' }).sendMail({ ...params, body: 'a\nb' });
    assert.equal(result.success, true);
    assert.equal(result.id, 'n-1');
    assert.equal(calls[0]?.url, 'https://api.onesignal.com/notifications?c=email');
    const headers = calls[0].init.headers as Record<string, string>;
    assert.equal(headers['Authorization'], 'Key secret-key');
    assert.ok(calls[0].init.signal);
    const body = sentBody();
    assert.deepEqual(body['email_to'], ['x@y.com']);
    assert.equal(body['email_from_name'], 'Me');
    assert.equal(body['email_body'], '<div>a<br>b</div>');
    assert.equal(body['email_subject'], 'Hi');
});

test('sendMail uses a provider template', async () => {
    mockFetch(() => json({ id: 'n-1' }));
    await adapter().sendMail({ ...params, data: { _useProviderTemplate: true, _templateId: 't-1', name: 'Ann' } });
    const body = sentBody();
    assert.equal(body['template_id'], 't-1');
    assert.equal(body['name'], 'Ann');
    assert.equal(body['email_subject'], undefined);
    assert.equal(body['_templateId'], undefined);
});

test('idempotencyKey reaches the provider, as is when it is a UUID', async () => {
    mockFetch(() => json({ id: 'n-1' }));
    await adapter().sendMail(params);
    assert.equal(sentBody()['idempotency_key'], UUID);
});

test('idempotencyKey that is not a UUID becomes a stable UUID-like string', async () => {
    mockFetch(() => json({ id: 'n-1' }));
    await adapter().sendMail({ ...params, idempotencyKey: '42' });
    const first = sentBody()['idempotency_key'];
    assert.match(String(first), /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    await adapter().sendMail({ ...params, idempotencyKey: '42' });
    assert.equal((JSON.parse(calls[1]?.init.body as string) as Record<string, unknown>)['idempotency_key'], first);
});

test('a network error is temporary', async () => {
    mockFetch(() => Promise.reject(new TypeError('fetch failed')));
    const result = await adapter().sendMail(params);
    assert.equal(result.success, false);
    assert.equal(result.isTemporary, true);
});

test('a timeout is temporary', async () => {
    mockFetch(() => Promise.reject(new DOMException('timed out', 'TimeoutError')));
    const result = await adapter().sendMail(params);
    assert.equal(result.isTemporary, true);
    assert.match(String(result.error), /timeout/);
});

test('429 is temporary and uses Retry-After', async () => {
    mockFetch(() => json({}, 429, { 'Retry-After': '17' }));
    const result = await adapter().sendMail(params);
    assert.equal(result.isTemporary, true);
    assert.equal(result.pauseDuration, 17);
});

test('429 without Retry-After pauses 60 seconds', async () => {
    mockFetch(() => json({}, 429));
    const result = await adapter().sendMail(params);
    assert.equal(result.pauseDuration, 60);
});

test('5xx is temporary', async () => {
    mockFetch(() => json({ errors: ['down'] }, 503));
    const result = await adapter().sendMail(params);
    assert.equal(result.isTemporary, true);
    assert.equal(result.error, 'OneSignal API Error: down');
});

test('4xx is permanent', async () => {
    mockFetch(() => json({ errors: ['bad app'] }, 400));
    const result = await adapter().sendMail(params);
    assert.equal(result.success, false);
    assert.equal(result.isTemporary, false);
    assert.equal(result.error, 'OneSignal API Error: bad app');
});

test('an answer without id is a permanent failure', async () => {
    mockFetch(() => json({ errors: ['All included players are not subscribed'] }));
    const result = await adapter().sendMail(params);
    assert.equal(result.success, false);
    assert.equal(result.isTemporary, false);
});

test('a non-JSON error body does not break and does not leak the key', async () => {
    mockFetch(() => new Response('<html>oops</html>', { status: 400, statusText: 'Bad Request' }));
    const result = await adapter().sendMail(params);
    assert.equal(result.isTemporary, false);
    assert.ok(!JSON.stringify(result).includes('secret-key'));
});

test('validateConfig succeeds and fails', async () => {
    mockFetch(() => json({ id: 'app-1' }));
    assert.deepEqual(await adapter().validateConfig(), {
        success: true,
        message: 'Successfully connected to OneSignal.',
        canValidate: true
    });
    assert.equal(calls[0]?.url, 'https://api.onesignal.com/apps/app-1');
    mock.restoreAll();
    mockFetch(() => json({ errors: ['Invalid key'] }, 403));
    const failed = await adapter().validateConfig();
    assert.equal(failed.success, false);
    assert.match(failed.message, /Invalid key/);
    assert.ok(!failed.message.includes('secret-key'));
});

test('healthCheck reports HEALTHY and UNHEALTHY', async () => {
    mockFetch(() => json({ id: 'app-1' }));
    assert.equal(await adapter().healthCheck(), 'HEALTHY');
    mock.restoreAll();
    mockFetch(() => Promise.reject(new TypeError('fetch failed')));
    assert.equal(await adapter().healthCheck(), 'UNHEALTHY');
});

test('webhook maps the event kinds to statuses', async () => {
    const cases: Array<[string, string]> = [
        ['sent', 'ACCEPTED'],
        ['delivered', 'ACCEPTED'],
        ['opened', 'OPENED'],
        ['clicked', 'CLICKED'],
        ['bounced', 'HARD-REJECT'],
        ['failed', 'SOFT-REJECT'],
        ['spam_report', 'COMPLAINED'],
        ['unsubscribed', 'HARD-REJECT'],
        ['message.hardbounce', 'HARD-REJECT']
    ];
    for (const [kind, status] of cases) {
        const result = await adapter().webhook({ kind, external_id: 'm-1' }, {});
        assert.deepEqual(result, { status, messageId: 'm-1' }, kind);
    }
});

test('webhook falls back to the message id', async () => {
    const result = await adapter().webhook({ kind: 'opened', external_id: '', message: { id: 'm-2' } }, {});
    assert.deepEqual(result, { status: 'OPENED', messageId: 'm-2' });
});

test('webhook returns null for unknown events and bad shapes', async () => {
    assert.equal(await adapter().webhook({ kind: 'something', external_id: 'm' }, {}), null);
    assert.equal(await adapter().webhook({ external_id: 'm' }, {}), null);
    assert.equal(await adapter().webhook({ kind: 'opened' }, {}), null);
    assert.equal(await adapter().webhook('nope', {}), null);
    assert.equal(await adapter().webhook(null, {}), null);
});

test('webhook header token: accepted, wrong, missing', async () => {
    const secured = adapter({ webhookHeaderKey: 'X-Webhook-Token', webhookHeaderValue: 'tok' });
    const event = { kind: 'opened', external_id: 'm-1' };
    assert.deepEqual(await secured.webhook(event, { 'x-webhook-token': 'tok' }), {
        status: 'OPENED',
        messageId: 'm-1'
    });
    await assert.rejects(secured.webhook(event, { 'x-webhook-token': 'bad' }), /Invalid Webhook Header Value/);
    await assert.rejects(secured.webhook(event, {}), /Invalid Webhook Header Value/);
});

test('webhook without a header token configured accepts the event', async () => {
    assert.deepEqual(await adapter().webhook({ kind: 'clicked', external_id: 'm-1' }, {}), {
        status: 'CLICKED',
        messageId: 'm-1'
    });
});
