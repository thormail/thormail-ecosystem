import { readdirSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const API = process.env['THORMAIL_URL'] ?? 'http://backend:4000';
const MAILBOX = process.env['MAILPIT_URL'] ?? 'http://mailpit:8025';
const PACKS = process.env['PACKS'] ?? '/packs';

export const OWNER = { email: 'owner@example.com', password: process.env['OWNER_PASSWORD'] ?? '' };

/** The SMTP server of the tests: Mailpit keeps what it receives. */
export const SMTP = {
    host: 'mailpit',
    port: '1025',
    secure: 'false',
    auth_user: 'user',
    auth_pass: 'password',
    fromEmail: 'shop@example.com',
    fromName: 'Shop'
};

export const BASE_URL = API;

interface Answer {
    status: number;
    /** Each test checks the shape that it expects. */
    json: Record<string, unknown>;
}

export async function call(
    method: string,
    path: string,
    { body, headers }: { body?: unknown; headers?: Record<string, string> } = {}
): Promise<Answer> {
    const response = await fetch(API + path, {
        method,
        headers: { 'content-type': 'application/json', ...headers },
        signal: AbortSignal.timeout(120_000),
        ...(body !== undefined && { body: JSON.stringify(body) })
    });
    const text = await response.text();
    try {
        return { status: response.status, json: JSON.parse(text) as Record<string, unknown> };
    } catch {
        return { status: response.status, json: { text } };
    }
}

export async function until<Result>(
    what: string,
    check: () => Promise<Result>,
    timeoutMs = 60_000
): Promise<NonNullable<Result>> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const result = await check();
        if (result) return result;
        if (Date.now() > deadline) throw new Error(`It did not happen in time: ${what}`);
        await sleep(200);
    }
}

let session: Promise<string> | undefined;

/** The session of the first user. All the tests share it, because the login has a limit of attempts. */
async function signIn(): Promise<string> {
    // The backend answers its health check after the start, but the installation of an adapter restarts it.
    const { status, json } = await until('the login', async () => {
        try {
            const answer = await call('POST', '/api/auth/login', { body: OWNER });
            return answer.status === 200 ? answer : undefined;
        } catch {
            return undefined;
        }
    }).then((answer) => answer);
    if (status !== 200) throw new Error(`The login answered ${String(status)}`);
    return json['token'] as string;
}

const token = (): Promise<string> => (session ??= signIn());

async function request(
    session: string,
    method: string,
    path: string,
    body?: unknown
): Promise<Record<string, unknown>> {
    // ThorMail restarts after it installs an adapter, so a request can find it down for a moment.
    for (let attempt = 0; ; attempt++) {
        try {
            const { status, json } = await call(method, path, {
                body,
                headers: { authorization: `Bearer ${session}` }
            });
            if (status >= 400) throw new Error(`${method} ${path} answered ${String(status)}: ${JSON.stringify(json)}`);
            return json;
        } catch (error) {
            if (attempt >= 60 || !(error instanceof TypeError)) throw error;
            await sleep(1000);
        }
    }
}

/** A new workspace, so the tests do not share adapters, rules or messages. */
export async function createWorkspace(name: string) {
    const first = await token();
    const { id } = (await request(first, 'POST', '/api/workspace', { name })) as { id: string };
    const { token: workspaceToken } = (await request(first, 'POST', '/api/workspace/switch', {
        workspaceId: id
    })) as { token: string };
    const { api_key: apiKey } = (await request(workspaceToken, 'GET', `/api/workspace/${id}`)) as { api_key: string };
    const keys = { 'x-workspace-id': id, 'x-api-key': apiKey };
    const status = async (jobId: string): Promise<Record<string, unknown>> =>
        (await call('GET', `/v1/status/${jobId}`, { headers: keys })).json;

    return {
        id,
        apiKey,
        /** What the dashboard does. It throws if the answer is an error. */
        manage: (method: string, path: string, body?: unknown) => request(workspaceToken, method, path, body),
        connect: (identifier: string, credentials: object, settings: object = {}) =>
            request(workspaceToken, 'POST', '/api/workspace/config', {
                identifier,
                credentials,
                priority: 1,
                ...settings
            }),
        /** What an application does. */
        send: (message: object, headers: Record<string, string> = {}) =>
            call('POST', '/v1/send', { body: message, headers: { ...keys, ...headers } }),
        sendBatch: (batch: object) => call('POST', '/v1/send-batch', { body: batch, headers: keys }),
        status,
        /** Waits until the message is not pending any more. */
        result: (jobId: string) =>
            until(`the end of the message ${jobId}`, async () => {
                const job = await status(jobId);
                return ['pending', 'processing'].includes(job['status'] as string) ? undefined : job;
            })
    };
}
export type TestWorkspace = Awaited<ReturnType<typeof createWorkspace>>;

/** The version of a package that `pnpm pack` made, from the name of its tarball. */
export function packedVersion(packageName: string): string {
    const prefix = `${packageName.replace('@', '').replace('/', '-')}-`;
    const file = readdirSync(PACKS).find((name) => name.startsWith(prefix) && /^\d/.test(name.slice(prefix.length)));
    if (!file) throw new Error(`${packageName} is not in ${PACKS}`);
    return file.slice(prefix.length).replace(/\.tgz$/, '');
}

/** Installs an adapter from the registry of the tests, as the dashboard does. @returns Its identifier. */
export async function install(packageName: string): Promise<string> {
    const first = await token();
    const version = packedVersion(packageName);
    const installed = async (): Promise<string | undefined> => {
        const { modules } = (await request(first, 'GET', '/api/modules/installed')) as {
            modules?: { packageName: string; adapterKey: string }[];
        };
        return modules?.find((adapter) => adapter.packageName === packageName)?.adapterKey;
    };
    // Another file of tests may have installed it already.
    const already = await installed();
    if (already) return already;
    const { analysis } = (await request(first, 'POST', '/api/modules/analyze', { packageName, version })) as {
        analysis: { tempPath: string };
    };
    await request(first, 'POST', '/api/modules/install-final', { packageName, tempPath: analysis.tempPath });
    return await until(`${packageName} installed`, installed);
}

export interface Mail {
    ID: string;
    Subject: string;
    From: { Name: string; Address: string };
    HTML: string;
}

/** What the mailbox has for an address. */
export async function inbox(address: string): Promise<Mail[]> {
    const search = await fetch(`${MAILBOX}/api/v1/search?query=${encodeURIComponent(`to:"${address}"`)}`);
    const { messages } = (await search.json()) as { messages: { ID: string }[] };
    return Promise.all(
        messages.map(async ({ ID }) => (await (await fetch(`${MAILBOX}/api/v1/message/${ID}`)).json()) as Mail)
    );
}

/** How many messages arrived with this subject. */
export async function countMail(subject: string): Promise<number> {
    const response = await fetch(
        `${MAILBOX}/api/v1/search?limit=1&query=${encodeURIComponent(`subject:"${subject}"`)}`
    );
    return ((await response.json()) as { messages_count: number }).messages_count;
}

export const firstMail = (address: string): Promise<Mail> =>
    until(`a message for ${address}`, async () => (await inbox(address))[0]);
