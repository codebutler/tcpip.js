import type { DnsClient } from '@tcpip/dns';
import { fromReadable } from '@tcpip/transport';
import { formatAddress, parseAddress } from '../ip.js';
import { LwipError } from '../lwip/errors.js';
import { NetworkError } from '../network-error.js';
import type { RouteTable } from '../routes.js';
import type {
  IpEndpoint,
  NetworkInterface,
  TcpConnection,
  TcpConnectionOptions,
  TcpListener,
  TcpListenerOptions,
} from '../types.js';
import { Hooks, nextMicrotask } from '../util.js';
import { Bindings } from './base.js';
import type { Handle, Pointer } from './types.js';

type TcpListenerHandle = Handle;
type TcpConnectionHandle = Handle;

type TcpListenerOuterHooks = {
  close(): void;
};

type TcpListenerInnerHooks = {
  dispose(): void;
  accept(connection: TcpConnection): void;
};

type TcpConnectionOuterHooks = {
  send(data: Uint8Array): Promise<void>;
  updateReceiveBuffer(length: number): void;
  close(): Promise<void>;
  closeWrite(): Promise<void>;
  abort(): void;
};

type TcpConnectionInnerHooks = {
  dispose(error: Error): void;
  /** Ends the connection; what it received before is still read first. */
  fail(error: Error): void;
  receive(data: Uint8Array): Promise<void>;
  close(): Promise<void>;
};

const tcpListenerHooks = new Hooks<
  TcpListener,
  TcpListenerOuterHooks,
  TcpListenerInnerHooks
>();

const tcpConnectionHooks = new Hooks<
  TcpConnection,
  TcpConnectionOuterHooks,
  TcpConnectionInnerHooks
>();

export const MAX_SEGMENT_SIZE = 1448; // effective data per segment: TCP_MSS (1460) - timestamp option (12)
export const MAX_WINDOW_SIZE = MAX_SEGMENT_SIZE * 4; // This must match TCP_WND in lwipopts.h
export const SEND_BUFFER_SIZE = MAX_SEGMENT_SIZE * 4; // This must match TCP_SND_BUF in lwipopts.h
export const READABLE_HIGH_WATER_MARK = MAX_SEGMENT_SIZE;

export type TcpImports = {
  accept_tcp_connection(
    listenerHandle: TcpListenerHandle,
    connectionHandle: TcpConnectionHandle
  ): Promise<void>;
  connected_tcp_connection(handle: TcpConnectionHandle): Promise<void>;
  closed_tcp_connection(handle: TcpConnectionHandle): Promise<void>;
  failed_tcp_connection(
    handle: TcpConnectionHandle,
    error: number
  ): Promise<void>;
  receive_tcp_chunk(
    handle: TcpConnectionHandle,
    chunkPtr: number,
    length: number
  ): Promise<void>;
  sent_tcp_chunk(handle: TcpConnectionHandle, length: number): void;
};

export type TcpExports = {
  create_tcp_listener(
    family: number,
    host: Pointer | null,
    port: number
  ): TcpListenerHandle;
  close_tcp_listener(handle: TcpListenerHandle): void;
  create_tcp_connection(
    family: number,
    host: Pointer,
    port: number,
    netif: number
  ): TcpConnectionHandle;
  close_tcp_connection(handle: TcpConnectionHandle): number;
  abort_tcp_connection(handle: TcpConnectionHandle): void;
  shutdown_tcp_connection_write(handle: TcpConnectionHandle): number;
  send_tcp_chunk(
    handle: TcpConnectionHandle,
    chunk: number,
    length: number
  ): number;
  update_tcp_receive_buffer(handle: TcpConnectionHandle, length: number): void;
  get_tcp_local_address_family(handle: TcpConnectionHandle): 4 | 6;
  get_tcp_local_address(handle: TcpConnectionHandle): Pointer;
  get_tcp_local_port(handle: TcpConnectionHandle): number;
  get_tcp_remote_address_family(handle: TcpConnectionHandle): 4 | 6;
  get_tcp_remote_address(handle: TcpConnectionHandle): Pointer;
  get_tcp_remote_port(handle: TcpConnectionHandle): number;
};

type AckWaiter = { resolve(length: number): void; reject(error: Error): void };
type AckWaiters = Map<TcpConnectionHandle, Set<AckWaiter>>;

type Connecting = {
  address: string;
  resolve(connection: TcpConnection): void;
  reject(error: Error): void;
};

export class TcpBindings extends Bindings<TcpImports, TcpExports> {
  #tcpListeners = new Map<TcpListenerHandle, TcpListener>();
  #tcpConnections = new Map<TcpConnectionHandle, TcpConnection>();
  /** Those with nothing more to send, until the other end is done too. */
  #tcpWriteClosed = new Set<TcpConnectionHandle>();
  #tcpConnecting = new Map<TcpConnectionHandle, Connecting>();
  #tcpAcks: AckWaiters = new Map();
  #tcpCloseAcks: AckWaiters = new Map();
  #dnsClient: DnsClient;
  #routes: RouteTable;
  #interfaceHandle: (netInterface: NetworkInterface) => number;

  async #resolveHost(host: string) {
    try {
      return parseAddress(host);
    } catch {
      const ip = await this.#dnsClient.lookup(host);
      return parseAddress(ip);
    }
  }

  constructor(
    dnsClient: DnsClient,
    routes: RouteTable,
    interfaceHandle: (netInterface: NetworkInterface) => number
  ) {
    super();
    this.#dnsClient = dnsClient;
    this.#routes = routes;
    this.#interfaceHandle = interfaceHandle;
  }

  override dispose(error?: Error) {
    super.dispose(error);
    for (const connecting of this.#tcpConnecting.values()) {
      connecting.reject(this.disposedError!);
    }
    this.#tcpConnecting.clear();
    for (const map of [this.#tcpAcks, this.#tcpCloseAcks]) {
      for (const waiters of map.values()) {
        for (const waiter of waiters) waiter.reject(this.disposedError!);
      }
      map.clear();
    }
    for (const listener of this.#tcpListeners.values()) {
      tcpListenerHooks.getInner(listener).dispose();
    }
    for (const connection of this.#tcpConnections.values()) {
      tcpConnectionHooks.getInner(connection).dispose(this.disposedError!);
    }
    this.#tcpListeners.clear();
    this.#tcpConnections.clear();
  }

  /** Waits until the other end has acknowledged more, or rejects once the
   *  connection is gone. */
  #waitForAck(map: AckWaiters, handle: TcpConnectionHandle) {
    this.#assertConnected(handle);
    return new Promise<number>((resolve, reject) => {
      const waiters = map.get(handle) ?? new Set();
      waiters.add({ resolve, reject });
      map.set(handle, waiters);
    });
  }

  #assertConnected(handle: TcpConnectionHandle) {
    this.assertActive();
    if (!this.#tcpConnections.has(handle)) {
      throw new Error('tcp connection closed');
    }
  }

  /** The stack has no more to say to or hear from this connection. */
  #forgetConnection(handle: TcpConnectionHandle, error: Error) {
    this.#tcpConnections.delete(handle);
    this.#tcpWriteClosed.delete(handle);
    for (const map of [this.#tcpAcks, this.#tcpCloseAcks]) {
      const waiters = map.get(handle);
      map.delete(handle);
      for (const waiter of waiters ?? []) waiter.reject(error);
    }
  }

  async #closeConnection(handle: TcpConnectionHandle) {
    while (this.#tcpConnections.has(handle)) {
      const result = this.exports.close_tcp_connection(handle);

      if (result === LwipError.ERR_OK || result === LwipError.ERR_CLSD) {
        this.#forgetConnection(handle, new Error('tcp connection closed'));
        return;
      }

      if (result !== LwipError.ERR_MEM) {
        throw new Error(`failed to close tcp connection: ${result}`);
      }

      try {
        await this.#waitForAck(this.#tcpCloseAcks, handle);
      } catch {
        // Gone meanwhile, and so closed, unless the whole stack is
        this.assertActive();
      }
    }
  }

  async #closeConnectionWrite(handle: TcpConnectionHandle) {
    while (true) {
      this.#assertConnected(handle);
      const result = this.exports.shutdown_tcp_connection_write(handle);

      if (result === LwipError.ERR_OK) {
        this.#tcpWriteClosed.add(handle);
        return;
      }

      if (result !== LwipError.ERR_MEM) {
        throw new Error(`failed to shutdown tcp write side: ${result}`);
      }

      await this.#waitForAck(this.#tcpCloseAcks, handle);
    }
  }

  async #send(handle: TcpConnectionHandle, data: Uint8Array) {
    this.#assertConnected(handle);
    using pointer = this.copyToMemory(data);
    const dataPtr = Number(pointer);

    let bytesQueued = this.exports.send_tcp_chunk(handle, dataPtr, data.length);

    // If the entire data was not queued, send the remaining
    // chunks as space becomes available
    while (bytesQueued < data.length) {
      await this.#waitForAck(this.#tcpAcks, handle);
      const bytesRemaining = data.length - bytesQueued;

      bytesQueued += this.exports.send_tcp_chunk(
        handle,
        dataPtr + bytesQueued,
        bytesRemaining
      );
    }
  }

  /** The connection the stack now has under this handle. */
  #createConnection(handle: TcpConnectionHandle) {
    const connection = new VirtualTcpConnection(
      this.#getEndpoint(handle, 'local'),
      this.#getEndpoint(handle, 'remote')
    );

    tcpConnectionHooks.setOuter(connection, {
      send: (data) => this.#send(handle, data),
      updateReceiveBuffer: (length) => {
        if (this.#tcpConnections.has(handle)) {
          this.exports.update_tcp_receive_buffer(handle, length);
        }
      },
      close: () => this.#closeConnection(handle),
      abort: () => {
        // Also one that was closed: what it sent may still wait to go out
        if (!this.disposedError) this.exports.abort_tcp_connection(handle);
      },
      closeWrite: () => this.#closeConnectionWrite(handle),
    });

    this.#tcpConnections.set(handle, connection);

    return connection;
  }

  imports = {
    accept_tcp_connection: async (
      listenerHandle: TcpListenerHandle,
      connectionHandle: TcpConnectionHandle
    ) => {
      const listener = this.#tcpListeners.get(listenerHandle);

      if (!listener) {
        console.error('new tcp connection to unknown listener');
        return;
      }

      const connection = this.#createConnection(connectionHandle);

      // Wait for synchronous lwIP operations to complete to prevent reentrancy issues.
      // The handle is registered first so early peer data is not dropped.
      await nextMicrotask();
      if (this.disposedError) return;

      tcpListenerHooks.getInner(listener).accept(connection);
    },
    connected_tcp_connection: async (handle: TcpConnectionHandle) => {
      const connection = this.#createConnection(handle);
      const connecting = this.#tcpConnecting.get(handle);
      this.#tcpConnecting.delete(handle);

      // Wait for synchronous lwIP operations to complete to prevent reentrancy issues.
      // The handle is registered first so early peer data is not dropped.
      await nextMicrotask();

      if (this.disposedError) connecting?.reject(this.disposedError);
      else connecting?.resolve(connection);
    },
    closed_tcp_connection: async (handle: TcpConnectionHandle) => {
      const connection = this.#tcpConnections.get(handle);

      // Closed here before the other end was done
      if (!connection) return;
      if (this.#tcpWriteClosed.has(handle)) {
        this.#forgetConnection(handle, new Error('tcp connection closed'));
      }

      await tcpConnectionHooks.getInner(connection).close();
    },
    failed_tcp_connection: async (
      handle: TcpConnectionHandle,
      error: number
    ) => {
      const connecting = this.#tcpConnecting.get(handle);
      if (connecting) {
        this.#tcpConnecting.delete(handle);
        connecting.reject(connectError(error, connecting.address));
        return;
      }

      const connection = this.#tcpConnections.get(handle);
      if (!connection) return;
      const reason = connectionError(error);
      this.#forgetConnection(handle, reason);

      // After what was received before it, in the same turn
      await nextMicrotask();
      // Both ends were done: nothing failed
      if (error === LwipError.ERR_CLSD) return;
      tcpConnectionHooks.getInner(connection).fail(reason);
    },
    receive_tcp_chunk: async (
      handle: TcpConnectionHandle,
      chunkPtr: number,
      length: number
    ) => {
      const chunk = this.copyFromMemory(chunkPtr, length);
      const connection = this.#tcpConnections.get(handle);

      // Closed here before the other end was done
      if (!connection) return;

      // Wait for synchronous lwIP operations to complete to prevent reentrancy issues
      await nextMicrotask();
      if (this.disposedError) return;

      tcpConnectionHooks.getInner(connection).receive(new Uint8Array(chunk));
    },
    sent_tcp_chunk: (handle: TcpConnectionHandle, length: number) => {
      for (const map of [this.#tcpAcks, this.#tcpCloseAcks]) {
        const waiters = map.get(handle);
        map.delete(handle);
        for (const waiter of waiters ?? []) waiter.resolve(length);
      }
    },
  };

  async listen(options: TcpListenerOptions) {
    this.assertActive();
    const host = options.host ? await this.#resolveHost(options.host) : null;
    this.assertActive();
    using hostPtr = host ? this.copyToMemory(host.bytes) : null;

    const handle = this.exports.create_tcp_listener(
      host?.family ?? 0,
      hostPtr,
      options.port
    );

    if (handle === 0) throw new Error('failed to create tcp listener');

    const tcpListener = new VirtualTcpListener();

    tcpListenerHooks.setOuter(tcpListener, {
      close: () => {
        if (this.disposedError) return;
        this.exports.close_tcp_listener(handle);
        this.#tcpListeners.delete(handle);
      },
    });

    this.#tcpListeners.set(handle, tcpListener);

    return tcpListener;
  }

  async connect(options: TcpConnectionOptions) {
    const { signal } = options;
    this.assertActive();
    signal?.throwIfAborted();
    const host = await this.#resolveHost(options.host);
    this.assertActive();
    signal?.throwIfAborted();
    const address = formatAddress(host.family, host.bytes);
    const netif =
      options.interface === undefined
        ? 0
        : this.#interfaceHandle(options.interface);
    if (!this.#routes.lookupOnInterface(address, options.interface)) {
      throw new NetworkError('ENETUNREACH', `no route to ${address}`);
    }
    using hostPtr = this.copyToMemory(host.bytes);

    const handle = this.exports.create_tcp_connection(
      host.family,
      hostPtr,
      options.port,
      netif
    );

    if (handle === LwipError.ERR_RTE) {
      throw new NetworkError('ENETUNREACH', `no route to ${address}`);
    }
    // No connection, port or memory is left
    if (handle === LwipError.ERR_MEM || handle === LwipError.ERR_BUF) {
      throw new NetworkError('ENOBUFS', 'too many tcp connections');
    }
    if (handle <= 0) {
      throw new Error(`failed to create tcp connection: ${handle}`);
    }

    const giveUp = () => {
      const connecting = this.#tcpConnecting.get(handle);
      if (!connecting) return;
      this.#tcpConnecting.delete(handle);
      this.exports.close_tcp_connection(handle);
      connecting.reject(signal!.reason);
    };
    const connecting = new Promise<TcpConnection>((resolve, reject) => {
      this.#tcpConnecting.set(handle, { address, resolve, reject });
    });
    signal?.addEventListener('abort', giveUp, { once: true });
    try {
      const connection = await connecting;
      if (signal?.aborted) {
        connection.abort();
        throw signal.reason;
      }
      return connection;
    } finally {
      signal?.removeEventListener('abort', giveUp);
    }
  }

  #getEndpoint(
    handle: TcpConnectionHandle,
    side: 'local' | 'remote'
  ): IpEndpoint {
    const family =
      side === 'local'
        ? this.exports.get_tcp_local_address_family(handle)
        : this.exports.get_tcp_remote_address_family(handle);
    const addressPtr =
      side === 'local'
        ? this.exports.get_tcp_local_address(handle)
        : this.exports.get_tcp_remote_address(handle);
    const port =
      side === 'local'
        ? this.exports.get_tcp_local_port(handle)
        : this.exports.get_tcp_remote_port(handle);
    return {
      address: formatAddress(
        family,
        this.copyFromMemory(addressPtr, family === 4 ? 4 : 16)
      ),
      port,
    };
  }
}

function connectError(error: number, address: string) {
  switch (error) {
    case LwipError.ERR_RST:
      return new NetworkError('ECONNREFUSED', `${address} refused to connect`);
    default:
      return new NetworkError('ETIMEDOUT', `${address} did not answer`);
  }
}

function connectionError(error: number) {
  switch (error) {
    case LwipError.ERR_RST:
      return new NetworkError('ECONNRESET', 'tcp connection reset by peer');
    default:
      return new NetworkError('ECONNABORTED', 'tcp connection aborted');
  }
}

export class VirtualTcpListener
  implements TcpListener, AsyncIterable<TcpConnection>
{
  #connections: TcpConnection[] = [];
  #notifyConnections = new Set<() => void>();
  #disposed = false;

  constructor() {
    tcpListenerHooks.setInner(this, {
      dispose: () => this.#end(),
      accept: (connection: TcpConnection) => {
        if (this.#disposed) {
          // Closed since it came
          connection.abort();
          return;
        }
        this.#connections.push(connection);
        for (const notify of this.#notifyConnections) notify();
        this.#notifyConnections.clear();
      },
    });
  }

  /** Ends the loops over it, and returns the connections none of them took. */
  #end() {
    this.#disposed = true;
    for (const notify of this.#notifyConnections) notify();
    this.#notifyConnections.clear();
    return this.#connections.splice(0);
  }

  async close() {
    if (this.#disposed) return;
    const waiting = this.#end();
    tcpListenerHooks.getOuter(this).close();
    for (const connection of waiting) connection.abort();
  }

  async *[Symbol.asyncIterator](): AsyncIterableIterator<TcpConnection> {
    while (!this.#disposed) {
      if (this.#connections.length === 0) {
        await new Promise<void>((resolve) =>
          this.#notifyConnections.add(resolve)
        );
      }
      if (this.#disposed) return;
      while (this.#connections.length && !this.#disposed) {
        yield this.#connections.shift()!;
      }
    }
  }
}

export class VirtualTcpConnection
  implements TcpConnection, AsyncIterable<Uint8Array>
{
  #receiveBuffer: Uint8Array[] = [];
  #readableController?: ReadableStreamDefaultController<Uint8Array>;
  #writableController?: WritableStreamDefaultController;
  #remoteClosed = false;
  #failure?: Error;
  #readableClosed = false;
  #disposed = false;

  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  readonly local: IpEndpoint;
  readonly remote: IpEndpoint;

  constructor(local: IpEndpoint, remote: IpEndpoint) {
    this.local = local;
    this.remote = remote;
    tcpConnectionHooks.setInner(this, {
      dispose: (error) => {
        if (this.#disposed) return;
        this.#disposed = true;
        this.#receiveBuffer = [];
        this.#errorReadable(error);
        this.#writableController?.error(error);
      },
      fail: (error) => {
        if (this.#disposed) return;
        this.#failure = error;
        this.#writableController?.error(error);
        this.#enqueueBuffer();
      },
      receive: async (data: Uint8Array) => {
        if (this.#disposed) return;
        // We maintain our own receive buffer prior to enqueueing to the readable
        // stream so that we can send window updates as data is consumed
        this.#receiveBuffer.push(data);
        this.#enqueueBuffer();
      },
      close: async () => {
        await nextMicrotask();
        if (this.#disposed) return;
        this.#remoteClosed = true;
        this.#enqueueBuffer();
      },
    });

    this.readable = new ReadableStream(
      {
        start: (controller) => {
          this.#readableController = controller;
        },
        pull: () => {
          this.#enqueueBuffer();
        },
      },
      {
        highWaterMark: READABLE_HIGH_WATER_MARK,
        size: (chunk) => chunk.byteLength,
      }
    );

    this.writable = new WritableStream(
      {
        start: (controller) => {
          this.#writableController = controller;
        },
        write: async (chunk) => {
          await tcpConnectionHooks.getOuter(this).send(chunk);
        },
        close: async () => {
          await tcpConnectionHooks.getOuter(this).closeWrite();
        },
      },
      {
        // Send buffer capacity is managed by the TCP stack. Allow one queued
        // write so standard stream utilities like pipeTo() can start flowing.
        highWaterMark: 1,
      }
    );
  }

  #closeReadable() {
    if (this.#readableClosed) {
      return;
    }

    this.#readableClosed = true;
    try {
      this.#readableController?.close();
    } catch {}
  }

  #errorReadable(error: Error) {
    if (this.#readableClosed) {
      return;
    }

    this.#readableClosed = true;
    try {
      this.#readableController?.error(error);
    } catch {}
  }

  #enqueueBuffer() {
    if (this.#disposed) return;
    if (this.#remoteClosed && this.#receiveBuffer.length === 0) {
      this.#closeReadable();
      this.#writableController?.error(new Error('tcp connection closed'));
      return;
    }

    if (this.#failure && this.#receiveBuffer.length === 0) {
      // An error would discard what the stream still holds for its reader. The
      // stream asks again once that has been read.
      if (this.#readableController?.desiredSize === READABLE_HIGH_WATER_MARK) {
        this.#errorReadable(this.#failure);
      }
      return;
    }

    if (!(this.#readableController?.desiredSize! > 0)) {
      return;
    }

    let bytesEnqueued = 0;

    // Enqueue chunks until the desired size is reached.
    // Always enqueue at least one chunk (desiredSize is a soft limit per the
    // WHATWG Streams spec - chunks can push it negative).
    while (this.#receiveBuffer.length > 0) {
      const chunkLength = this.#receiveBuffer[0]!.length;

      if (
        bytesEnqueued > 0 &&
        bytesEnqueued + chunkLength > this.#readableController!.desiredSize!
      ) {
        break;
      }

      const chunk = this.#receiveBuffer.shift()!;
      this.#readableController!.enqueue(chunk);
      bytesEnqueued += chunk.length;
    }

    // Notify the TCP stack that we've consumed data to reopen the receive window
    if (bytesEnqueued > 0) {
      tcpConnectionHooks.getOuter(this).updateReceiveBuffer(bytesEnqueued);
    }

    if (this.#remoteClosed && this.#receiveBuffer.length === 0) {
      this.#closeReadable();
      this.#writableController?.error(new Error('tcp connection closed'));
    }
  }

  async close() {
    if (this.#disposed) return;
    await tcpConnectionHooks.getOuter(this).close();
    this.#errorReadable(new Error('tcp connection closed'));
    this.#writableController?.error(new Error('tcp connection closed'));
  }

  abort() {
    if (this.#disposed) return;
    const reason = connectionError(LwipError.ERR_ABRT);
    this.#receiveBuffer = [];
    this.#errorReadable(reason);
    this.#writableController?.error(reason);
    tcpConnectionHooks.getOuter(this).abort();
  }

  [Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
    if (this.readable.locked) {
      throw new Error('readable stream already locked');
    }
    return fromReadable(this.readable);
  }
}
