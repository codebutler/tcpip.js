import { ConsoleStdout, File, OpenFile, WASI } from '@bjorn3/browser_wasi_shim';
import { DnsClient, type NameServer } from '@tcpip/dns';
import { BridgeBindings } from './bindings/bridge-interface.js';
import { IcmpBindings } from './bindings/icmp.js';
import { LoopbackBindings } from './bindings/loopback-interface.js';
import { NetworkInterfaceBindings } from './bindings/network-interface.js';
import { RouteBindings } from './bindings/routes.js';
import { TapBindings } from './bindings/tap-interface.js';
import { TcpBindings } from './bindings/tcp.js';
import { TunBindings } from './bindings/tun-interface.js';
import type { WasmInstance } from './bindings/types.js';
import { UdpBindings } from './bindings/udp.js';
import { fetchFile } from './fetch-file.js';
import { NetworkError } from './network-error.js';
import { RouteTable } from './routes.js';
import type {
  NetworkInterface,
  NetworkInterfaces,
  NetworkStack,
  PingApi,
  TcpTransport,
  UdpTransport,
} from './types.js';

export async function createStack(
  options?: NetworkStackOptions
): Promise<NetworkStack> {
  const stack = new VirtualNetworkStack(options);
  await stack.ready;
  return stack;
}

export type NetworkStackOptions = {
  /**
   * Whether to initialize a loopback interface on startup.
   *
   * @default true
   */
  initializeLoopback?: boolean;

  /**
   * Name server used for DNS resolution.
   *
   * @default { ip: '127.0.0.1', port: 53 }
   */
  nameServer?: NameServer;
};

export class VirtualNetworkStack implements NetworkStack {
  #options: NetworkStackOptions;
  #loop?: StackLoop;
  #disposedError?: Error;
  #disposePromise?: Promise<void>;
  #dnsClient: DnsClient;

  #loopbackBindings: LoopbackBindings;
  #tunBindings: TunBindings;
  #tapBindings: TapBindings;
  #bridgeBindings: BridgeBindings;
  #routeBindings: RouteBindings;
  #networkInterfaceBindings: NetworkInterfaceBindings;
  #tcpBindings: TcpBindings;
  #udpBindings: UdpBindings;
  #icmpBindings: IcmpBindings;

  ready: Promise<void>;
  readonly tcp: TcpTransport;
  readonly udp: UdpTransport;
  readonly ping: PingApi;
  readonly interfaces: NetworkInterfaces;
  readonly routes: RouteTable;

  constructor(options: NetworkStackOptions = {}) {
    this.#options = {
      ...options,
      initializeLoopback: options.initializeLoopback ?? true,
    };

    // Initialize bindings
    this.#loopbackBindings = new LoopbackBindings();
    this.#tunBindings = new TunBindings();
    this.#tapBindings = new TapBindings();
    this.#bridgeBindings = new BridgeBindings();
    this.routes = new RouteTable((netInterface) => {
      this.#interfaceHandle(netInterface);
    });
    this.#networkInterfaceBindings = new NetworkInterfaceBindings(this.routes);
    this.#routeBindings = new RouteBindings(this.routes, (netInterface) =>
      this.#interfaceHandle(netInterface)
    );

    this.tcp = {
      connect: async (options) => {
        this.#assertActive();
        await this.ready;
        this.#assertActive();
        return this.#tcpBindings.connect(options);
      },
      listen: async (options) => {
        this.#assertActive();
        await this.ready;
        this.#assertActive();
        return this.#tcpBindings.listen(options);
      },
    };
    this.udp = {
      open: async (options = {}) => {
        this.#assertActive();
        await this.ready;
        this.#assertActive();
        return this.#udpBindings.open(options);
      },
    };
    this.ping = {
      createSession: async (options) => {
        this.#assertActive();
        await this.ready;
        this.#assertActive();
        return this.#icmpBindings.createPingSession(options);
      },
    };
    this.interfaces = {
      createLoopback: async (options) => {
        this.#assertActive();
        await this.ready;
        this.#assertActive();
        const netInterface = await this.#loopbackBindings.create(options);
        this.#attachInterface(netInterface, options.ip);
        return netInterface;
      },
      createTun: async (options) => {
        this.#assertActive();
        await this.ready;
        this.#assertActive();
        const netInterface = await this.#tunBindings.create(options);
        this.#attachInterface(netInterface, options.ip);
        return netInterface;
      },
      createTap: async (options = {}) => {
        this.#assertActive();
        await this.ready;
        this.#assertActive();
        const netInterface = await this.#tapBindings.create(options);
        this.#attachInterface(netInterface, options.ip);
        return netInterface;
      },
      createBridge: async (options) => {
        this.#assertActive();
        await this.ready;
        this.#assertActive();
        const netInterface = await this.#bridgeBindings.create(options);
        this.#attachInterface(netInterface, options.ip);
        return netInterface;
      },
      remove: async (netInterface) => {
        this.#assertActive();
        await this.ready;
        this.#assertActive();

        this.#networkInterfaceBindings.detach(netInterface);
        this.routes.removeInterface(netInterface);

        switch (netInterface.type) {
          case 'loopback':
            return this.#loopbackBindings.remove(netInterface);
          case 'tun':
            return this.#tunBindings.remove(netInterface);
          case 'tap':
            return this.#tapBindings.remove(netInterface);
          case 'bridge':
            return this.#bridgeBindings.remove(netInterface);
          default:
            throw new Error('unknown interface type');
        }
      },
      [Symbol.iterator]: () => this.#listInterfaces(),
    };
    this.#dnsClient = new DnsClient(this.udp, {
      nameServer: options.nameServer ?? { ip: '127.0.0.1', port: 53 },
    });
    this.#tcpBindings = new TcpBindings(
      this.#dnsClient,
      this.routes,
      (netInterface) => this.#interfaceHandle(netInterface)
    );
    this.#udpBindings = new UdpBindings(this.#dnsClient, this.routes);
    this.#icmpBindings = new IcmpBindings(this.#dnsClient, this.routes);

    // Initialize the stack
    this.ready = this.#init().catch((error) => {
      this.#terminate();
      throw error;
    });
  }

  dispose(): Promise<void> {
    if (!this.#disposePromise) {
      this.#terminate();
      // An in-flight loader may finish, but the terminal guard prevents it
      // from registering an instance or installing a late packet timer.
      this.#disposePromise = this.ready.then(
        () => {},
        () => {}
      );
    }
    return this.#disposePromise;
  }

  #assertActive() {
    if (this.#disposedError) throw this.#disposedError;
  }

  #terminate() {
    if (this.#disposedError) return;
    const error = new NetworkError('ENETDOWN', 'network stack disposed');
    this.#disposedError = error;
    this.#loop?.stop();
    this.#loop = undefined;
    for (const netInterface of this.#listInterfaces()) {
      this.#networkInterfaceBindings.detach(netInterface, true);
      this.routes.removeInterface(netInterface);
    }
    for (const bindings of [
      this.#tcpBindings,
      this.#udpBindings,
      this.#icmpBindings,
      this.#loopbackBindings,
      this.#tunBindings,
      this.#tapBindings,
      this.#bridgeBindings,
      this.#networkInterfaceBindings,
      this.#routeBindings,
    ])
      bindings.dispose(error);
  }

  async #init() {
    const wasi = new WASI(
      [],
      [],
      [
        new OpenFile(new File([])), // stdin
        ConsoleStdout.lineBuffered((msg) =>
          console.log(`[WASI stdout] ${msg}`)
        ),
        ConsoleStdout.lineBuffered((msg) =>
          console.warn(`[WASI stderr] ${msg}`)
        ),
      ]
    );

    const source = fetchFile(
      new URL('../tcpip.wasm', import.meta.url),
      'application/wasm'
    );

    // Instantiate with both WASI and custom imports
    const { instance } = await WebAssembly.instantiateStreaming(source, {
      wasi_snapshot_preview1: wasi.wasiImport,
      env: {
        ...this.#loopbackBindings.imports,
        ...this.#tunBindings.imports,
        ...this.#tapBindings.imports,
        ...this.#bridgeBindings.imports,
        ...this.#routeBindings.imports,
        ...this.#tcpBindings.imports,
        ...this.#udpBindings.imports,
        ...this.#icmpBindings.imports,
      },
    });

    this.#assertActive();
    const raw = instance as WasmInstance;
    const loop = new StackLoop(raw);
    // Every call into the stack goes through the loop's exports, so the
    // loop hears whatever a call queued (a looped-back packet) or armed (a
    // TCP retransmission, an ARP request).
    const wasmInstance = { exports: loop.exports } as WasmInstance;

    this.#loopbackBindings.register(wasmInstance.exports);
    this.#tunBindings.register(wasmInstance.exports);
    this.#tapBindings.register(wasmInstance.exports);
    this.#bridgeBindings.register(wasmInstance.exports);
    this.#networkInterfaceBindings.register(wasmInstance.exports);
    this.#routeBindings.register(wasmInstance.exports);
    this.#tcpBindings.register(wasmInstance.exports);
    this.#udpBindings.register(wasmInstance.exports);
    this.#icmpBindings.register(wasmInstance.exports);

    // Our WASM binary is a WASI reactor module (ie. a lib),
    // so we call `initialize()` instead of `start()`.
    wasi.initialize(raw);

    // Readiness includes the default addresses and connected routes. Use the
    // registered bindings directly: the public interface API awaits ready.
    if (this.#options.initializeLoopback) {
      const ip = '127.0.0.1/8';
      const loopback = await this.#loopbackBindings.create({ ip });
      this.#attachInterface(loopback, ip);
      await loopback.addAddress('::1/128');
      this.#assertActive();
    }

    // Run lwIP's main loop (required in NO_SYS mode) when it has work.
    this.#loop = loop;
    loop.start();
  }

  *#listInterfaces(): IterableIterator<NetworkInterface> {
    yield* this.#loopbackBindings.interfaces.values();
    yield* this.#tunBindings.interfaces.values();
    yield* this.#tapBindings.interfaces.values();
    yield* this.#bridgeBindings.interfaces.values();
  }

  #interfaceHandle(netInterface: NetworkInterface): number {
    this.#assertActive();
    for (const bindings of [
      this.#loopbackBindings,
      this.#tunBindings,
      this.#tapBindings,
      this.#bridgeBindings,
    ]) {
      for (const [handle, candidate] of bindings.interfaces) {
        if (candidate === netInterface) return Number(handle);
      }
    }
    throw new Error('route interface does not belong to this network stack');
  }

  #attachInterface(netInterface: NetworkInterface, initialAddress?: string) {
    this.#assertActive();
    this.#networkInterfaceBindings.attach(
      netInterface,
      this.#interfaceHandle(netInterface),
      initialAddress ? [initialAddress] : []
    );
  }

  /**
   * @deprecated Use `stack.interfaces.createLoopback()` instead.
   */
  createLoopbackInterface(
    ...args: Parameters<NetworkStack['createLoopbackInterface']>
  ): ReturnType<NetworkStack['createLoopbackInterface']> {
    return this.interfaces.createLoopback(...args);
  }

  /**
   * @deprecated Use `stack.interfaces.createTun()` instead.
   */
  createTunInterface(
    ...args: Parameters<NetworkStack['createTunInterface']>
  ): ReturnType<NetworkStack['createTunInterface']> {
    return this.interfaces.createTun(...args);
  }

  /**
   * @deprecated Use `stack.interfaces.createTap()` instead.
   */
  createTapInterface(
    ...args: Parameters<NetworkStack['createTapInterface']>
  ): ReturnType<NetworkStack['createTapInterface']> {
    return this.interfaces.createTap(...args);
  }

  /**
   * @deprecated Use `stack.interfaces.createBridge()` instead.
   */
  createBridgeInterface(
    ...args: Parameters<NetworkStack['createBridgeInterface']>
  ): ReturnType<NetworkStack['createBridgeInterface']> {
    return this.interfaces.createBridge(...args);
  }

  /**
   * @deprecated Use `stack.interfaces.remove()` instead.
   */
  removeInterface(
    ...args: Parameters<NetworkStack['removeInterface']>
  ): ReturnType<NetworkStack['removeInterface']> {
    return this.interfaces.remove(...args);
  }

  /**
   * @deprecated Use `stack.tcp.listen()` instead.
   */
  listenTcp(
    ...args: Parameters<NetworkStack['listenTcp']>
  ): ReturnType<NetworkStack['listenTcp']> {
    return this.tcp.listen(...args);
  }

  /**
   * @deprecated Use `stack.tcp.connect()` instead.
   */
  connectTcp(
    ...args: Parameters<NetworkStack['connectTcp']>
  ): ReturnType<NetworkStack['connectTcp']> {
    return this.tcp.connect(...args);
  }

  /**
   * @deprecated Use `stack.udp.open()` instead.
   */
  openUdp(
    ...args: Parameters<NetworkStack['openUdp']>
  ): ReturnType<NetworkStack['openUdp']> {
    return this.udp.open(...args);
  }

  /**
   * @deprecated Use `stack.ping.createSession()` instead.
   */
  createPingSession(
    ...args: Parameters<NetworkStack['createPingSession']>
  ): ReturnType<NetworkStack['createPingSession']> {
    return this.ping.createSession(...args);
  }
}

/** The longest a timer may wait (setTimeout's own limit), ms. */
const MAX_TIMER_MS = 0x7fffffff;

/**
 * lwIP's main loop for a NO_SYS build: processes queued packets (eg.
 * loopback) and expired timeouts when they are due, not on a fixed tick.
 *
 * After each turn, and after any call into the stack, it asks the stack how
 * long it may wait (`next_timeout_ms`) and sets one timer for that. A
 * stack with nothing pending sets no timer at all, so an idle stack costs
 * its host no wakeups.
 */
export class StackLoop {
  readonly exports: WasmInstance['exports'];
  #raw: WasmInstance['exports'];
  #timer?: ReturnType<typeof setTimeout>;
  /** When the pending timer fires (performance.now()), or Infinity. */
  #due = Number.POSITIVE_INFINITY;
  #checkQueued = false;
  #running = false;
  #started = false;
  #stopped = false;

  constructor(instance: WasmInstance) {
    this.#raw = instance.exports;
    const wrapped: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(instance.exports)) {
      wrapped[name] =
        typeof value === 'function' && !LOOP_EXPORTS.has(name)
          ? (...args: unknown[]) => {
              try {
                return (value as (...args: unknown[]) => unknown)(...args);
              } finally {
                this.#changed();
              }
            }
          : value;
    }
    this.exports = wrapped as WasmInstance['exports'];
  }

  /** Begins running turns when they are due. */
  start() {
    this.#started = true;
    this.#reschedule();
  }

  /** Stops for good: no turn runs after this. */
  stop() {
    this.#stopped = true;
    this.#clear();
  }

  /** Whether a turn is pending, and in how many ms (for tests). */
  get pending(): number | null {
    return this.#timer === undefined
      ? null
      : Math.max(0, this.#due - performance.now());
  }

  #clear() {
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#due = Number.POSITIVE_INFINITY;
  }

  /** A call into the stack returned: look again once the caller is done. */
  #changed() {
    if (!this.#started || this.#running || this.#checkQueued || this.#stopped)
      return;
    this.#checkQueued = true;
    queueMicrotask(() => {
      this.#checkQueued = false;
      this.#reschedule();
    });
  }

  #reschedule() {
    if (!this.#started || this.#stopped) return;
    const next = this.#raw.next_timeout_ms();
    if (next < 0) {
      this.#clear();
      return;
    }
    const ms = Math.min(next, MAX_TIMER_MS);
    const due = performance.now() + ms;
    // An earlier turn already pending runs first and asks again.
    if (this.#timer !== undefined && this.#due <= due) return;
    this.#clear();
    this.#due = due;
    this.#timer = setTimeout(this.#turn, ms);
  }

  #turn = () => {
    this.#timer = undefined;
    this.#due = Number.POSITIVE_INFINITY;
    if (this.#stopped) return;
    this.#running = true;
    try {
      this.#raw.process_queued_packets();
      if (!this.#stopped) this.#raw.process_timeouts();
    } finally {
      this.#running = false;
    }
    this.#reschedule();
  };
}

/** The loop's own exports, which it calls without looking again. */
const LOOP_EXPORTS = new Set([
  'process_queued_packets',
  'process_timeouts',
  'next_timeout_ms',
  'malloc',
  'free',
]);
