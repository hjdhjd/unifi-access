/* Copyright(C) 2019-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * port-bindings.ts: A hub's port-to-door bindings - which extensions of a device record are one, which door each of them binds, and the port it belongs to.
 */

/**
 * The single home of which extensions of a device record are a hub's port-to-door bindings, of what one of those bindings says, and of which doors a hub drives.
 *
 * A UniFi Access hub records which door each of its ports serves as an entry in its own record's extension list, alongside extensions that have nothing to do with ports
 * at all. More than one reader wants that list, and wants it to mean the same thing to each of them: the hub projection's door-identity getter, which answers the door a
 * handle commands; the state tier's access-point expansion, which presents each door of a hub driving several as a device in its own right; the reducer's door-state
 * seed, which reads each door from the hardware serving it; and a consumer deciding which of a multi-door hub's doors it cares about. Stating the rule once here is what
 * keeps those readers from each carrying a copy of it, and {@link hubDoorScopes} is that rule read as the doors a hub drives.
 *
 * This is protocol-tier material for the same reason the terminal catalog is. The knowledge is about what the wire's values mean, it performs no I/O, and every
 * consumer sits above it. It is a sibling of that catalog rather than part of it because a hub's port-to-door map and what its screw terminals read are two
 * concepts: the catalog asks this module which extensions are port bindings and how a row of one reads, so its duty selector reads the same ones the same way.
 *
 * The mechanism is all that lives here. Which binding of a multi-door hub is the one a consumer means - a gate's main door as against its side door - is policy
 * this library holds no opinion about, so the bindings are answered in the order the controller delivered them and nothing here ranks them.
 *
 * @module AccessPortBindings
 */

/**
 * The extension a hub binds one of its ports through. A hub records which door each of its ports serves under this name, with the door identity as the extension's
 * target and the port's own configuration - the terminal catalog's duty selector among it - in the entries beside it.
 *
 * It is published so that a consumer holding a raw device record can select on the same name this module does, rather than spelling the wire's string itself.
 *
 * @category Protocol
 */
export const PORT_EXTENSION = "port_setting";

/**
 * What the port-binding reads read off a device record.
 *
 * Declared structurally rather than as the stored device record, so this module depends on exactly the members it consults and takes no type edge to the reducer.
 * Each member serves one read. `extension_name` is what tells a port binding from every other extension kind a record can carry; `target_value` is the bound door's
 * identity; `target_name` is what the controller wrote beside it; `source_id` names the port the binding belongs to; and `target_config` holds the port's configuration
 * rows. Both the wire's device record and the reducer's stored form satisfy this.
 */
export interface AccessPortBindingSource {

  readonly extensions?: readonly {

    readonly extension_name: string;
    readonly source_id?: string;
    readonly target_config?: readonly { readonly config_key: string; readonly config_value: boolean | number | string }[];
    readonly target_name?: string;
    readonly target_value?: string;
  }[];
}

// One extension of a port-binding source, named once for the reads below that take a single extension.
type PortBindingExtension = NonNullable<AccessPortBindingSource["extensions"]>[number];

/**
 * One port-to-door binding: which door a hub's port is bound to, what the controller calls the thing at the other end of it, and which port it is.
 *
 * It also carries the relay and door-position keys the port's configuration names.
 *
 * A member whose evidence is absent is ABSENT from the object rather than present and `undefined`, the rule the terminal facts hold to as well, so a consumer asking
 * whether a binding names its port asks whether the member is there at all.
 *
 * @category Protocol
 */
export interface AccessPortBinding {

  /** The bound door's identity, as the extension's `target_value` carries it. This is the member a command targets and a topology door is matched against. */
  readonly doorId: string;

  /**
   * The key of this port's door-position sensor input, exactly as the controller wrote it, from the `config_value` of the extension's `dps_key` row. It rests on a
   * UA Gate owner's captured record, so it is passed through rather than interpreted. It is absent where the record carries none, or carries one that is not a string.
   */
  readonly dpsKey?: string;

  /**
   * The target's name exactly as the controller wrote it, from the extension's `target_name`. On every captured hub it is the bound door's own name, and a UA Gate
   * owner reported it carrying the gate operator's name instead, so it is passed through rather than interpreted. It is absent where the record carries none.
   */
  readonly name?: string;

  /**
   * The port this binding belongs to, from the extension's `source_id` - `port1` through `port8` on captured hardware. It is absent where the record carries none.
   */
  readonly port?: string;

  /**
   * The key of this port's relay output, exactly as the controller wrote it, from the `config_value` of the extension's `relay_key` row. It rests on a UA Gate owner's
   * captured record, so it is passed through rather than interpreted. It is absent where the record carries none, or carries one that is not a string.
   */
  readonly relayKey?: string;
}

/**
 * Every extension of a device record that is a port binding, in the order the controller delivered them.
 *
 * This is the one statement of which extensions are port bindings. The door scopes, the terminal catalog's duty selector, and the bindings read below all select
 * through it, so none of them carries its own copy of the rule.
 *
 * It is generic over the element so a caller keeps whatever element type its own record declares: the door scopes name each binding's extension by its own
 * identity and its hardware's, and a narrowed element type would have thrown those members away.
 *
 * It yields rather than answering a list because some of its readers stop early: a reader asking whether a record drives exactly one door stops at the second, and
 * the terminal catalog's duty selector stops at its answer. Yielding lets them stop without building a list they would take the head of, while the readers that
 * want the whole list build it themselves.
 *
 * @param device - Any device record (only its extensions are read).
 *
 * @returns Each port-binding extension of the record, in delivered order, yielded as it is met.
 *
 * @category Protocol
 */
export function *portExtensionsOf<T extends { readonly extension_name: string }>(device: { readonly extensions?: readonly T[] }): Generator<T> {

  for(const extension of device.extensions ?? []) {

    if(extension.extension_name === PORT_EXTENSION) {

      yield extension;
    }
  }
}

// The rows a port's configuration names its door-position sensor and its relay under.
const DPS_ROW = "dps_key";
const RELAY_ROW = "relay_key";

// A port configuration row's value, as the wire types it.
type PortRowValue = NonNullable<PortBindingExtension["target_config"]>[number]["config_value"];

/**
 * A named row's value from a port extension's configuration, exactly as the wire carried it: a boolean, a number or a string.
 *
 * This is the one lookup of a port's configuration row. The string read below answers through it, and so does a gate's setup, which reads a numeric row beside its
 * string ones and selects its port by whether a row is there at all, whatever the row carries.
 *
 * @param extension - A port extension (only its configuration rows are read).
 * @param row       - The `config_key` of the row to read.
 *
 * @returns The row's value, or `undefined` where the extension carries no such row.
 *
 * @category Protocol
 */
export function rawRowValueOf(extension: PortBindingExtension, row: string): PortRowValue | undefined {

  return extension.target_config?.find((entry) => entry.config_key === row)?.config_value;
}

/**
 * A named row's value from a port extension's configuration, where the row is there and its value is a string. The wire types a row's value as a boolean, a number or
 * a string, and what a row names here is a string, so a row carrying anything else says nothing.
 *
 * This is the one string read of a port's configuration row, answered through {@link rawRowValueOf}: the bindings below and the terminal catalog's duty selector each
 * go through it.
 *
 * @param extension - A port extension (only its configuration rows are read).
 * @param row       - The `config_key` of the row to read.
 *
 * @returns The row's value, or `undefined` where the extension carries no such row or carries it as anything but a string.
 *
 * @category Protocol
 */
export function rowValueOf(extension: PortBindingExtension, row: string): string | undefined {

  const value = rawRowValueOf(extension, row);

  return (typeof value === "string") ? value : undefined;
}

/* Each of a record's bindings as it is met, beside the extension that carries it, which is what lets the whole list and the door scopes be one rule rather than two.
 * An extension carrying no target binds no door and is passed over: the port is there, but nothing says which door it serves, and answering with a binding whose
 * door is undefined would be inventing one. The conditional spreads are what keep an absent member off the object rather than present and undefined.
 */
function *boundPortsOf<T extends PortBindingExtension>(device: { readonly extensions?: readonly T[] }): Generator<{ binding: AccessPortBinding; extension: T }> {

  for(const extension of portExtensionsOf(device)) {

    if(extension.target_value === undefined) {

      continue;
    }

    const dpsKey = rowValueOf(extension, DPS_ROW);
    const relayKey = rowValueOf(extension, RELAY_ROW);

    yield { binding: { doorId: extension.target_value, ...((dpsKey !== undefined) && { dpsKey }), ...((extension.target_name !== undefined) &&
      { name: extension.target_name }), ...((extension.source_id !== undefined) && { port: extension.source_id }), ...((relayKey !== undefined) && { relayKey }) },
    extension };
  }
}

// Each of a record's bindings alone, for the reads that want the binding and not the extension carrying it.
function *portBindingsOf(device: AccessPortBindingSource): Generator<AccessPortBinding> {

  for(const { binding } of boundPortsOf(device)) {

    yield binding;
  }
}

/**
 * Every door a hub's ports are bound to, in the order the controller delivered them.
 *
 * One binding is answered per port extension that names a door. An extension binding no door is left out rather than answered with an empty identity, so a
 * consumer iterating this reads ports that lead somewhere and nothing else. A record carrying no extensions at all - a UA Hub, or anything a token-only census
 * produced - answers an empty list, and a door of a multi-door hub, which carries the one extension binding it, answers that one binding.
 *
 * @param device - Any device record (only its extensions are read).
 *
 * @returns The bindings in delivered order.
 *
 * @category Protocol
 */
export function readPortBindings(device: AccessPortBindingSource): readonly AccessPortBinding[] {

  return [...portBindingsOf(device)];
}

/**
 * What the door-scope read reads off a device record: its port bindings, each beside the identity of the extension carrying it and the hardware that extension
 * belongs to, and the record's own identity and placement for the hub that binds no port.
 *
 * Declared structurally on the same terms as {@link AccessPortBindingSource}, which it extends. Both the wire's device record and the reducer's stored form satisfy it.
 *
 * @category Protocol
 */
export interface AccessHubDoorScopeSource extends AccessPortBindingSource {

  readonly extensions?: readonly (PortBindingExtension & { readonly device_id: string; readonly unique_id: string })[];
  readonly location_id: string;
  readonly unique_id: string;
}

/**
 * One door a hub drives, as {@link hubDoorScopes} answers it: the door, the hardware that drives it, and, where a port binding names the door, that binding and the
 * identity of the port extension carrying it.
 *
 * The arms are told apart by `binding`. A door a port binding names carries the binding, the extension's own `unique_id` as `extensionId` - the identity the
 * per-door handle of a multi-door hub takes - and the extension's `device_id` as `hubId`. A door that is the record's own location, on a hub binding no port,
 * carries neither the binding nor an extension identity, and its `hubId` is the record's own `unique_id`. Either way `hubId` is the hardware's own address, which
 * is the identity every device-addressed write to it takes.
 *
 * @category Protocol
 */
export type AccessHubDoorScope = { readonly binding: AccessPortBinding; readonly doorId: string; readonly extensionId: string; readonly hubId: string } |
  { readonly binding?: undefined; readonly doorId: string; readonly extensionId?: undefined; readonly hubId: string };

// One extension of a door-scope source, named once for the bound-door read below, which reads the extension's own identity and its hardware's beside its binding.
type DoorScopeExtension = NonNullable<AccessHubDoorScopeSource["extensions"]>[number];

// The arm of a door scope that a port binding names, which is every scope the bound-door read below answers.
type BoundDoorScope = Extract<AccessHubDoorScope, { readonly binding: AccessPortBinding }>;

/**
 * Every distinct door a record's port bindings name, as its scope beside the port extension carrying its binding, in the order the controller delivered them.
 *
 * This is the one statement of which binding is a door's: the first binding naming a door is that door's scope, and a later binding naming the same door makes
 * none. {@link hubDoorScopes} reads a record's bound doors through it, and the state tier's access-point expansion reads it directly, because a door of a hub
 * driving several is synthesized from the extension carrying its binding, which a scope names by identity rather than holding.
 *
 * It is generic over the element as `boundPortsOf` is, so the expansion keeps the stored record's own extension type in the door it builds. It reads no door set,
 * because a binding names its door whatever the state holds: the location a record binding no port stands at is the door scopes' fallback, never this read's.
 *
 * It yields rather than answering a list because a reader asking whether a record's bindings name several doors has its answer at the second and reads no further.
 *
 * @param device - Any device record (only its extensions are read).
 *
 * @returns Each door the record's bindings name, as its scope beside the extension carrying its binding, yielded as it is met.
 *
 * @category Protocol
 */
export function *boundDoorScopesOf<T extends DoorScopeExtension>(device: { readonly extensions?: readonly T[] }): Generator<{ extension: T; scope: BoundDoorScope }> {

  const named = new Set<string>();

  for(const { binding, extension } of boundPortsOf(device)) {

    if(named.has(binding.doorId)) {

      continue;
    }

    named.add(binding.doorId);

    yield { extension, scope: { binding, doorId: binding.doorId, extensionId: extension.unique_id, hubId: extension.device_id } };
  }
}

/**
 * The doors a hub drives, one scope per distinct door, in the order the controller delivered the bindings naming them.
 *
 * This is the one rule for which doors a piece of hardware drives. The reducer's door-state seed reads each door from the hardware this answers drives it, so a door
 * a building-hosted hub serves through a port binding is seeded from that hub's own port. It reads no model name, so a hub this library has never seen answers by the
 * same rule the day it ships.
 *
 * A port binding names its door, and the first binding naming a door is that door's scope, so two ports bound to one door make one scope rather than two handles
 * for one door. A port extension naming no door binds nothing and makes no scope. A record binding no port at all - a UA Hub, which records no port extension, or
 * a record a token-only census produced, which carries no extensions - drives the location it is placed at when that location is a door, and nothing otherwise:
 * hardware the building hosts directly and binds no port to drives no door, which is what an elevator controller is. The door test is the caller's, because the
 * doors a state holds are the state's to say rather than this tier's.
 *
 * It yields rather than answering a list because a reader asking whether a record drives exactly one door has its answer at the second scope and need read no
 * further.
 *
 * @param device - Any device record (its extensions, its identity and its placement are read).
 * @param doors  - The doors the state holds, read for membership alone.
 *
 * @returns Each door the record drives, yielded as it is met.
 *
 * @category Protocol
 */
export function *hubDoorScopes(device: AccessHubDoorScopeSource, doors: Pick<ReadonlySet<string>, "has">): Generator<AccessHubDoorScope> {

  let bound = false;

  for(const { scope } of boundDoorScopesOf(device)) {

    bound = true;

    yield scope;
  }

  if(!bound && doors.has(device.location_id)) {

    yield { doorId: device.location_id, hubId: device.unique_id };
  }
}

/**
 * A record narrowed to one of the doors it drives: the same record carrying the one port extension that binds that door and none of its siblings, so every read
 * that goes by the record's own bindings - its terminal families, its duty selector, its door - answers for that door alone. A scope naming no extension is the
 * record's own location, which the whole record already drives alone, so the record is answered as itself.
 *
 * This is the shape a door of a multi-door hub takes wherever it is read on its own, the reducer's seed deriving each door from it.
 *
 * @param device - The record the scope was read from.
 * @param scope  - One of the scopes {@link hubDoorScopes} answered for it.
 *
 * @returns The record carrying the scope's own extension alone, or the record itself for a scope naming none.
 *
 * @category Protocol
 */
export function scopedRecord<T extends AccessHubDoorScopeSource>(device: T, scope: AccessHubDoorScope): T {

  return (scope.extensionId === undefined) ? device : { ...device, "extensions": device.extensions?.filter((extension) => extension.unique_id === scope.extensionId) };
}
