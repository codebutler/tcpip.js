import type { IPv4Cidr } from '@tcpip/wire';
import { afterEach, describe, expect, test } from 'vitest';
import { createStack } from './stack.js';
import type { NetworkStack, TapInterface } from './types.js';

const stacks: NetworkStack[] = [];
afterEach(async () => {
  await Promise.all(stacks.splice(0).map((stack) => stack.dispose()));
});

async function newStack() {
  const stack = await createStack();
  stacks.push(stack);
  return stack;
}

/** Joins two interfaces, and counts the frames that go to `b`. */
function join(a: TapInterface, b: TapInterface) {
  const seen = { frames: 0 };
  // Both end with their stacks
  a.readable.pipeTo(b.writable).catch(() => {});
  b.readable
    .pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(frame, controller) {
          // IPv4, ICMP
          if (frame[12] === 8 && frame[13] === 0 && frame[23] === 1) {
            seen.frames++;
          }
          controller.enqueue(frame);
        },
      })
    )
    .pipeTo(a.writable)
    .catch(() => {});
  return seen;
}

/** Two machines, .1 and .2, on a bridge that has the address .3 itself. */
async function machinesOnABridge() {
  const middle = await newStack();
  const machines: { stack: NetworkStack; pings: { frames: number } }[] = [];
  const ports: TapInterface[] = [];
  for (const ip of ['192.168.7.1/24', '192.168.7.2/24'] as IPv4Cidr[]) {
    const stack = await newStack();
    const port = await middle.interfaces.createTap();
    ports.push(port);
    const pings = join(await stack.interfaces.createTap({ ip }), port);
    machines.push({ stack, pings });
  }
  await middle.interfaces.createBridge({ ports, ip: '192.168.7.3/24' });
  return { middle, first: machines[0]!, second: machines[1]! };
}

const echo = async (stack: NetworkStack, host: string, length: number) => {
  const session = await stack.ping.createSession({ host });
  const { payload } = await session.ping({ payload: new Uint8Array(length) });
  return payload.length;
};

test('a bridge answers a ping through the port it came in by', async () => {
  const { first, second } = await machinesOnABridge();
  for (const length of [0, 56, 1400, 4000]) {
    expect(await echo(first.stack, '192.168.7.3', length)).toBe(length);
  }
  expect(first.pings.frames).toBeGreaterThanOrEqual(4);
  expect(second.pings.frames).toBe(0);
});

test('a bridge pings a machine, and machines ping each other', async () => {
  const { middle, first } = await machinesOnABridge();
  expect(await echo(middle, '192.168.7.1', 56)).toBe(56);
  expect(await echo(first.stack, '192.168.7.2', 56)).toBe(56);
});

/** The Internet checksum. */
function checksum(bytes: number[]) {
  let sum = 0;
  for (let i = 0; i < bytes.length; i += 2) {
    sum += (bytes[i]! << 8) | (bytes[i + 1] ?? 0);
  }
  while (sum > 0xffff) sum = (sum & 0xffff) + (sum >> 16);
  return word(~sum & 0xffff);
}
const word = (value: number) => [(value >> 8) & 0xff, value & 0xff];
/** `bytes` with its checksum, which covers `extra` too, at `at`. */
const withChecksum = (bytes: number[], at: number, extra: number[] = []) => [
  ...bytes.slice(0, at),
  ...checksum([...extra, ...bytes]),
  ...bytes.slice(at + 2),
];

const BRIDGE = [2, 0, 0, 0, 0, 3];
const MACHINE = [2, 0, 0, 0, 0, 1];
const BROADCAST = [255, 255, 255, 255, 255, 255];
const bridge4 = [192, 168, 7, 3];
const machine4 = [192, 168, 7, 1];
const v6 = (last: number) => [0xfd, 0, 0, 7, ...Array(11).fill(0), last];
const bridge6 = v6(3);
const machine6 = v6(1);
const data = Array.from({ length: 32 }, (_, i) => i);
const echoRequest = [0, 7, 0, 1, ...data];

const ethernet = (to: number[], type: number, body: number[]) =>
  Uint8Array.from([...to, ...MACHINE, ...word(type), ...body]);
const ipv4 = (to: number[], protocol: number, body: number[], ttl = 64) => [
  ...withChecksum(
    [
      ...[0x45, 0, ...word(20 + body.length), 0, 1, 0, 0, ttl, protocol, 0, 0],
      ...machine4,
      ...to,
    ],
    10
  ),
  ...body,
];
const ipv6 = (to: number[], next: number, body: number[], hops = 255) => [
  ...[0x60, 0, 0, 0, ...word(body.length), next, hops],
  ...machine6,
  ...to,
  ...body,
];
const icmpv4 = (type: number, body: number[]) =>
  withChecksum([type, 0, 0, 0, ...body], 2);
const icmpv6 = (to: number[], type: number, body: number[]) =>
  withChecksum([type, 0, 0, 0, ...body], 2, [
    ...[...machine6, ...to],
    ...[0, 0, ...word(4 + body.length), 0, 0, 0, 58],
  ]);
const datagram = (from: number[], to: number[]) =>
  withChecksum([0x13, 0x88, 0x13, 0x87, ...word(8 + 32), 0, 0, ...data], 6, [
    ...[...from, ...to],
    ...(to.length === 4
      ? [0, 17, ...word(40)]
      : [0, 0, ...word(40), 0, 0, 0, 17]),
  ]);

/** A machine whose frames the test writes itself, on a bridge that has two
 *  more ports and routes to a tun interface. */
async function machineByHand() {
  const stack = await newStack();
  const ports = [
    await stack.interfaces.createTap(),
    await stack.interfaces.createTap(),
  ] as const;
  const bridge = await stack.interfaces.createBridge({
    ports: [...ports],
    mac: '02:00:00:00:00:03',
    ip: '192.168.7.3/24',
  });
  await bridge.addAddress('fd00:7::3/64');
  const tun = await stack.interfaces.createTun({ ip: '192.168.9.1/24' });
  stack.routes.add({ destination: '0.0.0.0/0', via: tun });
  stack.routes.add({ destination: '::/0', via: tun });

  const collect = (readable: ReadableStream<Uint8Array>) => {
    const seen: Uint8Array[] = [];
    readable
      .pipeTo(new WritableStream({ write: (each) => void seen.push(each) }))
      .catch(() => {});
    return seen;
  };
  const here = collect(ports[0].readable);
  const elsewhere = collect(ports[1].readable);
  const routed = collect(tun.readable);
  const writer = ports[0].writable.getWriter();
  const out = tun.writable.getWriter();
  const send = (frame: Uint8Array) => writer.write(frame);
  const first = async (
    seen: Uint8Array[],
    is: (each: Uint8Array) => boolean
  ) => {
    await expect.poll(() => seen.some(is), { timeout: 2000 }).toBe(true);
    return seen.find(is)!;
  };
  const isIPv4 = (frame: Uint8Array) => frame[12] === 8 && frame[13] === 0;
  const isIPv6 = (frame: Uint8Array) =>
    frame[12] === 0x86 && frame[13] === 0xdd;

  // Both ends learn each other's address
  await send(
    ethernet(BROADCAST, 0x806, [
      ...[0, 1, 8, 0, 6, 4, 0, 1, ...MACHINE, ...machine4],
      ...[0, 0, 0, 0, 0, 0, ...bridge4],
    ])
  );
  const arp = await first(here, (frame) => frame[13] === 6 && frame[21] === 2);
  const group = [0xff, 2, ...Array(9).fill(0), 1, 0xff, ...bridge6.slice(13)];
  await send(
    ethernet(
      [0x33, 0x33, ...group.slice(12)],
      0x86dd,
      ipv6(
        group,
        58,
        icmpv6(group, 135, [0, 0, 0, 0, ...bridge6, 1, 1, ...MACHINE])
      )
    )
  );
  const neighbor = await first(
    here,
    (frame) => isIPv6(frame) && frame[20] === 58 && frame[54] === 136
  );
  return {
    here,
    elsewhere,
    routed,
    arp,
    neighbor,
    send4: (to: number[], protocol: number, body: number[], ttl?: number) =>
      send(ethernet(BRIDGE, 0x800, ipv4(to, protocol, body, ttl))),
    send6: (to: number[], next: number, body: number[], hops?: number) =>
      send(ethernet(BRIDGE, 0x86dd, ipv6(to, next, body, hops))),
    comeIn: (packet: number[]) => out.write(Uint8Array.from(packet)),
    firstRouted: () => first(routed, () => true),
    icmp4: (type: number) =>
      first(here, (f) => isIPv4(f) && f[23] === 1 && f[34] === type),
    icmp6: (type: number) =>
      first(here, (f) => isIPv6(f) && f[20] === 58 && f[54] === type),
  };
}

describe('what goes back through the port it came in by', () => {
  test('answers to ARP and to a neighbor solicitation', async () => {
    const { arp, neighbor } = await machineByHand();
    expect([...arp.slice(22, 32)]).toEqual([...BRIDGE, ...bridge4]);
    expect([...neighbor.slice(62, 78)]).toEqual(bridge6);
  });

  test('answers to a ping over IPv4 and IPv6, and to no other port', async () => {
    const { send4, send6, icmp4, icmp6, elsewhere } = await machineByHand();
    await send4(bridge4, 1, icmpv4(8, echoRequest));
    expect([...(await icmp4(0)).slice(38, 74)]).toEqual(echoRequest);
    await send6(bridge6, 58, icmpv6(bridge6, 128, echoRequest));
    expect([...(await icmp6(129)).slice(58, 94)]).toEqual(echoRequest);
    const isForMachine = (frame: Uint8Array) =>
      MACHINE.every((each, i) => frame[i] === each);
    expect(elsewhere.some(isForMachine)).toBe(false);
  });

  test("the answer to a ping of an address that is not the bridge's", async () => {
    const { send4, icmp4 } = await machineByHand();
    await send4([192, 168, 9, 1], 1, icmpv4(8, echoRequest));
    expect([...(await icmp4(0)).slice(26, 30)]).toEqual([192, 168, 9, 1]);
  });

  test('a port that is unreachable', async () => {
    const { send4, send6, icmp4, icmp6 } = await machineByHand();
    await send4(bridge4, 17, datagram(machine4, bridge4));
    expect((await icmp4(3))[35]).toBe(3);
    await send6(bridge6, 17, datagram(machine6, bridge6));
    expect((await icmp6(1))[55]).toBe(4);
  });

  test('a time to live that is over', async () => {
    const { send4, send6, icmp4, icmp6, routed } = await machineByHand();
    const [far4, far6] = [
      [192, 0, 2, 1],
      [0x20, 1, ...Array(13).fill(0), 1],
    ];
    await send4(far4, 17, datagram(machine4, far4), 1);
    await icmp4(11);
    await send6(far6, 17, datagram(machine6, far6), 1);
    await icmp6(3);
    expect(routed).toEqual([]);
  });

  test('what is routed out and answered from there', async () => {
    const { send4, comeIn, firstRouted, icmp4 } = await machineByHand();
    const far = [192, 0, 2, 1];
    await send4(far, 1, icmpv4(8, echoRequest));
    expect([...(await firstRouted()).slice(16, 20)]).toEqual(far);
    await comeIn([
      ...withChecksum(
        [0x45, 0, 0, 60, 0, 1, 0, 0, 64, 1, 0, 0, ...far, ...machine4],
        10
      ),
      ...icmpv4(0, echoRequest),
    ]);
    expect([...(await icmp4(0)).slice(26, 30)]).toEqual(far);
  });
});

test('a packet is not routed back to the network it came from', async () => {
  const { send4, here, elsewhere, icmp4 } = await machineByHand();
  // For another machine there, but addressed to the bridge
  await send4([192, 168, 7, 2], 17, datagram(machine4, [192, 168, 7, 2]));
  // Once this is answered, that one has been dealt with
  await send4(bridge4, 17, datagram(machine4, bridge4));
  await icmp4(3);
  const isDatagram = (f: Uint8Array) =>
    f[12] === 8 && f[13] === 0 && f[23] === 17;
  expect([...here, ...elsewhere].some(isDatagram)).toBe(false);
});
