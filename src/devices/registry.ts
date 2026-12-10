/* Copyright(C) 2019-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * registry.ts: The projection factory - typed device, hub, and access-point lookup and iteration over the current state.
 */
import type { AccessState, AccessStateDevice } from "../protocol/reducer.ts";
import { selectAccessPointEntries, soleHubDoor } from "../state/selectors.ts";
import { AccessDevice } from "./device.ts";
import type { AccessDeviceContext } from "./context.ts";
import { AccessHub } from "./hub.ts";
import type { AccessPointEntry } from "../state/selectors.ts";

/**
 * The projection factory the client composes. It turns identities into live handles over the current store snapshot: every modeled device as an
 * {@link AccessDevice}, each hub that drives one door as a command-bearing {@link AccessHub}, and each door of a hub that drives several as a handle of its own.
 *
 * Which view to reach for follows from what a consumer wants to do. `device` reaches any record, including the ones the other views deliberately withhold, and is
 * where configuration reads and writes happen. `hub` reaches the hardware that drives a single door. `accessPoint` reaches one door of a hub that drives several -
 * the view that exists because a consumer looking for "the hardware serving this door" would otherwise find nothing at every door but one of such a hub.
 *
 * Hub-capable records split three ways by how many doors their port bindings say they drive, read through the state tier's `soleHubDoor` and its access-point
 * expansion, which both read the protocol tier's one door rule. A record driving one door is a hub handle. A record driving several is withheld from the hub views,
 * because a door command issued through the whole record would have no one door to resolve to, and its doors are the access points. A record driving none - an
 * elevator controller, or a hub a token-only census placed at the building - has no door handle at all. Every record stays reachable through `device` for
 * configuration whichever way it splits, and no record is reachable through both the hub views and the access points.
 *
 * Every handle carries the hardware's own address, published on a hub handle as {@link AccessHub.hubId}: the record's own identity for a whole hub, and the hub's
 * for one door of a hub driving several, whose own identity is its port's. Every device-addressed write and every routing decision reads that address.
 *
 * Handles are not cached: each lookup or iteration mints fresh ones. That is deliberate and cheap - a handle is a thin view over the single source of truth, and
 * identity is meaningless for a value that only reads through.
 *
 * @category Devices
 */
export class AccessDeviceRegistry {

  readonly #ctx: AccessDeviceContext;

  constructor(ctx: AccessDeviceContext) {

    this.#ctx = ctx;
  }

  /**
   * Look up any modeled device by identity, or `undefined` when the current state holds no such device.
   *
   * @param id - The device's `unique_id`.
   *
   * @returns A live device handle, or `undefined`.
   */
  device(id: string): AccessDevice | undefined {

    return (this.#ctx.store.snapshot().devices.get(id) === undefined) ? undefined : new AccessDevice(this.#ctx, id, deviceSelector(id));
  }

  /**
   * Every modeled device in the current state, as live handles. Includes the records of hubs driving several doors or none, which the hub views withhold.
   *
   * @returns The device handles.
   */
  devices(): readonly AccessDevice[] {

    return [...this.#ctx.store.snapshot().devices.keys()].map((id) => new AccessDevice(this.#ctx, id, deviceSelector(id)));
  }

  /**
   * Look up a hub that drives one door by identity, or `undefined` when the current state holds no hub-capable device under it driving exactly one door.
   *
   * A hub driving several doors answers `undefined` here even though it is hub-capable, because a door command issued against the whole hub would have no one door
   * to resolve to. Reach its doors through {@link AccessDeviceRegistry.accessPoint} instead, and the record itself through {@link AccessDeviceRegistry.device}. A hub
   * driving no door answers `undefined` too, and is reachable through {@link AccessDeviceRegistry.device} alone.
   *
   * The handle keeps answering to that rule after the lookup: a record that comes to drive several doors, or none, reads as absent through it from that dispatch on,
   * exactly as a record that left the state does, rather than commanding a door its record no longer drives alone.
   *
   * @param id - The device's `unique_id`.
   *
   * @returns A live hub handle, or `undefined`.
   */
  hub(id: string): AccessHub | undefined {

    return (soleHubRecord(this.#ctx.store.snapshot(), id) === undefined) ? undefined : new AccessHub(this.#ctx, id, hubSelector(id), id);
  }

  /**
   * Every hub in the current state that drives one door, as live handles, for the reason {@link AccessDeviceRegistry.hub} gives.
   *
   * @returns The hub handles.
   */
  hubs(): readonly AccessHub[] {

    const state = this.#ctx.store.snapshot();

    return [...state.devices.values()].filter((config) => soleHubDoor(config, state) !== undefined)
      .map((config) => new AccessHub(this.#ctx, config.unique_id, hubSelector(config.unique_id), config.unique_id));
  }

  /**
   * Look up one door of a hub that drives several by the identity of the port binding it, or `undefined` when the expansion holds no such door.
   *
   * The handle is bound to the synthesized door record rather than to the hub's, so its door commands resolve to the door that port serves, while its device-scoped
   * writes and its routing address the hub's own hardware, which is the identity the controller addresses the hardware by.
   *
   * @param id - The port extension's `unique_id`.
   *
   * @returns A live hub handle over that door, or `undefined`.
   */
  accessPoint(id: string): AccessHub | undefined {

    const entry = findAccessPoint(this.#ctx.store.snapshot(), id);

    return (entry === undefined) ? undefined : this.#pointHandle(entry);
  }

  /**
   * Every door of every hub that drives several in the current state, as live handles - one per door the hardware drives.
   *
   * @returns The access-point handles.
   */
  accessPoints(): readonly AccessHub[] {

    return selectAccessPointEntries(this.#ctx.store.snapshot()).map((entry) => this.#pointHandle(entry));
  }

  // A door's handle, bound to its synthesized record and addressed to the hub the expansion recorded beside it, the hardware the door's port binding names.
  #pointHandle(entry: AccessPointEntry): AccessHub {

    return new AccessHub(this.#ctx, entry.record.unique_id, accessPointSelector(entry.record.unique_id), entry.hubId);
  }
}

// A device's selector, built per identity. It is a factory rather than a closure over the registry so that a handle's selector depends on nothing but the identity
// it reads, which is what lets the handle outlive the lookup that made it.
function deviceSelector(id: string): (state: AccessState) => AccessStateDevice | undefined {

  return (state) => state.devices.get(id);
}

/* A hub handle's selector, answering the record only while it drives exactly one door. Reading the view rule on every read is what reconciles a held handle with a
 * record that changed: once a refresh binds a second door to the hub, or the door it stood at leaves the state, the handle reads as absent rather than commanding
 * one door of several. The cost is one map lookup and a scan of the record's port extensions that stops at the second door, on every read and every observed
 * dispatch, and the answer is the stored record itself, so an observer is woken only when the record or its standing in the view changed.
 */
function hubSelector(id: string): (state: AccessState) => AccessStateDevice | undefined {

  return (state) => soleHubRecord(state, id);
}

// The record a hub handle reads: the stored record under the identity, where it is hub-capable and drives exactly one door.
function soleHubRecord(state: AccessState, id: string): AccessStateDevice | undefined {

  const config = state.devices.get(id);

  return ((config !== undefined) && (soleHubDoor(config, state) !== undefined)) ? config : undefined;
}

// An access point's selector, reading the door out of the expansion rather than out of the devices map - the door is a synthesized record that the devices map does
// not hold. It reads through the memoized expansion, so the record it returns is reference-stable across dispatches that did not touch its hub.
function accessPointSelector(id: string): (state: AccessState) => AccessStateDevice | undefined {

  return (state) => findAccessPoint(state, id)?.record;
}

// One door of the expansion beside its hub, by the door's own identity. Unlike the memoized selectors in the state tier, this is a deliberate per-read linear scan
// over the expansion rather than an index kept beside it, because its cost is bounded by how few access points a controller can have.
function findAccessPoint(state: AccessState, id: string): AccessPointEntry | undefined {

  return selectAccessPointEntries(state).find((entry) => entry.record.unique_id === id);
}
