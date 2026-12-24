import { afterEach, expect, test } from 'vitest';
import { createStack } from './stack.js';
import type { NetworkStack, TcpConnection, TcpListener } from './types.js';

const PORT = 3000;
const ANSWER = 100_000;

const stacks: NetworkStack[] = [];
afterEach(async () => {
  await Promise.all(stacks.splice(0).map((stack) => stack.dispose()));
});

async function listening() {
  const stack = await createStack();
  stacks.push(stack);
  return { stack, listener: await stack.tcp.listen({ port: PORT }) };
}

/** A connection through `listener`, and both its ends. */
async function connected(stack: NetworkStack, listener: TcpListener) {
  const accepting = listener[Symbol.asyncIterator]().next();
  const client = await stack.tcp.connect({ host: '127.0.0.1', port: PORT });
  const server: TcpConnection = (await accepting).value;
  return { client, server };
}

/** How many bytes come until the other end is done. */
async function countAll(reader: ReadableStreamDefaultReader<Uint8Array>) {
  let received = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) return received;
    received += value.length;
  }
}

test('an end that is done sending still gets an answer that is on its way', async () => {
  const { stack, listener } = await listening();
  const { client, server } = await connected(stack, listener);

  // Several writes, so that some have not begun when the other end is done
  const writer = server.writable.getWriter();
  const writes: Promise<void>[] = [];
  for (let sent = 0; sent < ANSWER; sent += 10_000) {
    writes.push(writer.write(new Uint8Array(10_000)));
  }
  const sending = Promise.all([...writes, writer.close()]);
  const done = countAll(server.readable.getReader());

  const reader = client.readable.getReader();
  const first = await reader.read();
  await client.writable.close();
  expect(await done).toBe(0);
  expect(first.value!.length + (await countAll(reader))).toBe(ANSWER);
  await sending;
});

test('an end that is done sending gets an answer that begins after that', async () => {
  const { stack, listener } = await listening();
  const { client, server } = await connected(stack, listener);

  const asking = client.writable.getWriter();
  await asking.write(new Uint8Array(3));
  await asking.close();
  expect(await countAll(server.readable.getReader())).toBe(3);

  const answering = server.writable.getWriter();
  const sending = answering
    .write(new Uint8Array(ANSWER))
    .then(() => answering.close());
  expect(await countAll(client.readable.getReader())).toBe(ANSWER);
  await sending;
});

test('what comes in can be piped back until the other end is done', async () => {
  const { stack, listener } = await listening();
  const { client, server } = await connected(stack, listener);

  const echoing = server.readable.pipeTo(server.writable);
  const writer = client.writable.getWriter();
  const sending = writer
    .write(new Uint8Array(ANSWER))
    .then(() => writer.close());
  expect(await countAll(client.readable.getReader())).toBe(ANSWER);
  await Promise.all([sending, echoing]);
});

test('writing to an end that has closed altogether fails', async () => {
  const { stack, listener } = await listening();
  const { client, server } = await connected(stack, listener);

  await client.close();
  expect(await countAll(server.readable.getReader())).toBe(0);
  const writer = server.writable.getWriter();
  await expect(writer.write(new Uint8Array(ANSWER))).rejects.toThrow();
});

test('connections whose ends were done one after the other are gone', async () => {
  const { stack, listener } = await listening();

  // More than the stack holds at a time
  for (let i = 0; i < 300; i++) {
    const { client, server } = await connected(stack, listener);
    await client.writable.close();
    expect(await countAll(server.readable.getReader())).toBe(0);
    await server.writable.close();
    expect(await countAll(client.readable.getReader())).toBe(0);
  }
}, 30_000);
