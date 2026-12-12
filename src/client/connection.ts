/* Copyright(C) 2019-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * connection.ts: ConnectionMonitor - the connection-state machine, restart detection, and the recovery coordinator that folds the transport throttle and the
 * events-stream stall into one observable health surface.
 */

/**
 * {@link ConnectionMonitor} is the single coordinator that responds to the signals the layers below it detect: the transport's throttle rails, which are its circuit
 * breaker's verdict on whether the controller is serving (no answer, a 5xx or a 429 counting against it), and the events stream's error rail, which is its watchdog's
 * verdict on whether the notification channel is still alive. Detection stays with the resource that owns the signal; the response - verify, re-bootstrap, relaunch, and
 * the state machine that narrates it - lives here. That is the same split the throttle and the stall already use, and this is the responding half of it.
 *
 * **The monitor is state machine and policy; it does not own a raw event stream.** The notification socket has to be replaced on recovery, because the stream
 * never reconnects itself - it tears down on a stall and stops. Fusing that lifecycle into the monitor would pile two responsibilities into one class and force
 * paired attach-and-detach bookkeeping on every relaunch. So the replaceable stream lives behind a small owner that presents a stable surface, and the monitor
 * wires into it exactly once.
 *
 * **The state is derived rather than stored.** It is the recovery phase, except that a tripped breaker shows as `throttled` when it is the only thing wrong. Once
 * recovery is underway the recovery phase wins, because then the monitor rather than the breaker owns re-probing, and "lost" or "reconnecting" is the more
 * actionable answer than "cooling down". A transition is therefore just "recompute after any input, and announce when the answer changed" - there is no transition
 * table to fall out of step with the machine.
 *
 * **Coupling is narrow and inverted.** The transport dependency is the structural {@link ThrottleSource} - the throttle verdict and its rails, nothing more -
 * rather than the concrete class; the store is read only through its public observation surface; and every other piece of I/O is an injected function the
 * composition root supplies. The monitor imports no live object from below: its value imports from the transport are the pure failure classifier and the
 * connection-fault level table it levels the lost line by, code that holds no connection, no timer and no state. The monitor publishes on no diagnostics channel of
 * its own, because it does not know which controller it is monitoring: the client that does know owns every publish.
 *
 * @module AccessConnectionMonitor
 */
import { ACCESS_REBOOT_UPTIME_DROP_MINIMUM, ACCESS_RECOVERY_BACKOFF_MS, ACCESS_RECOVERY_REFUSAL_SCHEDULE_MS, ACCESS_RECOVERY_STEADY_INTERVAL_MS } from "../settings.ts";
import { AccessAbortedError, AccessError, AccessNetworkError, controllerReadinessOf, formatErrorChain, isControllerRefusal, isSignInRefusal,
  statusErrorOf } from "../errors.ts";
import type { AccessEventPacket, Nullable } from "../types/index.ts";
import type { AccessControllerReadiness } from "../errors.ts";
import type { AccessLogging } from "../logging.ts";
import type { AccessWireEvent } from "../protocol/events.ts";
import type { Clock } from "../clock.ts";
import { EventBus } from "../event-bus.ts";
import type { EventStream } from "../transport/events-stream.ts";
import type { StateStore } from "../state/store.ts";
import type { StreamOptions } from "../event-bus.ts";
import { classifyTransportError } from "../transport/failure.ts";
import { connectionFaultLevel } from "../transport/connection-fault.ts";
import { noopLog } from "../logging.ts";
import { selectControllerUptime } from "../state/selectors.ts";
import { wallClock } from "../clock.ts";

/* The shape the cause-chosen delay generator walks: staged delays, then a steady floor. The refusal schedule is published in this shape and the network cadence as
 * separate constants for its ladder and its floor, so this composes the network pair into it once. The interface's readonly members are what let one variable hold
 * either schedule, the refusal constant's readonly tuple included.
 */
interface RecoverySchedule {

  readonly backoff: readonly number[];
  readonly steady: number;
}

const NETWORK_RECOVERY_SCHEDULE_MS: RecoverySchedule = { backoff: ACCESS_RECOVERY_BACKOFF_MS, steady: ACCESS_RECOVERY_STEADY_INTERVAL_MS };

/* The wait, in milliseconds, a controller asked for through the Retry-After header of the status error a fault carries, or zero when it asked for none. A value of
 * digits alone is a count of seconds and is read first, because only what is not such a count is tried as an HTTP date: a bare count such as "120" also parses as
 * a date, in the year 120. An HTTP date is read as the wait from the time of day until it. Anything else, a zero, or a date already past is no hint.
 */
function hintedWaitMs(fault: Nullable<AccessError>, now: number): number {

  const hint = statusErrorOf(fault)?.headers?.["retry-after"];

  if(hint === undefined) {

    return 0;
  }

  const waitMs = /^[0-9]+$/.test(hint) ? (Number(hint) * 1000) : (Date.parse(hint) - now);

  // A date that does not parse leaves the difference not a number, which compares false here as a zero or a past date does.
  return (waitMs > 0) ? waitMs : 0;
}

// The recovery sub-state the monitor keeps. The observable state widens this with the derived throttle verdict, so the breaker's answer never has to be mirrored
// into a field of our own - it is read live from the transport.
/** @internal */
type RecoveryPhase = "degraded" | "healthy" | "lost" | "reconnecting";

// The class a lost connection is announced as, chosen by what clears the loss: the controller stops refusing the sign-in, stops limiting requests or becomes
// ready, a person fixes the certificate or the address, or the fault heals itself. Each class carries its own sentence and level, and an episode announces its
// loss again whenever the class changes.
/** @internal */
type LossClass = AccessControllerReadiness | "mustFix" | "refused" | "selfHealing";

/* The lost line for each class. A refused sign-in and a fault a person must fix log at error, because nothing changes until someone acts; a controller limiting
 * requests or not ready yet, and a fault that heals itself, log at warning, which is the floor, because a lost connection always matters to a user even when
 * recovery will clear it.
 */
const LOSS_ANNOUNCEMENTS: Readonly<Record<LossClass, { readonly level: "error" | "warn"; readonly sentence: string }>> = {

  limiting: { level: "warn",
    sentence: "The UniFi Access controller is rate limiting requests; the connection is lost and recovery is retrying on the slower refusal schedule." },
  mustFix: { level: "error",
    sentence: "The UniFi Access controller cannot be reached until its certificate or its address is fixed; the connection is lost and recovery is polling." },
  "not-ready": { level: "warn", sentence: "The UniFi Access controller is not ready yet; the connection is lost and recovery is polling until it is ready." },
  refused: { level: "error",
    sentence: "The UniFi Access controller is refusing the sign-in; the connection is lost and recovery is retrying on the slower refusal schedule." },
  selfHealing: { level: "warn", sentence: "The UniFi Access controller appears unreachable; the connection is lost and recovery is polling." }
};

/* The class a loss is announced as. A refused sign-in is read first, and the controller's own readiness answer after it, both above the level table, which reads
 * a refusal and a status alike as a codeless failure like any other error type of this library's own: a controller that answered is neither a fault a person must
 * fix nor an unreachable one. Every other reason asks the table with `open` false, and that is the rule's own answer rather than a choice: every reason a loss is
 * concluded on is a one-shot request (the reachability probe, the re-bootstrap) or a relaunch whose stream never opened, because a relaunch whose stream opens is a
 * recovery. The table's error, a certificate nothing trusts or a host name that does not resolve, is a fault a person must fix, and every other answer, quiet among
 * them, is a fault that heals itself, which is what holds the lost line at warning or above.
 */
function lossClassOf(reason: AccessError): LossClass {

  if(isSignInRefusal(reason)) {

    return "refused";
  }

  const readiness = controllerReadinessOf(reason);

  if(readiness !== null) {

    return readiness;
  }

  return (connectionFaultLevel(classifyTransportError(reason), { open: false }) === "error") ? "mustFix" : "selfHealing";
}

/**
 * The connection's observable state. `healthy` is steady operation; `degraded` means a fault was seen and reachability is being probed; `reconnecting` means the
 * controller answered and the monitor is re-bootstrapping and relaunching the notification stream; `lost` means a recovery attempt failed, and recovery is
 * retrying on the schedule its cause calls for, the lost line and `controllerLost` naming the class that cause is announced as; `throttled` means the transport's
 * breaker is open and holding requests back. The throttle verdict is read live from the transport and takes precedence only while nothing else is wrong.
 *
 * @category Client
 */
export type ConnectionState = RecoveryPhase | "throttled";

/**
 * One edge of the connection state machine, carried on the `stateChanged` rail and yielded by {@link ConnectionMonitor.observe}. `reason` is present when a typed
 * fault - a stall, a failed reachability probe - is what drove the edge, and it holds that failure's whole cause chain as {@link formatErrorChain} renders it, so
 * the controller's own diagnosis reaches a consumer rather than the wrapper's sentence alone: the edge into `lost` renders its fault exactly as the lost line logs
 * it.
 *
 * @category Client
 */
export interface ConnectionTransition {

  from: ConnectionState;
  reason?: string;
  to: ConnectionState;
}

/**
 * The events {@link ConnectionMonitor} publishes on its three-rail surface.
 *
 * - `stateChanged` fires on every edge of the state machine.
 * - `controllerLost` fires when the controller is concluded lost, and again whenever the class the loss is announced as changes, carrying the fault that settled
 *   it.
 * - `controllerRebooted` fires when the controller's reported uptime falls far enough to read as a restart, carrying both readings.
 * - `controllerRecovered` fires when recovery completes after the connection was lost, into `healthy` or into `throttled` when the transport's breaker is open.
 * - `throttleEntered` and `throttleExited` forward the transport breaker's own transitions.
 *
 * @category Client
 */
export interface ConnectionEvents {

  controllerLost: [reason: AccessError];
  controllerRebooted: [info: { newUptime: number; previousUptime: number }];
  controllerRecovered: [];
  stateChanged: [transition: ConnectionTransition];
  throttleEntered: [];
  throttleExited: [];
}

/**
 * The transport surface the monitor depends on: the throttle verdict and the two throttle rails, and nothing else. Expressing it as a structural type rather than
 * as the concrete transport is what makes the narrow coupling a guarantee the compiler holds - the monitor cannot reach the request path or the breaker's
 * internals, because this type does not expose them. The real transport satisfies it structurally.
 *
 * @category Client
 */
export interface ThrottleSource {

  readonly isThrottled: boolean;
  on(event: "throttleEntered" | "throttleExited", handler: () => void): Disposable;
}

/**
 * Construction options for {@link ConnectionMonitor}. Every piece of I/O is an injected function the composition root supplies, mirroring how every other
 * subsystem in this library inverts its dependencies.
 *
 * - `eventStreamFactory` builds a notification stream. It is the single construction path, used for the initial stream and for every relaunch, and its optional
 *   signal binds only to the initial connect - a relaunch must not inherit a signal that may already have fired.
 * - `packetSink` and `rawPacketSink` receive what the live stream decodes; the composition root fans them into the store and the client's own rails.
 * - `reBootstrap` re-reads what the client seeded from - the documents where it holds credentials, the official listings and the lock rule of each listed door
 *   bound to a hub where it holds only a token - and applies it, so recovery re-seeds state through the path the connect seed took.
 * - `refreshAdminStatus` re-checks the account's privilege after a successful relaunch. It is called and not awaited, so a slow or hanging check cannot hold
 *   recovery open.
 * - `verify` is the reachability probe.
 * - `store` is read only through its observation surface; `transport` is the narrow throttle source.
 * - `signal` cancels the initial connect.
 *
 * @category Client
 */
export interface ConnectionMonitorOptions {

  clock?: Clock;
  eventStreamFactory: (signal?: AbortSignal) => EventStream;
  log?: AccessLogging;
  packetSink: (event: AccessWireEvent) => void;
  rawPacketSink: (packet: AccessEventPacket) => void;
  reBootstrap: (signal?: AbortSignal) => Promise<void>;
  refreshAdminStatus: (signal?: AbortSignal) => Promise<Nullable<boolean>>;
  signal?: AbortSignal;
  store: StateStore;
  transport: ThrottleSource;
  verify: (signal?: AbortSignal) => Promise<void>;
}

/**
 * Owns the replaceable notification stream behind a stable surface, so the monitor subscribes once and never re-attaches across relaunches. It builds each inner
 * stream through the one injected factory, bridges that stream's packets to the injected sinks, and forwards its faults to the callback the monitor wired.
 *
 * Construction allocates nothing. The first socket is built by `open()`, which is what lets the guard around the composition root's connect cover every resource
 * the stream takes: a constructor that allocates I/O cannot be made exception-safe by the code that calls it.
 *
 * The bridges attach synchronously at build time, before anything awaits the open handshake, which preserves the property the composition root relies on: a
 * subscription in place before the socket can deliver anything. On relaunch the subscriptions are disposed *before* the old stream is torn down, so a dying
 * socket's late frames reach neither the monitor nor a consumer.
 *
 * It listens only for faults. The stream routes the faults of a stream that opened onto that rail - a stall, a socket error, a peer dropping a live socket,
 * which is how a controller going down arrives, and a frame that does not decode or carries no notification envelope - while a close the stream initiated itself,
 * and any failure that lands before it opened, stay off it. So the fault rail alone is the recovery signal, and one malformed frame costs a full recovery, a price
 * accepted because no controller has been seen to send one.
 */
class ManagedEventStream implements AsyncDisposable {

  readonly #factory: (signal?: AbortSignal) => EventStream;
  readonly #onError: (error: AccessError) => void;
  readonly #packetSink: (event: AccessWireEvent) => void;
  readonly #rawPacketSink: (packet: AccessEventPacket) => void;

  // Whether the owner has been disposed, which a relaunch reads once its teardown settles, so a disposal that landed during that teardown builds nothing after it.
  #disposed = false;
  // The current inner stream and the bridges into it. Both are replaced together on a relaunch, so they can never describe different sockets, and neither exists
  // until open() builds the first one.
  #stream: Nullable<EventStream> = null;
  #subscriptions: Disposable[] = [];

  constructor(options: {
    factory: (signal?: AbortSignal) => EventStream;
    onError: (error: AccessError) => void;
    packetSink: (event: AccessWireEvent) => void;
    rawPacketSink: (packet: AccessEventPacket) => void;
  }) {

    this.#factory = options.factory;
    this.#onError = options.onError;
    this.#packetSink = options.packetSink;
    this.#rawPacketSink = options.rawPacketSink;
  }

  /**
   * Build the first stream and wait for it to open. The caller's signal binds to this connect alone and is never carried into a relaunch, which must not inherit a
   * signal that may already have fired. The owner holds one stream at a time, so a later call waits on the stream already built rather than building a second whose
   * bridges would deliver every frame twice, and a disposed owner builds nothing, since a stream built then would have no owner left to close it.
   */
  async open(signal?: AbortSignal): Promise<void> {

    if(this.#disposed) {

      throw new AccessAbortedError("The UniFi Access connection monitor was disposed.");
    }

    const stream = this.#stream ?? this.#build(signal);

    this.#stream = stream;

    await stream.opened;
  }

  /**
   * Tear the current stream down and bring a fresh one up, then wait for it to open. There is no cursor to carry across: the controller offers no replay, so a
   * relaunched stream simply starts from now, and the re-bootstrap that precedes it is what covers whatever was missed. A disposal that lands during the teardown
   * has ended the owner, so the relaunch then resolves having built nothing, since a stream built after disposal would have no owner left to close it; the monitor
   * reads its own lifetime before it acts on the answer.
   */
  async relaunch(): Promise<void> {

    await this.#teardown();

    if(this.#disposed) {

      return;
    }

    const stream = this.#build();

    this.#stream = stream;

    await stream.opened;
  }

  /** Detach the bridges and tear the current stream down. Safe to call more than once, through the stream's own repeat-safe close. */
  async [Symbol.asyncDispose](): Promise<void> {

    this.#disposed = true;

    await this.#teardown();
  }

  // Build one stream and attach the stable bridges synchronously, before the socket can deliver anything, tracking them so teardown can detach them first.
  #build(signal?: AbortSignal): EventStream {

    const stream = this.#factory(signal);

    this.#subscriptions = [ stream.on("packet", (event): void => this.#packetSink(event)),
      stream.on("rawPacket", (packet): void => this.#rawPacketSink(packet)), stream.on("error", (error): void => this.#onError(error)) ];

    return stream;
  }

  // Detach the bridges, then tear the stream down. Disposing the subscriptions first is what guarantees the close this triggers, and any frame still in flight,
  // reaches nobody. A teardown that runs before the first open finds no bridges to detach and no stream to close.
  async #teardown(): Promise<void> {

    for(const subscription of this.#subscriptions) {

      subscription[Symbol.dispose]();
    }

    this.#subscriptions = [];

    await this.#stream?.[Symbol.asyncDispose]();
  }
}

/**
 * The connection coordinator. Constructed by the client; consumers read it as `client.connection`.
 *
 * @category Client
 */
export class ConnectionMonitor {

  readonly #bus: EventBus<ConnectionEvents>;
  readonly #clock: Clock;
  // The connect caller's signal, held for the open the composition root drives. It binds to that first connect alone, so a relaunch never inherits it.
  readonly #connectSignal: AbortSignal | undefined;
  // One AbortController for the monitor's lifetime. It ends the uptime-observation loop and any recovery wait; disposal aborts it.
  readonly #controller = new AbortController();
  readonly #log: AccessLogging;
  readonly #managed: ManagedEventStream;
  /* The initial handshake, held here as a deferred rather than delegated to the stream, because the stream that answers it does not exist until open() builds one.
   * A consumer may read `connection.opened` from the moment it holds a client, so the promise has to exist first and be settled by whichever arrives: the open, or
   * a disposal that means the open never will.
   */
  readonly #opened = Promise.withResolvers<undefined>();
  readonly #reBootstrap: (signal?: AbortSignal) => Promise<void>;
  readonly #refreshAdminStatus: (signal?: AbortSignal) => Promise<Nullable<boolean>>;
  readonly #store: StateStore;
  readonly #throttleSubscriptions: Disposable[];
  readonly #transport: ThrottleSource;
  readonly #verifyProbe: (signal?: AbortSignal) => Promise<void>;

  /* The state machine's own bookkeeping. The observable state is derived from the phase and the transport's live verdict rather than stored. `#lastFault` is the most
   * recent typed fault: it supplies a transition's reason and the lost announcement's payload, and whether it is a refusal, a refused sign-in or a rate limit alike,
   * chooses the recovery schedule. `#announcedLoss` is the class the episode's loss was last announced as, null until an episode reaches lost, so a loss is announced
   * again only when its class changes, recovery is announced only after a genuine loss, and `isLost` is its public reading. `#reportedState` caches the last announced
   * value purely to dedup. `#recovering` keeps a re-entrant fault from starting a second loop, and `#recoveryWake` is the handle that lets a detected restart interrupt
   * a parked wait. `#lastUptime` is the restart detector's baseline: seeded at construction from what the store already holds, updated on every yield, and dying with
   * the monitor - there is no reset path because there is no lifecycle event that would want one.
   */
  #announcedLoss: Nullable<LossClass> = null;
  #lastFault: Nullable<AccessError> = null;
  #lastUptime: Nullable<number>;
  #phase: RecoveryPhase = "healthy";
  #recovering = false;
  #recoveryWake: Nullable<AbortController> = null;
  #reportedState: ConnectionState;

  constructor(options: ConnectionMonitorOptions) {

    this.#clock = options.clock ?? wallClock;
    this.#connectSignal = options.signal;
    this.#log = options.log ?? noopLog;
    this.#bus = new EventBus<ConnectionEvents>(this.#log);
    this.#reBootstrap = options.reBootstrap;
    this.#refreshAdminStatus = options.refreshAdminStatus;
    this.#store = options.store;
    this.#transport = options.transport;
    this.#verifyProbe = options.verify;

    // Build the stream owner. Its sinks and its fault callback are wired once here and re-attached internally on every relaunch, so the monitor never does paired
    // attach-and-detach bookkeeping. The owner allocates nothing until open(), which is what keeps this constructor pure assembly.
    this.#managed = new ManagedEventStream({

      factory: options.eventStreamFactory,
      onError: (error: AccessError): void => this.#onStreamFault(error),
      packetSink: options.packetSink,
      rawPacketSink: options.rawPacketSink
    });

    /* Seed the restart baseline and the dedup baseline before the loops that use them start. Reading the uptime here rather than adopting the first observed value
     * is what closes the first-window blind spot: a controller that restarts between the connect fetch and the first refresh would otherwise have its drop adopted
     * as the baseline and go unreported.
     */
    this.#lastUptime = selectControllerUptime(this.#store.snapshot());
    this.#reportedState = this.#derive();

    // Fold the transport's throttle rails in: forward them on our own surface and recompute. The transport already logs its own breaker transitions, so they are
    // not logged again here.
    this.#throttleSubscriptions = [
      this.#transport.on("throttleEntered", (): void => this.#onThrottle(true)),
      this.#transport.on("throttleExited", (): void => this.#onThrottle(false))
    ];

    /* Mark the handshake as handled, so a consumer that never reads `opened` - which is every consumer that simply holds the client - cannot turn a failed open or
     * a disposal into a process-level unhandled rejection. A real reader still receives the rejection, because both handlers run.
     */
    void this.#opened.promise.catch(() => undefined);

    // Watch the controller's uptime for a restart. The loop runs detached for the monitor's lifetime; disposal ends it.
    void this.#watchRestarts();
  }

  /** The current connection state, derived live from the recovery phase and the transport's throttle verdict, so it can never drift from a separately stored value. */
  get state(): ConnectionState {

    return this.#derive();
  }

  /** Whether the connection is in steady operation. */
  get isHealthy(): boolean {

    return this.#derive() === "healthy";
  }

  /**
   * Whether the current recovery episode has concluded the connection lost. It turns true at the episode's first loss, the edge into `lost` that fires
   * `controllerLost`, holds through every failed attempt and every `reconnecting` that follows, and turns false at the edge recovery completes on, into `healthy` or
   * into `throttled` when the transport's breaker is open, which is the edge `controllerRecovered` follows. A fault that recovers before any attempt fails never
   * turns it on.
   *
   * It changes only on a `stateChanged` transition: it is set before the edge into `lost` emits and cleared before the edge recovery completes on emits, so a
   * listener reads at each edge the value that edge stands for. Disposal emits no edge, so a disposed monitor keeps the value it last held.
   */
  get isLost(): boolean {

    return this.#announcedLoss !== null;
  }

  /**
   * Whether the transport's breaker is open. Delegated verbatim to the transport, whose circuit breaker is the single source of truth for whether the controller is
   * serving (no answer, a 5xx or a 429 counting against it).
   */
  get isThrottled(): boolean {

    return this.#transport.isThrottled;
  }

  /**
   * The initial open handshake. `connect()` drives it through {@link ConnectionMonitor.open} and tears the client down if it fails, and a disposal that lands
   * before the channel ever opened settles this as a cancellation rather than leaving a reader parked on it.
   */
  get opened(): Promise<void> {

    return this.#opened.promise;
  }

  /**
   * Open the realtime notification channel. This is the composition root's call, made once inside the guard that owns teardown: everything the socket allocates is
   * built here rather than while the monitor is being assembled, so a failure always has an owner that can dispose it. Either outcome settles
   * {@link ConnectionMonitor.opened}. The channel opens once: a later call waits on the channel already open or opening rather than opening a second, and a call
   * after disposal opens nothing.
   *
   * @throws {@link AccessAbortedError} if the connect signal cancels the handshake or the monitor has been disposed, or a transport-level `AccessError` when the
   *   socket cannot be opened.
   */
  async open(): Promise<void> {

    try {

      await this.#managed.open(this.#connectSignal);

      this.#opened.resolve(undefined);
    } catch(error) {

      this.#opened.reject(error);

      throw error;
    }
  }

  /**
   * Subscribe to a connection event. Returns a `Disposable`; prefer `using sub = connection.on(...)` so the listener detaches at scope exit.
   *
   * @param event   - The event to listen for.
   * @param handler - Invoked on each emission.
   *
   * @returns A `Disposable` that removes the listener when disposed.
   */
  on<K extends keyof ConnectionEvents>(event: K, handler: (...args: ConnectionEvents[K]) => void): Disposable {

    return this.#bus.on(event, handler);
  }

  /**
   * Wait for the next emission of a connection event. A wait still pending when the monitor is disposed rejects with an {@link AccessAbortedError}, so a wait that is
   * never awaited needs a rejection handler; an abort of the signal rejects it with an `AbortError` whose `cause` is the signal's reason.
   *
   * @param event - The event to await.
   * @param opts  - Optional abort signal that cancels the wait.
   *
   * @returns A promise resolving to the event's argument tuple.
   */
  async once<K extends keyof ConnectionEvents>(event: K, opts: { signal?: AbortSignal } = {}): Promise<ConnectionEvents[K]> {

    return this.#bus.once(event, opts);
  }

  /**
   * Stream every subsequent emission of a connection event until the signal aborts or the monitor is disposed. The disposal ends the iteration cleanly once every
   * emission made before it has been delivered; an abort rejects it with an `AbortError` whose `cause` is the signal's reason.
   *
   * @param event - The event to stream.
   * @param opts  - Stream options, including the abort signal.
   *
   * @returns An async iterable of the event's argument tuples.
   */
  stream<K extends keyof ConnectionEvents>(event: K, opts: StreamOptions = {}): AsyncIterable<ConnectionEvents[K]> {

    return this.#bus.stream(event, opts);
  }

  /**
   * Observe the state machine: every transition until the signal aborts or the monitor is disposed. Sugar over the `stateChanged` rail that unwraps the
   * single-element tuple and ends quietly on the caller's own abort.
   *
   * @param opts - Optional abort signal that terminates the iteration.
   *
   * @returns An async iterable of state transitions.
   */
  async *observe(opts: { signal?: AbortSignal } = {}): AsyncGenerator<ConnectionTransition> {

    try {

      for await(const [transition] of this.#bus.stream("stateChanged", opts)) {

        yield transition;
      }
    } catch(error) {

      if(opts.signal?.aborted === true) {

        return;
      }

      throw error;
    }
  }

  /**
   * Probe the controller's reachability on demand. Resolves when it answers and throws the classified error otherwise - the same probe the recovery loop uses,
   * exposed so a consumer can ask the question itself.
   *
   * @param opts - Optional abort signal.
   *
   * @throws The classified `FatalError` on a non-2xx, or a transport-level `AccessError` when the controller cannot be reached.
   */
  async verify(opts: { signal?: AbortSignal } = {}): Promise<void> {

    await this.#verifyProbe(opts.signal);
  }

  /**
   * Dispose the monitor: end the uptime-observation loop and any recovery wait, release the initial handshake, detach the throttle subscriptions, tear the
   * notification stream down, and end every stream and pending wait on the monitor's events. Safe to call more than once.
   */
  async [Symbol.asyncDispose](): Promise<void> {

    this.#controller.abort();

    /* Release anyone parked on the handshake. A disposal before the channel opened means the open is never coming, so the promise settles as the cancellation it
     * is rather than staying pending for the life of the process; a handshake that already settled keeps its own answer, because a settled deferred ignores this.
     */
    this.#opened.reject(new AccessAbortedError("The UniFi Access connection was disposed before its realtime notification channel opened."));

    for(const subscription of this.#throttleSubscriptions) {

      subscription[Symbol.dispose]();
    }

    await this.#managed[Symbol.asyncDispose]();

    // The bus closes last, after the notification stream's teardown has settled, so the close follows every emission the monitor makes.
    this.#bus.close(new AccessAbortedError("The UniFi Access connection monitor was disposed."));
  }

  // The one derivation of the observable state. The throttle verdict surfaces only while the recovery phase is healthy - that is, while the breaker is the only
  // thing wrong - so it is read straight from the transport rather than mirrored into a field. Once recovery is underway the phase wins, because the monitor rather
  // than the breaker owns re-probing then, and "lost" is a more actionable answer than "cooling down". The precedence follows the ownership boundary exactly.
  #derive(): ConnectionState {

    return (this.#transport.isThrottled && (this.#phase === "healthy")) ? "throttled" : this.#phase;
  }

  // Recompute and announce when the answer changed. The one place a transition is emitted, so the rail and the diagnostic can never disagree.
  #recompute(): void {

    const next = this.#derive();

    if(next === this.#reportedState) {

      return;
    }

    const from = this.#reportedState;

    this.#reportedState = next;
    this.#bus.emit("stateChanged", { from, to: next, ...((this.#lastFault !== null) && { reason: formatErrorChain(this.#lastFault) }) });
  }

  // Move to a phase and recompute. Entering `lost` goes through its own path instead, which owns the lost line and the `controllerLost` event.
  #enterPhase(phase: RecoveryPhase): void {

    this.#phase = phase;
    this.#recompute();
  }

  /* Conclude the connection is lost, recording the fault and the class it is announced as, which also marks the episode so the recovery that ends it is announced. One
   * rule announces the loss, in the lost line and on `controllerLost` alike: the episode's first loss, and each turn of its announced class, never a failed attempt that
   * leaves its class unchanged. The one derivation of the class chooses the line's sentence and its level, while the recovery schedule keeps its own refusal-or-not
   * reading of the same fault, so a refused sign-in turning into a rate limit is announced again on the rung it stood on.
   */
  #enterLost(reason: AccessError): void {

    const announced = lossClassOf(reason);
    const announce = announced !== this.#announcedLoss;

    this.#lastFault = reason;
    this.#phase = "lost";
    this.#announcedLoss = announced;
    this.#recompute();

    if(announce) {

      const { level, sentence } = LOSS_ANNOUNCEMENTS[announced];

      this.#log[level](sentence, { reason: formatErrorChain(reason) });
      this.#bus.emit("controllerLost", reason);
    }
  }

  // A throttle rail fired. Forward it and recompute, which is where the derived state starts or stops reflecting it.
  #onThrottle(entered: boolean): void {

    this.#bus.emit(entered ? "throttleEntered" : "throttleExited");
    this.#recompute();
  }

  // The notification channel faulted. Record it, mark the connection degraded if this is the first sign of trouble, and kick recovery. A close the stream itself
  // initiated raises nothing here, so this runs only for genuine faults.
  #onStreamFault(error: AccessError): void {

    this.#lastFault = error;
    this.#log.debug("The UniFi Access realtime notification channel faulted; beginning recovery.", { reason: formatErrorChain(error) });

    if(this.#phase === "healthy") {

      this.#enterPhase("degraded");
    }

    void this.#recover();
  }

  /* The wait before each successive recovery attempt, chosen per attempt from the most recent recorded fault: a refusal, a refused sign-in or a rate limit alike, walks
   * the refusal schedule, and anything else walks the network schedule. The choice is made when the loop asks for its next wait, which is after the attempt before it has
   * recorded its own fault, so each wait answers the attempt just made. A change of cause starts the other schedule at its first rung, because each ladder's delays are
   * measured from when its cause began...a refusal that follows a stretch of unreachability backs off from its own first refusal, and a controller that stops refusing
   * and becomes unreachable is probed at once. A refused sign-in that turns into a rate limit, or back, changes no schedule, so it keeps its rung. The unbounded tail is
   * what makes recovery poll indefinitely - the loop ends on success or disposal, never by running out of schedule.
   *
   * The same fault can carry a controller's own wait. A status error whose answer named a Retry-After asks recovery to wait at least that long, so each wait is
   * the larger of its rung and the hint, the hint capped at the refusal schedule's steady interval, which is the longest wait any schedule settles onto, so a
   * controller asking for an hour cannot hold recovery past it. A detected restart wakes a hinted wait as it wakes any other, because a hint the controller gave
   * before it restarted says nothing about the controller that came back.
   */
  *#recoveryDelays(): Generator<number> {

    let schedule: Nullable<RecoverySchedule> = null;
    let rung = 0;

    for(;;) {

      const chosen = isControllerRefusal(this.#lastFault) ? ACCESS_RECOVERY_REFUSAL_SCHEDULE_MS : NETWORK_RECOVERY_SCHEDULE_MS;

      if(chosen !== schedule) {

        schedule = chosen;
        rung = 0;
      }

      const rungMs = schedule.backoff[rung] ?? schedule.steady;
      const hintMs = Math.min(hintedWaitMs(this.#lastFault, this.#clock.now()), ACCESS_RECOVERY_REFUSAL_SCHEDULE_MS.steady);

      if(hintMs > rungMs) {

        this.#log.debug("The UniFi Access controller asked for more time, so recovery waits longer than its schedule before the next attempt.", { hintMs });
      }

      yield Math.max(rungMs, hintMs);
      rung++;
    }
  }

  /* The guarded recovery loop: a network schedule and a slower refusal schedule, chosen by the cause of the most recent fault and each walked out to a steady floor
   * that recovery then polls at for as long as the monitor lives.
   *
   * The delay generator yields the wait before each attempt - the chosen schedule's staged prefix, then its floor forever - so the loop itself is just "wait, then
   * attempt". A wait ends when it elapses and the attempt runs on schedule, when a detected restart wakes it so the attempt runs now rather than sleeping out a
   * backoff that a returned controller has made pointless, or when disposal aborts it and the loop ends. Recovery therefore keeps polling a slow-to-return or
   * refusing controller indefinitely rather than giving up after a handful of tries. The guard makes a re-entrant fault a no-op, so one episode runs one loop.
   */
  async #recover(): Promise<void> {

    if(this.#recovering) {

      return;
    }

    this.#recovering = true;

    try {

      for(const delay of this.#recoveryDelays()) {

        /* Park on the next delay, but make the wait interruptible by a wake that is distinct from disposal: the monitor's lifetime signal and a per-iteration wake
         * are composed, so disposal aborts the first and a detected restart the second. The composite is rebuilt per iteration and held weakly by the platform, so
         * these are reclaimed rather than accumulating. Sequential by design - each attempt must finish before the next is scheduled.
         */
        const wake = new AbortController();

        this.#recoveryWake = wake;

        try {

          // eslint-disable-next-line no-await-in-loop
          await this.#clock.delay(delay, { signal: AbortSignal.any([ this.#controller.signal, wake.signal ]) });
        } catch {

          // The delay aborted. Disposal means we are done; anything else is the wake, so we fall through and attempt now.
          if(this.#controller.signal.aborted) {

            return;
          }
        } finally {

          this.#recoveryWake = null;
        }

        // eslint-disable-next-line no-await-in-loop
        if(await this.#attemptRecovery()) {

          return;
        }
      }
    } catch {

      /* A genuine backstop rather than dead code. The attempt's own failure path logs the lost line through the injected logger and announces on the event bus,
       * whose wrapper contains a listener's throw by logging it through that same logger. The injected logger is therefore what this still guards: one that throws
       * would propagate back to here, and swallowing it keeps this detached loop from surfacing as an unhandled rejection. The wait's own abort is handled inside
       * the loop, so this does not fire on disposal.
       */
    } finally {

      this.#recovering = false;
    }
  }

  // Wake a parked recovery wait so its next attempt runs at once. A no-op when recovery is not parked - between attempts, or not recovering at all.
  #wakeRecovery(): void {

    this.#recoveryWake?.abort();
  }

  /* One recovery attempt: probe, re-bootstrap, relaunch. The probe always dispatches as a recovery trial, so it goes out at this loop's cadence rather than waiting
   * out the breaker's cooldown - which is what makes this loop the single owner of how often a recovering client touches the controller. The credential leg's
   * re-bootstrap dispatches as a trial too; the token leg's re-reads the official listings as ordinary requests, which the probe's success has already let through
   * by closing the breaker.
   *
   * The privilege re-check is issued and deliberately not awaited. A reconnect is the moment an account's rights may have changed, so it is worth asking, but the
   * answer gates nothing: recovery is complete when the channel is live, and awaiting a check that a struggling controller may never answer would hold the
   * connection in `reconnecting` for no reason. It carries the monitor's lifetime signal so a check still in flight at disposal is released; it does not need to
   * carry one for correctness, because the session refuses to write a verdict that no longer describes it.
   *
   * Disposal can land while any step is pending, so once each step settles the monitor's own signal is read before anything else runs: a disposed monitor's
   * attempt ends with no further phase, line, event or recovery, whether the step resolved or rejected, and the loop's next wait reads the same disposal and ends.
   */
  async #attemptRecovery(): Promise<boolean> {

    // Read through a call rather than as a property, because the compiler would otherwise carry the first reading across the awaits below as a constant.
    const disposed = (): boolean => this.#controller.signal.aborted;

    try {

      await this.#verifyProbe(this.#controller.signal);

      if(disposed()) {

        return false;
      }

      this.#enterPhase("reconnecting");
      this.#log.info("Reconnecting to the UniFi Access realtime notification channel.");

      await this.#reBootstrap(this.#controller.signal);

      if(disposed()) {

        return false;
      }

      await this.#managed.relaunch();

      if(disposed()) {

        return false;
      }

      void this.#refreshAdminStatusInBackground(this.#controller.signal);

      this.#onRecovered();

      return true;
    } catch(error) {

      const fault = (error instanceof AccessError) ? error :
        new AccessNetworkError("Recovery of the connection to the UniFi Access controller failed.", { cause: error });

      /* The attempt failed. Disposal means we are done: an attempt the monitor's own abort cut short learned nothing about the controller, so concluding it
       * unreachable would announce a loss that did not happen and warn about a client that is being torn down. Anything else is a real failure and drops to lost.
       */
      if(disposed()) {

        this.#log.debug("Recovery of the connection to the UniFi Access controller ended with its disposal.", { reason: formatErrorChain(fault) });

        return false;
      }

      this.#enterLost(fault);

      return false;
    }
  }

  /* The privilege re-check, run detached so a slow or hanging check cannot hold recovery open. A cancellation it is handed, the monitor's own or a disposed transport's
   * refusal, means a disposal landed mid-check, which is this task ending on schedule rather than a failure to report. The injected check absorbs every other refusal
   * itself - a controller it could not reach keeps the recorded verdict, which the check returns as the session reports it, `null` while no session is held - so anything
   * arriving here that is not a cancellation means that contract broke, which earns a debug line and nothing more, because the answer gates nothing. Either way the task
   * settles here rather than surfacing as an unhandled rejection.
   */
  async #refreshAdminStatusInBackground(signal: AbortSignal): Promise<void> {

    try {

      await this.#refreshAdminStatus(signal);
    } catch(error) {

      if(error instanceof AccessAbortedError) {

        return;
      }

      this.#log.debug("The UniFi Access administrative privilege re-check ended in a failure the session was expected to absorb.", error);
    }
  }

  // Recovery completed. Clear the fault and the loss before the edge recovery completes on, so isLost reads false on it, return to healthy, and announce a recovery
  // only when the episode had actually reached lost - a transient stall that re-bootstrapped without the controller ever going unreachable does not warrant one. The
  // transient case still confirms itself at the stream level, so each recovery logs exactly one closing line and the cases cannot both fire.
  #onRecovered(): void {

    const recovered = this.#announcedLoss !== null;

    this.#announcedLoss = null;
    this.#lastFault = null;
    this.#enterPhase("healthy");

    if(recovered) {

      this.#log.info("Recovered the connection to the UniFi Access controller.");
      this.#bus.emit("controllerRecovered");

      return;
    }

    this.#log.info("Reconnected the UniFi Access realtime notification channel.");
  }

  /* Watch the controller's reported uptime for a restart.
   *
   * The reading is the controller's own and is not a clock. Across a long horizon it tracks elapsed time, and a restart returns it to near zero; across a short one
   * the controller can serve the identical value twice, so flatness proves nothing either way. What a restart does produce is a large *decrease* - the whole of the
   * prior uptime, which is days on any controller that has been up - so a decrease past the floor is the signal, and anything smaller is treated as skew from a
   * mechanism whose magnitude was never bounded by observation.
   *
   * This is graded best-effort diagnostics, and nothing correctness-bearing depends on it. It produces an informational line, an event, and a wake for a parked
   * recovery wait. A missed restart costs the line and the event, because the recovery loop is already polling on its own cadence during any real outage; a false one
   * costs one wrong line, one event, and one early probe that finds a healthy controller.
   */
  async #watchRestarts(): Promise<void> {

    try {

      for await(const uptime of this.#store.observe(selectControllerUptime, { signal: this.#controller.signal })) {

        // The observer drains a value it queued before the abort, so a disposal that lands between an uptime change and its delivery still reaches this loop with
        // a value. The lifetime signal is read first, so a disposed monitor ends detection with no further line or event.
        if(this.#controller.signal.aborted) {

          return;
        }

        const previousUptime = this.#lastUptime;

        this.#lastUptime = uptime;

        if((previousUptime === null) || (uptime === null) || ((previousUptime - uptime) <= ACCESS_REBOOT_UPTIME_DROP_MINIMUM)) {

          continue;
        }

        this.#log.info("The UniFi Access controller appears to have restarted.");

        // A detected restart proves the controller is answering again, because this reading came back on a successful fetch. Wake any parked recovery so it relaunches
        // now rather than sleeping out a backoff, and wake before announcing: the bus contains a throwing controllerRebooted listener by logging it, so what the
        // order still guards against is the injected logger throwing from inside that announcement, which must not cost us the wake.
        this.#wakeRecovery();
        this.#bus.emit("controllerRebooted", { newUptime: uptime, previousUptime });
      }
    } catch {

      // The observation ends on abort when the monitor is disposed. That is the loop's normal end rather than an error. A listener's throw never reaches here, since
      // the bus contains it, so the one other thing this still guards is the injected logger throwing from the loop's own lines, which also ends the loop rather
      // than surfacing as an unhandled rejection from this detached loop.
    }
  }
}
