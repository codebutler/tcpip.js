import type { IPv4Cidr } from '@tcpip/wire';
import { afterEach, expect, test } from 'vitest';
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
