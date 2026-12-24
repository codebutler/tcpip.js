import type { IPv6Address, IPv6Cidr } from '@tcpip/wire';
import { afterEach, expect, test } from 'vitest';
import { createStack } from './stack.js';
import type { NetworkStack, TunInterface } from './types.js';

const SERVER: IPv6Address = 'fd00:1::1';
const CLIENT: IPv6Address = 'fd00:2::2';

const stacks: NetworkStack[] = [];
afterEach(async () => {
  await Promise.all(stacks.splice(0).map((stack) => stack.dispose()));
});

async function machine(address: IPv6Address) {
  const stack = await createStack();
  stacks.push(stack);
  const tun = await stack.interfaces.createTun({});
  await tun.addAddress(`${address}/128` as IPv6Cidr);
  stack.routes.add({ destination: 'fd00::/16', via: tun });
  return { stack, tun };
}

test('a stack made anew connects at once to where the one before it was', async () => {
  const server = await machine(SERVER);
  let line: WritableStreamDefaultWriter<Uint8Array> | undefined;
  server.tun.readable
    .pipeTo(
      new WritableStream({
        write: (packet) => {
          line?.write(packet).catch(() => {});
        },
      })
    )
    .catch(() => {});
  const toServer = server.tun.writable.getWriter();

  // It closes first, so that it is the end that keeps the connection a while
  const listener = await server.stack.tcp.listen({ port: 80 });
  void (async () => {
    for await (const connection of listener) {
      await connection.close();
    }
  })();

  const ask = async (stack: NetworkStack) => {
    const connection = await stack.tcp.connect({ host: SERVER, port: 80 });
    const { done } = await connection.readable.getReader().read();
    await connection.close();
    return done;
  };

  for (let made = 0; made < 3; made++) {
    const client = await machine(CLIENT);
    const tun: TunInterface = client.tun;
    line = tun.writable.getWriter();
    tun.readable
      .pipeTo(new WritableStream({ write: (packet) => toServer.write(packet) }))
      .catch(() => {});
    expect(await ask(client.stack)).toBe(true);
    // Its last packets go out
    await new Promise((resolve) => setTimeout(resolve, 20));
    await client.stack.dispose();
  }
});
