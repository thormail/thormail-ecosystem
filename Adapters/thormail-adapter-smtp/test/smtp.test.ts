import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { dirname } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { simpleParser, type ParsedMail } from 'mailparser';
import { SMTPServer } from 'smtp-server';
import { assertAdapterContract } from '@thormail/tooling/contract';
import SMTPAdapter, { type SmtpConfig } from '../src/index.ts';

const PACKAGE = dirname(dirname(fileURLToPath(import.meta.url)));
const USER = 'robot';
const PASSWORD = 'secret';

/** What the invented server does with the next message. */
let rejectRecipientWith: number | undefined;
const received: ParsedMail[] = [];

const server = new SMTPServer({
    authOptional: false,
    disabledCommands: ['STARTTLS'],
    allowInsecureAuth: true,
    onAuth(auth, _session, callback) {
        if (auth.username === USER && auth.password === PASSWORD) callback(null, { user: USER });
        else callback(Object.assign(new Error('Invalid login'), { responseCode: 535 }));
    },
    onRcptTo(_address, _session, callback) {
        if (rejectRecipientWith === undefined) callback();
        else callback(Object.assign(new Error('Recipient refused'), { responseCode: rejectRecipientWith }));
    },
    onData(stream, _session, callback) {
        simpleParser(stream)
            .then((mail) => {
                received.push(mail);
                callback();
            })
            .catch(callback);
    }
});

let port = 0;

before(async () => {
    await new Promise<void>((resolve) => {
        server.listen(0, '127.0.0.1', resolve);
    });
    port = (server.server.address() as AddressInfo).port;
});

after(async () => {
    await new Promise<void>((resolve) => {
        server.close(resolve);
    });
});

function config(extra: Partial<SmtpConfig> = {}): SmtpConfig {
    return {
        host: '127.0.0.1',
        port,
        secure: false,
        auth_user: USER,
        auth_pass: PASSWORD,
        fromEmail: 'sender@example.com',
        fromName: 'Example Sender',
        ...extra
    };
}

const MESSAGE = { to: 'person@example.com', subject: 'Hello', body: '<p>Hi</p>', data: {}, idempotencyKey: 'job-1' };

test('the package follows the adapter contract', async () => {
    await assertAdapterContract(PACKAGE, config());
});

test('creating the adapter does not use the network', () => {
    assert.doesNotThrow(() => new SMTPAdapter({ ...config(), host: 'no-such-host.invalid', port: 1 }));
});

test('sends a message with the sender, the HTML and the custom headers', async () => {
    received.length = 0;
    const adapter = new SMTPAdapter(config({ customHeaders: [{ key: 'X-Team', value: 'billing' }] }));

    const result = await adapter.sendMail({ ...MESSAGE, data: { text: 'Hi', headers: { 'X-Order': '42' } } });

    assert.equal(result.success, true);
    assert.equal(typeof result.id, 'string');
    const mail = received.at(-1);
    assert.ok(mail);
    assert.equal(mail.subject, 'Hello');
    assert.equal(mail.html, '<p>Hi</p>');
    assert.equal(mail.text?.trim(), 'Hi');
    assert.equal(mail.from?.text, '"Example Sender" <sender@example.com>');
    // Headers of the configuration and of the message are both sent.
    assert.equal(mail.headers.get('x-team'), 'billing');
    assert.equal(mail.headers.get('x-order'), '42');
});

test('custom headers can be an object or JSON text', async () => {
    received.length = 0;
    await new SMTPAdapter(config({ customHeaders: { 'X-A': '1' } })).sendMail(MESSAGE);
    await new SMTPAdapter(config({ customHeaders: '{"X-B":"2"}' })).sendMail(MESSAGE);
    assert.equal(received.at(0)?.headers.get('x-a'), '1');
    assert.equal(received.at(1)?.headers.get('x-b'), '2');
});

test('a 4xx answer of the server is a temporary failure', async () => {
    rejectRecipientWith = 450;
    try {
        const result = await new SMTPAdapter(config()).sendMail(MESSAGE);
        assert.equal(result.success, false);
        assert.equal(result.isTemporary, true);
        assert.match(String(result.error), /Recipient refused/);
    } finally {
        rejectRecipientWith = undefined;
    }
});

test('a 5xx answer of the server is a permanent failure', async () => {
    rejectRecipientWith = 550;
    try {
        const result = await new SMTPAdapter(config()).sendMail(MESSAGE);
        assert.equal(result.success, false);
        assert.equal(result.isTemporary, false);
    } finally {
        rejectRecipientWith = undefined;
    }
});

test('a wrong password is a permanent failure', async () => {
    const result = await new SMTPAdapter(config({ auth_pass: 'wrong' })).sendMail(MESSAGE);
    assert.equal(result.success, false);
    assert.equal(result.isTemporary, false);
});

test('a server that cannot be reached is a temporary failure', async () => {
    const result = await new SMTPAdapter(config({ port: 1 })).sendMail(MESSAGE);
    assert.equal(result.success, false);
    assert.equal(result.isTemporary, true);
});

test('an attachment with a local path is refused before any connection', async () => {
    received.length = 0;
    const result = await new SMTPAdapter(config()).sendMail({
        ...MESSAGE,
        data: { attachments: [{ filename: 'passwd', path: '/etc/passwd' }] }
    });
    assert.equal(result.success, false);
    assert.equal(result.isTemporary, false);
    assert.equal(result.isLocalError, true);
    assert.equal(received.length, 0);
});

test('an attachment with a local href is refused too', async () => {
    const result = await new SMTPAdapter(config()).sendMail({
        ...MESSAGE,
        data: { attachments: [{ filename: 'x', href: 'file:///etc/passwd' }] }
    });
    assert.equal(result.isLocalError, true);
});

test('validateConfig connects and tells if the login works', async () => {
    assert.deepEqual(await new SMTPAdapter(config()).validateConfig(), {
        success: true,
        message: 'Successfully connected to SMTP server.',
        canValidate: true
    });
    const wrong = await new SMTPAdapter(config({ auth_pass: 'wrong' })).validateConfig();
    assert.equal(wrong.success, false);
    assert.equal(wrong.canValidate, true);
});

test('healthCheck says if the server answers', async () => {
    assert.equal(await new SMTPAdapter(config()).healthCheck(), 'HEALTHY');
    assert.equal(await new SMTPAdapter(config({ port: 1 })).healthCheck(), 'UNHEALTHY');
});

test('webhooks are not supported', async () => {
    assert.equal(await new SMTPAdapter(config()).webhook(), null);
});
