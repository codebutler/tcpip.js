import { afterEach, expect, test } from 'vitest';
import { createStack } from './stack.js';
import type { NetworkStack, TcpConnection } from './types.js';

const HOST = '127.0.0.1';
/** Loopback takes what is sent there, and nobody answers. */
const NOBODY = '127.0.0.2';
const PORT = 2080;
/** What the stack holds at once. */
const CONNECTIONS = 256;

const settled = <T>(operation: Promise<T>) =>
  operation.then(
    (value) => ({ value, error: undefined }),
    (error) => ({ value: undefined, error })
  );

const stacks: NetworkStack[] = [];
async function newStack() {
  const stack = await createStack();
  stacks.push(stack);
  return stack;
}
afterEach(async () => {
  await Promise.all(stacks.splice(0).map((stack) => stack.dispose()));
});

/** Attempts nobody answers, and a way to give each up. */
async function attempts(stack: NetworkStack, count: number) {
  const made = Array.from({ length: count }, () => {
    const giveUp = new AbortController();
    const { signal } = giveUp;
    const outcome = settled(
      stack.tcp.connect({ host: NOBODY, port: PORT, signal })
    );
    return { giveUp, outcome };
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  return made;
}

/** Sends `length` bytes from one end to the other. */
async function transfer(
  from: TcpConnection,
  to: TcpConnection,
  length: number
) {
  const writer = from.writable.getWriter();
  const sending = writer.write(new Uint8Array(length));
  let received = 0;
  for await (const chunk of to) {
    received += chunk.length;
    if (received >= length) break;
  }
  await sending;
  return received;
}

test('attempts nobody answers take no room from other connections', async () => {
  const stack = await newStack();
  const listener = await stack.tcp.listen({ host: HOST, port: PORT });
  const accepting = listener[Symbol.asyncIterator]().next();
  await attempts(stack, 200);

  const client = await stack.tcp.connect({ host: HOST, port: PORT });
  const server: TcpConnection = (await accepting).value;
  expect(await transfer(client, server, 50_000)).toBe(50_000);
});

test('a full stack says so, and an attempt given up makes room at once', async () => {
  const stack = await newStack();
  await stack.tcp.listen({ host: HOST, port: PORT });
  const waiting = await attempts(stack, CONNECTIONS);
  const connect = () => stack.tcp.connect({ host: HOST, port: PORT });
  await expect(connect()).rejects.toMatchObject({ code: 'ENOBUFS' });

  // Room for both ends of one
  const reason = new Error('enough');
  for (const { giveUp, outcome } of waiting.slice(0, 2)) {
    giveUp.abort(reason);
    expect((await outcome).error).toBe(reason);
  }
  await (await connect()).close();
});

test('an attempt given up before it began is not made', async () => {
  const stack = await newStack();
  const reason = new Error('never mind');
  await expect(
    stack.tcp.connect({
      host: NOBODY,
      port: PORT,
      signal: AbortSignal.abort(reason),
    })
  ).rejects.toBe(reason);
});

test('a signal that comes after the connection leaves it alone', async () => {
  const stack = await newStack();
  const listener = await stack.tcp.listen({ host: HOST, port: PORT });
  const accepting = listener[Symbol.asyncIterator]().next();
  const giveUp = new AbortController();
  const client = await stack.tcp.connect({
    host: HOST,
    port: PORT,
    signal: giveUp.signal,
  });
  giveUp.abort();
  const server: TcpConnection = (await accepting).value;
  expect(await transfer(client, server, 100)).toBe(100);
});
