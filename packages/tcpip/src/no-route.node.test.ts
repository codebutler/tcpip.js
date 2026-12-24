import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createStack } from './stack.js';
import type { NetworkStack, RouteHandle } from './types.js';

// Not over IPv6: without a route, lwIP takes the interface that has the address
// a packet comes from.
const SERVER = '10.0.1.1';
const CLIENT = '10.0.2.2';
const DATA = new Uint8Array([1, 2, 3]);

const stacks: NetworkStack[] = [];
beforeEach(() => {
  // The clock of the stack and of its loop. It runs by itself, and can be put on.
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'performance'],
    shouldAdvanceTime: true,
  });
});
afterEach(async () => {
  await Promise.all(stacks.splice(0).map((stack) => stack.dispose()));
  vi.useRealTimers();
});

const MINUTE = 60_000;
/** Lets what the stacks have for each other through. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

async function machine(address: string) {
  const stack = await createStack();
  stacks.push(stack);
  const tun = await stack.interfaces.createTun({});
  await tun.addAddress(`${address}/32`);
  const others = () =>
    stack.routes.add({ destination: '10.0.0.0/8', via: tun });
  return { stack, tun, others, route: others() as RouteHandle };
}

async function connected() {
  const server = await machine(SERVER);
  const client = await machine(CLIENT);
  const join = (from: typeof server, to: typeof server) => {
    from.tun.readable.pipeTo(to.tun.writable).catch(() => {});
  };
  join(server, client);
  join(client, server);
  const listener = await server.stack.tcp.listen({ port: 80 });
  const accepting = listener[Symbol.asyncIterator]().next();
  const here = await client.stack.tcp.connect({ host: SERVER, port: 80 });
  const there = (await accepting).value;
  await settle();
  return { client, here, there };
}

test('a connection without a route fails in the end', async () => {
  const { client, here } = await connected();
  client.route.dispose();
  const reading = here.readable
    .getReader()
    .read()
    .catch((error) => error);
  await here.writable.getWriter().write(DATA);

  vi.advanceTimersByTime(60 * MINUTE);
  expect(await Promise.race([reading, settle()])).toMatchObject({
    code: 'ECONNABORTED',
  });
});

test('what was written without a route goes out once there is one', async () => {
  const { client, here, there } = await connected();
  client.route.dispose();
  const arriving = there.readable.getReader().read();
  await here.writable.getWriter().write(DATA);
  vi.advanceTimersByTime(MINUTE / 2);
  expect(await Promise.race([arriving, settle()])).toBeUndefined();

  client.others();
  vi.advanceTimersByTime(2 * MINUTE);
  expect((await arriving).value).toStrictEqual(DATA);
});
