import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface RecordedRequest {
    method: string;
    path: string;
    headers: IncomingMessage['headers'];
    body: string;
}

export interface MockReply {
    status?: number;
    headers?: Record<string, string>;
    body?: unknown;
    /** Wait this long before answering, to test timeouts. */
    delayMs?: number;
}

export type MockHandler = (request: RecordedRequest) => MockReply | Promise<MockReply>;

export interface MockServer {
    /** Base address, such as `http://127.0.0.1:41234`. */
    readonly url: string;
    readonly requests: RecordedRequest[];
    /** Replaces the handler of the server, for the next requests. */
    reply(handler: MockHandler): void;
    close(): Promise<void>;
}

/** A provider invented for tests. It listens on a local port and records every request. Tests never reach a real provider. */
export async function startMockServer(handler: MockHandler = () => ({ status: 200, body: {} })): Promise<MockServer> {
    let current = handler;
    const requests: RecordedRequest[] = [];

    const server: Server = createServer((request: IncomingMessage, response: ServerResponse) => {
        const chunks: Buffer[] = [];
        request.on('data', (chunk: Buffer) => chunks.push(chunk));
        request.on('end', () => {
            const recorded: RecordedRequest = {
                method: request.method ?? 'GET',
                path: request.url ?? '/',
                headers: request.headers,
                body: Buffer.concat(chunks).toString('utf8')
            };
            requests.push(recorded);
            void Promise.resolve(current(recorded)).then(async (reply) => {
                if (reply.delayMs) await new Promise((resolve) => setTimeout(resolve, reply.delayMs));
                const body =
                    reply.body === undefined
                        ? ''
                        : typeof reply.body === 'string'
                          ? reply.body
                          : JSON.stringify(reply.body);
                response.writeHead(reply.status ?? 200, { 'Content-Type': 'application/json', ...reply.headers });
                response.end(body);
            });
        });
    });

    await new Promise<void>((resolve) => {
        server.listen(0, '127.0.0.1', resolve);
    });
    const { port } = server.address() as AddressInfo;

    return {
        url: `http://127.0.0.1:${String(port)}`,
        requests,
        reply: (next) => {
            current = next;
        },
        close: () =>
            new Promise<void>((resolve, reject) => {
                server.closeAllConnections();
                server.close((error) => {
                    if (error) reject(error);
                    else resolve();
                });
            })
    };
}
