import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import { afterEach, mock, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { assertAdapterContract } from '@thormail/tooling/contract';
import TelegramAdapter, { type TelegramConfig } from '../src/index.ts';

const PACKAGE = dirname(dirname(fileURLToPath(import.meta.url)));
const TOKEN = '123456:SECRET-TOKEN';

function config(extra: Partial<TelegramConfig> = {}): TelegramConfig {
    return { botToken: TOKEN, ...extra };
}

interface Call {
    url: string;
    init: RequestInit | undefined;
}

/** Replaces fetch with a function that answers `reply` and records the calls. */
function mockFetch(reply: () => Response | Promise<Response>): Call[] {
    const calls: Call[] = [];
    mock.method(globalThis, 'fetch', (url: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: typeof url === 'string' ? url : url instanceof URL ? url.href : url.url, init });
        return Promise.resolve(reply());
    });
    return calls;
}

function json(body: unknown, init: ResponseInit = {}): Response {
    return new Response(JSON.stringify(body), { status: 200, ...init });
}

function sentBody(call: Call | undefined): Record<string, unknown> {
    assert.ok(call, 'a request was expected');
    return JSON.parse(typeof call.init?.body === 'string' ? call.init.body : '{}') as Record<string, unknown>;
}

afterEach(() => {
    mock.restoreAll();
});

const params = { to: '42', body: 'Hello', data: {}, idempotencyKey: 'key-1' };

test('follows the adapter contract', async () => {
    await assertAdapterContract(PACKAGE, config());
});

test('keeps the metadata type', () => {
    assert.equal(TelegramAdapter.getMetadata().type, 'TELEGRAM');
});

test('sendMail sends the message and returns the id', async () => {
    const calls = mockFetch(() => json({ ok: true, result: { message_id: 77 } }));
    const result = await new TelegramAdapter(config()).sendMail({ ...params, subject: 'Hi <you>' });
    assert.deepEqual(result, { success: true, id: '77' });
    assert.equal(calls[0]?.url, `https://api.telegram.org/bot${TOKEN}/sendMessage`);
    const body = sentBody(calls[0]);
    assert.equal(body.chat_id, '42');
    assert.equal(body.parse_mode, 'HTML');
    assert.equal(body.text, '<b>Hi &lt;you&gt;</b>\n\nHello');
    assert.ok(calls.at(0)?.init?.signal, 'the request must have a timeout');
});

test('sendMail uses the default chat id', async () => {
    const calls = mockFetch(() => json({ ok: true, result: { message_id: 1 } }));
    await new TelegramAdapter(config({ defaultChatId: '99' })).sendMail({ ...params, to: '' });
    assert.equal(sentBody(calls[0]).chat_id, '99');
});

test('sendMail without any chat id is permanent and does not call Telegram', async () => {
    const calls = mockFetch(() => json({}));
    const result = await new TelegramAdapter(config()).sendMail({ ...params, to: '' });
    assert.equal(result.success, false);
    assert.equal(result.isTemporary, false);
    assert.equal(calls.length, 0);
});

test('sendMail converts Markdown and falls back to HTML when the body has tags', async () => {
    const calls = mockFetch(() => json({ ok: true, result: { message_id: 1 } }));
    const adapter = new TelegramAdapter(config());
    await adapter.sendMail({
        ...params,
        body: '**bold** and 1.5',
        data: { _isMarkdown: true, _disableWebPagePreview: true }
    });
    assert.equal(sentBody(calls[0]).parse_mode, 'MarkdownV2');
    assert.equal(sentBody(calls[0]).text, '*bold* and 1\\.5');
    assert.equal(sentBody(calls[0]).disable_web_page_preview, true);

    await adapter.sendMail({ ...params, body: '<b>x</b><div>y</div>', data: { _isMarkdown: true } });
    assert.equal(sentBody(calls[1]).parse_mode, 'HTML');
    assert.equal(sentBody(calls[1]).text, '<b>x</b>\ny');
});

test('sendMail treats a network error as temporary and hides the token', async () => {
    mock.method(globalThis, 'fetch', () => Promise.reject(new Error(`connect failed for bot${TOKEN}`)));
    const result = await new TelegramAdapter(config()).sendMail(params);
    assert.equal(result.success, false);
    assert.equal(result.isTemporary, true);
    assert.ok(!String(result.error).includes(TOKEN));
});

test('sendMail treats 429 as temporary with pauseDuration from Telegram', async () => {
    mockFetch(() =>
        json(
            { ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 12 } },
            { status: 429 }
        )
    );
    const result = await new TelegramAdapter(config()).sendMail(params);
    assert.deepEqual(result, { success: false, error: 'Too Many Requests', isTemporary: true, pauseDuration: 12 });
});

test('sendMail uses Retry-After, then a default, for the pause of a 429', async () => {
    mockFetch(() => new Response('slow down', { status: 429, headers: { 'Retry-After': '7' } }));
    assert.equal((await new TelegramAdapter(config()).sendMail(params)).pauseDuration, 7);
    mock.restoreAll();
    mockFetch(() => new Response('slow down', { status: 429 }));
    assert.equal((await new TelegramAdapter(config()).sendMail(params)).pauseDuration, 30);
});

test('sendMail treats 5xx as temporary, even with a body that is not JSON', async () => {
    mockFetch(() => new Response('<html>Bad gateway</html>', { status: 502 }));
    const result = await new TelegramAdapter(config()).sendMail(params);
    assert.equal(result.success, false);
    assert.equal(result.isTemporary, true);
    assert.equal(result.pauseDuration, undefined);
});

test('sendMail treats 4xx as permanent', async () => {
    mockFetch(() => json({ ok: false, error_code: 400, description: 'Bad Request: chat not found' }, { status: 400 }));
    const result = await new TelegramAdapter(config()).sendMail(params);
    assert.deepEqual(result, { success: false, error: 'Bad Request: chat not found', isTemporary: false });
});

test('sendMail does not send the idempotency key, because Telegram has none', async () => {
    const calls = mockFetch(() => json({ ok: true, result: { message_id: 1 } }));
    await new TelegramAdapter(config()).sendMail(params);
    assert.ok(!JSON.stringify(sentBody(calls[0])).includes('key-1'));
});

test('validateConfig accepts a valid token', async () => {
    const calls = mockFetch(() => json({ ok: true, result: { username: 'thor_bot' } }));
    const result = await new TelegramAdapter(config()).validateConfig();
    assert.deepEqual(result, { success: true, message: 'Valid! Connected as @thor_bot', canValidate: true });
    assert.equal(calls[0]?.url, `https://api.telegram.org/bot${TOKEN}/getMe`);
});

test('validateConfig refuses a wrong token and reports network errors without the token', async () => {
    mockFetch(() => json({ ok: false, error_code: 401, description: 'Unauthorized' }, { status: 401 }));
    const wrong = await new TelegramAdapter(config()).validateConfig();
    assert.deepEqual(wrong, { success: false, message: 'Unauthorized', canValidate: true });

    mock.restoreAll();
    mock.method(globalThis, 'fetch', () => Promise.reject(new Error(`down bot${TOKEN}`)));
    const down = await new TelegramAdapter(config()).validateConfig();
    assert.equal(down.success, false);
    assert.ok(!down.message.includes(TOKEN));
});

test('healthCheck reports HEALTHY and UNHEALTHY', async () => {
    mockFetch(() => json({ ok: true, result: { username: 'b' } }));
    assert.equal(await new TelegramAdapter(config()).healthCheck(), 'HEALTHY');
    mock.restoreAll();
    mockFetch(() => json({ ok: false }, { status: 401 }));
    assert.equal(await new TelegramAdapter(config()).healthCheck(), 'UNHEALTHY');
    mock.restoreAll();
    mock.method(globalThis, 'fetch', () => Promise.reject(new Error('down')));
    assert.equal(await new TelegramAdapter(config()).healthCheck(), 'UNHEALTHY');
});

test('webhook returns null for updates when no secret is set', async () => {
    assert.equal(await new TelegramAdapter(config()).webhook({ update_id: 1, message: {} }, {}), null);
});

test('webhook accepts the right secret token in any header case', async () => {
    const adapter = new TelegramAdapter(config({ webhookSecret: 's3cret' }));
    assert.equal(await adapter.webhook({ update_id: 1 }, { 'X-Telegram-Bot-Api-Secret-Token': 's3cret' }), null);
    assert.equal(await adapter.webhook({ update_id: 1 }, { 'x-telegram-bot-api-secret-token': ['s3cret'] }), null);
});

test('webhook refuses a wrong or missing secret token', async () => {
    const adapter = new TelegramAdapter(config({ webhookSecret: 's3cret' }));
    await assert.rejects(adapter.webhook({}, { 'x-telegram-bot-api-secret-token': 'nope' }));
    await assert.rejects(adapter.webhook({}, {}));
});
