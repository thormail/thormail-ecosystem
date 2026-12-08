import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { dirname } from 'node:path';
import { afterEach, mock, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { assertAdapterContract } from '@thormail/tooling/contract';
import ResendAdapter, { type ResendConfig } from '../src/index.ts';

const PACKAGE = dirname(dirname(fileURLToPath(import.meta.url)));
const SECRET_BYTES = Buffer.from('a-test-signing-key-of-32-bytes!!');
const SECRET = `whsec_${SECRET_BYTES.toString('base64')}`;

function config(extra: Partial<ResendConfig> = {}): ResendConfig {
    return { apiKey: 're_test_key', fromEmail: 'sender@example.com', fromName: 'Example Sender', ...extra };
}

const MESSAGE = { to: 'person@example.com', subject: 'Hello', body: '<p>Hi</p>', data: {}, idempotencyKey: 'job-1' };

interface Call {
    url: string;
    init: RequestInit;
}

const calls: Call[] = [];

/** Replaces `fetch`: every call is recorded and answered by `answer`. */
function mockFetch(answer: (call: Call) => Response | Promise<Response>): void {
    calls.length = 0;
    mock.method(globalThis, 'fetch', (input: string | URL | Request, init: RequestInit = {}) => {
        const call = { url: input instanceof Request ? input.url : input.toString(), init };
        calls.push(call);
        return Promise.resolve(answer(call));
    });
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
    return new Response(JSON.stringify(body), { status, headers });
}

function sentBody(): Record<string, unknown> {
    const body = calls.at(-1)?.init.body;
    assert.equal(typeof body, 'string');
    return JSON.parse(body as string) as Record<string, unknown>;
}

function sentHeader(name: string): string | undefined {
    return (calls.at(-1)?.init.headers as Record<string, string> | undefined)?.[name];
}

afterEach(() => {
    mock.restoreAll();
});

test('the package follows the adapter contract', async () => {
    await assertAdapterContract(PACKAGE, config());
});

test('creating the adapter does not use the network', () => {
    mockFetch(() => json({}));
    assert.doesNotThrow(() => new ResendAdapter(config()));
    assert.equal(calls.length, 0);
});

test('getMetadata and getConfigSchema keep their shape', () => {
    assert.deepEqual(ResendAdapter.getMetadata(), {
        name: 'Resend',
        description: 'Send emails via Resend API.',
        group: 'transactional'
    });
    assert.deepEqual(
        ResendAdapter.getConfigSchema().map((field) => field.name),
        ['apiKey', 'fromEmail', 'webhookSigningSecret', 'fromName', 'custom_name']
    );
});

test('sends a message with the sender, the HTML and the options', async () => {
    mockFetch(() => json({ id: 'email-1' }));
    const result = await new ResendAdapter(config()).sendMail({
        ...MESSAGE,
        data: {
            text: 'Hi',
            cc: ['cc@example.com'],
            bcc: 'bcc@example.com',
            replyTo: 'reply@example.com',
            headers: { 'X-Order': '42' },
            tags: [
                { Name: 'campaign', Value: 'welcome' },
                { name: 'x', value: 'y' }
            ]
        }
    });

    assert.equal(result.success, true);
    assert.equal(result.id, 'email-1');
    assert.equal(result.isTemporary, false);
    assert.equal(calls.at(-1)?.url, 'https://api.resend.com/emails');
    assert.equal(calls.at(-1)?.init.method, 'POST');
    assert.equal(sentHeader('Authorization'), 'Bearer re_test_key');
    assert.deepEqual(sentBody(), {
        from: '"Example Sender" <sender@example.com>',
        to: ['person@example.com'],
        subject: 'Hello',
        html: '<p>Hi</p>',
        headers: { 'X-Order': '42' },
        tags: [
            { name: 'campaign', value: 'welcome' },
            { name: 'x', value: 'y' }
        ],
        text: 'Hi',
        cc: ['cc@example.com'],
        bcc: ['bcc@example.com'],
        reply_to: 'reply@example.com',
        attachments: []
    });
});

test('uses the plain address when there is no sender name, and Reply-To from the headers', async () => {
    mockFetch(() => json({ id: 'email-1' }));
    await new ResendAdapter(config({ fromName: '' })).sendMail({
        ...MESSAGE,
        data: { headers: { 'Reply-To': 'help@example.com' } }
    });
    assert.equal(sentBody()['from'], 'sender@example.com');
    assert.equal(sentBody()['reply_to'], 'help@example.com');
});

test('every request has a timeout signal', async () => {
    mockFetch(() => json({ id: 'email-1' }));
    await new ResendAdapter(config()).sendMail(MESSAGE);
    assert.ok(calls.at(-1)?.init.signal instanceof AbortSignal);
});

test('the idempotency key reaches Resend, hashed and stable', async () => {
    mockFetch(() => json({ id: 'email-1' }));
    const adapter = new ResendAdapter(config());
    await adapter.sendMail(MESSAGE);
    const first = sentHeader('Idempotency-Key');
    assert.equal(first, createHash('sha1').update('job-1').digest('hex'));
    await adapter.sendMail(MESSAGE);
    assert.equal(sentHeader('Idempotency-Key'), first);
});

test('attachments: URLs and base64 content are sent', async () => {
    mockFetch(() => json({ id: 'email-1' }));
    await new ResendAdapter(config()).sendMail({
        ...MESSAGE,
        data: {
            attachments: [
                { filename: 'a.pdf', path: 'https://example.com/a.pdf' },
                { filename: 'b.txt', content: 'hello', cid: 'logo' }
            ]
        }
    });
    assert.deepEqual(sentBody()['attachments'], [
        { filename: 'a.pdf', path: 'https://example.com/a.pdf' },
        { filename: 'b.txt', content: Buffer.from('hello').toString('base64'), content_id: 'logo' }
    ]);
});

test('an attachment with a local path is refused before any request', async () => {
    mockFetch(() => json({ id: 'email-1' }));
    const result = await new ResendAdapter(config()).sendMail({
        ...MESSAGE,
        data: { attachments: [{ filename: 'passwd', path: '/etc/passwd' }] }
    });
    assert.equal(result.success, false);
    assert.equal(result.isTemporary, false);
    assert.equal(result.isLocalError, true);
    assert.equal(calls.length, 0);
});

test('a network error is a temporary failure', async () => {
    mockFetch(() => {
        throw new TypeError('fetch failed');
    });
    const result = await new ResendAdapter(config()).sendMail(MESSAGE);
    assert.equal(result.success, false);
    assert.equal(result.isTemporary, true);
    assert.match(String(result.error), /fetch failed/);
});

test('a timeout is a temporary failure', async () => {
    mockFetch(() => {
        throw new DOMException('The operation timed out', 'TimeoutError');
    });
    const result = await new ResendAdapter(config()).sendMail(MESSAGE);
    assert.equal(result.isTemporary, true);
});

test('429 is temporary and pauses for the Retry-After seconds', async () => {
    mockFetch(() => json({ name: 'rate_limit_exceeded', message: 'Slow down' }, 429, { 'Retry-After': '17' }));
    const result = await new ResendAdapter(config()).sendMail(MESSAGE);
    assert.equal(result.success, false);
    assert.equal(result.isTemporary, true);
    assert.equal(result.pauseDuration, 17);
    assert.equal(result.errorCode, 'rate_limit_exceeded');
});

test('429 without Retry-After pauses for a default time, longer for quotas', async () => {
    const adapter = new ResendAdapter(config());
    mockFetch(() => json({ name: 'rate_limit_exceeded', message: 'x' }, 429));
    assert.equal((await adapter.sendMail(MESSAGE)).pauseDuration, 60);
    mockFetch(() => json({ name: 'rate_limit_exceeded', message: 'x' }, 429, { 'Retry-After': 'soon' }));
    assert.equal((await adapter.sendMail(MESSAGE)).pauseDuration, 60);
    mockFetch(() => json({ name: 'daily_quota_exceeded', message: 'x' }, 429));
    assert.equal((await adapter.sendMail(MESSAGE)).pauseDuration, 3600);
    mockFetch(() => json({ name: 'monthly_quota_exceeded', message: 'x' }, 429));
    assert.equal((await adapter.sendMail(MESSAGE)).pauseDuration, 86_400);
});

test('5xx is a temporary failure, even with a body that is not JSON', async () => {
    mockFetch(() => new Response('Bad gateway', { status: 502 }));
    const result = await new ResendAdapter(config()).sendMail(MESSAGE);
    assert.equal(result.success, false);
    assert.equal(result.isTemporary, true);
    assert.equal(result.pauseDuration, undefined);
});

test('4xx is a permanent failure', async () => {
    for (const [status, name] of [
        [400, 'validation_error'],
        [401, 'missing_api_key'],
        [403, 'invalid_api_key'],
        [422, 'invalid_from_address']
    ] as const) {
        mockFetch(() => json({ name, message: 'Nope', statusCode: status }, status));
        const result = await new ResendAdapter(config()).sendMail(MESSAGE);
        assert.equal(result.success, false);
        assert.equal(result.isTemporary, false);
        assert.equal(result.error, `${name}: Nope`);
    }
});

test('a concurrent idempotent request counts as sent, to avoid a duplicate', async () => {
    mockFetch(() => json({ name: 'concurrent_idempotent_requests', message: 'In progress' }, 409));
    const result = await new ResendAdapter(config()).sendMail(MESSAGE);
    assert.equal(result.success, true);
    assert.match(String(result.id), /^concurrent_id_[0-9a-f]{16}$/);
});

test('an idempotency key reused with another payload is permanent', async () => {
    mockFetch(() => json({ name: 'invalid_idempotent_request', message: 'Different payload' }, 409));
    const result = await new ResendAdapter(config()).sendMail(MESSAGE);
    assert.equal(result.success, false);
    assert.equal(result.isTemporary, false);
    assert.equal(result.message, 'Idempotency key is invalid');
});

test('the API key never appears in a failure', async () => {
    mockFetch(() => json({ name: 'invalid_api_key', message: 'API key is invalid' }, 403));
    const result = await new ResendAdapter(config()).sendMail(MESSAGE);
    assert.ok(!JSON.stringify(result).includes('re_test_key'));
});

test('validateConfig succeeds when the domain is verified', async () => {
    mockFetch(() => json({ data: [{ name: 'example.com', status: 'verified' }] }));
    assert.deepEqual(await new ResendAdapter(config()).validateConfig(), {
        success: true,
        message: 'Successfully connected to Resend. Domain is verified.',
        canValidate: true
    });
    assert.equal(calls.at(-1)?.url, 'https://api.resend.com/domains');
});

test('validateConfig fails for a wrong key, a missing domain, an unverified domain and a network error', async () => {
    const adapter = new ResendAdapter(config());

    mockFetch(() => json({ name: 'invalid_api_key', message: 'API key is invalid' }, 403));
    const wrongKey = await adapter.validateConfig();
    assert.equal(wrongKey.success, false);
    assert.equal(wrongKey.canValidate, true);
    assert.match(wrongKey.message, /invalid_api_key/);

    mockFetch(() => json({ data: [{ name: 'other.com', status: 'verified' }] }));
    assert.match((await adapter.validateConfig()).message, /not registered/);

    mockFetch(() => json({ data: [{ name: 'example.com', status: 'pending' }] }));
    assert.match((await adapter.validateConfig()).message, /not verified \(status: pending\)/);

    mockFetch(() => {
        throw new TypeError('fetch failed');
    });
    const network = await adapter.validateConfig();
    assert.equal(network.success, false);
    assert.match(network.message, /fetch failed/);
});

test('healthCheck says if Resend answers', async () => {
    mockFetch(() => json({ data: [] }));
    assert.equal(await new ResendAdapter(config()).healthCheck(), 'HEALTHY');
    mockFetch(() => json({ name: 'invalid_api_key', message: 'x' }, 403));
    assert.equal(await new ResendAdapter(config()).healthCheck(), 'UNHEALTHY');
    mockFetch(() => {
        throw new TypeError('fetch failed');
    });
    assert.equal(await new ResendAdapter(config()).healthCheck(), 'UNHEALTHY');
});

// --- Webhooks ---

function event(type: string): unknown {
    return { type, data: { email_id: 'email-1' } };
}

function sign(raw: Buffer, options: { id?: string; timestamp?: number; key?: Buffer } = {}): Record<string, string> {
    const id = options.id ?? 'msg_1';
    const timestamp = String(options.timestamp ?? Math.floor(Date.now() / 1000));
    const signature = createHmac('sha256', options.key ?? SECRET_BYTES)
        .update(`${id}.${timestamp}.`)
        .update(raw)
        .digest('base64');
    return { 'svix-id': id, 'svix-timestamp': timestamp, 'svix-signature': `v1,${signature}` };
}

test('webhook maps the Resend events to the ThorMail statuses', async () => {
    const adapter = new ResendAdapter(config());
    const expected: Record<string, string> = {
        'email.delivered': 'DELIVERED',
        'email.bounced': 'HARD-REJECT',
        'email.complained': 'COMPLAINED',
        'email.clicked': 'CLICKED',
        'email.opened': 'OPENED'
    };
    for (const [type, status] of Object.entries(expected)) {
        assert.deepEqual(await adapter.webhook(event(type), {}), { status, messageId: 'email-1' });
    }
});

test('webhook returns null for events that are not mapped or have no message id', async () => {
    const adapter = new ResendAdapter(config());
    assert.equal(await adapter.webhook(event('email.sent'), {}), null);
    assert.equal(await adapter.webhook(event('email.delivery_delayed'), {}), null);
    assert.equal(await adapter.webhook(event('constructor'), {}), null);
    assert.equal(await adapter.webhook({ type: 'email.delivered', data: {} }, {}), null);
    assert.equal(await adapter.webhook({ type: 'email.delivered' }, {}), null);
    assert.equal(await adapter.webhook('not an object', {}), null);
    assert.equal(await adapter.webhook(null, {}), null);
});

test('without a signing secret the event is accepted without a signature', async () => {
    const result = await new ResendAdapter(config()).webhook(event('email.delivered'), {}, Buffer.from('{}'));
    assert.deepEqual(result, { status: 'DELIVERED', messageId: 'email-1' });
});

test('a valid signature is accepted', async () => {
    const payload = event('email.delivered');
    const raw = Buffer.from(JSON.stringify(payload));
    const result = await new ResendAdapter(config({ webhookSigningSecret: SECRET })).webhook(payload, sign(raw), raw);
    assert.deepEqual(result, { status: 'DELIVERED', messageId: 'email-1' });
});

test('the signature can come with other signatures, capitalized header names and a secret without prefix', async () => {
    const payload = event('email.opened');
    const raw = Buffer.from(JSON.stringify(payload));
    const headers = sign(raw);
    const result = await new ResendAdapter(config({ webhookSigningSecret: SECRET_BYTES.toString('base64') })).webhook(
        payload,
        {
            'Svix-Id': headers['svix-id'],
            'Svix-Timestamp': headers['svix-timestamp'],
            'Svix-Signature': `v1,${Buffer.from('other').toString('base64')} ${String(headers['svix-signature'])}`
        },
        raw
    );
    assert.deepEqual(result, { status: 'OPENED', messageId: 'email-1' });
});

test('a wrong signature is refused', async () => {
    const payload = event('email.delivered');
    const raw = Buffer.from(JSON.stringify(payload));
    const adapter = new ResendAdapter(config({ webhookSigningSecret: SECRET }));
    const wrongKey = sign(raw, { key: Buffer.from('another-key') });
    await assert.rejects(adapter.webhook(payload, wrongKey, raw), /Invalid webhook signature/);
    // A body that changed after signing.
    await assert.rejects(
        adapter.webhook(payload, sign(raw), Buffer.from(JSON.stringify(event('email.bounced')))),
        /Invalid webhook signature/
    );
    // A signature of another length.
    await assert.rejects(
        adapter.webhook(payload, { ...sign(raw), 'svix-signature': 'v1,AAAA' }, raw),
        /Invalid webhook signature/
    );
});

test('missing signature headers or raw body are refused', async () => {
    const payload = event('email.delivered');
    const raw = Buffer.from(JSON.stringify(payload));
    const adapter = new ResendAdapter(config({ webhookSigningSecret: SECRET }));
    await assert.rejects(adapter.webhook(payload, {}, raw), /Missing webhook signature headers/);
    await assert.rejects(adapter.webhook(payload, sign(raw)), /raw body/);
});

test('an old or future timestamp is refused', async () => {
    const payload = event('email.delivered');
    const raw = Buffer.from(JSON.stringify(payload));
    const adapter = new ResendAdapter(config({ webhookSigningSecret: SECRET }));
    const now = Math.floor(Date.now() / 1000);
    await assert.rejects(adapter.webhook(payload, sign(raw, { timestamp: now - 3600 }), raw), /time window/);
    await assert.rejects(adapter.webhook(payload, sign(raw, { timestamp: now + 3600 }), raw), /time window/);
    await assert.rejects(adapter.webhook(payload, { ...sign(raw), 'svix-timestamp': 'yesterday' }, raw), /time window/);
});
