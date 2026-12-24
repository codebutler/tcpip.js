import { afterEach, expect, test } from 'vitest';
import { createStack } from './stack.js';
import type { NetworkStack, TcpConnection } from './types.js';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Bytes that differ from their neighbors and from the packets around them. */
const pattern = (length: number) =>
  Uint8Array.from({ length }, (_, i) => (i * 31 + (i >> 8) * 7) & 0xff);

const stacks: NetworkStack[] = [];
async function newStack() {
  const stack = await createStack();
  stacks.push(stack);
  return stack;
}
afterEach(async () => {
  await Promise.all(stacks.splice(0).map((stack) => stack.dispose()));
});

/** Everything `connection` receives until the other end is done. */
async function everything(connection: TcpConnection) {
  const chunks: number[] = [];
  const reader = connection.readable.getReader();
  while (true) {
    const { value, done } = await reader.read();
    if (done) return Uint8Array.from(chunks);
    for (const byte of value) chunks.push(byte);
  }
}

/**
 * A connection between two stacks. The first reaches the second by one route,
 * which can be taken away: lwIP then takes bytes it cannot send yet.
 * `onData` hears of each packet with data before it goes over.
 */
async function connected(onData: () => void = () => {}) {
  const first = await newStack();
  const second = await newStack();
  const near = await first.interfaces.createTun({ ip: '192.168.7.1/32' });
  const far = await second.interfaces.createTun({ ip: '192.168.7.2/24' });
  const watch = new TransformStream<Uint8Array, Uint8Array>({
    transform(packet, controller) {
      if (packet.length > 200) onData();
      controller.enqueue(packet);
    },
  });
  // Both end with their stacks
  near.readable
    .pipeThrough(watch)
    .pipeTo(far.writable)
    .catch(() => {});
  far.readable.pipeTo(near.writable).catch(() => {});

  const addRoute = () =>
    first.routes.add({ destination: '192.168.7.2/32', via: near });
  let route = addRoute();
  const listener = await second.tcp.listen({ port: 5000 });
  const accepting = listener[Symbol.asyncIterator]().next();
  const client = await first.tcp.connect({ host: '192.168.7.2', port: 5000 });
  const server: TcpConnection = (await accepting).value;
  return {
    client,
    server,
    takeRoute: () => route.dispose(),
    giveRoute: () => {
      route = addRoute();
    },
  };
}

test('bytes that could not be sent at once arrive once', async () => {
  const { client, server, takeRoute, giveRoute } = await connected();
  const data = pattern(3000);
  const received = everything(server);
  const writer = client.writable.getWriter();
  await writer.write(data.subarray(0, 1000));
  takeRoute();
  const rest = writer.write(data.subarray(1000));
  await sleep(50);
  giveRoute();
  await rest;
  await writer.close();
  expect(await received).toEqual(data);
});

test('a stream whose route goes again and again arrives whole, and once', async () => {
  let packets = 0;
  let gone = 0;
  const { client, server, takeRoute, giveRoute } = await connected(() => {
    if (++packets % 20 !== 10) return;
    gone++;
    takeRoute();
    setTimeout(giveRoute, 20);
  });
  const data = pattern(100_000);
  const received = everything(server);
  const writer = client.writable.getWriter();
  await writer.write(data);
  await writer.close();
  expect(await received).toEqual(data);
  expect(gone).toBeGreaterThan(1);
  // The last timer needs the stack
  await sleep(30);
}, 30_000);

test('a write as large as a 16-bit length can count arrives', async () => {
  const stack = await newStack();
  const listener = await stack.tcp.listen({ port: 5000 });
  const accepting = listener[Symbol.asyncIterator]().next();
  const client = await stack.tcp.connect({ host: '127.0.0.1', port: 5000 });
  const received = everything((await accepting).value);
  const data = pattern(65_536);
  const writer = client.writable.getWriter();
  await writer.write(data);
  await writer.close();
  expect(await received).toEqual(data);
});
