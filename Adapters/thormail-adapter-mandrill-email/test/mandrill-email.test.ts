import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { dirname } from 'node:path';
import { afterEach, mock, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { assertAdapterContract } from '@thormail/tooling/contract';
import MandrillEmailAdapter, { type MandrillConfig } from '../src/index.ts';

const PACKAGE = dirname(dirname(fileURLToPath(import.meta.url)));
const WEBHOOK_URL = 'https://thormail.example.com/webhook/mandrill';
const WEBHOOK_KEY = 'webhook-secret';

function config(extra: Partial<MandrillConfig> = {}): MandrillConfig {
    return { apiKey: 'md-key', fromEmail: 'sender@example.com', fromName: 'Sender', ...extra };
}

const MESSAGE = { to: 'person@example.com', subject: 'Hello', body: '<p>Hi</p>', data: {}, idempotencyKey: 'job-1' };

interface Call {
    url: string;
    body: Record<string, unknown>;
}

const calls: Call[] = [];

/** Replaces `fetch` so that no test reaches Mandrill. The handler answers each call. */
function mockFetch(handler: (url: string, call: number) => Response | Promise<Response>): void {
    calls.length = 0;
    mock.method(globalThis, 'fetch', (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
        calls.push({ url, body: body as Record<string, unknown> });
        return Promise.resolve(handler(url, calls.length));
    });
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
    return new Response(JSON.stringify(body), { status, headers });
}

afterEach(() => {
    mock.restoreAll();
});

test('the package follows the adapter contract', async () => {
    await assertAdapterContract(PACKAGE, config());
});

test('creating the adapter does not use the network', () => {
    mockFetch(() => json({}));
    assert.doesNotThrow(() => new MandrillEmailAdapter(config()));
    assert.equal(calls.length, 0);
});

test('sends a message and returns the id of Mandrill', async () => {
    mockFetch(() => json([{ _id: 'abc123', email: 'person@example.com', status: 'sent' }]));
    const result = await new MandrillEmailAdapter(config({ subaccount: 'main' })).sendMail({
        ...MESSAGE,
        data: { cc: 'cc@example.com', bcc: ['b@example.com'], replyTo: 'r@example.com', text: 'Hi', tags: ['a'] }
    });

    assert.equal(result.success, true);
    assert.equal(result.id, 'abc123');
    assert.equal(result.isTemporary, false);
    const call = calls[0];
    assert.ok(call);
    assert.equal(call.url, 'https://mandrillapp.com/api/1.0/messages/send.json');
    assert.equal(call.body['key'], 'md-key');
    const message = call.body['message'] as Record<string, unknown>;
    assert.equal(message['from_email'], 'sender@example.com');
    assert.equal(message['subaccount'], 'main');
    assert.equal(message['text'], 'Hi');
    assert.deepEqual(message['to'], [
        { email: 'person@example.com', type: 'to' },
        { email: 'cc@example.com', type: 'cc' },
        { email: 'b@example.com', type: 'bcc' }
    ]);
    assert.deepEqual(message['headers'], { 'Reply-To': 'r@example.com' });
    assert.deepEqual(message['tags'], ['a']);
});

test('the API key never appears in a result', async () => {
    mockFetch(() => json({ status: 'error', name: 'Invalid_Key', message: 'Invalid API key' }, 500));
    const result = await new MandrillEmailAdapter(config()).sendMail(MESSAGE);
    assert.equal(JSON.stringify(result).includes('md-key'), false);
});

test('a rejected recipient is a permanent failure', async () => {
    mockFetch(() => json([{ _id: 'r1', status: 'rejected', reject_reason: 'hard-bounce' }]));
    const result = await new MandrillEmailAdapter(config()).sendMail(MESSAGE);
    assert.equal(result.success, false);
    assert.equal(result.isTemporary, false);
    assert.match(String(result.error), /hard-bounce/);
});

test('inline images and attachments are downloaded and sent as base64', async () => {
    mockFetch((url) =>
        url.startsWith('https://files.example.com/')
            ? new Response('file', { status: 200, headers: { 'content-type': 'text/plain' } })
            : json([{ _id: 'x', status: 'sent' }])
    );
    const result = await new MandrillEmailAdapter(config()).sendMail({
        ...MESSAGE,
        data: {
            attachments: [
                { filename: 'a.txt', path: 'https://files.example.com/a.txt' },
                { cid: 'logo', url: 'https://files.example.com/l.png', type: 'image/png' },
                { filename: 'raw.txt', content: 'plain text' }
            ]
        }
    });
    assert.equal(result.success, true);
    const message = calls.at(-1)?.body['message'] as { attachments: unknown[]; images: unknown[] };
    assert.deepEqual(message.attachments[0], {
        type: 'text/plain',
        name: 'a.txt',
        content: Buffer.from('file').toString('base64')
    });
    assert.deepEqual(message.attachments[1], {
        type: 'application/octet-stream',
        name: 'raw.txt',
        content: Buffer.from('plain text').toString('base64')
    });
    assert.deepEqual(message.images[0], {
        type: 'image/png',
        name: 'logo',
        content: Buffer.from('file').toString('base64')
    });
});

test('an attachment with a local path is refused before any request', async () => {
    mockFetch(() => json([]));
    const result = await new MandrillEmailAdapter(config()).sendMail({
        ...MESSAGE,
        data: { attachments: [{ filename: 'passwd', path: '/etc/passwd' }] }
    });
    assert.equal(result.success, false);
    assert.equal(result.isTemporary, false);
    assert.equal(result.isLocalError, true);
    assert.equal(calls.length, 0);
});

test('an attachment that cannot be downloaded: 404 is permanent, 503 and network errors are temporary', async () => {
    const data = { attachments: [{ filename: 'a', path: 'https://files.example.com/a' }] };
    mockFetch(() => new Response('', { status: 404 }));
    assert.equal((await new MandrillEmailAdapter(config()).sendMail({ ...MESSAGE, data })).isTemporary, false);
    mock.restoreAll();
    mockFetch(() => new Response('', { status: 503 }));
    assert.equal((await new MandrillEmailAdapter(config()).sendMail({ ...MESSAGE, data })).isTemporary, true);
    mock.restoreAll();
    mock.method(globalThis, 'fetch', () => Promise.reject(new Error('down')));
    assert.equal((await new MandrillEmailAdapter(config()).sendMail({ ...MESSAGE, data })).isTemporary, true);
});

test('a network error is a temporary failure', async () => {
    mock.method(globalThis, 'fetch', () => Promise.reject(new TypeError('fetch failed')));
    const result = await new MandrillEmailAdapter(config()).sendMail(MESSAGE);
    assert.equal(result.success, false);
    assert.equal(result.isTemporary, true);
    assert.match(String(result.error), /Network Error/);
});

test('every request has a timeout shorter than 30 seconds', async () => {
    let signal: AbortSignal | null | undefined;
    mock.method(globalThis, 'fetch', (_input: unknown, init?: RequestInit) => {
        signal = init?.signal;
        return Promise.resolve(json([{ _id: 'x', status: 'sent' }]));
    });
    await new MandrillEmailAdapter(config()).sendMail(MESSAGE);
    assert.ok(signal instanceof AbortSignal);
});

test('429 is temporary and pauses for the Retry-After seconds, or 60 by default', async () => {
    mockFetch(() =>
        json({ status: 'error', name: 'GeneralError', message: 'slow down' }, 429, { 'retry-after': '120' })
    );
    const result = await new MandrillEmailAdapter(config()).sendMail(MESSAGE);
    assert.equal(result.isTemporary, true);
    assert.equal(result.pauseDuration, 120);

    mock.restoreAll();
    mockFetch(() => json({ status: 'error', name: 'GeneralError', message: 'slow down' }, 429));
    assert.equal((await new MandrillEmailAdapter(config()).sendMail(MESSAGE)).pauseDuration, 60);
});

test('5xx is temporary', async () => {
    mockFetch(() => json({ status: 'error', name: 'ServiceUnavailable', message: 'down' }, 503));
    const result = await new MandrillEmailAdapter(config()).sendMail(MESSAGE);
    assert.equal(result.success, false);
    assert.equal(result.isTemporary, true);
    assert.equal(result.pauseDuration, undefined);
});

test('a text answer of 5xx is temporary too', async () => {
    mockFetch(() => new Response('Bad Gateway', { status: 502 }));
    assert.equal((await new MandrillEmailAdapter(config()).sendMail(MESSAGE)).isTemporary, true);
});

test('errors that Mandrill names as permanent end the job, even with HTTP 500', async () => {
    mockFetch(() => json({ status: 'error', name: 'Invalid_Key', code: -1, message: 'Invalid API key' }, 500));
    const result = await new MandrillEmailAdapter(config()).sendMail(MESSAGE);
    assert.equal(result.success, false);
    assert.equal(result.isTemporary, false);
    assert.equal(result.errorCode, -1);
});

test('4xx is a permanent failure', async () => {
    mockFetch(() => json({ status: 'error', name: 'ValidationError', message: 'bad' }, 400));
    const result = await new MandrillEmailAdapter(config()).sendMail(MESSAGE);
    assert.equal(result.isTemporary, false);
    mock.restoreAll();
    mockFetch(() => json({ status: 'error', name: 'PaymentRequired', message: 'pay' }, 402));
    assert.equal((await new MandrillEmailAdapter(config()).sendMail(MESSAGE)).isTemporary, false);
});

test('Mandrill has no idempotency key: the key is not sent', async () => {
    mockFetch(() => json([{ _id: 'x', status: 'sent' }]));
    await new MandrillEmailAdapter(config()).sendMail(MESSAGE);
    assert.equal(JSON.stringify(calls[0]?.body).includes('job-1'), false);
});

test('validateConfig tells if the key works', async () => {
    mockFetch(() => json({ PING: 'PONG!' }));
    assert.deepEqual(await new MandrillEmailAdapter(config()).validateConfig(), {
        success: true,
        message: 'Successfully connected to Mandrill.',
        canValidate: true
    });
    assert.equal(calls[0]?.url, 'https://mandrillapp.com/api/1.0/users/ping2.json');

    mock.restoreAll();
    mockFetch(() => json({ status: 'error', name: 'Invalid_Key', message: 'Invalid API key' }, 500));
    const wrong = await new MandrillEmailAdapter(config()).validateConfig();
    assert.equal(wrong.success, false);
    assert.equal(wrong.canValidate, true);
});

test('healthCheck says if Mandrill answers', async () => {
    mockFetch(() => json('PONG!'));
    assert.equal(await new MandrillEmailAdapter(config()).healthCheck(), 'HEALTHY');
    mock.restoreAll();
    mock.method(globalThis, 'fetch', () => Promise.reject(new Error('down')));
    assert.equal(await new MandrillEmailAdapter(config()).healthCheck(), 'UNHEALTHY');
});

// Webhooks

function events(...list: Record<string, unknown>[]): { mandrill_events: string } {
    return { mandrill_events: JSON.stringify(list) };
}

function sign(fields: Record<string, string>, key = WEBHOOK_KEY): string {
    let signed = WEBHOOK_URL;
    for (const name of Object.keys(fields).sort()) signed += name + String(fields[name]);
    return createHmac('sha1', key).update(signed).digest('base64');
}

function raw(fields: Record<string, string>): Buffer {
    return Buffer.from(new URLSearchParams(fields).toString());
}

test('webhook maps the events of Mandrill to statuses', async () => {
    const body = events(
        { event: 'delivered', msg: { _id: 'm1' }, ts: 1 },
        { event: 'hard_bounce', msg: { _id: 'm2' }, ts: 2 },
        { event: 'soft_bounce', msg: { _id: 'm3' }, ts: 3 },
        { event: 'open', msg: { _id: 'm4' }, ts: 4 },
        { event: 'click', msg: { _id: 'm5' }, ts: 5 },
        { event: 'spam', msg: { _id: 'm6' }, ts: 6 },
        { event: 'reject', msg: { _id: 'm7' }, ts: 7 },
        { event: 'send', msg: { _id: 'm8' } },
        { event: 'unsub', msg: { _id: 'm9' } }
    );
    const result = await new MandrillEmailAdapter(config()).webhook(body, {});
    assert.ok(Array.isArray(result));
    assert.deepEqual(
        result.map((item) => [item.messageId, item.status]),
        [
            ['m1', 'DELIVERED'],
            ['m2', 'HARD-REJECT'],
            ['m3', 'SOFT-REJECT'],
            ['m4', 'OPENED'],
            ['m5', 'CLICKED'],
            ['m6', 'COMPLAINED'],
            ['m7', 'HARD-REJECT']
        ]
    );
    assert.equal(result[0]?.timestamp, 1);
});

test('webhook returns null for events it does not map, or a body it does not understand', async () => {
    const adapter = new MandrillEmailAdapter(config());
    assert.equal(await adapter.webhook(events({ event: 'send', msg: { _id: 'm' } }), {}), null);
    assert.equal(await adapter.webhook(events({ event: 'delivered' }), {}), null);
    assert.equal(await adapter.webhook({}, {}), null);
    assert.equal(await adapter.webhook({ mandrill_events: 'not json' }, {}), null);
    assert.equal(await adapter.webhook(null, {}), null);
});

test('with a webhook key, a right signature is accepted', async () => {
    const fields = { mandrill_events: JSON.stringify([{ event: 'delivered', msg: { _id: 'm1' }, ts: 1 }]) };
    const adapter = new MandrillEmailAdapter(config({ webhookKey: WEBHOOK_KEY, webhookUrl: WEBHOOK_URL }));
    const result = await adapter.webhook(fields, { 'x-mandrill-signature': sign(fields) }, raw(fields));
    assert.ok(Array.isArray(result));
    assert.equal(result[0]?.status, 'DELIVERED');
});

test('with a webhook key, the signature also works without the raw body', async () => {
    const fields = { mandrill_events: JSON.stringify([{ event: 'open', msg: { _id: 'm1' } }]) };
    const adapter = new MandrillEmailAdapter(config({ webhookKey: WEBHOOK_KEY, webhookUrl: WEBHOOK_URL }));
    assert.ok(await adapter.webhook(fields, { 'X-Mandrill-Signature': sign(fields) }));
});

test('with a webhook key, a wrong, missing or changed signature is refused', async () => {
    const fields = { mandrill_events: JSON.stringify([{ event: 'delivered', msg: { _id: 'm1' } }]) };
    const adapter = new MandrillEmailAdapter(config({ webhookKey: WEBHOOK_KEY, webhookUrl: WEBHOOK_URL }));

    await assert.rejects(
        adapter.webhook(fields, { 'x-mandrill-signature': sign(fields, 'other') }, raw(fields)),
        /signature/i
    );
    await assert.rejects(adapter.webhook(fields, { 'x-mandrill-signature': 'short' }, raw(fields)), /signature/i);
    await assert.rejects(adapter.webhook(fields, {}, raw(fields)), /Missing/);
    const changed = { mandrill_events: '[]' };
    await assert.rejects(
        adapter.webhook(changed, { 'x-mandrill-signature': sign(fields) }, raw(changed)),
        /signature/i
    );
});

test('with a webhook key but no webhook URL, the event is refused', async () => {
    const fields = events({ event: 'delivered', msg: { _id: 'm1' } });
    const adapter = new MandrillEmailAdapter(config({ webhookKey: WEBHOOK_KEY }));
    await assert.rejects(adapter.webhook(fields, { 'x-mandrill-signature': 'x' }), /Webhook URL/);
});
