import { afterEach, expect, test, vi } from 'vitest';
import { TunBindings } from './bindings/tun-interface.js';
import { createStack } from './stack.js';
import type { NetworkStack } from './types.js';

let stack: NetworkStack | undefined;
afterEach(async () => {
  await stack?.dispose();
  vi.restoreAllMocks();
});

test('packets and frames give their memory back', async () => {
  let memory: WebAssembly.Memory | undefined;
  const register = TunBindings.prototype.register;
  vi.spyOn(TunBindings.prototype, 'register').mockImplementation(function (
    this: TunBindings,
    exports
  ) {
    memory = exports.memory;
    register.call(this, exports);
  });
  stack = await createStack();
  const tun = await stack.interfaces.createTun({ ip: '192.168.9.1/24' });
  const tap = await stack.interfaces.createTap({ ip: '192.168.8.1/24' });
  const before = memory!.buffer.byteLength;
  for (const { writable } of [tun, tap]) {
    const writer = writable.getWriter();
    for (let i = 0; i < 5_000; i++) await writer.write(new Uint8Array(1400));
  }
  expect(memory!.buffer.byteLength - before).toBeLessThan(1_000_000);
});
