import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import { after, afterEach, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { assertAdapterContract } from '@thormail/tooling/contract';
import { startMockServer, type MockServer } from '@thormail/tooling/mock-server';
import GenericRestAdapter, { type GenericRestConfig } from '../src/index.ts';

const PACKAGE = dirname(dirname(fileURLToPath(import.meta.url)));
const MESSAGE = {
    to: 'person@example.com',
    subject: 'Hello',
    body: '<p>Hi "friend"</p>',
    data: {},
    idempotencyKey: 'job-1'
};

let server: MockServer;

before(async () => {
    server = await startMockServer();
});

after(async () => {
    await server.close();
});

afterEach(() => {
    server.requests.length = 0;
    server.reply(() => ({ status: 200, body: {} }));
});

function config(extra: Partial<GenericRestConfig> = {}): GenericRestConfig {
    return { baseUrl: `${server.url}/send`, method: 'POST', ...extra };
}

function lastRequest(): MockServer['requests'][number] {
    const request = server.requests.at(-1);
    assert.ok(request, 'the server got no request');
    return request;
}

test('the package follows the adapter contract', async () => {
    await assertAdapterContract(PACKAGE, config());
});

test('the metadata keeps the REST type', () => {
    assert.deepEqual(GenericRestAdapter.getMetadata(), {
        name: 'Generic REST API',
        description: 'Send messages via any generic REST API with custom payloads and headers.',
        group: 'generic',
        type: 'REST'
    });
});

test('creating the adapter does not use the network', () => {
    new GenericRestAdapter(config());
    assert.equal(server.requests.length, 0);
});

test('sends the default payload and returns the ID of the answer', async () => {
    server.reply(() => ({ status: 201, body: { id: 'abc-1' } }));
    const result = await new GenericRestAdapter(config()).sendMail(MESSAGE);

    assert.equal(result.success, true);
    assert.equal(result.id, 'abc-1');
    assert.equal(result.isTemporary, false);
    const request = lastRequest();
    assert.equal(request.method, 'POST');
    assert.equal(request.path, '/send');
    assert.equal(request.headers['content-type'], 'application/json');
    assert.deepEqual(JSON.parse(request.body), {
        to: 'person@example.com',
        subject: 'Hello',
        content: '<p>Hi "friend"</p>',
        data: {}
    });
});

test('finds the ID in messageId and in result.id, and makes one when there is none', async () => {
    const adapter = new GenericRestAdapter(config());
    server.reply(() => ({ body: { messageId: 'm-1' } }));
    assert.equal((await adapter.sendMail(MESSAGE)).id, 'm-1');
    server.reply(() => ({ body: { result: { id: 42 } } }));
    assert.equal((await adapter.sendMail(MESSAGE)).id, '42');
    server.reply(() => ({ body: 'plain text' }));
    const result = await adapter.sendMail(MESSAGE);
    assert.equal(result.success, true);
    assert.match(String(result.id), /^rest-\d+$/);
});

test('the payload template keeps valid JSON when a value has quotes or line breaks', async () => {
    const adapter = new GenericRestAdapter(
        config({
            payloadTemplate: '{"recipient":"{{to}}","html":"{{ body }}","custom":"{{order}}","left":"{{missing}}"}',
            from_email: 'noreply@example.com'
        })
    );
    await adapter.sendMail({ ...MESSAGE, body: 'a "quoted"\nline', data: { order: 'A-1' } });

    assert.deepEqual(JSON.parse(lastRequest().body), {
        recipient: 'person@example.com',
        html: 'a "quoted"\nline',
        custom: 'A-1',
        left: '{{missing}}'
    });
});

test('a template that is not JSON is sent as text', async () => {
    const adapter = new GenericRestAdapter(config({ payloadTemplate: 'Mail to {{to}}: {{subject}}' }));
    await adapter.sendMail(MESSAGE);
    assert.equal(lastRequest().body, 'Mail to person@example.com: Hello');
});

test('the template cannot read the prototype of the data', async () => {
    const adapter = new GenericRestAdapter(config({ payloadTemplate: '{"x":"{{constructor}}"}' }));
    await adapter.sendMail(MESSAGE);
    assert.deepEqual(JSON.parse(lastRequest().body), { x: '{{constructor}}' });
});

test('sends the custom headers and the headers of the message, and the message wins', async () => {
    const adapter = new GenericRestAdapter(
        config({
            customHeaders: [
                { key: 'X-Api-Key', value: 'secret-key' },
                { key: 'X-Team', value: 'config' }
            ]
        })
    );
    await adapter.sendMail({ ...MESSAGE, data: { headers: { 'x-team': 'message', 'X-Extra': 'yes' } } });

    const { headers } = lastRequest();
    assert.equal(headers['x-api-key'], 'secret-key');
    assert.equal(headers['x-team'], 'message');
    assert.equal(headers['x-extra'], 'yes');
});

test('the headers can be an object or JSON text', async () => {
    await new GenericRestAdapter(config({ customHeaders: { 'X-One': '1' } })).sendMail(MESSAGE);
    assert.equal(lastRequest().headers['x-one'], '1');
    await new GenericRestAdapter(config({ customHeaders: '{"X-Two":"2"}' })).sendMail(MESSAGE);
    assert.equal(lastRequest().headers['x-two'], '2');
});

test('passes the idempotency key in the common headers, and keeps the ones the user set', async () => {
    const adapter = new GenericRestAdapter(config({ customHeaders: [{ key: 'idempotency-key', value: 'mine' }] }));
    await adapter.sendMail(MESSAGE);

    const { headers } = lastRequest();
    assert.equal(headers['idempotency-key'], 'mine');
    assert.equal(headers['x-idempotency-key'], 'job-1');
    assert.equal(headers['x-request-id'], 'job-1');
});

test('GET sends no body', async () => {
    await new GenericRestAdapter(config({ method: 'GET' })).sendMail(MESSAGE);
    const request = lastRequest();
    assert.equal(request.method, 'GET');
    assert.equal(request.body, '');
});

test('uses the configured success codes', async () => {
    server.reply(() => ({ status: 204 }));
    assert.equal((await new GenericRestAdapter(config()).sendMail(MESSAGE)).success, false);
    assert.equal((await new GenericRestAdapter(config({ successStatus: '200, 204' })).sendMail(MESSAGE)).success, true);
    // A value without numbers falls back to the default codes.
    assert.equal((await new GenericRestAdapter(config({ successStatus: 'abc' })).sendMail(MESSAGE)).success, false);
});

test('a network error is temporary', async () => {
    const closed = await startMockServer();
    const url = closed.url;
    await closed.close();
    const result = await new GenericRestAdapter(config({ baseUrl: url })).sendMail(MESSAGE);

    assert.equal(result.success, false);
    assert.equal(result.isTemporary, true);
    assert.match(String(result.error), /^Network\/Fetch Error/);
});

test('429 is temporary and pauses the adapter for Retry-After seconds', async () => {
    server.reply(() => ({ status: 429, headers: { 'Retry-After': '120' }, body: { error: 'slow down' } }));
    const result = await new GenericRestAdapter(config()).sendMail(MESSAGE);

    assert.equal(result.success, false);
    assert.equal(result.isTemporary, true);
    assert.equal(result.pauseDuration, 120);
    assert.equal(result.status, 429);
});

test('429 without Retry-After uses a default pause, and a Retry-After date is read', async () => {
    const adapter = new GenericRestAdapter(config());
    server.reply(() => ({ status: 429 }));
    assert.equal((await adapter.sendMail(MESSAGE)).pauseDuration, 60);

    const date = new Date(Date.now() + 90_000).toUTCString();
    server.reply(() => ({ status: 429, headers: { 'Retry-After': date } }));
    const pause = (await adapter.sendMail(MESSAGE)).pauseDuration;
    assert.ok(typeof pause === 'number' && pause > 60 && pause <= 90);
});

test('5xx is temporary', async () => {
    server.reply(() => ({ status: 503, body: 'down' }));
    const result = await new GenericRestAdapter(config()).sendMail(MESSAGE);

    assert.equal(result.success, false);
    assert.equal(result.isTemporary, true);
    assert.equal(result.pauseDuration, undefined);
    assert.match(String(result.error), /^HTTP 503/);
});

test('4xx ends the job', async () => {
    server.reply(() => ({ status: 400, body: { error: 'bad request' } }));
    const result = await new GenericRestAdapter(config()).sendMail(MESSAGE);

    assert.equal(result.success, false);
    assert.equal(result.isTemporary, false);
    assert.equal(result.status, 400);
    assert.deepEqual(result.response, { error: 'bad request' });
});

test('a redirect is not followed and is not success', async () => {
    server.reply(() => ({ status: 302, headers: { Location: 'http://127.0.0.1:1/other' } }));
    const result = await new GenericRestAdapter(config({ customHeaders: { 'X-Api-Key': 'k' } })).sendMail(MESSAGE);

    assert.equal(result.success, false);
    assert.equal(result.isTemporary, false);
    assert.equal(server.requests.length, 1);
});

test('only http and https addresses are used, and without credentials in the address', async () => {
    for (const baseUrl of ['file:///etc/passwd', 'ftp://example.com/x', 'not a url', '']) {
        const result = await new GenericRestAdapter({ method: 'POST', baseUrl }).sendMail(MESSAGE);
        assert.equal(result.success, false);
        assert.equal(result.isTemporary, false);
    }
    const missing = await new GenericRestAdapter({ method: 'POST' }).sendMail(MESSAGE);
    assert.equal(missing.success, false);
    assert.equal(missing.isTemporary, false);
    const result = await new GenericRestAdapter(
        config({ baseUrl: `http://user:pass-1234@${server.url.slice('http://'.length)}/send` })
    ).sendMail(MESSAGE);
    assert.equal(result.success, false);
    assert.equal(result.isTemporary, false);
    assert.doesNotMatch(JSON.stringify(result), /pass-1234/);
    assert.equal(server.requests.length, 0);
});

test('an unsupported method or an invalid header is a final error that does not show the header value', async () => {
    const method = await new GenericRestAdapter(config({ method: 'DELETE' })).sendMail(MESSAGE);
    assert.equal(method.success, false);
    assert.equal(method.isTemporary, false);

    const header = await new GenericRestAdapter(
        config({ customHeaders: [{ key: 'X-Key', value: 'line\nbreak-secret' }] })
    ).sendMail(MESSAGE);
    assert.equal(header.success, false);
    assert.equal(header.isTemporary, false);
    assert.doesNotMatch(JSON.stringify(header), /break-secret/);
    assert.equal(server.requests.length, 0);
});

test('errors do not contain the address or the header values', async () => {
    const closed = await startMockServer();
    const url = closed.url;
    await closed.close();
    const result = await new GenericRestAdapter(
        config({ baseUrl: url, customHeaders: [{ key: 'Authorization', value: 'Bearer top-secret' }] })
    ).sendMail(MESSAGE);
    assert.doesNotMatch(JSON.stringify(result), /top-secret/);
});

test('validateConfig succeeds when the endpoint answers with a success code', async () => {
    const result = await new GenericRestAdapter(config({ customHeaders: { 'X-Api-Key': 'k' } })).validateConfig();
    assert.deepEqual(result, {
        success: true,
        message: 'Successfully reached the endpoint (Status 200).',
        canValidate: true
    });
    assert.equal(lastRequest().headers['x-api-key'], 'k');
    assert.equal(lastRequest().body, '');
});

test('validateConfig fails on an error answer, a bad address and an invalid header', async () => {
    server.reply(() => ({ status: 401, body: 'no' }));
    const refused = await new GenericRestAdapter(config()).validateConfig();
    assert.equal(refused.success, false);
    assert.equal(refused.canValidate, true);
    assert.match(refused.message, /HTTP 401/);

    const bad = await new GenericRestAdapter({ baseUrl: 'gopher://x', method: 'GET' }).validateConfig();
    assert.equal(bad.success, false);

    const header = await new GenericRestAdapter(config({ customHeaders: { 'bad name': 'x' } })).validateConfig();
    assert.equal(header.success, false);
});

test('healthCheck reports HEALTHY and UNHEALTHY', async () => {
    const adapter = new GenericRestAdapter(config());
    assert.equal(await adapter.healthCheck(), 'HEALTHY');
    server.reply(() => ({ status: 500 }));
    assert.equal(await adapter.healthCheck(), 'UNHEALTHY');
});

test('webhooks are not available: every notice is ignored', async () => {
    const adapter = new GenericRestAdapter(config());
    assert.equal(await adapter.webhook(), null);
});
