import { type IPv4Cidr, calculateChecksum } from '@tcpip/wire';
import { afterEach, describe, expect, test } from 'vitest';
import { createStack } from './stack.js';
import type { NetworkStack, TcpConnection } from './types.js';

type Forward = (packet: Uint8Array) => Promise<void>;
/** What becomes of a packet on its way from the first stack to the second. */
type Wire = (packet: Uint8Array, forward: Forward) => Promise<void> | void;

const sleep = (ms: number) =>
  new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), ms));
/** Bytes that differ from their neighbors and from the packets around them. */
const pattern = (length: number) =>
  Uint8Array.from({ length }, (_, i) => (i * 31 + (i >> 8) * 7) & 0xff);

const stacks: NetworkStack[] = [];
afterEach(async () => {
  await Promise.all(stacks.splice(0).map((stack) => stack.dispose()));
});

type Kind = 'tun' | 'tap';
const createInterface = (stack: NetworkStack, kind: Kind, ip: IPv4Cidr) =>
  kind === 'tun'
    ? stack.interfaces.createTun({ ip })
    : stack.interfaces.createTap({ ip });
type Interface = Awaited<ReturnType<typeof createInterface>>;

async function newStack() {
  const stack = await createStack();
  stacks.push(stack);
  return stack;
}

/** Joins two interfaces; what leaves the first goes through `wire`. */
function join(a: Interface, b: Interface, wire?: Wire) {
  const run = async (
    from: ReadableStream<Uint8Array>,
    to: WritableStream<Uint8Array>,
    through: Wire = (packet, forward) => forward(packet)
  ) => {
    const reader = from.getReader();
    const writer = to.getWriter();
    while (true) {
      const { value, done } = await reader.read();
      if (done) return;
      await through(value, (packet) => writer.write(packet));
    }
  };
  // Both end with their stacks
  run(a.readable, b.writable, wire).catch(() => {});
  run(b.readable, a.writable).catch(() => {});
}

/** Two stacks with a wire between them: 192.168.7.1 and 192.168.7.2. */
async function twoStacks(kind: Kind, wire?: Wire) {
  const first = await newStack();
  const second = await newStack();
  join(
    await createInterface(first, kind, '192.168.7.1/24'),
    await createInterface(second, kind, '192.168.7.2/24'),
    wire
  );
  return { first, second };
}

/** Cuts each ping larger than 500 bytes into two fragments on its way. */
const pingsInFragments =
  (kind: Kind, seen: { cut: number }): Wire =>
  async (packet, forward) => {
    const start = kind === 'tap' ? 14 : 0;
    const ip = packet.subarray(start);
    const isIPv4 = kind === 'tun' || (packet[12] === 8 && packet[13] === 0);
    if (!isIPv4 || ip[0] !== 0x45 || ip[9] !== 1 || ip.length < 500) {
      return forward(packet);
    }
    seen.cut++;
    const cut = 20 + 480;
    for (const [from, to] of [
      [20, cut],
      [cut, ip.length],
    ] as const) {
      const fragment = new Uint8Array(start + 20 + to - from);
      fragment.set(packet.subarray(0, start + 20));
      fragment.set(ip.subarray(from, to), start + 20);
      const header = fragment.subarray(start, start + 20);
      const view = new DataView(header.buffer, header.byteOffset, 20);
      view.setUint16(2, 20 + to - from);
      // More fragments follow the first; places count in eights
      view.setUint16(6, (to < ip.length ? 0x2000 : 0) | ((from - 20) / 8));
      view.setUint16(10, 0);
      view.setUint16(10, calculateChecksum(header, 10));
      await forward(fragment);
    }
  };

/** Where the data of a TCP segment begins in its stream, and its length. */
function tcpSegment(kind: Kind, packet: Uint8Array) {
  const ip = packet.subarray(kind === 'tap' ? 14 : 0);
  if (ip[0] !== 0x45 || ip[9] !== 6) return undefined;
  const view = new DataView(ip.buffer, ip.byteOffset, ip.byteLength);
  const header = 20 + (ip[32]! >> 4) * 4;
  return { sequence: view.getUint32(24), length: view.getUint16(2) - header };
}

/** Pings `host` with `payload`, and returns what is echoed. */
async function echo(stack: NetworkStack, host: string, payload: Uint8Array) {
  const session = await stack.ping.createSession({ host });
  const reply = await Promise.race([session.ping({ payload }), sleep(2000)]);
  return reply?.payload;
}

/** Sends `data` from the first stack to the second, and returns what came. */
async function transfer(
  { first, second }: { first: NetworkStack; second: NetworkStack },
  data: Uint8Array
) {
  const listener = await second.tcp.listen({ port: 5000 });
  const accepting = listener[Symbol.asyncIterator]().next();
  const client = await first.tcp.connect({ host: '192.168.7.2', port: 5000 });
  const server: TcpConnection = (await accepting).value;

  const writer = client.writable.getWriter();
  const sending = writer.write(data).then(() => writer.close());
  const chunks: Uint8Array[] = [];
  let length = 0;
  const reader = server.readable.getReader();
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    chunks.push(value);
    length += value.length;
  }
  await sending;

  const received = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    received.set(chunk, at);
    at += chunk.length;
  }
  return received;
}

describe.each(['tun', 'tap'] as const)('on a %s interface', (kind) => {
  test('a stream whose segments change places arrives whole', async () => {
    let segments = 0;
    let held: (() => void) | undefined;
    const stacks = await twoStacks(kind, async (packet, forward) => {
      if (packet.length < 1000) return forward(packet);
      segments++;
      if (segments === 5) {
        // Comes after the two that follow it
        held = () => {
          held = undefined;
          forward(packet).catch(() => {});
        };
        setTimeout(() => held?.(), 200);
        return;
      }
      await forward(packet);
      if (segments === 7) held?.();
    });
    const data = pattern(100_000);
    const received = await transfer(stacks, data);
    expect(received.length).toBe(data.length);
    expect(received).toEqual(data);
  });

  test('a stream whose segments grow before they are sent again arrives whole', async () => {
    const data = pattern(200_000);
    let grown = 0;
    // Which segment grows depends on where the loss begins
    const received = await Promise.all(
      [30, 31, 32, 33, 34].map(async (start) => {
        const lengths = new Map<number, number>();
        let segments = 0;
        const stacks = await twoStacks(kind, async (packet, forward) => {
          const segment = tcpSegment(kind, packet);
          if (segment?.length) {
            segments++;
            const before = lengths.get(segment.sequence);
            if (before !== undefined && segment.length > before) grown++;
            lengths.set(segment.sequence, segment.length);
            // All that is on its way, so that the sender has to wait and send
            // it again. Each one more doubles that wait.
            if (segments >= start && segments < start + 4) return;
          }
          await forward(packet);
        });
        return transfer(stacks, data);
      })
    );
    for (const each of received) expect(each).toEqual(data);
    expect(grown).toBeGreaterThan(0);
  }, 60_000);

  test('a datagram in fragments arrives in one piece', async () => {
    let longest = 0;
    const { first, second } = await twoStacks(kind, (packet, forward) => {
      longest = Math.max(longest, packet.length);
      return forward(packet);
    });
    const receiver = await second.udp.open({ port: 5001 });
    const sender = await first.udp.open({ port: 5002 });
    const writer = sender.writable.getWriter();
    const reader = receiver.readable.getReader();
    // The first one on an Ethernet waits for the address of the other end
    await writer.write({
      host: '192.168.7.2',
      port: 5001,
      data: pattern(10),
    });
    expect((await reader.read()).value?.data).toEqual(pattern(10));
    await writer.write({
      host: '192.168.7.2',
      port: 5001,
      data: pattern(4000),
    });
    const received = await Promise.race([
      reader.read().then(({ value }) => value?.data),
      sleep(2000),
    ]);
    expect(received).toEqual(pattern(4000));
    // An Ethernet frame has 14 bytes around its packet
    expect(longest).toBe(kind === 'tap' ? 1514 : 1500);
  });

  test('a ping in fragments is answered whole', async () => {
    const seen = { cut: 0 };
    const { first } = await twoStacks(kind, pingsInFragments(kind, seen));
    // The first one on an Ethernet waits for the address of the other end
    expect(await echo(first, '192.168.7.2', pattern(10))).toEqual(pattern(10));
    const payload = pattern(1200);
    expect(await echo(first, '192.168.7.2', payload)).toEqual(payload);
    expect(seen.cut).toBe(1);
  });
});

test('a ping in fragments is answered whole through a router', async () => {
  const seen = { cut: 0 };
  const first = await newStack();
  const router = await newStack();
  const last = await newStack();
  const near = await createInterface(first, 'tun', '192.168.7.1/24');
  const far = await createInterface(last, 'tun', '192.168.8.2/24');
  join(
    near,
    await createInterface(router, 'tun', '192.168.7.2/24'),
    pingsInFragments('tun', seen)
  );
  join(await createInterface(router, 'tun', '192.168.8.1/24'), far);
  first.routes.add({ destination: '192.168.8.0/24', via: near });
  last.routes.add({ destination: '192.168.7.0/24', via: far });

  const payload = pattern(1200);
  expect(await echo(first, '192.168.8.2', payload)).toEqual(payload);
  expect(seen.cut).toBe(1);
});

test('the largest datagram arrives whole, and a larger one is refused', async () => {
  const stack = await newStack();
  const receiver = await stack.udp.open({ port: 5001 });
  // From a socket of its own each: one that refused a datagram takes no more
  const send = async (length: number) => {
    const sender = await stack.udp.open({});
    await sender.writable
      .getWriter()
      .write({ host: '127.0.0.1', port: 5001, data: pattern(length) });
  };
  await send(65_507);
  const { value } = await receiver.readable.getReader().read();
  expect(value?.data).toEqual(pattern(65_507));
  await expect(send(65_508)).rejects.toMatchObject({ code: 'EMSGSIZE' });
  // The length of this one does not even fit into 16 bits
  await expect(send(70_000)).rejects.toMatchObject({ code: 'EMSGSIZE' });
});
