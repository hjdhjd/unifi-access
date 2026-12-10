/* Copyright(C) 2019-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * lookup.ts: Finding things in a connected client by what the operator typed - the one home for resolving a device, a door, or an official record by id or name.
 */
import { AccessApiError, hubDoorScopes, isHub, isReader } from "../../index.ts";
import type { AccessClient, AccessDevice, AccessHub, AccessStateDoor } from "../../index.ts";
import { CliError } from "./shared.ts";

/**
 * A name and role resolution snapshot, taken once at the start of an invocation and read from there on. The filter engine holds one so that matching a packet against
 * a device name or a device role costs a map read rather than a walk of the device inventory, and so that every packet in a run is matched against one consistent view
 * of the controller.
 *
 * @category CLI
 */
export interface DeviceResolution {

  /** Whether the device with this identifier carries the hub role, by the library's own capability reading. `false` when the snapshot holds no such device. */
  isHub(id: string): boolean;

  /** Whether the device with this identifier carries the reader role, by the library's own capability reading. `false` when the snapshot holds no such device. */
  isReader(id: string): boolean;

  /** The display name of the device with this identifier, or `undefined` when the snapshot holds no such device. */
  name(id: string): string | undefined;
}

/**
 * Every device the CLI can address, as live handles: the modeled devices plus each door of every hub that drives several.
 *
 * The union is what makes the whole inventory reachable. A multi-door hub appears in the device collection as one record, but each of its doors is driven through
 * its own port and carries its own identity and name, so a CLI that offered only the device collection could name the hub and never the doors it actually opens.
 * Listing, resolution, and commands all draw from this one set, so a device that can be named can also be commanded.
 *
 * @param client - The connected client.
 *
 * @returns Every addressable device handle.
 *
 * @category CLI
 */
export function allTargets(client: AccessClient): readonly AccessDevice[] {

  return [ ...client.devices, ...client.accessPoints ];
}

/**
 * The hub-capable handle behind one device, where the device has one.
 *
 * Both collections are consulted because a hub reaches a consumer two ways and neither alone is the whole set: single-door hardware is a hub in its own right,
 * while each door of a multi-door hub is an access point. A device that drives no door answers `undefined` from both, and so does a whole multi-door hub record,
 * which the registry mints no hub handle for on purpose - its access points are what address its doors. Every command that needs the hub behind a device resolves
 * it here, so the two-collection rule is stated once rather than at each caller.
 *
 * @param client - The connected client.
 * @param id     - The device identifier.
 *
 * @returns The hub handle, or `undefined` where the device has none.
 *
 * @category CLI
 */
export function hubHandle(client: AccessClient, id: string): AccessHub | undefined {

  return client.hub(id) ?? client.accessPoint(id);
}

/**
 * Build the {@link DeviceResolution} snapshot for this invocation from the client's current inventory. Every read keys on the identifier case-insensitively, the rule
 * the `device` filter compares a packet's subject by, and roles are read through the library's own `isHub` and `isReader`, so a role reads the same here as
 * everywhere else in the library.
 *
 * The display name comes from each handle's own `name` getter rather than from a rule restated here, so the CLI and the library agree on which of a device's two name
 * fields wins.
 *
 * @param client - The connected client.
 *
 * @returns The resolution snapshot.
 *
 * @category CLI
 */
export function buildDeviceResolution(client: AccessClient): DeviceResolution {

  const namesById = new Map<string, string>();
  const hubIds = new Set<string>();
  const readerIds = new Set<string>();

  for(const device of allTargets(client)) {

    const id = device.id.toLowerCase();

    namesById.set(id, device.name);

    if(isHub(device.config)) {

      hubIds.add(id);
    }

    if(isReader(device.config)) {

      readerIds.add(id);
    }
  }

  return {

    isHub: (id: string): boolean => hubIds.has(id.toLowerCase()),
    isReader: (id: string): boolean => readerIds.has(id.toLowerCase()),
    name: (id: string): string | undefined => namesById.get(id.toLowerCase())
  };
}

// The matching rule every resolver here shares, for devices and official records alike: an exact identifier, or failing that every case-insensitive exact name
// match. Matching the whole name rather than a substring is deliberate - resolution feeds commands that act on what they resolve, so a forgiving match risks
// unlocking the wrong door or removing the wrong webhook endpoint. A door is named more than one way, so the door arm spells its own phased rule where it lives. The
// answer is the whole match set rather than one record, so each caller decides what an empty set means: one answers it with an error, and another probes on to its
// next resolution arm.
function findMatches<T extends { id: string }>(records: readonly T[], token: string, name: (record: T) => string): T[] {

  const byId = records.find((record) => record.id === token);

  if(byId !== undefined) {

    return [byId];
  }

  const lowered = token.toLowerCase();

  return records.filter((record) => name(record).toLowerCase() === lowered);
}

/* Reduce a match set to at most one record, refusing a name several records share rather than choosing among them. The operator is the one who knows which record
 * was meant, and the identifier is the spelling that says so, so the refusal names the kind's own identifier - for a device it reads "Twin" matches 2 devices by
 * name; use the device id to disambiguate. Like every refusal in this module, it faults the operator's target, so it is a usage error at exit 2.
 */
function soleMatch<T>(matches: readonly T[], token: string, kind: string): T | undefined {

  const [ first, second ] = matches;

  if(second !== undefined) {

    throw new CliError("\"" + token + "\" matches " + matches.length.toString() + " " + kind + "s by name; use the " + kind + " id to disambiguate.", { exitCode: 2 });
  }

  return first;
}

// The not-found listing, part of the error because the next thing the operator needs is the spelling we did know. Each line renders through the same name getter
// the matching rule reads, so a name shown here is a name that matches, and the identifier beside it resolves even where several devices share the name.
function deviceListing(targets: readonly AccessDevice[]): string[] {

  const listing = targets.map((device) => "  " + device.name + " => " + device.id);

  return (listing.length > 0) ? [ "", "Devices:", ...listing ] : [];
}

/**
 * Resolve the operator's token to exactly one device, by the shared matching rule.
 *
 * @param client - The connected client.
 * @param token  - The device id or name as typed.
 *
 * @returns The matching device handle.
 *
 * @throws {@link CliError} as a usage error when a name is ambiguous, and as one listing the addressable devices when nothing matches.
 *
 * @category CLI
 */
export function findTarget(client: AccessClient, token: string): AccessDevice {

  const targets = allTargets(client);
  const matched = soleMatch(findMatches(targets, token, (device) => device.name), token, "device");

  if(matched !== undefined) {

    return matched;
  }

  throw new CliError([ "No device matches \"" + token + "\" by id or name.", ...deviceListing(targets) ].join("\n"), { exitCode: 2 });
}

/**
 * What a door command acts through, once the operator's token has been resolved to exactly one door. The arms are the realities a connected client can be in
 * about any given door.
 *
 * `hub` is a door driven by a handle the client holds, which is every door on a client that read the topology and most doors on one seeded from the official
 * listings: the projection's own routed commands act on it. `door` is a door the state knows and no handle drives - a door of a hub a token-only census placed at
 * the building, which binds no port the census carries, or a controller that refused the device listing and censused the doors alone - so only the published
 * API's door-addressed surface can reach it.
 *
 * @category CLI
 */
export type DoorTarget = { hub: AccessHub; kind: "hub" } | { door: AccessStateDoor; doorId: string; kind: "door" };

/* The door match, phased: an exact identifier over the doors map, then a case-insensitive exact `name` across every door, then the same across every `full_name`.
 * The short name is tried first because it is what an operator types, and the fuller spelling is what tells one floor's "Loading Dock" from another's.
 *
 * Each phase collects every door it matched rather than taking the first, and a phase that matched more than one refuses with both spellings rather than choosing.
 * Two doors can genuinely share a short name, and picking one of them by the order the map happens to hold them in is the outcome the fuller spelling exists to
 * prevent - the operator is the one who knows which door was meant.
 */
function matchDoor(doors: ReadonlyMap<string, AccessStateDoor>, token: string): [ string, AccessStateDoor ] | undefined {

  const byId = doors.get(token);

  if(byId !== undefined) {

    return [ token, byId ];
  }

  const entries = [...doors.entries()];
  const lowered = token.toLowerCase();

  for(const spelling of [ "name", "full_name" ] as const) {

    const matched = entries.filter(([ , door ]) => door[spelling].toLowerCase() === lowered);
    const [ first, second ] = matched;

    if(second !== undefined) {

      throw new CliError([ "More than one door matches \"" + token + "\" - name the one to command:",
        ...matched.map(([ id, door ]) => "  " + doorName(door) + " => " + id) ].join("\n"), { exitCode: 2 });
    }

    if(first !== undefined) {

      return first;
    }
  }

  return undefined;
}

/**
 * Resolve the operator's token to the door a command should act on. A door can be named two ways, and both resolve here: by the hub or port that drives it (the
 * device union, by the shared matching rule), or by the topology's own door id, name, or full name. The arms are probed in order: a token no device matches falls
 * through to the door arm rather than dying on the device arm, while a name several hubs share is refused there rather than read as a door's.
 *
 * The answer is a {@link DoorTarget} rather than a handle, because a door the state knows is not always a door the client holds a handle for. Whether the arm that
 * has no handle can be served is a question about the client's paths, which is the command's to ask and answer.
 *
 * @param client - The connected client.
 * @param token  - The device, port, or door - an id or a name, as typed.
 *
 * @returns The driving hub where one exists, and the door record itself where none does.
 *
 * @throws {@link CliError} as a usage error when the token names only devices that drive no door, when a name several hubs share or one spelling of several
 *   doors is ambiguous, when more than one handle drives the named door (disambiguation stays the operator's job), or when nothing matches - the last listing both
 *   the devices and the topology's door names.
 *
 * @category CLI
 */
export function findDoorTarget(client: AccessClient, token: string): DoorTarget {

  // First, the device union, its matches narrowed to their hub-capable handles before one is required: only a hub drives a door, so a reader sharing a hub's name
  // is no ambiguity, while a name several hubs share is. A token matching devices but no hub among them is worth saying plainly rather than reporting as not-found.
  const matches = findMatches(allTargets(client), token, (device) => device.name);
  const matchedHub = soleMatch(matches.map((device) => hubHandle(client, device.id)).filter((handle) => handle !== undefined), token, "device");

  if(matchedHub !== undefined) {

    return { hub: matchedHub, kind: "hub" };
  }

  const [device] = matches;

  if(device !== undefined) {

    throw new CliError(noDoorOf(client, device), { exitCode: 2 });
  }

  // Second, the state's own doors, by the phased rule above. The handle scan is the hub-typed collections rather than the whole device union, because only a
  // hub-capable handle has a door - and a door no handle drives answers as itself, for the command to serve on the surface that addresses doors directly.
  const doors = client.state.snapshot().doors;
  const doorEntry = matchDoor(doors, token);

  if(doorEntry !== undefined) {

    const [ doorId, door ] = doorEntry;
    const candidates = [ ...client.hubs, ...client.accessPoints ].filter((hub) => hub.doorId === doorId);
    const [ first, second ] = candidates;

    if(second !== undefined) {

      throw new CliError([ "More than one device drives the door \"" + doorName(door) + "\" - name the one to command:",
        ...candidates.map((hub) => "  " + hub.name + " => " + hub.id) ].join("\n"), { exitCode: 2 });
    }

    return (first !== undefined) ? { hub: first, kind: "hub" } : { door, doorId, kind: "door" };
  }

  // Nothing matched, so the listing carries both vocabularies: the devices and the topology's doors.
  const doorListing = [...doors.values()].map((door) => "  " + doorName(door) + " => " + door.unique_id);

  throw new CliError([ "No device or door matches \"" + token + "\" by id or name.", ...deviceListing(allTargets(client)),
    ...((doorListing.length > 0) ? [ "", "Doors:", ...doorListing ] : []) ].join("\n"), { exitCode: 2 });
}

/* Why a device the operator named has no door to command, worded by how many doors the library's own rule says it drives: a device that is not a hub drives none,
 * a hub can drive none - an elevator controller, or a hub placed at the building with no port bound - and a hub driving several is commanded one door at a time,
 * through the door's name or the port that drives it.
 */
function noDoorOf(client: AccessClient, device: AccessDevice): string {

  const config = device.config;

  if(!isHub(config)) {

    return "\"" + device.name + "\" is not a hub, so it drives no door.";
  }

  return [...hubDoorScopes(config, client.state.snapshot().doors)].length === 0 ? "\"" + device.name + "\" is a hub that drives no door." :
    "\"" + device.name + "\" drives several doors - name the door to command, or the port that drives it.";
}

/**
 * How the CLI spells a door wherever it names one: the topology's full name, which is what tells one floor's "Loading Dock" from another's. Every line that
 * names a door - a confirmation, an ambiguity listing, a refusal, a watch row - reads this one spelling, so the choice lives here and nowhere else.
 *
 * @param door - The door record.
 *
 * @returns The door's display spelling.
 *
 * @category CLI
 */
export function doorName(door: AccessStateDoor): string {

  return door.full_name;
}

/**
 * How a door command names the door it acted on. The command addresses a door rather than the hardware in front of it, so the confirmation names the door: its
 * spelling from {@link doorName} and the identity the command sent, whichever arm carried it.
 *
 * The hub arm falls back to naming the hardware when the state holds no record for the door it drives, which keeps the line truthful for a client whose census
 * seeded a handle and not the door behind it. Callers capture the label BEFORE issuing the command, so a record leaving controller state while the command is in
 * flight cannot crash a confirmation for a command that already succeeded.
 *
 * @param target - The resolved door target.
 *
 * @returns The confirmation's leading spelling of the door.
 *
 * @category CLI
 */
export function doorLabel(target: DoorTarget): string {

  if(target.kind === "door") {

    return doorName(target.door) + " (" + target.doorId + ")";
  }

  const hub = target.hub;
  const door = hub.door;

  return (door !== undefined) ? (doorName(door) + " (" + hub.doorId + ")") : (hub.name + " (" + hub.id + ")");
}

/**
 * Resolve the operator's token to one official record, by the shared matching rule: an exact id first, then a case-insensitive exact match on the record's display
 * name, refusing a name several records share as the device resolvers do. The one resolver behind every official listing the CLI addresses by name - users,
 * visitors, and webhook endpoints - so what "resolve by id or name" means is written once, and each caller supplies only what a name is for its record kind.
 *
 * @typeParam T - The record type, carrying its own `id`.
 *
 * @param records - The official records, as the listing endpoint answered.
 * @param token   - The id or name as typed.
 * @param opts    - The record kind for diagnostics, and how a record spells its display name.
 *
 * @returns The matching record.
 *
 * @throws {@link CliError} as a usage error when a name is ambiguous, and as one listing the records when nothing matches.
 *
 * @category CLI
 */
export function findOfficialRecord<T extends { id: string }>(records: readonly T[], token: string, opts: { kind: string; name: (record: T) => string }): T {

  const match = soleMatch(findMatches(records, token, opts.name), token, opts.kind);

  if(match !== undefined) {

    return match;
  }

  const listing = records.map((record) => "  " + opts.name(record) + " => " + record.id);
  const plural = opts.kind + "s";
  const heading = plural.charAt(0).toUpperCase() + plural.slice(1) + ":";

  throw new CliError([ "No " + opts.kind + " matches \"" + token + "\" by id or name.", ...((listing.length > 0) ? [ "", heading, ...listing ] : []) ].join("\n"),
    { exitCode: 2 });
}

/**
 * What resolving one official record by what the operator typed takes: how to read one record by its id, how a record spells its display name, how to walk the whole
 * listing, and - where the kind has a keyword search that can narrow a name - how to run one and how a hit spells its name.
 *
 * @typeParam T - The record type the resolution answers, carrying its own `id`.
 * @typeParam S - The hit type a search yields, a narrower record than `T` where the two differ.
 *
 * @category CLI
 */
export interface OfficialRecordResolution<T extends { id: string }, S extends { id: string } = T> {

  /** Read one record by its id - the single request an id costs. */
  fetch: (id: string) => Promise<T>;

  /** What the diagnostics call this kind of record. */
  kind: string;

  /** How a full record spells its display name. */
  name: (record: T) => string;

  /** A keyword search, for the kinds that have one that can help, and how a hit spells its name. */
  search?: { name: (hit: S) => string; run: (keyword: string) => AsyncIterable<S> };

  /** The whole listing, walked to its end. */
  walk: () => AsyncIterable<T>;
}

/**
 * Resolve the operator's token to one official record in as few requests as the token allows: the by-id fetch first, then a keyword search where the kind has one
 * that can help, then the whole listing through {@link findOfficialRecord}. An id costs one request, because the controller answers an unknown one with a typed
 * refusal rather than a match. Any refusal falls through to the arm behind it and everything else is rethrown: a token that is a name can draw a code other than
 * not-found for its shape, while a systemic refusal - an invalid token, a missing permission - is refused again by the next arm and reaches the operator either
 * way. A search narrows a name to its hits and the same matching rule picks the exact name among them, refusing one several hits share; a search that finds no
 * exact name falls to the walk, so a search can only ever save requests, and a token matching nothing still errors with every record listed. A search hits every
 * record whose name carries its keyword, so a name several records share is refused at the search as the walk would refuse it.
 *
 * Every arm but the direct id fetch ends in a fetch of the resolved id. A search hit is a narrower record than a full one, the visitor listing takes an `expand`
 * the by-id read does not, and the by-id read is what the callers render.
 *
 * @typeParam T - The record type, carrying its own `id`.
 * @typeParam S - The hit type the kind's search yields.
 *
 * @param token - The id or name as typed.
 * @param opts  - How to fetch, name, and walk this kind of record, and the keyword search where it has one.
 *
 * @returns The matching record, as the by-id fetch answers it.
 *
 * @throws {@link CliError} as a usage error when a name is ambiguous, and as one listing the records when nothing matches.
 *
 * @category CLI
 */
export async function resolveOfficialRecord<T extends { id: string }, S extends { id: string } = T>(token: string,
  opts: OfficialRecordResolution<T, S>): Promise<T> {

  try {

    return await opts.fetch(token);
  } catch(error) {

    if(!(error instanceof AccessApiError)) {

      throw error;
    }
  }

  if(opts.search !== undefined) {

    const hit = soleMatch(findMatches(await Array.fromAsync(opts.search.run(token)), token, opts.search.name), token, opts.kind);

    if(hit !== undefined) {

      return opts.fetch(hit.id);
    }
  }

  const found = findOfficialRecord(await Array.fromAsync(opts.walk()), token, { kind: opts.kind, name: opts.name });

  return opts.fetch(found.id);
}
