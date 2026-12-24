import { afterEach, expect, test } from 'vitest';
import { createStack } from './stack.js';
import type { NetworkStack, TcpConnection } from './types.js';

const HOST = '127.0.0.1';
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const failure = (operation: Promise<unknown>) =>
  operation.then(
    () => undefined,
    (error) => error
  );

let stack: NetworkStack | undefined;
afterEach(() => stack?.dispose());

async function connected() {
  stack = await createStack();
  const listener = await stack.tcp.listen({ port: 2080 });
  const accepting = listener[Symbol.asyncIterator]().next();
  const client = await stack.tcp.connect({ host: HOST, port: 2080 });
  const server: TcpConnection = (await accepting).value;
  return { client, server };
}

test('a connection with a write nobody reads can be broken off', async () => {
  const { client, server } = await connected();
  const writer = server.writable.getWriter();
  const writing = failure(writer.write(new Uint8Array(1_000_000)));
  const reading = failure(server.readable.getReader().read());
  await sleep(50);

  server.abort();
  expect(await writing).toMatchObject({ code: 'ECONNABORTED' });
  expect(await reading).toMatchObject({ code: 'ECONNABORTED' });

  // The other end reads what came before, and hears why there is no more
  const reader = client.readable.getReader();
  let received = 0;
  const error = await failure(
    (async () => {
      while (true) {
        const { value, done } = await reader.read();
        if (done) return;
        received += value.length;
      }
    })()
  );
  expect(error).toMatchObject({ code: 'ECONNRESET' });
  expect(received).toBeGreaterThan(0);
  expect(received).toBeLessThan(1_000_000);
});

test('a closed connection whose last data nobody reads can be broken off', async () => {
  const { client, server } = await connected();
  // More than the other end takes unread, so that some of it waits here
  const writer = server.writable.getWriter();
  const writing = failure(writer.write(new Uint8Array(1_000_000)));
  await sleep(50);
  await server.close();
  expect(await writing).toBeInstanceOf(Error);

  server.abort();

  const reader = client.readable.getReader();
  const error = await failure(
    (async () => {
      while (!(await reader.read()).done);
    })()
  );
  expect(error).toMatchObject({ code: 'ECONNRESET' });
});

test('breaking off a connection that is gone does nothing', async () => {
  const { client, server } = await connected();
  await client.close();
  client.abort();
  server.abort();
  server.abort();
  await server.close();
});
