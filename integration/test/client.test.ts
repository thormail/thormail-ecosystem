import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';
import type { ThorMailClient as Client, ThorMailError as ClientError } from '../../Clients/js/thormail/src/index.ts';
import { BASE_URL, countMail, createWorkspace, install, SMTP, until } from './thormail.ts';

/** The client of this repository, as packed, against a real ThorMail. */

interface ClientModule {
    ThorMailClient: new (config: {
        baseUrl: string;
        workspaceId: string;
        apiKey: string;
        fetch?: typeof fetch;
    }) => Client;
    ThorMailError: typeof ClientError;
}

const { ThorMailClient, ThorMailError } = (await import(
    process.env['CLIENT_PATH'] ?? '/client/package/dist/esm/index.js'
)) as ClientModule;

describe('@thormail/client', () => {
    let client: Client;
    let workspaceId: string;
    let apiKey: string;

    before(async () => {
        const identifier = await install('thormail-adapter-smtp');
        const workspace = await createWorkspace('client');
        await workspace.connect(identifier, SMTP);
        workspaceId = workspace.id;
        apiKey = workspace.apiKey;
        client = new ThorMailClient({ baseUrl: BASE_URL, workspaceId, apiKey });
    });

    test('sends a message, waits for it and the mail arrives', async () => {
        assert.ok(await client.health());
        const { id, status } = await client.send({
            to: 'one@example.com',
            subject: 'Client single',
            body: '<p>Hi</p>'
        });
        assert.equal(status, 'accepted');
        assert.equal((await client.waitFor(id, { interval: 200, timeout: 30_000 })).status, 'success');
        assert.equal(await countMail('Client single'), 1);

        const both = await client.sendAndWait(
            { to: 'two@example.com', subject: 'Client both', body: 'x' },
            { interval: 200 }
        );
        assert.equal(both.job.status, 'success');
    });

    test('sendMany splits 230 messages in 3 requests, and all of them are delivered', async () => {
        const messages = Array.from({ length: 230 }, (_, index) => ({
            to: `m${String(index)}@example.com`,
            subject: 'Client many',
            body: 'x'
        }));
        const result = await client.sendMany(messages, { idempotencyKey: `many-${String(Date.now())}` });
        assert.deepEqual([result.count, result.batches, result.ids.length], [230, 3, 230]);
        await until('230 mails', async () => (await countMail('Client many')) === 230, 90_000);
    });

    test('the same key twice is a 409 with the first job', async () => {
        const key = `order-${String(Date.now())}`;
        const first = await client.send({
            to: 'dup@example.com',
            subject: 'Client dup',
            body: 'x',
            idempotencyKey: key
        });
        await assert.rejects(
            client.send({ to: 'dup@example.com', subject: 'Client dup', body: 'x', idempotencyKey: key }),
            (error: unknown) =>
                error instanceof ThorMailError && error.isDuplicate() && error.details?.['id'] === first.id
        );
    });

    test('an answer that is lost after the server saved the message is not a second message', async () => {
        let sends = 0;
        const flaky = new ThorMailClient({
            baseUrl: BASE_URL,
            workspaceId,
            apiKey,
            fetch: async (url, init) => {
                const response = await fetch(url, init);
                if (typeof url === 'string' && url.endsWith('/v1/send') && ++sends === 1)
                    throw new TypeError('connection lost');
                return response;
            }
        });
        const { id } = await flaky.send({ to: 'flaky@example.com', subject: 'Client flaky', body: 'x' });
        assert.equal(sends, 2);
        assert.equal((await client.waitFor(id, { interval: 200 })).status, 'success');
        assert.equal(await countMail('Client flaky'), 1);
    });

    test('a batch error says which message is invalid', async () => {
        await assert.rejects(
            client.sendBatch({
                emails: [
                    { to: 'ok@example.com', subject: 's', body: 'b' },
                    { to: 'not-an-email', subject: 's', body: 'b' }
                ]
            }),
            (error: unknown) =>
                error instanceof ThorMailError &&
                error.isValidationError() &&
                error.details?.['index'] === 1 &&
                error.details['recipient'] === 'not-an-email'
        );
    });

    test('a wrong key and an unknown job', async () => {
        await assert.rejects(
            new ThorMailClient({ baseUrl: BASE_URL, workspaceId, apiKey: 'wrong' }).send({
                to: 'a@example.com',
                subject: 's',
                body: 'b'
            }),
            (error: unknown) => error instanceof ThorMailError && error.isAuthError()
        );
        await assert.rejects(
            client.status('00000000-0000-0000-0000-000000000000'),
            (error: unknown) => error instanceof ThorMailError && error.isNotFound()
        );
    });
});
