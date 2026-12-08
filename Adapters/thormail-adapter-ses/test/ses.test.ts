import assert from 'node:assert/strict';
import { createSign } from 'node:crypto';
import { dirname } from 'node:path';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { GetAccountCommand, SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { mockClient } from 'aws-sdk-client-mock';
import { assertAdapterContract } from '@thormail/tooling/contract';
import SESAdapter, { type SesConfig } from '../src/index.ts';
import { TEST_CERTIFICATE, TEST_PRIVATE_KEY } from './sns-fixture.ts';

const PACKAGE = dirname(dirname(fileURLToPath(import.meta.url)));
const CERT_URL = 'https://sns.us-east-1.amazonaws.com/SimpleNotificationService-test.pem';
const TOPIC = 'arn:aws:sns:us-east-1:123456789012:ses-events';

const ses = mockClient(SESv2Client);

beforeEach(() => {
    ses.reset();
});

afterEach(() => {
    mock.restoreAll();
});

function config(extra: SesConfig = {}): SesConfig {
    return {
        region: 'us-east-1',
        accessKeyId: 'AKIATEST',
        secretAccessKey: 'secret-test-key',
        fromEmail: 'sender@example.com',
        ...extra
    };
}

function awsError(name: string, status: number, headers: Record<string, string> = {}): Error {
    return Object.assign(new Error(`${name} happened`), {
        name,
        $metadata: { httpStatusCode: status },
        $response: { headers }
    });
}

function sentInput(): Record<string, unknown> {
    const call = ses.commandCalls(SendEmailCommand)[0];
    assert.ok(call, 'SES was not called');
    return call.args[0].input as unknown as Record<string, unknown>;
}

const params = { to: 'user@example.com', subject: 'Hello', body: '<p>Hi</p>', data: {}, idempotencyKey: 'key-1' };

test('the package follows the adapter contract', async () => {
    await assertAdapterContract(PACKAGE, config());
});

test('creating the adapter does not use the network', () => {
    const fetchMock = mock.method(globalThis, 'fetch', () => {
        throw new Error('the constructor must not use the network');
    });
    assert.doesNotThrow(() => new SESAdapter(config({ region: 'nowhere-1' })));
    assert.equal(fetchMock.mock.callCount(), 0);
    assert.equal(ses.calls().length, 0);
});

test('sendMail sends a simple email and returns the id', async () => {
    ses.on(SendEmailCommand).resolves({ MessageId: 'msg-1' });
    const result = await new SESAdapter(config({ fromName: 'My App' })).sendMail({
        ...params,
        data: { cc: 'cc@example.com', bcc: ['bcc@example.com'], replyTo: 'reply@example.com' }
    });
    assert.equal(result.success, true);
    assert.equal(result.id, 'msg-1');
    assert.equal(result.isTemporary, false);
    const input = sentInput();
    assert.equal(input.FromEmailAddress, '"My App" <sender@example.com>');
    assert.deepEqual(input.Destination, {
        ToAddresses: ['user@example.com'],
        CcAddresses: ['cc@example.com'],
        BccAddresses: ['bcc@example.com']
    });
    assert.deepEqual(input.ReplyToAddresses, ['reply@example.com']);
});

test('the idempotency key reaches SES as a tag', async () => {
    ses.on(SendEmailCommand).resolves({ MessageId: 'msg-1' });
    await new SESAdapter(config()).sendMail({ ...params, data: { tags: [{ Name: 'campaign', Value: 'a' }] } });
    assert.deepEqual(sentInput().EmailTags, [
        { Name: 'ThorMail-Idempotency-Key', Value: 'key-1' },
        { Name: 'campaign', Value: 'a' }
    ]);
});

test('every request has a timeout signal', async () => {
    ses.on(SendEmailCommand).resolves({ MessageId: 'msg-1' });
    await new SESAdapter(config()).sendMail(params);
    const options = (ses.commandCalls(SendEmailCommand)[0]?.args as unknown[] | undefined)?.[1] as
        { abortSignal?: AbortSignal } | undefined;
    assert.ok(options?.abortSignal instanceof AbortSignal);
});

test('attachments go as a raw MIME message with the idempotency header', async () => {
    ses.on(SendEmailCommand).resolves({ MessageId: 'msg-2' });
    const result = await new SESAdapter(config()).sendMail({
        ...params,
        data: {
            text: 'plain',
            attachments: [
                { filename: 'a.txt', content: 'hello' },
                { filename: 'logo.png', content: Buffer.from('png'), contentType: 'image/png', cid: 'logo' }
            ]
        }
    });
    assert.equal(result.success, true);
    const raw = (sentInput().Content as { Raw: { Data: Buffer } }).Raw.Data.toString();
    assert.match(raw, /X-ThorMail-Idempotency-Key: key-1/);
    assert.match(raw, /filename="a\.txt"/);
    assert.match(raw, /Content-ID: <logo>/);
});

test('a remote attachment is downloaded with a timeout', async () => {
    ses.on(SendEmailCommand).resolves({ MessageId: 'msg-3' });
    const fetchMock = mock.method(globalThis, 'fetch', () =>
        Promise.resolve(new Response('file', { headers: { 'content-type': 'text/plain' } }))
    );
    const result = await new SESAdapter(config()).sendMail({
        ...params,
        data: { attachments: [{ filename: 'r.txt', path: 'https://files.example.com/r.txt' }] }
    });
    assert.equal(result.success, true);
    const init = fetchMock.mock.calls[0]?.arguments[1] as RequestInit;
    assert.ok(init.signal instanceof AbortSignal);
});

test('a local attachment path is refused without calling SES', async () => {
    const result = await new SESAdapter(config()).sendMail({
        ...params,
        data: { attachments: [{ filename: 'p', path: '/etc/passwd' }] }
    });
    assert.equal(result.success, false);
    assert.equal(result.isTemporary, false);
    assert.equal(result.isLocalError, true);
    assert.equal(ses.calls().length, 0);
});

test('a failed attachment download is temporary on 5xx and a network error, permanent on 404', async () => {
    const adapter = new SESAdapter(config());
    const data = { attachments: [{ filename: 'r', path: 'https://files.example.com/r' }] };

    mock.method(globalThis, 'fetch', () => Promise.resolve(new Response('', { status: 503 })));
    assert.equal((await adapter.sendMail({ ...params, data })).isTemporary, true);

    mock.restoreAll();
    mock.method(globalThis, 'fetch', () => Promise.resolve(new Response('', { status: 404 })));
    assert.equal((await adapter.sendMail({ ...params, data })).isTemporary, false);

    mock.restoreAll();
    mock.method(globalThis, 'fetch', () => Promise.reject(new TypeError('fetch failed')));
    assert.equal((await adapter.sendMail({ ...params, data })).isTemporary, true);
});

test('throttling is temporary and pauses for the Retry-After seconds', async () => {
    ses.on(SendEmailCommand).rejects(awsError('TooManyRequestsException', 429, { 'retry-after': '12' }));
    const result = await new SESAdapter(config()).sendMail(params);
    assert.equal(result.success, false);
    assert.equal(result.isTemporary, true);
    assert.equal(result.pauseDuration, 12);
});

test('throttling without Retry-After uses a default pause', async () => {
    ses.on(SendEmailCommand).rejects(awsError('ThrottlingException', 400));
    const result = await new SESAdapter(config()).sendMail(params);
    assert.equal(result.isTemporary, true);
    assert.equal(result.pauseDuration, 60);
});

test('a 5xx answer is temporary and does not pause', async () => {
    ses.on(SendEmailCommand).rejects(awsError('UnknownError', 503));
    const result = await new SESAdapter(config()).sendMail(params);
    assert.equal(result.isTemporary, true);
    assert.equal(result.pauseDuration, undefined);
});

test('network errors and timeouts are temporary', async () => {
    const adapter = new SESAdapter(config());
    ses.on(SendEmailCommand).rejects(Object.assign(new Error('reset'), { code: 'ECONNRESET' }));
    assert.equal((await adapter.sendMail(params)).isTemporary, true);
    ses.reset();
    ses.on(SendEmailCommand).rejects(Object.assign(new Error('timed out'), { name: 'TimeoutError' }));
    assert.equal((await adapter.sendMail(params)).isTemporary, true);
});

test('other 4xx answers end the job and never include credentials', async () => {
    ses.on(SendEmailCommand).rejects(awsError('MessageRejected', 400));
    const result = await new SESAdapter(config()).sendMail(params);
    assert.equal(result.success, false);
    assert.equal(result.isTemporary, false);
    assert.match(String(result.error), /MessageRejected/);
    assert.doesNotMatch(JSON.stringify(result), /secret-test-key|AKIATEST/);
});

test('validateConfig reports success and failure', async () => {
    ses.on(GetAccountCommand).resolves({});
    assert.deepEqual(await new SESAdapter(config()).validateConfig(), {
        success: true,
        message: 'Successfully connected to Amazon SES v2.',
        canValidate: true
    });
    ses.reset();
    ses.on(GetAccountCommand).rejects(awsError('UnrecognizedClientException', 403));
    const failed = await new SESAdapter(config()).validateConfig();
    assert.equal(failed.success, false);
    assert.equal(failed.canValidate, true);
    assert.match(failed.message, /^Connection failed: /);
});

test('healthCheck maps the state of the account', async () => {
    const adapter = new SESAdapter(config());
    ses.on(GetAccountCommand).resolves({ SendingEnabled: true, EnforcementStatus: 'HEALTHY' });
    assert.equal(await adapter.healthCheck(), 'HEALTHY');
    ses.reset();
    ses.on(GetAccountCommand).resolves({ SendingEnabled: false });
    assert.equal(await adapter.healthCheck(), 'UNHEALTHY');
    ses.reset();
    ses.on(GetAccountCommand).resolves({ SendingEnabled: true, EnforcementStatus: 'PROBATION' });
    assert.equal(await adapter.healthCheck(), 'DEGRADED');
    ses.reset();
    ses.on(GetAccountCommand).rejects(new Error('down'));
    assert.equal(await adapter.healthCheck(), 'UNHEALTHY');
});

// Webhooks

function notification(message: Record<string, unknown>, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        Type: 'Notification',
        MessageId: 'sns-1',
        TopicArn: TOPIC,
        Message: JSON.stringify(message),
        Timestamp: new Date().toISOString(),
        SignatureVersion: '2',
        SigningCertURL: CERT_URL,
        ...extra
    };
}

/** Signs like Amazon SNS: the canonical string of the documented fields. */
function sign(body: Record<string, unknown>, version: '1' | '2' = '2'): Record<string, unknown> {
    const fields =
        body.Type === 'Notification'
            ? ['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type']
            : ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'];
    let canonical = '';
    for (const field of fields) {
        const value = body[field];
        if (typeof value === 'string') canonical += `${field}\n${value}\n`;
    }
    const signer = createSign(version === '2' ? 'RSA-SHA256' : 'RSA-SHA1');
    signer.update(canonical, 'utf8');
    return { ...body, SignatureVersion: version, Signature: signer.sign(TEST_PRIVATE_KEY, 'base64') };
}

function mockCertificate(): ReturnType<typeof mock.method> {
    return mock.method(globalThis, 'fetch', () => Promise.resolve(new Response(TEST_CERTIFICATE)));
}

const mail = { messageId: 'ses-msg-1' };

test('webhook maps the events of SES', async () => {
    const adapter = new SESAdapter(config());
    const map = (message: Record<string, unknown>) => adapter.webhook(notification(message));

    assert.deepEqual(await map({ eventType: 'Delivery', mail }), { messageId: 'ses-msg-1', status: 'DELIVERED' });
    assert.deepEqual(await map({ notificationType: 'Delivery', mail }), {
        messageId: 'ses-msg-1',
        status: 'DELIVERED'
    });
    assert.deepEqual(
        await map({
            eventType: 'Bounce',
            mail,
            bounce: { bounceType: 'Permanent', bouncedRecipients: [{ diagnosticCode: '550 no user' }] }
        }),
        { messageId: 'ses-msg-1', status: 'HARD-REJECT', reason: '550 no user' }
    );
    assert.deepEqual(await map({ eventType: 'Bounce', mail, bounce: { bounceType: 'Transient' } }), {
        messageId: 'ses-msg-1',
        status: 'SOFT-REJECT'
    });
    assert.deepEqual(await map({ eventType: 'Complaint', mail }), { messageId: 'ses-msg-1', status: 'COMPLAINED' });
    assert.deepEqual(await map({ eventType: 'Reject', mail, reject: { reason: 'Bad content' } }), {
        messageId: 'ses-msg-1',
        status: 'REJECTED',
        reason: 'Bad content'
    });
    assert.deepEqual(await map({ eventType: 'Open', mail }), { messageId: 'ses-msg-1', status: 'OPENED' });
    assert.deepEqual(await map({ eventType: 'Click', mail }), { messageId: 'ses-msg-1', status: 'CLICKED' });
});

test('webhook returns null for events it does not map', async () => {
    const adapter = new SESAdapter(config());
    assert.equal(await adapter.webhook(notification({ eventType: 'Send', mail })), null);
    assert.equal(await adapter.webhook(notification({ eventType: 'DeliveryDelay', mail })), null);
    assert.equal(await adapter.webhook(notification({ eventType: 'Delivery' })), null);
    assert.equal(await adapter.webhook(notification({ something: 'else' })), null);
    assert.equal(await adapter.webhook(notification({ eventType: 'Delivery', mail }, { Message: 'not json' })), null);
    assert.equal(await adapter.webhook({ hello: 'world' }), null);
    assert.equal(await adapter.webhook(undefined), null);
    assert.equal(await adapter.webhook('not json'), null);
});

test('a subscription confirmation is never opened', async () => {
    const fetchMock = mock.method(globalThis, 'fetch', () => Promise.resolve(new Response('')));
    const body = { Type: 'SubscriptionConfirmation', SubscribeURL: 'https://sns.us-east-1.amazonaws.com/?x=1' };
    assert.equal(await new SESAdapter(config()).webhook(body), null);
    assert.equal(fetchMock.mock.callCount(), 0);
});

test('without the switch, signatures are not checked', async () => {
    const fetchMock = mock.method(globalThis, 'fetch', () => Promise.resolve(new Response('')));
    const result = await new SESAdapter(config()).webhook(notification({ eventType: 'Delivery', mail }));
    assert.deepEqual(result, { messageId: 'ses-msg-1', status: 'DELIVERED' });
    assert.equal(fetchMock.mock.callCount(), 0);
});

test('a valid SNS signature is accepted (versions 1 and 2, string switch)', async () => {
    const fetchMock = mockCertificate();
    const adapter = new SESAdapter(config({ verifySnsSignature: 'true', snsTopicArn: TOPIC }));
    const message = { eventType: 'Delivery', mail };
    for (const version of ['2', '1'] as const) {
        const result = await adapter.webhook(sign(notification(message), version));
        assert.deepEqual(result, { messageId: 'ses-msg-1', status: 'DELIVERED' });
    }
    // A message with a subject signs one more field.
    const withSubject = await adapter.webhook(sign(notification(message, { Subject: 'Amazon SES' })));
    assert.deepEqual(withSubject, { messageId: 'ses-msg-1', status: 'DELIVERED' });
    const init = fetchMock.mock.calls[0]?.arguments[1] as RequestInit;
    assert.ok(init.signal instanceof AbortSignal);
});

test('a wrong, changed or missing SNS signature throws', async () => {
    mockCertificate();
    const adapter = new SESAdapter(config({ verifySnsSignature: true, snsTopicArn: TOPIC }));
    const signed = sign(notification({ eventType: 'Delivery', mail }));

    const tampered = { ...signed, Message: JSON.stringify({ eventType: 'Complaint', mail }) };
    await assert.rejects(adapter.webhook(tampered), /signature does not match/);
    await assert.rejects(adapter.webhook({ ...signed, Signature: 'AAAA' }), /Invalid SNS message/);
    const unsigned = { ...signed };
    delete unsigned.Signature;
    await assert.rejects(adapter.webhook(unsigned), /missing signature/);
});

test('a stale or future SNS timestamp throws', async () => {
    mockCertificate();
    const adapter = new SESAdapter(config({ verifySnsSignature: true, snsTopicArn: TOPIC }));
    const message = { eventType: 'Delivery', mail };
    const old = new Date(Date.now() - 48 * 3600_000).toISOString();
    const future = new Date(Date.now() + 3600_000).toISOString();
    await assert.rejects(adapter.webhook(sign(notification(message, { Timestamp: old }))), /timestamp/);
    await assert.rejects(adapter.webhook(sign(notification(message, { Timestamp: future }))), /timestamp/);
});

test('a certificate address that is not Amazon SNS is refused before any request', async () => {
    const fetchMock = mockCertificate();
    const adapter = new SESAdapter(config({ verifySnsSignature: true, snsTopicArn: TOPIC }));
    const message = { eventType: 'Delivery', mail };
    const bad = [
        'http://sns.us-east-1.amazonaws.com/cert.pem',
        'https://evil.example.com/cert.pem',
        'https://sns.us-east-1.amazonaws.com.evil.com/cert.pem',
        'https://sns.us-east-1.amazonaws.com@evil.com/cert.pem',
        'https://sns.us-east-1.amazonaws.com:8443/cert.pem',
        'https://sns.us-east-1.amazonaws.com/cert.txt',
        'not a url'
    ];
    for (const SigningCertURL of bad) {
        await assert.rejects(adapter.webhook(sign(notification(message, { SigningCertURL }))), /Invalid SNS message/);
    }
    assert.equal(fetchMock.mock.callCount(), 0);
});

test('a notification from another topic throws when a topic is set', async () => {
    mockCertificate();
    const adapter = new SESAdapter(config({ verifySnsSignature: true, snsTopicArn: TOPIC }));
    const other = sign(notification({ eventType: 'Delivery', mail }, { TopicArn: 'arn:aws:sns:us-east-1:1:other' }));
    await assert.rejects(adapter.webhook(other), /unexpected topic/);
});

test('a failed certificate download throws', async () => {
    mock.method(globalThis, 'fetch', () => Promise.resolve(new Response('', { status: 500 })));
    const adapter = new SESAdapter(config({ verifySnsSignature: true, snsTopicArn: TOPIC }));
    const body = sign(
        notification(
            { eventType: 'Delivery', mail },
            { SigningCertURL: 'https://sns.eu-west-1.amazonaws.com/other.pem' }
        )
    );
    await assert.rejects(adapter.webhook(body), /certificate/);
});

test('SNS verification without a topic is refused, because anybody can sign with their own topic', async () => {
    mockCertificate();
    const adapter = new SESAdapter(config({ verifySnsSignature: true }));
    await assert.rejects(adapter.webhook(sign(notification({ eventType: 'Delivery', mail }))), /topic ARN/);
});

test('a line break in a header, an address or a file name is refused, so no header can be added', async () => {
    const adapter = new SESAdapter(config());
    const attachments = [{ filename: 'a.txt', content: 'x' }];
    const attacks: Record<string, unknown>[] = [
        { attachments, headers: { 'X-A': 'ok\r\nBcc: spy@example.com' } },
        { attachments, headers: { 'X-A\r\nBcc': 'spy@example.com' } },
        { attachments, cc: 'a@example.com\r\nBcc: spy@example.com' },
        { attachments: [{ filename: 'a.png', content: 'x', cid: 'c>\r\nBcc: spy@example.com' }] }
    ];
    for (const data of attacks) {
        const result = await adapter.sendMail({ ...params, data });
        assert.equal(result.success, false, JSON.stringify(data));
        assert.equal(result.isTemporary, false);
        assert.equal(ses.calls().length, 0, `reached SES: ${JSON.stringify(data)}`);
    }
});

test('a line break in a file name is cleaned, so it cannot add a header', async () => {
    ses.on(SendEmailCommand).resolves({ MessageId: 'msg-4' });
    const data = { attachments: [{ filename: 'a\r\nBcc: spy@example.com.txt', content: 'x' }] };
    assert.equal((await new SESAdapter(config()).sendMail({ ...params, data })).success, true);
    const raw = (sentInput().Content as { Raw: { Data: Buffer } }).Raw.Data.toString();
    assert.doesNotMatch(raw, /\r\nBcc:/);
});

test('an attachment that is too large is refused, and redirects are not followed', async () => {
    const adapter = new SESAdapter(config());
    const data = { attachments: [{ filename: 'big', path: 'https://files.example.com/big' }] };

    const declared = mock.method(globalThis, 'fetch', () =>
        Promise.resolve(new Response('x', { headers: { 'content-length': String(50 * 1024 * 1024) } }))
    );
    const refused = await adapter.sendMail({ ...params, data });
    assert.equal(refused.success, false);
    assert.equal(refused.isTemporary, false);
    assert.equal((declared.mock.calls[0]?.arguments[1] as RequestInit).redirect, 'error');

    mock.restoreAll();
    mock.method(globalThis, 'fetch', () => Promise.resolve(new Response(Buffer.alloc(11 * 1024 * 1024))));
    assert.equal((await adapter.sendMail({ ...params, data })).success, false);
    assert.equal(ses.calls().length, 0);
});
