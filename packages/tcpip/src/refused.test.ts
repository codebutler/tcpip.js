import { afterEach, expect, test } from 'vitest';
import { createStack } from './stack.js';
import type { NetworkStack } from './types.js';

const HOST = '127.0.0.1';
const DATA = new Uint8Array([1, 2, 3]);
const TOO_MUCH = new Uint8Array(70_000);

let stack: NetworkStack | undefined;
afterEach(() => stack?.dispose());

test('a socket sends on after a datagram that could not be sent', async () => {
  stack = await createStack();
  const receiver = await stack.udp.open({ port: 5001 });
  const sender = await stack.udp.open();
  await expect(
    sender.send({ host: HOST, port: 5001, data: TOO_MUCH })
  ).rejects.toMatchObject({ code: 'EMSGSIZE' });
  await expect(
    sender.send({ host: '203.0.113.1', port: 5001, data: DATA })
  ).rejects.toMatchObject({ code: 'ENETUNREACH' });

  await sender.send({ host: HOST, port: 5001, data: DATA });
  const { value } = await receiver.readable.getReader().read();
  expect(value?.data).toStrictEqual(DATA);
});

test('its writable stream ends with one, and send() does not', async () => {
  stack = await createStack();
  const receiver = await stack.udp.open({ port: 5001 });
  const sender = await stack.udp.open();
  const writer = sender.writable.getWriter();
  const ended = expect(writer.closed).rejects.toMatchObject({
    code: 'EMSGSIZE',
  });
  await expect(
    writer.write({ host: HOST, port: 5001, data: TOO_MUCH })
  ).rejects.toMatchObject({ code: 'EMSGSIZE' });
  await ended;

  await sender.send({ host: HOST, port: 5001, data: DATA });
  const { value } = await receiver.readable.getReader().read();
  expect(value?.data).toStrictEqual(DATA);
});

test('a closed socket sends nothing', async () => {
  stack = await createStack();
  const socket = await stack.udp.open();
  await socket.close();
  // It may have the same handle, and must not send for the closed one
  await stack.udp.open();
  await expect(
    socket.send({ host: HOST, port: 5001, data: DATA })
  ).rejects.toThrow('udp socket closed');
});
