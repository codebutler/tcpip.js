import { afterEach, expect, test } from 'vitest';
import { createStack } from './stack.js';
import type { NetworkStack, TcpConnection, TcpListener } from './types.js';

const HOST = '127.0.0.1';
const PORT = 3000;

const stacks: NetworkStack[] = [];
async function newStack() {
  const stack = await createStack();
  stacks.push(stack);
  return stack;
}
afterEach(async () => {
  await Promise.all(stacks.splice(0).map((stack) => stack.dispose()));
});

const listen = (stack: NetworkStack, port = PORT) => stack.tcp.listen({ port });
const connect = (stack: NetworkStack, port = PORT) =>
  stack.tcp.connect({ host: HOST, port });

/** A connection through `listener`, and both its ends. */
async function accepted(stack: NetworkStack, listener: TcpListener) {
  const accepting = listener[Symbol.asyncIterator]().next();
  const client = await connect(stack);
  const server: TcpConnection = (await accepting).value;
  return { client, server };
}

/** Sends one byte from one end to the other. */
async function send(from: TcpConnection, to: TcpConnection, byte: number) {
  const writer = from.writable.getWriter();
  await writer.write(Uint8Array.of(byte));
  writer.releaseLock();
  const reader = to.readable.getReader();
  const { value } = await reader.read();
  reader.releaseLock();
  return value;
}

test('a listener that is closed ends its loop and refuses connections', async () => {
  const stack = await newStack();
  const listener = await listen(stack);
  const next = listener[Symbol.asyncIterator]().next();
  await listener.close();
  await listener.close();
  expect((await next).done).toBe(true);
  await expect(connect(stack)).rejects.toMatchObject({ code: 'ECONNREFUSED' });
});

test('its port can be listened on again beside its connections', async () => {
  const stack = await newStack();
  const first = await listen(stack);
  const old = await accepted(stack, first);
  await first.close();
  expect(await send(old.client, old.server, 1)).toEqual(Uint8Array.of(1));

  const second = await listen(stack);
  const fresh = await accepted(stack, second);
  expect(await send(old.server, old.client, 2)).toEqual(Uint8Array.of(2));
  expect(await send(fresh.client, fresh.server, 3)).toEqual(Uint8Array.of(3));

  // Also when this end closed first, which keeps the port for a while
  await old.server.close();
  await old.client.close();
  await second.close();
  await (await listen(stack)).close();
});

test('a connection nobody took is broken off', async () => {
  const stack = await newStack();
  const listener = await listen(stack);
  const client = await connect(stack);
  // It waits with the listener by now
  await new Promise((resolve) => setTimeout(resolve, 20));
  await listener.close();
  await expect(client.readable.getReader().read()).rejects.toMatchObject({
    code: 'ECONNRESET',
  });
});

test('a connection that comes as its listener closes is broken off', async () => {
  const stack = await newStack();
  const listener = await listen(stack);
  const connecting = connect(stack);
  await Promise.resolve();
  await listener.close();
  const outcome = await connecting
    .then(
      (client) => client.readable.getReader().read(),
      (error) => Promise.reject(error)
    )
    .catch((error) => error.code);
  expect(['ECONNRESET', 'ECONNREFUSED']).toContain(outcome);
});

test('two listeners cannot have one port', async () => {
  const stack = await newStack();
  const listener = await listen(stack);
  await expect(listen(stack)).rejects.toThrow('failed to create tcp listener');
  await expect(stack.tcp.listen({ host: HOST, port: PORT })).rejects.toThrow(
    'failed to create tcp listener'
  );
  await listener.close();
  await stack.tcp.listen({ host: HOST, port: PORT });
  await expect(listen(stack)).rejects.toThrow('failed to create tcp listener');
});

test('closed listeners and failed ones leave nothing behind', async () => {
  const stack = await newStack();
  // More than the stack holds at once
  for (let i = 0; i < 300; i++) await (await listen(stack)).close();
  const listener = await listen(stack);
  for (let i = 0; i < 300; i++) await expect(listen(stack)).rejects.toThrow();
  const { client, server } = await accepted(stack, listener);
  expect(await send(client, server, 4)).toEqual(Uint8Array.of(4));
});
