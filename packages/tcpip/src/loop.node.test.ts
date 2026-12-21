import { setImmediate } from 'node:timers/promises';
import { afterEach, expect, test, vi } from 'vitest';
import { StackLoop, type VirtualNetworkStack, createStack } from './stack.js';

const stacks: VirtualNetworkStack[] = [];
afterEach(async () => {
  await Promise.all(stacks.splice(0).map((stack) => stack.dispose()));
  vi.restoreAllMocks();
});

async function stackWithLoop(
  options?: Parameters<typeof createStack>[0]
): Promise<{ stack: VirtualNetworkStack; loop: StackLoop }> {
  const start = vi.spyOn(StackLoop.prototype, 'start');
  const stack = (await createStack(options)) as VirtualNetworkStack;
  stacks.push(stack);
  const loop = start.mock.contexts.at(-1) as StackLoop;
  await setImmediate();
  return { stack, loop };
}

test('an idle stack wakes only for lwIP timeouts, never on a fixed 100 ms tick', async () => {
  const { loop } = await stackWithLoop();
  // The soonest idle timeouts are lwIP's 1 s cyclic timers (ARP, ND6,
  // reassembly); MLD runs only while a report is pending.
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(loop.pending).not.toBeNull();
  expect(loop.pending!).toBeGreaterThan(100);
});

test('loopback traffic is processed as it is queued, not on the next tick', async () => {
  const { stack } = await stackWithLoop();
  const listener = await stack.tcp.listen({ port: 7000 });
  const started = performance.now();
  const connection = await stack.tcp.connect({ host: '127.0.0.1', port: 7000 });
  const data = new Uint8Array([1, 2, 3, 4]);
  const writer = connection.writable.getWriter();
  void writer.write(data);
  for await (const inbound of listener) {
    const received = await inbound.readable.getReader().read();
    expect(received.value).toStrictEqual(data);
    break;
  }
  // A handshake and a data segment over loopback: several queued-packet
  // passes, each of which waited up to a 100 ms tick before.
  expect(performance.now() - started).toBeLessThan(80);
});

test('a stopped loop runs no more turns', async () => {
  const { stack, loop } = await stackWithLoop();
  await stack.dispose();
  expect(loop.pending).toBeNull();
});
