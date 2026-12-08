import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { Providers, type ReceivedRequest } from './providers.ts';
import { call, createWorkspace, firstMail, install, SMTP, type TestWorkspace, until } from './thormail.ts';

/**
 * Every adapter of this repository, packed as npm would and installed by ThorMail from a registry, as the dashboard does.
 * Then it is set up, it sends through an invented provider, and its notices are read.
 */

const providers = new Providers();
before(() => providers.start());
after(() => {
    providers.stop();
});

const WEBHOOK_SECRET = Buffer.from('a secret of the tests').toString('base64');

/** What a provider received, by path: `at(body, 'message.to.0.email')`. */
const at = (value: unknown, path: string): unknown =>
    path.split('.').reduce<unknown>((current, key) => (current as Record<string, unknown> | undefined)?.[key], value);

interface Notice {
    body: unknown;
    headers: Record<string, string>;
}

interface Case {
    name: string;
    type?: string;
    to?: string;
    config: Record<string, unknown>;
    /** The host of the invented provider. SMTP has Mailpit. */
    host?: string;
    success?: (id: string) => unknown;
    /** Where the recipient, the subject and the content are in its request. */
    read?: (request: ReceivedRequest) => unknown[];
    /** A failure that another provider can solve. */
    busy?: { status: number; body: unknown };
    /** A notice that says that the message was opened. The right headers are only in `signed`. */
    opened?: (id: string) => { signed: Notice; unsigned: Notice };
}

const CASES: Case[] = [
    { name: 'smtp', config: SMTP },
    {
        name: 'resend',
        host: 'api.resend.com',
        config: { apiKey: 'key', fromEmail: 'shop@example.com', webhookSigningSecret: `whsec_${WEBHOOK_SECRET}` },
        success: (id) => ({ id }),
        read: ({ body }) => [at(body, 'to.0'), at(body, 'subject'), at(body, 'html')],
        busy: { status: 429, body: { name: 'rate_limit_exceeded', message: 'Too many requests' } },
        opened(id) {
            const body = { type: 'email.opened', data: { email_id: id } };
            const time = String(Math.floor(Date.now() / 1000));
            const signature = createHmac('sha256', Buffer.from(WEBHOOK_SECRET, 'base64'))
                .update(`n-1.${time}.${JSON.stringify(body)}`)
                .digest('base64');
            return {
                signed: {
                    body,
                    headers: { 'svix-id': 'n-1', 'svix-timestamp': time, 'svix-signature': `v1,${signature}` }
                },
                unsigned: { body, headers: {} }
            };
        }
    },
    {
        name: 'mandrill-email',
        host: 'mandrillapp.com',
        config: { apiKey: 'key', fromEmail: 'shop@example.com' },
        success: (id) => [{ _id: id, status: 'sent' }],
        read: ({ body }) => [at(body, 'message.to.0.email'), at(body, 'message.subject'), at(body, 'message.html')],
        busy: { status: 500, body: { status: 'error', name: 'GeneralError', message: 'Try again' } },
        opened: (id) => {
            const notice = {
                body: { mandrill_events: JSON.stringify([{ event: 'open', msg: { _id: id } }]) },
                headers: {}
            };
            return { signed: notice, unsigned: notice };
        }
    },
    {
        name: 'onesignal',
        host: 'api.onesignal.com',
        config: {
            appId: 'app',
            apiKey: 'key',
            fromEmail: 'shop@example.com',
            webhookHeaderKey: 'X-Token',
            webhookHeaderValue: 'right'
        },
        success: (id) => ({ id }),
        read: ({ body }) => [at(body, 'email_to.0'), at(body, 'email_subject'), at(body, 'email_body')],
        busy: { status: 429, body: { errors: ['Too many requests'] } },
        opened: (id) => {
            const body = { kind: 'opened', message: { id } };
            return { signed: { body, headers: { 'x-token': 'right' } }, unsigned: { body, headers: {} } };
        }
    },
    {
        name: 'ses',
        host: 'ses.test',
        config: {
            region: 'us-east-1',
            accessKeyId: 'key',
            secretAccessKey: 'secret',
            fromEmail: 'shop@example.com',
            endpoint: 'https://ses.test'
        },
        success: (id) => ({ MessageId: id }),
        read: ({ body }) => [
            at(body, 'Destination.ToAddresses.0'),
            at(body, 'Content.Simple.Subject.Data'),
            at(body, 'Content.Simple.Body.Html.Data')
        ],
        busy: { status: 503, body: { message: 'Service unavailable' } }
    },
    {
        name: 'telegram',
        host: 'api.telegram.org',
        type: 'TELEGRAM',
        to: '12345',
        config: { botToken: '1:token' },
        success: (id) => ({ ok: true, result: { message_id: id } }),
        read: ({ body }) => [at(body, 'chat_id'), 'Hello', at(body, 'text')],
        busy: { status: 502, body: { ok: false, error_code: 502, description: 'Bad Gateway' } }
    },
    {
        name: 'generic-rest',
        host: 'rest.test',
        type: 'REST',
        config: { baseUrl: 'https://rest.test/send', method: 'POST', successStatus: '200' },
        success: (id) => ({ id }),
        read: ({ body }) => [at(body, 'to'), at(body, 'subject'), at(body, 'content')],
        busy: { status: 503, body: {} }
    }
];

for (const { name, type, to = `${name}@example.com`, config, host, success, read, busy, opened } of CASES) {
    describe(`thormail-adapter-${name}`, () => {
        let workspace: TestWorkspace;
        let identifier: string;
        const providerId = `${name}-message`;
        const message = { to, subject: 'Hello', body: '<b>Text {{n}}</b>', data: { n: 1 }, ...(type && { type }) };

        before(async () => {
            identifier = await install(`thormail-adapter-${name}`);
            workspace = await createWorkspace(name);
            await workspace.connect(identifier, config);
            if (host && success) providers.answers.set(host, () => ({ body: success(providerId) }));
        });

        test('sends a message with its content', async () => {
            const { status, json } = await workspace.send(message);
            assert.equal(status, 202, JSON.stringify(json));
            const result = await workspace.result(json['id'] as string);
            assert.equal(result['status'], 'success', JSON.stringify(result));
            if (!host) {
                assert.equal((await firstMail(to)).HTML.trim(), '<b>Text 1</b>');
                return;
            }
            assert.equal(at(result, 'response.id'), providerId);
            const request = providers.requests.findLast((received) => received.host === host);
            assert.ok(request && read);
            const [recipient, subject, body] = read(request);
            assert.deepEqual([String(recipient), subject], [to, 'Hello']);
            assert.match(String(body), /Text 1/);
        });

        test('a message without data is sent too', async () => {
            const { json } = await workspace.send({ to, subject: 'Hello', body: 'Text', ...(type && { type }) });
            assert.equal((await workspace.result(json['id'] as string))['status'], 'success');
        });

        if (opened) {
            test('its notices change the message, and the false ones do not', async () => {
                const { json } = await workspace.send({ ...message, subject: 'Notices' });
                await workspace.result(json['id'] as string);
                const address = `/api/v1/webhooks/${workspace.id}/${identifier}`;
                const { signed, unsigned } = opened(providerId);
                const isOpened = async (): Promise<boolean> =>
                    ((await workspace.manage('GET', '/api/queue/jobs'))['jobs'] as { status: string }[]).some(
                        (job) => job.status === 'opened'
                    );
                if (Object.keys(signed.headers).length > 0) {
                    // Without its proof, a notice is refused and changes nothing.
                    const answer = await call('POST', address, { body: unsigned.body, headers: unsigned.headers });
                    assert.ok(
                        answer.status === 400 || answer.status === 401 || answer.status === 403,
                        String(answer.status)
                    );
                    assert.equal(await isOpened(), false);
                }
                assert.equal((await call('POST', address, { body: signed.body, headers: signed.headers })).status, 200);
                await until('the opened message', isOpened);
            });
        }

        if (host && busy) {
            test('a busy provider is tried again later', async () => {
                providers.answers.set(host, () => busy);
                const { json } = await workspace.send({ ...message, subject: 'Busy' });
                const id = json['id'] as string;
                const tries = (): number =>
                    providers.requests.filter(
                        (request) => request.host === host && JSON.stringify(request.body).includes('Text 1')
                    ).length;
                const before = tries();
                await until(
                    'the first try',
                    async () => tries() > before || (await workspace.status(id))['status'] === 'failed'
                );
                await until(
                    'the wait for the next try',
                    async () => (await workspace.status(id))['status'] === 'pending'
                );
            });
        }
    });
}
