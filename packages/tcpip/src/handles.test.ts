import { createDns } from '@tcpip/dns';
import { afterEach, expect, test } from 'vitest';
import { createStack } from './stack.js';
import type {
  NetworkStack,
  TcpConnection,
  TcpListener,
  UdpDatagram,
} from './types.js';

const HOST = '127.0.0.1';
const text = (data: Uint8Array) => new TextDecoder().decode(data);
const bytes = (value: string) => new TextEncoder().encode(value);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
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

/** Connects to a listener, and returns both ends. */
async function connect(
  stack: NetworkStack,
  listener: TcpListener,
  port: number
) {
  const accepting = listener[Symbol.asyncIterator]().next();
  const client = await stack.tcp.connect({ host: HOST, port });
  const server: TcpConnection = (await accepting).value;
  return { client, server };
}

/** Everything the other end sends until it is done, or until it fails. */
async function readAll(connection: TcpConnection) {
  let received = '';
  const reader = connection.readable.getReader();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return { received, error: undefined };
      received += text(value);
    }
  } catch (error) {
    return { received, error };
  }
}

/** Has `server` close with data it never read, which resets the connection. */
async function reset(client: TcpConnection, server: TcpConnection) {
  const writer = client.writable.getWriter();
  for (let i = 0; i < 3; i++) await writer.write(new Uint8Array(1448));
  writer.releaseLock();
  await sleep(50);
  await server.close();
  await sleep(50);
}

test('a refused connection says so', async () => {
  const stack = await newStack();
  await expect(
    stack.tcp.connect({ host: HOST, port: 2001 })
  ).rejects.toMatchObject({ code: 'ECONNREFUSED' });
});

test('a refused connection does not get the next one', async () => {
  const stack = await newStack();
  const listener = await stack.tcp.listen({ port: 2080 });
  const refused = settled(stack.tcp.connect({ host: HOST, port: 2001 }));
  await sleep(50);

  const { client, server } = await connect(stack, listener, 2080);
  const outcome = await Promise.race([refused, sleep(50)]);
  expect(outcome).toMatchObject({ error: { code: 'ECONNREFUSED' } });

  const writer = client.writable.getWriter();
  await writer.write(bytes('hello'));
  await writer.close();
  expect(await readAll(server)).toEqual({ received: 'hello' });
});

test('a connection nobody answers ends, and does not get the next one', async () => {
  const stack = await newStack();
  const listener = await stack.tcp.listen({ port: 2080 });
  const lost = await settled(
    stack.tcp.connect({ host: '127.0.0.2', port: 2080 })
  );
  expect(lost.error).toMatchObject({ code: 'ETIMEDOUT' });

  const { client, server } = await connect(stack, listener, 2080);
  await client.close();
  await server.close();
}, 40_000);

test('a reset connection ends, after what it had received', async () => {
  const stack = await newStack();
  const listener = await stack.tcp.listen({ port: 2080 });
  const { client, server } = await connect(stack, listener, 2080);
  const writer = server.writable.getWriter();
  await writer.write(bytes('goodbye'));
  writer.releaseLock();
  await reset(client, server);

  await expect(
    client.writable.getWriter().write(bytes('late'))
  ).rejects.toMatchObject({ code: 'ECONNRESET' });
  expect(await readAll(client)).toMatchObject({
    received: 'goodbye',
    error: { code: 'ECONNRESET' },
  });
});

test('a reset connection cannot write into, or close, the next one', async () => {
  const stack = await newStack();
  const listener = await stack.tcp.listen({ port: 2080 });
  const old = await connect(stack, listener, 2080);
  await reset(old.client, old.server);

  const { client, server } = await connect(stack, listener, 2080);
  for (const end of [old.client, old.server]) {
    await settled(end.writable.getWriter().write(bytes('stray')));
    await end.close();
  }
  await sleep(50);

  const writer = client.writable.getWriter();
  await writer.write(bytes('its own'));
  await writer.close();
  expect(await readAll(server)).toEqual({ received: 'its own' });
});

test('a closed connection cannot write into the next one', async () => {
  const stack = await newStack();
  const listener = await stack.tcp.listen({ port: 2080 });
  const old = await connect(stack, listener, 2080);
  await old.client.close();
  await old.server.close();
  await sleep(50);

  const { client, server } = await connect(stack, listener, 2080);
  await old.client.close();
  await old.server.close();
  const writer = client.writable.getWriter();
  await writer.write(bytes('its own'));
  await writer.close();
  expect(await readAll(server)).toEqual({ received: 'its own' });
});

test('a write that waits for room ends with its connection', async () => {
  const stack = await newStack();
  const listener = await stack.tcp.listen({ port: 2080 });
  const { client, server } = await connect(stack, listener, 2080);
  const writing = settled(
    client.writable.getWriter().write(new Uint8Array(100_000))
  );
  await sleep(50);
  await server.close();
  expect((await writing).error).toMatchObject({ code: 'ECONNRESET' });
});

test('a UDP socket closed while it looks a name up sends nothing', async () => {
  const stack = await newStack();
  let answer!: () => void;
  let asked!: () => void;
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const question = new Promise<void>((resolve) => {
    asked = resolve;
  });
  const dns = await createDns(stack.udp);
  await dns.serve({
    request: async ({ type }) => {
      asked();
      await answered;
      return type === 'A' ? { type, ip: HOST, ttl: 60 } : undefined;
    },
  });
  const receiver = await stack.udp.open({ port: 9 });
  const heard: UdpDatagram[] = [];
  void (async () => {
    for await (const datagram of receiver) heard.push(datagram);
  })().catch(() => {});

  const old = await stack.udp.open();
  const sending = settled(
    old.writable
      .getWriter()
      .write({ host: 'later.test', port: 9, data: bytes('stray') })
  );
  await question;
  await old.close();
  const next = await stack.udp.open();
  answer();
  expect((await sending).error).toBeInstanceOf(Error);

  const writer = next.writable.getWriter();
  await writer.write({ host: HOST, port: 9, data: bytes('its own') });
  await sleep(50);
  expect(heard.map(({ data }) => text(data))).toEqual(['its own']);
});
