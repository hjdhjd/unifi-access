/* Copyright(C) 2019-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * context.ts: The narrow, package-internal dependency surface a device projection needs from the client.
 */
import type { AccessAccountIdentity } from "../transport/auth.ts";
import type { AccessLogging } from "../logging.ts";
import type { AccessRoutingView } from "../client/routing.ts";
import type { Nullable } from "../types/index.ts";
import type { StateStore } from "../state/store.ts";
import type { Transport } from "../transport/http.ts";

/**
 * The store as the devices tier is allowed to see it: the two read shapes and nothing else.
 *
 * This is what makes the tier's write-through rule a guarantee the compiler holds rather than a convention a reviewer has to notice. A device command advances the
 * controller and then waits for the realtime stream to report the change back, exactly as every other subscriber does; it never folds its own response into state.
 * Typing the context's store as this slice means the dispatch chokepoint is not reachable from the devices tier at all, so the rule cannot be broken by accident.
 *
 * @category Devices
 */
export type StateReader = Pick<StateStore, "observe" | "snapshot">;

/**
 * The package-internal surface a device projection - and the registry that mints them - depends on, supplied by the client at the composition root. It is
 * deliberately narrow, so none of the full client surface leaks into the devices tier and a test builds a small fake context rather than a whole client.
 *
 * A projection reads its record through `store` (a snapshot for its synchronous getters, an observation for its change stream) and issues its write-through
 * commands through `transport`, to the endpoint URLs it builds on `host`. That is the controller's URL authority rather than the address as configured: an IPv6
 * literal bracketed and any port kept, which is the form every URL the client composes reads. It holds no state of its own: it is a live view over the one source
 * of truth.
 *
 * `transport` is `null` on a client with no credentials, where the routing decision never takes a direct path, so a projection never dispatches through it. The
 * nullability states what such a client actually holds rather than making the tier's presence conditional on it.
 *
 * `routing` is the door operations that can take either of the controller's two APIs, and it is deliberately the routing view rather than the routing service or
 * the official facade. A projection holding the facade could issue an official call outside the routing decision; a projection holding the service could write to
 * the capability verdicts it keeps. This tier decides neither, and the type is what says so.
 *
 * `log` is carried on the same terms as every other subsystem the composition root wires together, each of which receives the client's own injected logger
 * regardless of whether it calls it yet; keeping the shape consistent here is what spares a future projection that does need to log from widening this type.
 *
 * `account` answers the account the credential session belongs to, or `null` where none is held or none has been read yet. It is an accessor rather than a value
 * because the context is built before connect's privilege check reads the account, and a session can read it again or drop it later, so a command reads it at the
 * moment it sends.
 *
 * @category Devices
 */
export interface AccessDeviceContext {

  readonly account: () => Nullable<AccessAccountIdentity>;
  readonly host: string;
  readonly log: AccessLogging;
  readonly routing: AccessRoutingView;
  readonly store: StateReader;
  readonly transport: Nullable<Transport>;
}
