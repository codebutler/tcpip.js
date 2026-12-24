import type { Datagram, DatagramSocket } from '@tcpip/transport';
import { expect, test } from 'vitest';
import { createDns } from './index.js';
import type { DnsMessage } from './types.js';
import { parseDnsMessage, serializeDnsMessage } from './wire.js';

const query = (id: number): DnsMessage => ({
  header: {
    id,
    isResponse: false,
    opcode: 'QUERY',
    isAuthoritativeAnswer: false,
    isTruncated: false,
    isRecursionDesired: true,
    isRecursionAvailable: false,
    rcode: 'NOERROR',
    questionCount: 1,
    answerCount: 0,
    authorityCount: 0,
    additionalCount: 0,
  },
  questions: [{ name: 'example.com', type: 'A', class: 'IN' }],
});

test('the server answers on after an answer that could not be sent', async () => {
  const sent: Datagram[] = [];
  let answered = () => {};
  const done = new Promise<void>((resolve) => {
    answered = resolve;
  });
  const socket: DatagramSocket = {
    readable: new ReadableStream({
      start(controller) {
        for (const id of [1, 2]) {
          const data = serializeDnsMessage(query(id));
          controller.enqueue({ host: `10.0.0.${id}`, port: 1053, data });
        }
      },
    }),
    writable: new WritableStream(),
    async send(datagram) {
      // The way to the first one is gone
      if (datagram.host === '10.0.0.1') throw new Error('no route');
      sent.push(datagram);
      answered();
    },
    async close() {},
  };
  const { serve } = await createDns({ open: async () => socket });
  await serve({
    request: async ({ type }) => {
      if (type === 'A') return { type, ip: '10.0.0.9', ttl: 300 };
    },
  });

  await done;
  expect(sent.map(({ host }) => host)).toStrictEqual(['10.0.0.2']);
  expect(parseDnsMessage(sent[0]!.data).header.id).toBe(2);
});
