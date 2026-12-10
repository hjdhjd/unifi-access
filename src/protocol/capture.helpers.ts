/* Copyright(C) 2019-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * capture.helpers.ts: The capture-backed fixtures every protocol suite composes from - the lookup that finds a real device in a committed topology document and the
 * builders that make the variations the suites need on one - beside the captured notification corpus, the finder that names one packet out of it, and the
 * classify-and-assert pair every suite reads a typed event through.
 *
 * The discipline these serve is that a test's subject is a record the controller actually issued. Every builder starts from a captured device and varies exactly
 * what the test is about, so an assertion is about the flags rather than about a mock shape, and every builder answers a FRESH record: the capture is shared across
 * every suite in the run, so a builder that wrote through it would corrupt the evidence for whatever ran next. The lookup, `captured`, is the one exception by
 * design: it answers the document's own object, for a caller to read and never to write.
 */
import type { AccessBootstrapConfig, AccessDeviceConfig, AccessDeviceEntryConfig, AccessEventPacket } from "../types/index.ts";
import { accessBootstrap2026Fixture, accessBootstrapEahFixture } from "./topology.fixtures.ts";
import { accessEventPackets2024Fixture, accessEventPacketsDoorStateFixture, accessEventPacketsFixture, accessEventPacketsHistoricalFixture,
  accessEventPacketsInteractiveFixture, accessEventPacketsLockRuleFixture, accessEventPacketsOfficialSocketFixture, accessEventPacketsPortExtensionFixture,
  accessEventPacketsTamperFixture } from "./events.fixtures.ts";
import type { AccessPortBinding } from "./port-bindings.ts";
import type { AccessTypedEvent } from "./events.ts";
import assert from "node:assert/strict";
import { classifyPacket } from "./events.ts";
import { topologyDevices } from "../testing.helpers.ts";

/* The real hardware the committed captures carry, by identity, named once here for every suite: a UA Ultra, a UA Hub with its UA G2 Pro and UA G2 Mini readers,
 * a UA Hub Door Mini, the Enterprise Access Hub of the second document with readers of that document - the garage door's own UA Hub and its reader among them -
 * and the camera-class doorbell, a UVC G6 Pro Entry, under the identity the notification corpus reports it by, which no topology document carries.
 */
export const ULTRA_ID = "aabbcc000000";
export const UAH_ID = "aabbcc000001";
export const READER_ID = "aabbcc000002";
export const G2_MINI_ID = "aabbcc000003";
export const MINI_ID = "aabbcc000004";
export const EAH_ID = "aabbcc000005";
export const EAH_READER_ID = "aabbcc000006";
export const EAH_GARAGE_HUB_ID = "aabbcc000008";
export const EAH_GARAGE_READER_ID = "aabbcc000009";
export const EAH_NORTHEAST_READER_ID = "aabbcc00000a";
export const EAH_NORTHWEST_READER_ID = "aabbcc00000c";
export const DOORBELL_ID = "00000000000000000000000c";

/* The captured topology by identity, named once here beside the hardware for every suite: the 2026 document's root and floor and the door each of its hubs drives,
 * and the 2024 document's root, the doors of the Enterprise Access Hub that the suites name - the garage door among them, the one door there with a hub attached to
 * the door itself - and two of that hub's ports.
 */
export const ROOT_2026 = "00000000-0000-0000-0000-000000000000";
export const FLOOR_2026 = "00000000-0000-0000-0000-000000000001";
export const DOOR_ULTRA = "00000000-0000-0000-0000-000000000002";
export const DOOR_HUB = "00000000-0000-0000-0000-000000000006";
export const DOOR_MINI = "00000000-0000-0000-0000-00000000000e";
export const EAH_ROOT = "00000000-0000-0000-0000-000000000011";
export const EAH_DOOR_2 = "00000000-0000-0000-0000-000000000013";
export const EAH_DOOR_FRONT = "00000000-0000-0000-0000-000000000017";
export const EAH_DOOR_GARAGE = "00000000-0000-0000-0000-000000000024";
export const EAH_DOOR_NORTHEAST = "00000000-0000-0000-0000-000000000025";
export const EAH_DOOR_NORTHWEST = "00000000-0000-0000-0000-000000000027";
export const EAH_PORT_2 = "00000000-0000-0000-0000-00000000002a";
export const EAH_PORT_3 = "00000000-0000-0000-0000-00000000002b";

// The UA Ultra's one binding, as the 2026 document delivers it: its single port, the door that port serves, and the name the controller wrote beside it.
export const ULTRA_BINDING: AccessPortBinding = { doorId: DOOR_ULTRA, name: "Test Name 4", port: "port1" };

/* The Enterprise Access Hub's eight bindings, in the document's own delivery order: the door each port is bound to, the port, and the name the controller wrote
 * beside it. The ports are deliberately out of numeric order because the controller delivered them that way, and delivered order is what every read answers in.
 */
export const EAH_BINDINGS: readonly AccessPortBinding[] = [

  { doorId: EAH_DOOR_2, name: "Test Name 29", port: "port2" },
  { doorId: EAH_DOOR_NORTHWEST, name: "Test Name 54", port: "port6" },
  { doorId: "00000000-0000-0000-0000-000000000014", name: "Test Name 31", port: "port3" },
  { doorId: "00000000-0000-0000-0000-000000000016", name: "Test Name 35", port: "port8" },
  { doorId: "00000000-0000-0000-0000-000000000028", name: "Test Name 58", port: "port1" },
  { doorId: "00000000-0000-0000-0000-000000000015", name: "Test Name 33", port: "port4" },
  { doorId: EAH_DOOR_NORTHEAST, name: "Test Name 50", port: "port7" },
  { doorId: EAH_DOOR_FRONT, name: "Test Name 37", port: "port5" }
];

// The port configuration entry a hub names an assignable input terminal's duty in, and the extension it travels on. Both are spelled here rather than imported so
// that the tests do not agree with the implementation by construction: a helper reaching for the implementation's own names would answer with them whatever they
// were spelled as.
const DUTY_EXTENSION = "port_setting";
const DUTY_ENTRY = "rex_button_mode";

/* Stand-in identities for hub hardware no committed capture holds - a UA Retrofit Hub 2, a UA Gate hub and a UA Elevator - in an identity space no capture uses,
 * and those of the port extensions binding their doors. The doors they serve are the Enterprise document's own, so a record built for one of them reads against
 * doors a real topology carries.
 */
export const RETROFIT_ID = "aabbcc0000f0";
export const GATE_ID = "aabbcc0000f1";
export const ELEVATOR_ID = "aabbcc0000f2";
export const RETROFIT_PORT_1 = "00000000-0000-0000-0000-0000000000f0";
export const RETROFIT_PORT_2 = "00000000-0000-0000-0000-0000000000f1";
export const GATE_PORT_1 = "00000000-0000-0000-0000-0000000000f2";
export const GATE_PORT_2 = "00000000-0000-0000-0000-0000000000f3";

/* The port extensions of one captured UA Gate update, reduced to the rows the keys are read from and completed with stand-in identities and the tag captured port
 * rows carry, its first port bound to the Enterprise document's front door as the gate and its second to the northeast door as the pedestrian door. The first port
 * names its relay before its sensor and the second the other way round, as the controller delivered them, so a read going by position would fail against it.
 */
export const GATE_EXTENSIONS: NonNullable<AccessDeviceConfig["extensions"]> = [

  { "device_id": GATE_ID, "extension_name": "port_setting", "source_id": "port1", "target_config": [
    { "config_key": "relay_key", "config_tag": "device_setting", "config_value": "output_oper1_relay" },
    { "config_key": "dps_key", "config_tag": "device_setting", "config_value": "input_gate_dps" } ], "target_name": "Test Name 90", "target_type": "door",
  "target_value": EAH_DOOR_FRONT, "unique_id": GATE_PORT_1 },
  { "device_id": GATE_ID, "extension_name": "port_setting", "source_id": "port2", "target_config": [
    { "config_key": "dps_key", "config_tag": "device_setting", "config_value": "input_door_dps" },
    { "config_key": "relay_key", "config_tag": "device_setting", "config_value": "output_door_lock_relay" } ], "target_name": "Test Name 91", "target_type": "door",
  "target_value": EAH_DOOR_NORTHEAST, "unique_id": GATE_PORT_2 }
];

// One captured device by identity, failing loudly rather than quietly narrowing a suite if a document ever stops carrying it. The record handed back is the
// document's own object, which is what makes every builder below responsible for copying whatever it varies.
export const captured = (id: string, document: AccessBootstrapConfig = accessBootstrap2026Fixture): AccessDeviceConfig => {

  const device = topologyDevices(document).find((candidate) => candidate.unique_id === id);

  assert.ok(device !== undefined, "the capture should carry device " + id);

  return device;
};

/* One captured device wearing a different set of flags. The record is real - its identity, model, and every member the caller does not vary come from the capture -
 * and only the configuration rows are replaced, which is what keeps a test about the flags rather than about a mock shape.
 */
export const withFlags = (id: string, flags: Record<string, string>,
  document: AccessBootstrapConfig = accessBootstrap2026Fixture): AccessDeviceConfig => ({ ...captured(id, document), "configs": flagRows(id, flags) });

// A device's configuration rows for a set of flags, in the shape a captured hub's own terminal rows take.
const flagRows = (id: string, flags: Record<string, string>): AccessDeviceEntryConfig[] => Object.entries(flags).map(([ key, value ]) => ({ "device_id": id, key,
  "tag": "hub_action", value }));

/* One captured hub standing in for hub hardware no capture holds: the Enterprise Access Hub's record, placed at that document's building, with its identity, its
 * model, its capabilities, its configuration rows and its extensions replaced by the ones given, and its own address and uplink following its identity. Everything
 * else is the captured hub's, so a stand-in differs from real hardware only in what the controller's own definitions say that model carries. An absent extension
 * list takes the extensions away, which is how a hub binding no port reads.
 */
export const standInHub = (options: { capabilities: readonly string[]; deviceType: string; extensions?: NonNullable<AccessDeviceConfig["extensions"]>;
  flags: Record<string, string>; id: string; }): AccessDeviceConfig => {

  const { extensions: _captured, ...hub } = captured(EAH_ID, accessBootstrapEahFixture);

  return { ...hub, "capabilities": [...options.capabilities], "configs": flagRows(options.id, options.flags), "connected_uah_id": options.id,
    "device_type": options.deviceType, ...((options.extensions !== undefined) && { "extensions": options.extensions }), "mac": options.id, "unique_id": options.id };
};

// A stand-in port extension binding one port of a stand-in hub to a door, carrying no configuration rows, which is every captured binding's shape for the keys read.
const standInPort = (hub: string, id: string, port: string, door: string, name: string): NonNullable<AccessDeviceConfig["extensions"]>[number] => ({ "device_id": hub,
  "extension_name": "port_setting", "source_id": port, "target_config": [], "target_name": name, "target_type": "door", "target_value": door, "unique_id": id });

/* A UA Retrofit Hub 2, as the controller's definitions and capability list for it describe it: two numbered door ports bound to two of the Enterprise document's
 * doors, each port's sensor, button and relays, the emergency inputs, and no wiring rows, because the controller marks it as hardware that reports no wiring.
 */
export const retrofitHub = (): AccessDeviceConfig => standInHub({ capabilities: [ "pin_code", "lock_relay_report", "door_bell", "is_hub", "identity_is_hub" ],
  deviceType: "URET", extensions: [ standInPort(RETROFIT_ID, RETROFIT_PORT_1, "port1", EAH_DOOR_2, "Test Name 29"),
    standInPort(RETROFIT_ID, RETROFIT_PORT_2, "port2", EAH_DOOR_NORTHWEST, "Test Name 54") ],
  flags: { "input_d1_button": "off", "input_d1_dps": "off", "input_d2_button": "off", "input_d2_dps": "off", "input_emer": "off", "input_sw_emer": "off",
    "output_d1_aux_relay": "off", "output_d1_lock_relay": "off", "output_d2_aux_relay": "off", "output_d2_lock_relay": "on" }, id: RETROFIT_ID });

/* A UA Gate hub, as the controller's definitions and capability list for it describe it, bound through the gate excerpt: the gate's sensor wired and reading
 * closed, the pedestrian door's sensor wired and reading open, so a read of either door that took its sibling's sensor answers the wrong position, beside both
 * buttons and every relay the definitions name.
 */
export const gateHub = (): AccessDeviceConfig => standInHub({ capabilities: [ "multi_unlock_schedule", "is_hub", "identity_is_hub", "unlock_schedule" ],
  deviceType: "UGT", extensions: GATE_EXTENSIONS,
  flags: { "input_door_button": "off", "input_door_dps": "off", "input_gate_button": "off", "input_gate_dps": "on", "output_aux_relay": "off",
    "output_door_lock_relay": "off", "output_oper1_relay": "off", "output_oper2_relay": "off", "wiring_state_door-dps-neg": "on", "wiring_state_door-dps-pos": "on",
    "wiring_state_gate-dps-neg": "on", "wiring_state_gate-dps-pos": "on" }, id: GATE_ID });

// A UA Elevator, which declares the hub capability, binds no port, and stands at the building: no door is its own, and no terminal the catalog speaks is among its rows.
export const elevatorHub = (): AccessDeviceConfig => standInHub({ capabilities: [ "relay_mode", "is_hub", "identity_is_hub" ], deviceType: "UEL", flags: {},
  id: ELEVATOR_ID });

/* One captured device with its port extension's duty entry reassigned, or with its extensions taken away entirely when no duty is given. The duty is the wire's own
 * string rather than a narrowed vocabulary, so a value no hardware has been observed to report is a legal argument and the reads can be held to answering nothing
 * for it. The extension array and the entry are copied rather than written through, because the captured record is shared with every other suite in the run.
 */
export const withDuty = (id: string, duty: string | undefined, document: AccessBootstrapConfig = accessBootstrap2026Fixture): AccessDeviceConfig => {

  const device = captured(id, document);

  if(duty === undefined) {

    const next = { ...device };

    delete next.extensions;

    return next;
  }

  return { ...device, extensions: device.extensions?.map((extension) => ((extension.extension_name !== DUTY_EXTENSION) ? extension : { ...extension,
    "target_config": extension.target_config.map((entry) => ((entry.config_key !== DUTY_ENTRY) ? entry : { ...entry, "config_value": duty })) })) };
};

/* A topology document with one device record swapped for the one given, so a suite that reduces a whole document can put a varied record in front of the reducer.
 * The document is cloned rather than edited, for the same reason the record builders copy: the fixture is shared.
 */
export const documentWith = (document: AccessBootstrapConfig, device: AccessDeviceConfig): AccessBootstrapConfig => {

  const next = JSON.parse(JSON.stringify(document)) as AccessBootstrapConfig;
  const groups = [ ...(next.device_groups ?? []), ...(next.floors ?? []).flatMap((floor) => (floor.doors ?? []).flatMap((door) => door.device_groups)) ];
  let replaced = false;

  for(const group of groups) {

    const index = group.findIndex((candidate) => candidate.unique_id === device.unique_id);

    if(index !== -1) {

      group[index] = device;
      replaced = true;
    }
  }

  assert.ok(replaced, "the capture should carry device " + device.unique_id);

  return next;
};

/* A topology document with one more device record seated beside the root's own groups, as hardware the building hosts directly, so a suite can put a record no
 * document carries in front of the reducer while every record the document does carry stays where it was. The document is cloned for the reason above.
 */
export const documentWithRoot = (document: AccessBootstrapConfig, device: AccessDeviceConfig): AccessBootstrapConfig => {

  const next = structuredClone(document);

  return { ...next, "device_groups": [ ...(next.device_groups ?? []), [structuredClone(device)] ] };
};

/* The whole captured corpus, in the order the groups were accreted. findPacket below returns the first match, so a newly accreted group spreads last: an event name
 * that more than one window carries then still resolves to the specimen the tests written before that window relied on.
 */
export const capturedPackets: readonly AccessEventPacket[] = [ ...accessEventPacketsFixture, ...accessEventPackets2024Fixture,
  ...accessEventPacketsHistoricalFixture, ...accessEventPacketsInteractiveFixture, ...accessEventPacketsDoorStateFixture,
  ...accessEventPacketsOfficialSocketFixture, ...accessEventPacketsTamperFixture, ...accessEventPacketsLockRuleFixture, ...accessEventPacketsPortExtensionFixture ];

/* Find the one captured packet a test names, failing loudly rather than silently skipping if the corpus ever stops carrying it. The search covers the whole capture
 * by default; a caller that means one capture window names it through the corpus option, which is how a test says which window its specimen came out of.
 */
export function findPacket(predicate: (packet: AccessEventPacket) => boolean, description: string,
  options: { corpus?: readonly AccessEventPacket[] } = {}): AccessEventPacket {

  const packet = (options.corpus ?? capturedPackets).find(predicate);

  assert.ok(packet, "the fixture corpus should carry " + description);

  return packet;
}

/**
 * Classify a captured packet, failing the test that asked rather than handing back a nullable the caller has to narrow.
 *
 * The classifier answers `null` for a notification the library does not model, which every suite driving a modeled packet would otherwise have to rule out at each
 * call. Asserting it here is what keeps the failure inside the row that asked - naming the packet that stopped classifying - and what lets a caller read the
 * event's own members without a narrowing step of its own.
 *
 * @param packet - The captured packet to classify.
 *
 * @returns The typed event the classifier lifted the packet into.
 */
export function classify(packet: AccessEventPacket): AccessTypedEvent {

  const event = classifyPacket(packet);

  assert.ok(event, "the packet should classify");

  return event;
}

/**
 * Classify a captured packet and assert which member of the event union it became, handing it back as that member.
 *
 * A suite reading a translated payload wants the member, not the union, and a row deriving it inside itself is what keeps a failure attached to the row rather
 * than to the describe block that collected it. The return carries one cast: the kind is compared at runtime, but the comparison runs against a generic `K`
 * rather than a literal, and the compiler does not carry a generic through a property comparison into a narrowing of the union itself. The cast is answerable
 * for exactly what the line above it established.
 *
 * @param packet - The captured packet to classify.
 * @param kind   - The member the packet has to classify as.
 *
 * @returns The event, as the member named.
 */
export function classifyAs<K extends AccessTypedEvent["kind"]>(packet: AccessEventPacket, kind: K): Extract<AccessTypedEvent, { kind: K }> {

  const event = classify(packet);

  assert.equal(event.kind, kind, "the packet should classify as " + kind + " rather than as " + event.kind);

  return event as Extract<AccessTypedEvent, { kind: K }>;
}
