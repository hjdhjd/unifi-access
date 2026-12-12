/* Copyright(C) 2019-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * events.test.ts: Unit tests for the notification classifier. The classifier's contract is that it is total over wire input and that it presents one vocabulary for the
 * controller's two notification dialects, so these tests run every captured packet through it, assert the dialect pairs collapse to the same kind, and assert each
 * dialect's admission against named specimens: the newer dialect's admitted names against a list written out here, the original dialect's relative to the
 * module's own declaration, which the census rows hold against the corpus, and the field values and the members left out against the specimen itself.
 */
import type { AccessBootstrapConfig, AccessEventPacket, DeepWirePartial } from "../types/index.ts";
import { DEVICE_FIELD_EXCLUSIONS, DEVICE_FIELD_MAP, DEVICE_FIELD_PROJECTIONS, DEVICE_NOTIFICATION_MEMBERS, DOOR_STATE_FACT_GUARDS, LOCATION_FIELD_EXCLUSIONS,
  LOCATION_FIELD_MAP, LOCATION_NOTIFICATION_MEMBERS, ORIGINAL_DEVICE_FIELD_EXCLUSIONS, ORIGINAL_LOCATION_FIELD_EXCLUSIONS, UNCAPTURED_DOOR_STATE_FACTS,
  classifyPacket, dashboardDoorStates, isAccessEventPacket, isWiredDoorbellRing } from "./events.ts";
import { DOORBELL_ID, DOOR_HUB, DOOR_MINI, DOOR_ULTRA, FLOOR_2026, MINI_ID, READER_ID, UAH_ID, ULTRA_ID, capturedPackets, classifyAs,
  findPacket } from "./capture.helpers.ts";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { isPlainObject } from "./plain-object.ts";
import { present } from "homebridge-plugin-utils/testing";

/* The kind each notification name classifies to, or null where the name is deliberately unmodeled. Every packet in every fixture group is checked against this.
 *
 * A name whose classification depends on the payload rather than on the name alone is a predicate here rather than a fixed kind. Either newer-dialect carrier
 * becomes a door-state event when it carries readable door state and stays the plain update it otherwise is; and the ring-change name carries two structurally
 * unrelated payloads, of which only the one naming a call is a cancellation. Re-deriving the expectation from each packet at runtime is what makes this table catch
 * a specimen that changes sides - a fixed kind would have to be edited into agreement with whatever the classifier did, which is the opposite of a check.
 */
const EXPECTED_KIND: Readonly<Record<string, string | null | ((packet: AccessEventPacket) => string | null)>> = {

  "access.base.info": null,
  "access.data.camera.update": null,
  "access.data.device.delete": "deviceRemoved",
  "access.data.device.remote_unlock": "unlock",
  "access.data.device.update": "deviceChanged",
  "access.data.location.update": "locationChanged",
  "access.data.top_log.update": null,
  "access.data.v2.device.delete": "deviceRemoved",
  "access.data.v2.device.update": (packet) => hasAdmissibleEntry(packet.data?.["location_states"]) ? "doorStateChanged" : "deviceChanged",
  "access.data.v2.location.update": (packet) => hasAdmissibleEntry([completedState(packet)]) ? "doorStateChanged" : "locationChanged",
  "access.logs.add": null,
  "access.logs.insights.add": null,
  "access.remote_view": "doorbellRing",
  "access.remote_view.change": (packet) => (typeof packet.data?.["remote_call_request_id"] === "string") ? "doorbellCancel" : null,
  "access.tamper_resistant": "tamperAlert"
};

/* Whether a value is an array holding at least one entry the admission contract would take: an entry names its door, states at least one fact about it, and carries
 * every fact it states in the declared shape. Written here independently of the classifier's own guards, so the table above is an expectation the tests hold the
 * classifier to rather than a restatement of what it does. The location carrier's `state` member is checked through the same predicate by wrapping it, completed
 * with the door identity the envelope supplies, because that is the one member it does not carry itself.
 */
function hasAdmissibleEntry(value: unknown): boolean {

  if(!Array.isArray(value)) {

    return false;
  }

  return value.some((entry) => {

    if((typeof entry !== "object") || (entry === null)) {

      return false;
    }

    const record = entry as Record<string, unknown>;
    const alarms = record["alarms"];
    const suspend = record["unlock_suspend"] as Record<string, unknown> | undefined;

    /* A member the report leaves out states nothing, and neither does one the dialect sends as null, which is how this wire spells a fact the hardware never
     * reported, nor an emergency or a lock rule sent as an empty object, whose own members the controller leaves out when it has none to report.
     */
    const isEmptyObject = (value: unknown): boolean => (typeof value === "object") && (value !== null) && !Array.isArray(value) && (Object.keys(value).length === 0);
    const stated = (member: string): boolean => (record[member] !== undefined) && (record[member] !== null) &&
      !([ "emergency", "remain_unlock" ].includes(member) && isEmptyObject(record[member]));

    // A record whose members are each optional is shaped when every member it carries has its type and it carries at least one.
    const sparse = (value: unknown, members: Record<string, string>): boolean => (typeof value === "object") && (value !== null) &&
      Object.entries(members).every(([ name, type ]) => ((value as Record<string, unknown>)[name] === undefined) ||
        (typeof (value as Record<string, unknown>)[name] === type)) && Object.keys(members).some((name) => (value as Record<string, unknown>)[name] !== undefined);

    // An operator carries each of its members in its type where present, and its reader list may arrive as null.
    const operators = record["operators"];
    const isOperator = (operator: unknown): boolean => {

      if((typeof operator !== "object") || (operator === null) || Array.isArray(operator)) {

        return false;
      }

      const members = operator as Record<string, unknown>;
      const readers = members["reader_ids"];
      const types = { "direction": "string", "is_gate_button": "boolean", "lock": "string", "operator": "string" };
      const typed = Object.entries(types).every(([ name, type ]) => (members[name] === undefined) || (typeof members[name] === type));

      return typed && ((readers === undefined) || (readers === null) || (Array.isArray(readers) && readers.every((reader) => typeof reader === "string")));
    };

    const shaped = (!stated("alarms") || (Array.isArray(alarms) && alarms.every((alarm) => typeof (alarm as Record<string, unknown>)["type"] === "string"))) &&
      (!stated("dps") || (typeof record["dps"] === "string")) && (!stated("dps_connected") || (typeof record["dps_connected"] === "boolean")) &&
      (!stated("emergency") || sparse(record["emergency"], { "hardware": "string", "software": "string" })) &&
      (!stated("enable") || (typeof record["enable"] === "boolean")) && (!stated("hub_gate_door_mode") || (typeof record["hub_gate_door_mode"] === "string")) &&
      (!stated("is_unavailable") || (typeof record["is_unavailable"] === "boolean")) && (!stated("lock") || (typeof record["lock"] === "string")) &&
      (!stated("manually_action_button_number") || (typeof record["manually_action_button_number"] === "number")) &&
      (!stated("operators") || (Array.isArray(operators) && operators.every(isOperator))) &&
      (!stated("remain_unlock") || sparse(record["remain_unlock"], { "state": "string", "type": "string", "until": "number" })) &&
      (!stated("unlock_schedule") || (typeof record["unlock_schedule"] === "string")) &&
      (!stated("unlock_suspend") || ((typeof suspend?.["status"] === "string") && (typeof suspend["unlock_type"] === "string")));

    const anyFact = [ "alarms", "dps", "dps_connected", "emergency", "enable", "hub_gate_door_mode", "is_unavailable", "lock", "manually_action_button_number",
      "operators", "remain_unlock", "unlock_schedule", "unlock_suspend" ].some(stated);

    return (typeof record["location_id"] === "string") && anyFact && shaped;
  });
}

// A location carrier's `state` member completed with the door identity the envelope supplies, mirroring what the classifier does before it admits the entry: the
// member carries every other field an entry holds but names no door, because the packet is already about one.
function completedState(packet: AccessEventPacket): unknown {

  const state = packet.data?.["state"];

  if((typeof state !== "object") || (state === null)) {

    return state;
  }

  return { ...state as Record<string, unknown>, "location_id": packet.meta?.id };
}

// The canonical field names a translated device payload may carry, and the wire fields that must never survive translation into it.
const DEVICE_ADMITTED = [ "adopting", "device_type", "firmware", "guid", "hw_type", "ip", "is_online", "location_id", "unique_id" ];
const DEVICE_EXCLUDED = [ "alias", "cap", "category", "connected_hub_id", "direction", "mac", "name", "revision", "settings", "start_time", "version" ];
const LOCATION_ADMITTED = [ "extras", "location_type", "name", "unique_id", "up_id" ];
const LOCATION_EXCLUDED = [ "device_ids", "guard", "last_activity", "state", "thumbnail" ];

// The doorbell ring payload as the current capture generation sends it, sorted, so a re-capture that drops a field or adds one fails here rather than passing quietly.
const DOORBELL_RING_FIELDS = [ "channel", "clear_request_id", "connected_uah_id", "connected_uah_type", "console_id", "controller_id", "create_time", "device_id",
  "device_name", "device_type", "disable_pickup", "door_guard_ids", "door_id", "door_name", "doorbell_channel", "floor_name", "has_package_camera",
  "host_device_mac", "hub_gate_door_mode", "in_or_out", "is_camera", "is_double_driveway", "mutable_content", "reason_code", "request_id", "room_id", "send_voip",
  "support_feature", "template_id", "token", "unlocking_not_allowed" ];

// The tamper alert payload as the capture sends it, sorted, on the same terms as the ring's field list above.
const TAMPER_ALERT_FIELDS = [ "device", "door_id", "door_name", "host_device_mac", "notify_user_ids", "request_id", "title" ];

// The call identifier the interactive window's ring carries, which is also what its cancellation names, so both specimens are found by the same value.
const INTERACTIVE_RING_REQUEST_ID = "TxC3TMGjlPk30gEYGDVsgSrIpQWWZPEb";

// Build a copy of a wire record without one key, so a near-miss packet can be made by taking a real specimen and removing exactly the field a guard requires.
const withoutKey = (record: Record<string, unknown>, key: string): Record<string, unknown> => Object.fromEntries(Object.entries(record).filter(([name]) => name !== key));

describe("classifyPacket over the captured corpus", () => {

  test("classifies every captured packet to its expected kind and never throws", () => {

    assert.equal(capturedPackets.length, 83, "the corpus is the 2026 ambient window, the 2024 and historical specimens, and the interactive, door-state, " +
      "official-socket, tamper, lock-rule, and port-binding capture windows");

    for(const packet of capturedPackets) {

      const rule = EXPECTED_KIND[packet.event];

      assert.notEqual(rule, undefined, "every captured name should be accounted for: " + packet.event);

      const expected = (typeof rule === "function") ? rule(packet) : rule;
      const event = classifyPacket(packet);

      assert.equal((event === null) ? null : event.kind, expected, packet.event + " should classify to " + String(expected));
    }
  });

  test("both device-update dialects collapse to one kind, and both delete dialects to another", () => {

    const legacyUpdate = findPacket((packet) => packet.event === "access.data.device.update", "a legacy device update");
    const v2Update = findPacket((packet) => packet.event === "access.data.v2.device.update", "a v2 device update");
    const legacyDelete = findPacket((packet) => packet.event === "access.data.device.delete", "a legacy device delete");
    const v2Delete = findPacket((packet) => packet.event === "access.data.v2.device.delete", "a v2 device delete");

    assert.equal(classifyPacket(legacyUpdate)?.kind, "deviceChanged");
    assert.equal(classifyPacket(v2Update)?.kind, "deviceChanged");
    assert.equal(classifyPacket(legacyDelete)?.kind, "deviceRemoved");
    assert.equal(classifyPacket(v2Delete)?.kind, "deviceRemoved");
  });

  test("each delete dialect resolves identity from where that dialect carries it", () => {

    const legacyDelete = findPacket((packet) => packet.event === "access.data.device.delete", "a legacy device delete");
    const legacyEvent = classifyPacket(legacyDelete);

    // The legacy dialect names the entity in the envelope and echoes it in the record it sends.
    assert.equal(legacyEvent?.kind, "deviceRemoved");
    assert.equal(legacyEvent.id, legacyDelete.event_object_id);
    assert.equal(legacyEvent.id, DOORBELL_ID);

    const v2Delete = findPacket((packet) => packet.event === "access.data.v2.device.delete", "a v2 device delete");
    const v2Event = classifyPacket(v2Delete);

    // The v2 dialect sends no payload at all and names the entity in the packet metadata, where the envelope identifier is a per-notification value.
    assert.equal(v2Delete.data, null);
    assert.equal(v2Event?.kind, "deviceRemoved");
    assert.equal(v2Event.id, v2Delete.meta?.id);
    assert.equal(v2Event.id, DOORBELL_ID);
    assert.notEqual(v2Event.id, v2Delete.event_object_id);
  });

  test("a v2 device update takes its identity from the packet metadata", () => {

    const packet = findPacket((entry) => (entry.event === "access.data.v2.device.update") && (entry.meta?.id === UAH_ID), "the v2 hub update");
    const event = classifyPacket(packet);

    assert.equal(event?.kind, "deviceChanged");
    assert.equal(event.id, UAH_ID);
    assert.equal(event.eventName, "access.data.v2.device.update");
  });
});

describe("v2 device payload translation", () => {

  const packet = findPacket((entry) => (entry.event === "access.data.v2.device.update") && (entry.meta?.id === UAH_ID), "the v2 hub update");

  test("translates to exactly the allowlist subset and nothing else", () => {

    const { payload } = classifyAs(packet, "deviceChanged");

    assert.deepEqual(Object.keys(payload).sort(), DEVICE_ADMITTED);
  });

  test("carries each admitted field under its canonical name with its wire value", () => {

    const { payload } = classifyAs(packet, "deviceChanged");

    assert.equal(payload.unique_id, UAH_ID);
    assert.equal(payload.is_online, true);
    assert.equal(payload.adopting, false);
    assert.equal(payload.device_type, "UAH");
    assert.equal(payload.firmware, "v4.12.19.0");
    assert.equal(payload.guid, "00000000-0000-0000-0000-000000000007");
    assert.equal(payload.hw_type, "");
    assert.equal(payload.ip, "192.0.2.2");
    assert.equal(payload.location_id, DOOR_HUB);
  });

  test("drops the pre-translation wire names once they are renamed", () => {

    const { payload } = classifyAs(packet, "deviceChanged");

    // The dialect's own names for identity and connectivity must not survive alongside the canonical ones they became.
    assert.equal(Object.hasOwn(payload, "id"), false);
    assert.equal(Object.hasOwn(payload, "online"), false);
  });

  test("drops every excluded field", () => {

    const { payload } = classifyAs(packet, "deviceChanged");

    for(const field of DEVICE_EXCLUDED) {

      assert.equal(Object.hasOwn(payload, field), false, field + " should not reach canonical state");
    }
  });

  test("excludes a field the wire carried, proving the drop is real rather than absent from this specimen", () => {

    // The hub's payload really does send these, so their absence above is the allowlist working rather than a sparse packet.
    const wire = packet.data ?? {};

    assert.equal(wire["name"], "Test Name 76");
    assert.equal(wire["version"], "v4.12.195");
    assert.equal(wire["connected_hub_id"], "");
    assert.equal(wire["cap"], null);
    assert.equal(wire["revision"], "1786095367040183648");
    assert.equal(wire["start_time"], 1780317315);
  });

  test("translates only the admitted fields a payload actually carries", () => {

    /* Every captured v2 device payload happens to carry every field DEVICE_ADMITTED names, so a payload that omits some of them is synthetic. The behavior matters
     * anyway: a firmware that trimmed its payload must yield a translation of what arrived rather than a translation padded with absent keys.
     */
    const sparse = { ...packet, data: withoutKey(withoutKey(packet.data ?? {}, "firmware"), "guid") } as AccessEventPacket;
    const sparseEvent = classifyPacket(sparse);

    assert.equal(sparseEvent?.kind, "deviceChanged");
    assert.equal(Object.hasOwn(sparseEvent.payload, "firmware"), false, "an absent field should not be invented");
    assert.equal(Object.hasOwn(sparseEvent.payload, "guid"), false);

    // What it did carry still translates.
    assert.equal(sparseEvent.payload.unique_id, UAH_ID);
    assert.equal(sparseEvent.payload.is_online, true);
  });
});

describe("the access-method map's projection", () => {

  // The one captured packet carrying the map: the G2 Pro's own update. Every value in it is one of the pair except the pin entry's, which the capture scrubbed.
  const specimen = findPacket((entry) => (entry.event === "access.data.v2.device.update") && isPlainObject(entry.data?.["access_method"]),
    "the v2 G2 Pro update carrying its access-method map");

  // The rows the specimen's map projects into, in the order the map delivered its entries.
  const SPECIMEN_ROWS = [ { key: "nfc", value: "yes" }, { key: "bt_button", value: "yes" }, { key: "bt_tap", value: "yes" }, { key: "face", value: "yes" },
    { key: "qr_code", value: "yes" } ];

  // The specimen with its map replaced, so a case names the values it is about while every other field stays the capture's own.
  const withMap = (map: unknown): AccessEventPacket => ({ ...specimen, data: { ...specimen.data, "access_method": map } }) as AccessEventPacket;

  test("projects each entry the pair admits into a value-only row, in the order the map delivered them", () => {

    const map = specimen.data?.["access_method"];
    const { payload } = classifyAs(specimen, "deviceChanged");

    assert.ok(isPlainObject(map), "the specimen carries its map as a record");

    const pin = map["pin_code"];

    assert.ok((typeof pin === "string") && pin.startsWith("REDACTED-"), "the capture scrubbed the pin entry's value");

    // No tag, no device identity, and no timestamps: a row the merge can land on a held row and can never admit as one of its own. The scrubbed pin entry sits
    // outside the pair, so it projects nothing.
    assert.deepEqual(payload.configs, SPECIMEN_ROWS);
    assert.equal(Object.hasOwn(payload, "access_method"), false, "the map's own wire name does not survive translation");
  });

  test("leaves a value outside the pair out of the rows, and the member out of a payload projecting none", () => {

    assert.deepEqual(classifyAs(withMap({ "face": "maybe", "nfc": "no" }), "deviceChanged").payload.configs, [{ key: "nfc", value: "no" }]);

    // A member carried empty would read as a statement about the rows where the wire established no reading at all.
    for(const map of [ { "nfc": "true", "pin_code": "REDACTED-00000008-" }, {}, null, "yes", ["yes"] ]) {

      assert.equal(Object.hasOwn(classifyAs(withMap(map), "deviceChanged").payload, "configs"), false, JSON.stringify(map) + " should project no member");
    }
  });

  test("projects onto the device facet of a packet that also carries door state", () => {

    // The door-state arm translates its device facet through the same translation, so a map arriving beside door state reaches the rows exactly as a map
    // arriving alone does. The entry is borrowed from the Door Mini's own door-state specimen.
    const carrier = findPacket((entry) => (entry.event === "access.data.v2.device.update") && Array.isArray(entry.data?.["location_states"]),
      "a v2 device update carrying door state");
    const event = classifyAs({ ...specimen, data: { ...specimen.data, "location_states": carrier.data?.["location_states"] } }, "doorStateChanged");

    assert.deepEqual(event.device?.payload.configs, SPECIMEN_ROWS);
  });
});

describe("v2 location payload translation", () => {

  const stateBearing = findPacket((entry) => (entry.event === "access.data.v2.location.update") && (entry.data?.["guard"] !== undefined),
    "a v2 location update carrying the fields the allowlist excludes");

  /* The translation this describe asserts is what a location update does with its own fields, which is unchanged by whether the packet also carries door state. The
   * specimen is stripped of that state so it keeps exercising the translation path rather than the door-state one; the companion test below asserts that the original,
   * unstripped packet does take the door-state path, so the strip is a scoping of this describe rather than a claim about the wire.
   */
  const packet = { ...stateBearing, data: withoutKey(stateBearing.data ?? {}, "state") } as AccessEventPacket;

  test("the same specimen with its door state intact classifies as a door-state event instead", () => {

    const stateful = classifyPacket(stateBearing);

    assert.equal(stateful?.kind, "doorStateChanged");
    assert.notEqual(stateBearing.data?.["state"], undefined, "the unstripped specimen really does carry door state");
  });

  test("translates to exactly the allowlist subset", () => {

    const event = classifyAs(packet, "locationChanged");
    const { payload } = event;

    assert.deepEqual(Object.keys(payload).sort(), LOCATION_ADMITTED);
    assert.equal(event.id, DOOR_HUB);
  });

  test("carries each admitted field under its canonical name", () => {

    const { payload } = classifyAs(packet, "locationChanged");

    assert.equal(payload.unique_id, DOOR_HUB);
    assert.equal(payload.location_type, "door");
    assert.equal(payload.name, "Test Name 10");
    assert.equal(payload.up_id, FLOOR_2026);

    // The wire sends this as null, which the payload type admits and the merge later skips as not-carried.
    assert.equal(payload.extras, null);
  });

  test("drops the pre-translation identity name and every excluded field", () => {

    const { payload } = classifyAs(packet, "locationChanged");

    assert.equal(Object.hasOwn(payload, "id"), false);

    for(const field of LOCATION_EXCLUDED) {

      assert.equal(Object.hasOwn(payload, field), false, field + " should not reach canonical state");
    }
  });

  test("excludes fields the wire really carried on this specimen", () => {

    // Read from the unstripped specimen, which is what the controller actually sent: the exclusions above are only meaningful against a packet that carried the
    // fields being excluded.
    const wire = stateBearing.data ?? {};

    assert.ok(Array.isArray(wire["device_ids"]), "the specimen really carried its device identifiers");
    assert.ok(Array.isArray(wire["guard"]), "the specimen really carried its guard list");
    assert.notEqual(wire["state"], undefined);
    assert.notEqual(wire["thumbnail"], undefined);
  });
});

describe("the newer dialect's field census", () => {

  // Every field the captured payloads carry, per dialect: each carrier's own payload, and the door-state entries both carriers deliver.
  const carriedFields = (): { device: Set<string>; entry: Set<string>; location: Set<string> } => {

    const carried = { device: new Set<string>(), entry: new Set<string>(), location: new Set<string>() };
    const collect = (into: Set<string>, value: unknown): void => {

      if(!isPlainObject(value)) {

        return;
      }

      for(const field of Object.keys(value)) {

        into.add(field);
      }
    };

    // The door-state entries one packet delivers: the device carrier sends an array of them and the location carrier sends a single one under `state`.
    const entriesOf = (value: unknown): unknown[] => Array.isArray(value) ? value as unknown[] : [value];

    for(const packet of capturedPackets) {

      const payload = packet.data;

      // The packet type holds the payload nullable, so the census reads it through the same record guard the classifier reads it through.
      if(!isPlainObject(payload)) {

        continue;
      }

      switch(packet.event) {

        case "access.data.v2.device.update":

          collect(carried.device, payload);

          for(const entry of entriesOf(payload["location_states"])) {

            collect(carried.entry, entry);
          }

          break;

        case "access.data.v2.location.update":

          collect(carried.location, payload);
          collect(carried.entry, payload["state"]);

          break;

        default:

          break;
      }
    }

    return carried;
  };

  test("every field a captured payload carries is admitted or declared, and every declaration is observed", () => {

    /* Two directions per dialect, which is what makes this a gate rather than a description. A field the controller starts sending is in neither list and fails
     * here rather than reaching consumers on the raw rail with nothing noticing; a declared name no captured payload carries is a claim with no specimen behind
     * it. The door-state entries both carriers deliver get the same reading, against the door identity and the fact table admission itself is written from. The
     * one exemption is the entry's named set of facts declared from the controller's own definitions, which the second direction alone leaves out and the row
     * below holds absent from every captured entry.
     */
    const carried = carriedFields();

    /* What each dialect declares: an allowlist's wire names, the device's projection table, and the exclusion set together, and for an entry the door identity
     * beside every fact a report may state.
     */
    const declared = {

      device: new Set([ ...Object.keys(DEVICE_FIELD_MAP), ...Object.keys(DEVICE_FIELD_PROJECTIONS), ...DEVICE_FIELD_EXCLUSIONS ]),
      entry: new Set([ "location_id", ...Object.keys(DOOR_STATE_FACT_GUARDS) ]),
      location: new Set([ ...Object.keys(LOCATION_FIELD_MAP), ...LOCATION_FIELD_EXCLUSIONS ])
    };

    const exempt: ReadonlySet<string> = UNCAPTURED_DOOR_STATE_FACTS;
    const observable = { ...declared, entry: new Set([...declared.entry].filter((name) => !exempt.has(name))) };
    const missing = (from: Set<string>, against: Set<string>): string[] => [...from].filter((name) => !against.has(name)).sort();

    for(const dialect of [ "device", "entry", "location" ] as const) {

      assert.deepEqual(missing(carried[dialect], declared[dialect]), [], "the " + dialect + " census carries a field that is neither admitted nor declared");
      assert.deepEqual(missing(observable[dialect], carried[dialect]), [], "the " + dialect + " census declares a name no captured payload carries");
    }
  });

  test("the census exempts the gate and schedule facts alone, each a declared fact no captured entry carries", () => {

    /* The exemption is written out here rather than read back, so a name added to it fails this row instead of quietly widening what the census lets through, and
     * each exempt name is held absent from the corpus, so the capture that first carries one fails here and retires its exemption rather than hiding behind it.
     */
    const carried = carriedFields();

    assert.deepEqual([...UNCAPTURED_DOOR_STATE_FACTS].sort(), [ "enable", "hub_gate_door_mode", "manually_action_button_number", "operators", "unlock_schedule" ]);

    for(const name of UNCAPTURED_DOOR_STATE_FACTS) {

      assert.ok(Object.hasOwn(DOOR_STATE_FACT_GUARDS, name), name + " is a fact the entry declares");
      assert.equal(carried.entry.has(name), false, name + " is carried by a captured entry, so its exemption is retired");
    }
  });

  test("each wire name sits in exactly one declaration", () => {

    // The census above reads the declarations as one union, so a name declared twice - projected and excluded at once, say - would pass it. Counting each name
    // across every declaration of its dialect is what keeps the declarations apart.
    const declarations = {

      device: [ Object.keys(DEVICE_FIELD_MAP), Object.keys(DEVICE_FIELD_PROJECTIONS), [...DEVICE_FIELD_EXCLUSIONS] ],
      location: [ Object.keys(LOCATION_FIELD_MAP), [...LOCATION_FIELD_EXCLUSIONS] ]
    };

    for(const [ dialect, lists ] of Object.entries(declarations)) {

      for(const name of new Set(lists.flat())) {

        assert.equal(lists.filter((list) => list.includes(name)).length, 1, name + " should sit in exactly one " + dialect + " declaration");
      }
    }
  });
});

describe("the original dialect's field census", () => {

  // Every member the captured original-dialect records carry, per record type.
  const carriedOriginal = (): { device: Set<string>; location: Set<string> } => {

    const carried = { device: new Set<string>(), location: new Set<string>() };

    for(const packet of capturedPackets) {

      switch(packet.event) {

        case "access.data.device.update":

          for(const member of Object.keys(packet.data ?? {})) {

            carried.device.add(member);
          }

          break;

        case "access.data.location.update":

          for(const member of Object.keys(packet.data ?? {})) {

            carried.location.add(member);
          }

          break;

        default:

          break;
      }
    }

    return carried;
  };

  // What each record type declares on this dialect: the declaration the notification may write, and the exclusion set beside it.
  const declarations = { device: [ [...DEVICE_NOTIFICATION_MEMBERS], [...ORIGINAL_DEVICE_FIELD_EXCLUSIONS] ],
    location: [ [...LOCATION_NOTIFICATION_MEMBERS], [...ORIGINAL_LOCATION_FIELD_EXCLUSIONS] ] };

  test("every member a captured record carries is declared or excluded, and every declared or excluded name is observed", () => {

    /* Both directions, on the newer dialect's census terms. A member the controller starts sending is in neither list and fails here rather than being dropped with
     * nothing noticing, and a declared name no captured record carries is a claim with no specimen behind it.
     */
    const carried = carriedOriginal();
    const missing = (from: Set<string>, against: Set<string>): string[] => [...from].filter((name) => !against.has(name)).sort();

    for(const kind of [ "device", "location" ] as const) {

      const declared = new Set(declarations[kind].flat());

      assert.deepEqual(missing(carried[kind], declared), [], "a captured " + kind + " record carries a member that is neither declared nor excluded");
      assert.deepEqual(missing(declared, carried[kind]), [], "the " + kind + " declarations name a member no captured record carries");
    }
  });

  test("each member sits in exactly one of its declaration and its exclusion set", () => {

    // The census above reads the two as one union, so a member both declared and excluded would pass it. Counting each name across both is what keeps them apart.
    for(const [ kind, lists ] of Object.entries(declarations)) {

      for(const name of new Set(lists.flat())) {

        assert.equal(lists.filter((list) => list.includes(name)).length, 1, name + " should sit in exactly one " + kind + " declaration");
      }
    }
  });

  test("every newer-dialect table lands on a declared member", () => {

    // The `satisfies` clauses hold this at build time; this holds it against the values the module actually exports, so the two dialects cannot drift apart.
    const undeclared = (targets: readonly string[], declared: readonly string[]): string[] => targets.filter((target) => !declared.includes(target));

    assert.deepEqual(undeclared([ ...Object.values(DEVICE_FIELD_MAP), ...Object.values(DEVICE_FIELD_PROJECTIONS) ], DEVICE_NOTIFICATION_MEMBERS), []);
    assert.deepEqual(undeclared(Object.values(LOCATION_FIELD_MAP), LOCATION_NOTIFICATION_MEMBERS), []);
  });
});

describe("the original dialect's admission", () => {

  test("a device update writes the declared members it carries and nothing else", () => {

    const packet = findPacket((entry) => (entry.event === "access.data.device.update") && (entry.event_object_id === READER_ID), "the legacy reader update");
    const wire = present(packet.data, "the legacy reader record");
    const { id, payload } = classifyAs(packet, "deviceChanged");

    assert.equal(id, READER_ID);
    assert.deepEqual(Object.keys(payload).sort(), DEVICE_NOTIFICATION_MEMBERS.filter((member) => Object.hasOwn(wire, member)).sort());
    assert.equal(payload.ip, "192.0.2.3");
    assert.equal(payload.is_online, true);

    // The record really carries the members the declaration leaves out, so their absence here is the admission working rather than a sparse record.
    for(const member of [ "mac", "name", "revision" ]) {

      assert.notEqual(wire[member], undefined, "the record carries " + member);
      assert.equal(Object.hasOwn(payload, member), false, member + " should not reach canonical state");
    }
  });

  test("a device update takes its identity from the envelope rather than the record's own field", () => {

    // The two agree on every captured specimen, so a record naming another identity is synthetic: the stored record's self-identity and the key it is stored
    // under come from one source either way.
    const packet = findPacket((entry) => (entry.event === "access.data.device.update") && (entry.event_object_id === READER_ID), "the legacy reader update");
    const { id, payload } = classifyAs({ ...packet, data: { ...packet.data, "unique_id": "aabbcc0000ff" } }, "deviceChanged");

    assert.equal(id, READER_ID);
    assert.equal(payload.unique_id, READER_ID);
  });

  test("a location update writes the declared members it carries and takes its identity from the envelope", () => {

    const packet = findPacket((entry) => (entry.event === "access.data.location.update") && (entry.event_object_id === DOOR_HUB),
      "the legacy door update");
    const wire = present(packet.data, "the legacy door record");
    const { id, payload } = classifyAs(packet, "locationChanged");

    assert.equal(id, DOOR_HUB);
    assert.equal(payload.unique_id, DOOR_HUB);
    assert.equal(payload.full_name, "Test Name 11");
    assert.deepEqual(Object.keys(payload).sort(), LOCATION_NOTIFICATION_MEMBERS.filter((member) => Object.hasOwn(wire, member)).sort());

    // The record nulls `previous_name` and carries its time zone, and neither reaches canonical state.
    assert.equal(wire["previous_name"], null);
    assert.notEqual(wire["timezone"], undefined);
    assert.equal(Object.hasOwn(payload, "previous_name"), false);
    assert.equal(Object.hasOwn(payload, "timezone"), false);
  });
});

describe("DeepWirePartial over a nested array", () => {

  test("types an inner device group as an array of partial device records", () => {

    // The compile-time half is checked by the typecheck gate: a bootstrap partial's inner device group holds partial device records, so its elements read by
    // position and an element that is not a record is refused.
    const bootstrap: DeepWirePartial<AccessBootstrapConfig> = { "device_groups": [[{ "firmware": "v1" }]] };
    const firmware: string | null | undefined = bootstrap.device_groups?.[0]?.[0]?.firmware;

    // @ts-expect-error - an inner device group holds partial device records, so a string where a record belongs is refused.
    const refused: DeepWirePartial<AccessBootstrapConfig> = { "device_groups": [["not a device record"]] };

    assert.equal(firmware, "v1", "an inner group's element reads by position");
    assert.deepEqual(refused.device_groups, [["not a device record"]]);
  });
});

describe("the doorbell and unlock specimens", () => {

  test("a ring classifies and is attributed to the reader named in its payload", () => {

    const packet = findPacket((entry) => entry.event === "access.remote_view", "the historical ring specimen");
    const event = classifyPacket(packet);

    assert.equal(event?.kind, "doorbellRing");
    assert.equal(event.id, READER_ID);
    assert.equal(event.payload.device_id, READER_ID);
    assert.equal(event.payload.channel, "00000000-0000-0000-0000-000000000052");

    // The envelope identifier on this notification is a per-notification value, which is why the attribution comes from the payload instead.
    assert.notEqual(event.id, packet.event_object_id);
  });

  test("a ring cancellation classifies and carries the call it cancels", () => {

    const packet = findPacket((entry) => entry.event === "access.remote_view.change", "a historical ring cancellation specimen");
    const event = classifyPacket(packet);

    assert.equal(event?.kind, "doorbellCancel");
    assert.equal(typeof event.payload.remote_call_request_id, "string");
  });

  test("a remote unlock classifies and carries the envelope identifier", () => {

    const packet = findPacket((entry) => entry.event === "access.data.device.remote_unlock", "the historical remote unlock specimen");
    const event = classifyPacket(packet);

    assert.equal(event?.kind, "unlock");

    // On this notification the envelope names the device that performed the unlock, while the payload carries the door's own location record.
    assert.equal(event.id, UAH_ID);
    assert.equal(packet.data?.["unique_id"], "00000000-0000-0000-0000-00000000004c");
  });

  test("a door unlock classifies, carrying the envelope identifier through as its identity", () => {

    /* This packet is synthetic. No capture in any corpus carries this name, which is why nothing else in this suite reaches the classifier's arm for it. The name
     * is modeled because the library's own earlier consumers filtered on it, and its identity space is unverified against the wire: that is precisely why the
     * classifier carries the envelope identifier through as-is rather than resolving it against anything.
     */
    const synthetic: AccessEventPacket = { "data": null, "event": "access.door.unlock", "event_object_id": DOOR_HUB,
      "receiver_id": "", "save_to_history": false };
    const event = classifyPacket(synthetic);

    assert.equal(event?.kind, "unlock");
    assert.equal(event.id, synthetic.event_object_id);
    assert.equal(event.eventName, "access.door.unlock");
  });

  test("a ring missing the reader it should name is not classified", () => {

    const packet = findPacket((entry) => entry.event === "access.remote_view", "the historical ring specimen");
    const nearMiss = { ...packet, data: withoutKey(packet.data ?? {}, "device_id") } as AccessEventPacket;

    assert.equal(classifyPacket(nearMiss), null);
  });

  test("a wired doorbell's ring classifies as a ring, attributed the same way and keeping the name it arrived under", () => {

    /* This packet is derived rather than captured: no capture holds the wired name, so the historical ring specimen is renamed and given the members the
     * controller's own web interface reads beside a wired ring's payload. It stays out of the corpus because nothing on the wire confirms it.
     */
    const packet = findPacket((entry) => entry.event === "access.remote_view", "the historical ring specimen");
    const wired = { ...packet, data: { ...packet.data, "device_groups": [], "device_resources": [], "port_name": "Test Name 1" },
      event: "access.hw.door_bell" } as AccessEventPacket;
    const event = classifyPacket(wired);

    assert.equal(event?.kind, "doorbellRing");
    assert.equal(event.id, READER_ID);
    assert.equal(event.eventName, "access.hw.door_bell");
    assert.equal(isWiredDoorbellRing(event.eventName), true);

    // The same admission as a reader's ring: a wired ring naming no device is not classified either.
    assert.equal(classifyPacket({ ...wired, data: withoutKey(wired.data ?? {}, "device_id") } as AccessEventPacket), null);
  });

  test("only the wired name reads as a wired ring", () => {

    for(const name of [ "access.remote_view", "access.remote_view.change", "access.hw.door_bell.change", "" ]) {

      assert.equal(isWiredDoorbellRing(name), false, name);
    }
  });

  test("a ring cancellation missing the call it should name is not classified", () => {

    const packet = findPacket((entry) => entry.event === "access.remote_view.change", "a historical ring cancellation specimen");
    const nearMiss = { ...packet, data: withoutKey(packet.data ?? {}, "remote_call_request_id") } as AccessEventPacket;

    assert.equal(classifyPacket(nearMiss), null);
  });

  test("the two payloads sharing the ring-change name are told apart by the call identifier alone", () => {

    /* The controller sends two structurally unrelated payloads under this one name during a single call: a disposition that names the call it ended, and - when the
     * call is answered - a record of the unlock that followed. Only the first is a cancellation. The second stays unclassified and reaches consumers on the raw
     * rail, because the unlock it describes has already been reported under its own name, and lifting this one as well would report a single door opening twice.
     */
    const disposition = findPacket((entry) => (entry.event === "access.remote_view.change") && (entry.data?.["remote_call_request_id"] !== undefined),
      "a ring cancellation specimen");
    const outcome = findPacket((entry) => (entry.event === "access.remote_view.change") && (entry.data?.["remote_call_request_id"] === undefined),
      "the answered-call unlock record that reuses the ring-change name");

    assert.equal(classifyPacket(disposition)?.kind, "doorbellCancel");
    assert.equal(classifyPacket(outcome), null);

    // The specimens differ in a dozen fields, so classifying each of them correctly proves nothing about which field decided it. Swapping only the call identifier
    // between them does: each one takes the other's classification, which is what ties the decision to that field rather than to anything that travels with it.
    const anonymized = { ...disposition, data: withoutKey(disposition.data ?? {}, "remote_call_request_id") } as AccessEventPacket;
    const identified = { ...outcome, data: { ...outcome.data, "remote_call_request_id": "4laAz56oPVVqSpb2VFlxLD5eY7ALktUn" } } as AccessEventPacket;

    assert.equal(classifyPacket(anonymized), null);
    assert.equal(classifyPacket(identified)?.kind, "doorbellCancel");

    // The outcome record really does carry the unlock detail its raw-rail residence is about, so its declining to classify is the adjudication working rather than
    // the specimen being empty.
    assert.equal(outcome.data?.["authentication_type"], "CALL");
    assert.equal(outcome.data["source"], "bell");
    assert.equal(outcome.data["success"], true);
  });
});

describe("the tamper alert", () => {

  test("classifies, attributed to the hardware its payload names rather than to the envelope", () => {

    const packet = findPacket((entry) => entry.event === "access.tamper_resistant", "the tamper alert specimen");
    const event = classifyPacket(packet);

    assert.equal(event?.kind, "tamperAlert");
    assert.equal(event.id, ULTRA_ID);
    assert.equal(event.payload.device.unique_id, ULTRA_ID);

    // The envelope identifier on this notification is a per-notification value, which is why the attribution comes from the payload instead.
    assert.notEqual(event.id, packet.event_object_id);

    // The rest of the payload is carried exactly as the wire delivered it, which is what makes the guard's one identity check the whole of its contract.
    assert.deepEqual(Object.keys(event.payload).sort(), TAMPER_ALERT_FIELDS);
    assert.equal(event.payload.door_id, DOOR_ULTRA);
    assert.deepEqual(event.payload.notify_user_ids, ["00000000-0000-0000-0000-00000000000b"]);
  });

  test("a payload naming no device is not classified rather than classified against an invented identity", () => {

    const packet = findPacket((entry) => entry.event === "access.tamper_resistant", "the tamper alert specimen");

    assert.equal(classifyPacket({ ...packet, data: withoutKey(packet.data ?? {}, "device") } as AccessEventPacket), null);

    // A device object present but carrying no identity fails the same way, because the identity is the whole of what the guard requires.
    assert.equal(classifyPacket({ ...packet, data: { ...packet.data, "device": { "name": "Test Name 6" } } }), null);
  });
});

describe("the interactive capture specimens", () => {

  test("a ring carries the full payload its capture generation sends", () => {

    const packet = findPacket((entry) => entry.data?.["request_id"] === INTERACTIVE_RING_REQUEST_ID, "the interactive ring specimen");
    const event = classifyPacket(packet);

    assert.equal(event?.kind, "doorbellRing");
    assert.equal(event.id, READER_ID);
    assert.deepEqual(Object.keys(event.payload).sort(), DOORBELL_RING_FIELDS);

    // Reading optional members off the typed payload is what proves they are reachable through the type, which a key-list comparison alone does not show.
    assert.equal(event.payload.door_id, DOOR_HUB);
    assert.equal(event.payload.create_time, 1786729371);
  });

  test("a ring and the cancellation that ends it name the same call", () => {

    const ringPacket = findPacket((entry) => entry.data?.["request_id"] === INTERACTIVE_RING_REQUEST_ID, "the interactive ring specimen");
    const cancelPacket = findPacket((entry) => entry.data?.["remote_call_request_id"] === INTERACTIVE_RING_REQUEST_ID, "the cancellation of the interactive ring");
    const ringEvent = classifyPacket(ringPacket);
    const cancelEvent = classifyPacket(cancelPacket);

    assert.equal(ringEvent?.kind, "doorbellRing");
    assert.equal(cancelEvent?.kind, "doorbellCancel");
    assert.equal(cancelEvent.payload.reason_code, 105);

    // Each side is classified from its own packet, so the match is the controller's correlation rather than one payload compared against itself.
    assert.equal(cancelEvent.payload.remote_call_request_id, ringEvent.payload.request_id);
  });

  test("a remote unlock takes its identity from the hub the envelope names", () => {

    const packet = findPacket((entry) => (entry.event === "access.data.device.remote_unlock") && Object.hasOwn(entry.data ?? {}, "previous_name"),
      "the interactive remote unlock specimen");
    const event = classifyPacket(packet);

    assert.equal(event?.kind, "unlock");

    // The envelope names the hub that performed the unlock while the payload carries the door's own location record, which is why the two identifiers differ.
    assert.equal(event.id, UAH_ID);
    assert.equal(packet.data?.["unique_id"], DOOR_HUB);
  });

  test("the allowlist holds against state carriers that have no bootstrap counterpart", () => {

    const packet = findPacket((entry) => entry.data?.["wire_state"] !== undefined, "the v2 device update carrying the wiring-terminal map");
    const event = classifyPacket(packet);

    // This specimen carries door state, so it is a door-state event whose device facet is where the translated device fields land. The allowlist governs that facet
    // exactly as it governed the standalone device payload, which is the point: one translation, reached by every kind that carries a device facet.
    assert.equal(event?.kind, "doorStateChanged");
    assert.ok(event.device, "a device-carried door-state event carries the device facet");

    const payload = event.device.payload;

    // A subset assertion rather than an equality one: this specimen need not carry every admitted field, and what is being asserted is that nothing outside the allowlist
    // leaks into canonical state.
    for(const field of Object.keys(payload)) {

      assert.ok(DEVICE_ADMITTED.includes(field), field + " should not reach canonical state");
    }

    for(const field of [ "cap", "location_states", "wire_state" ]) {

      assert.equal(Object.hasOwn(payload, field), false, field + " has nothing in the bootstrap vocabulary to merge into");
    }

    // The wire record really carries each of them, so their absence above is the allowlist working rather than a sparse packet.
    const wire = packet.data ?? {};

    assert.notEqual(wire["location_states"], undefined);
    assert.notEqual(wire["wire_state"], undefined);
    assert.ok(Array.isArray(wire["cap"]), "the wire record really carries its capability list");

    // The door state the same packet carried reaches the event rather than being dropped alongside the fields the allowlist excludes.
    assert.equal(event.states.length, 1);
    assert.equal(event.states[0].location_id, DOOR_HUB, "the entry names the door this hub drives");
  });
});

describe("door-state classification", () => {

  // A device-carrier specimen and its door-state array, for the synthetic near-miss cases below. Each case rebuilds the array rather than editing the fixture, so
  // the corpus stays the corpus.
  const deviceCarrier = findPacket((entry) => (entry.event === "access.data.v2.device.update") && (entry.meta?.id === MINI_ID) &&
    Array.isArray(entry.data?.["location_states"]), "the Door Mini device update carrying door state");
  const entryOf = (packet: AccessEventPacket): Record<string, unknown> => {

    const entry = (packet.data?.["location_states"] as Record<string, unknown>[])[0];

    assert.ok(entry, "the specimen should carry a door-state entry to build near-misses from");

    return structuredClone(entry);
  };

  const withStates = (states: unknown[]): AccessEventPacket => ({ ...deviceCarrier, data: { ...deviceCarrier.data, "location_states": states } }) as AccessEventPacket;

  test("a device update carrying door state classifies with its entry and its own device facet", () => {

    const packet = findPacket((entry) => (entry.event === "access.data.v2.device.update") && (entry.meta?.id === MINI_ID) &&
      ((entry.data?.["location_states"] as { dps: string }[] | undefined)?.[0]?.dps === "close"), "the Door Mini update reporting a closed door");
    const event = classifyPacket(packet);

    assert.equal(event?.kind, "doorStateChanged");
    assert.equal(event.states.length, 1);

    const entry = event.states[0];
    const delivered = (packet.data?.["location_states"] as Record<string, unknown>[])[0];

    // The report names no lock rule, so it is admitted as one copy of what the packet delivered, carrying the no-rule value beside every member exactly as it arrived.
    assert.equal(Object.is(entry, delivered), false, "an entry naming no rule is copied to take the no-rule value");
    assert.deepEqual(entry, { ...delivered, "remain_unlock": { "type": "" } });
    assert.equal(entry.location_id, DOOR_MINI);
    assert.equal(entry.lock, "locked");
    assert.equal(entry.dps, "close");
    assert.equal(entry.dps_connected, true);
    assert.deepEqual(entry.emergency, { hardware: "none", software: "none" });

    // The device carrier contributes the device facet and only that one: its own translated fields come along, and there is no location facet to invent.
    assert.equal(event.device?.id, MINI_ID);
    assert.equal(event.device.payload.unique_id, MINI_ID);
    assert.equal(event.device.payload.device_type, "UA-Hub-Door-Mini");
    assert.equal(event.device.payload.is_online, true);
    assert.equal(event.location, undefined);
  });

  test("a location update carrying door state takes its door identity from the envelope and carries the location facet", () => {

    const packet = findPacket((entry) => (entry.event === "access.data.v2.location.update") && (entry.meta?.id === DOOR_MINI) &&
      ((entry.data?.["state"] as { alarms?: unknown[] } | undefined)?.alarms !== undefined), "the Door Mini door update reporting a force-unlock alarm");
    const event = classifyPacket(packet);

    assert.equal(event?.kind, "doorStateChanged");
    assert.equal(event.states.length, 1);

    const entry = event.states[0];

    // The state member itself names no door - the envelope does - so this is where the two are joined.
    assert.equal(Object.hasOwn(packet.data?.["state"] as object, "location_id"), false, "the state member carries no door identity of its own");
    assert.equal(entry.location_id, DOOR_MINI);
    assert.equal(entry.dps, "open");
    assert.deepEqual(entry.alarms, [{ type: "force_unlock" }]);

    // The location carrier contributes the location facet and only that one.
    assert.equal(event.location?.id, DOOR_MINI);
    assert.equal(event.location.payload.unique_id, DOOR_MINI);
    assert.equal(event.location.payload.name, "Test Name 22");
    assert.equal(event.location.payload.location_type, "door");
    assert.equal(event.device, undefined);
  });

  test("the legacy dialect's door position stays untranslated and classifies as it always did", () => {

    const packet = findPacket((entry) => (entry.event === "access.data.device.update") && (entry.event_object_id === MINI_ID), "the legacy Door Mini update");
    const event = classifyPacket(packet);

    assert.equal(event?.kind, "deviceChanged");

    // The older dialect reports the door position as a configuration row rather than as door state, and it passes through untranslated - readable by a consumer that
    // wants it, and deliberately not folded into the door-state model.
    const configs = event.payload.configs as { key: string; value: string }[] | undefined;

    assert.ok(configs?.some((config) => config.key === "input_d1_dps"), "the legacy payload carries the door position sensor as a configuration row");
  });

  test("a mixed-validity array admits its valid entries and drops the rest, with the facet still carried", () => {

    const valid = entryOf(deviceCarrier);
    const invalid = entryOf(deviceCarrier);

    delete invalid["location_id"];

    const event = classifyPacket(withStates([ invalid, valid ]));

    assert.equal(event?.kind, "doorStateChanged");
    assert.equal(event.states.length, 1, "the entry naming no door is dropped while its sibling is admitted");
    assert.equal(event.states[0].location_id, DOOR_MINI);
    assert.equal(event.device?.id, MINI_ID, "the packet's device facet is carried regardless of which entries were dropped");
  });

  test("an entry whose optional member is malformed is rejected rather than admitted without it", () => {

    // Alarm data that cannot be read says nothing about whether an alarm is in force, so admitting the entry with its alarms dropped would report "no alarm" on the
    // strength of a payload we did not understand. The entry is rejected instead, and with nothing else in the array the packet falls through to a device update.
    const alarming = entryOf(deviceCarrier);

    alarming["alarms"] = "not-an-array";

    assert.equal(classifyPacket(withStates([alarming]))?.kind, "deviceChanged");

    // The same rule holds for the other optional member, so neither predicate is the only one enforced.
    const suspended = entryOf(deviceCarrier);

    suspended["unlock_suspend"] = { "status": 42, "unlock_type": "" };

    assert.equal(classifyPacket(withStates([suspended]))?.kind, "deviceChanged");

    // A well-formed optional is admitted, which is what shows the rejections above are the guard working rather than the members being unreadable in general.
    const clean = entryOf(deviceCarrier);

    clean["unlock_suspend"] = { "status": "end", "unlock_type": "" };

    const event = classifyPacket(withStates([clean]));

    assert.equal(event?.kind, "doorStateChanged");
    assert.deepEqual(event.states[0].unlock_suspend, { "status": "end", "unlock_type": "" });
  });

  test("a device update whose door-state array is empty or wholly unreadable falls through to a device update", () => {

    assert.equal(classifyPacket(withStates([]))?.kind, "deviceChanged", "an empty array reports no door, so there is no door-state event to make of it");

    // A member the report leaves out is the hardware not reporting it, so what is left unreadable is a member the entry does carry, in the wrong shape.
    const invalid = entryOf(deviceCarrier);

    invalid["lock"] = 42;

    assert.equal(classifyPacket(withStates([ invalid, "not-an-object" ]))?.kind, "deviceChanged");
  });

  test("a location update whose state member is malformed falls through to a location update", () => {

    const packet = findPacket((entry) => (entry.event === "access.data.v2.location.update") && (entry.data?.["state"] !== undefined),
      "a v2 location update carrying door state");

    // What is not a report: a state that names its door and states nothing, a member of the wrong shape, and a value that is not a record at all. Each falls
    // through to the location update the packet would otherwise have been, rather than to nothing.
    for(const state of [ {}, { lock: 42 }, "not-an-object", 42 ]) {

      const malformed = { ...packet, data: { ...packet.data, state } } as AccessEventPacket;
      const event = classifyPacket(malformed);

      assert.equal(event?.kind, "locationChanged", JSON.stringify(state) + " is not a door-state report");
      assert.equal(event.id, packet.meta?.id);
    }
  });

  test("an entry that omits the members its hardware does not report is admitted with what it carries", () => {

    // Which facts a report states is the hardware's business, so an entry is judged on what it carries and reaches the consumer carrying exactly that.
    const sparse = entryOf(deviceCarrier);

    delete sparse["dps_connected"];
    delete sparse["emergency"];
    delete sparse["is_unavailable"];

    const event = classifyPacket(withStates([sparse]));

    // The lock rule is the one member a report's omission states, so the entry reads no rule beside what it carried.
    assert.equal(event?.kind, "doorStateChanged");
    assert.equal(event.states.length, 1);
    assert.deepEqual(event.states[0], { "dps": sparse["dps"], "location_id": sparse["location_id"], "lock": sparse["lock"], "remain_unlock": { "type": "" } });
  });

  test("an entry that names its door and states nothing is not a report", () => {

    // The reducer replaces a door's held entry with the one admitted, so admitting this would erase what the door last said on the strength of a payload that said
    // nothing at all.
    assert.equal(classifyPacket(withStates([{ "location_id": DOOR_MINI }]))?.kind, "deviceChanged");
  });

  test("a member of the wrong shape rejects the entry whether or not the others are present", () => {

    // A malformed member is a payload we did not understand, so it rejects the entry whole rather than being dropped from it, and that holds however much else the
    // entry carries.
    for(const [ member, fact ] of [ [ "dps_connected", "yes" ], [ "lock", 42 ], [ "emergency", "none" ] ] as [ string, unknown ][]) {

      const malformed = entryOf(deviceCarrier);

      malformed[member] = fact;

      assert.equal(classifyPacket(withStates([malformed]))?.kind, "deviceChanged", member + " of the wrong shape rejects the whole entry");
    }

    assert.equal(classifyPacket(withStates([{ "dps": 7, "location_id": DOOR_MINI }]))?.kind, "deviceChanged",
      "the same holds for an entry whose one fact is malformed");
  });

  test("a location update whose state names one fact is a door-state report", () => {

    const packet = findPacket((entry) => (entry.event === "access.data.v2.location.update") && (entry.data?.["state"] !== undefined),
      "a v2 location update carrying door state");
    const event = classifyPacket({ ...packet, data: { ...packet.data, "state": { "lock": "locked" } } });

    // One well-formed fact is a report, the envelope supplies the door the member itself never names, and the rule the report leaves out reads no rule.
    assert.equal(event?.kind, "doorStateChanged");
    assert.deepEqual(event.states[0], { "location_id": packet.meta?.id, "lock": "locked", "remain_unlock": { "type": "" } });
  });

  test("a member the hardware sends as null is not stated, and an entry whose every fact is null is not a report", () => {

    // On this wire null is how a member goes unreported rather than a value it can take, so it leaves the entry rather than reaching the model as something the entry
    // type never holds.
    const nulled = entryOf(deviceCarrier);
    const carried = entryOf(deviceCarrier);

    nulled["emergency"] = null;
    delete carried["emergency"];

    const event = classifyPacket(withStates([nulled]));

    assert.equal(event?.kind, "doorStateChanged");
    assert.equal(Object.hasOwn(event.states[0], "emergency"), false, "a member sent as null never reaches the admitted entry");
    assert.deepEqual(event.states[0], { ...carried, "remain_unlock": { "type": "" } });

    // An entry whose every fact is null therefore names its door and states nothing, which is the identity-only refusal by another route.
    const allNull = Object.fromEntries(Object.entries(entryOf(deviceCarrier)).map(([ member, fact ]) => [ member, (member === "location_id") ? fact : null ]));

    assert.equal(classifyPacket(withStates([allNull]))?.kind, "deviceChanged");
  });

  test("an empty emergency or lock rule is not stated, so a report beside it is admitted on its other facts, reading no rule, and one with nothing else is not a report",
    () => {

      for(const [ member, admitted ] of [ [ "emergency", undefined ], [ "remain_unlock", { "type": "" } ] ] as const) {

        const empty = { ...entryOf(deviceCarrier), [member]: {} };
        const event = classifyPacket(withStates([empty]));

        assert.equal(event?.kind, "doorStateChanged", member);
        assert.deepEqual(event.states[0][member], admitted, "an empty " + member + " is read as the report leaving it out");
        assert.equal(event.states[0].lock, empty["lock"], "and the real lock beside it is admitted");
        assert.equal(classifyPacket(withStates([{ "location_id": DOOR_MINI, [member]: {} }]))?.kind, "deviceChanged", "an empty " + member + " alone states nothing");
      }
    });

  test("both carriers admit a report naming no lock rule, or a null or empty one, as no rule, keep a stated rule, and refuse an entry naming only its door", () => {

    /* A carrier states its door's whole condition, and the controller's builder includes the rule exactly while one stands, so a report leaving it out reads the
     * empty type, the official read's own spelling of an idle door. The value is supplied only once the entry has passed admission: an entry naming its door and
     * nothing else stays refused, on each carrier and whichever way it leaves the rule out, because supplying the value first would admit it and erase what the
     * door last said.
     */
    const locationCarrier = findPacket((entry) => (entry.event === "access.data.v2.location.update") && isPlainObject(entry.data?.["state"]),
      "a v2 location update carrying door state");
    const onLocation = (state: unknown): ReturnType<typeof classifyPacket> => classifyPacket({ ...locationCarrier, data: { ...locationCarrier.data, state } } as
      AccessEventPacket);
    const stated = { "state": "unlocked", "type": "keep_unlock", "until": 1786743856 };
    const leftOut: Record<string, unknown>[] = [ {}, { "remain_unlock": null }, { "remain_unlock": {} } ];

    for(const rule of leftOut) {

      const device = classifyPacket(withStates([{ "location_id": DOOR_MINI, "lock": "locked", ...rule }]));
      const location = onLocation({ "lock": "locked", ...rule });

      assert.equal(device?.kind, "doorStateChanged", JSON.stringify(rule));
      assert.deepEqual(device.states[0], { "location_id": DOOR_MINI, "lock": "locked", "remain_unlock": { "type": "" } }, "the device carrier, " + JSON.stringify(rule));
      assert.equal(location?.kind, "doorStateChanged", JSON.stringify(rule));
      assert.deepEqual(location.states[0], { "location_id": locationCarrier.meta?.id, "lock": "locked", "remain_unlock": { "type": "" } },
        "the location carrier, " + JSON.stringify(rule));
      assert.equal(classifyPacket(withStates([{ "location_id": DOOR_MINI, ...rule }]))?.kind, "deviceChanged", "the device carrier, door only, " + JSON.stringify(rule));
      assert.equal(onLocation(rule)?.kind, "locationChanged", "the location carrier, door only, " + JSON.stringify(rule));
    }

    const device = classifyPacket(withStates([{ "location_id": DOOR_MINI, "lock": "locked", "remain_unlock": stated }]));
    const location = onLocation({ "lock": "locked", "remain_unlock": stated });

    assert.equal(device?.kind, "doorStateChanged");
    assert.deepEqual(device.states[0].remain_unlock, stated, "the device carrier keeps the rule it stated");
    assert.equal(location?.kind, "doorStateChanged");
    assert.deepEqual(location.states[0].remain_unlock, stated, "the location carrier keeps the rule it stated");
  });

  test("an emergency naming either source as a string is admitted, and one naming a source of another type rejects the entry", () => {

    for(const emergency of [ { "hardware": "none" }, { "software": "lockdown" } ]) {

      const event = classifyPacket(withStates([{ ...entryOf(deviceCarrier), emergency }]));

      assert.equal(event?.kind, "doorStateChanged", JSON.stringify(emergency));
      assert.deepEqual(event.states[0].emergency, emergency);
    }

    for(const emergency of [ { "hardware": 1, "software": "none" }, { "hardware": "none", "software": null }, { "other": "none" } ]) {

      assert.equal(classifyPacket(withStates([{ ...entryOf(deviceCarrier), emergency }]))?.kind, "deviceChanged", JSON.stringify(emergency));
    }
  });

  test("a lock rule carrying some of its members is admitted, and one carrying a member of another type rejects the entry", () => {

    for(const rule of [ { "type": "custom" }, { "until": 1786743856 }, { "state": "unlocked", "type": "keep_unlock" } ]) {

      const event = classifyPacket(withStates([{ ...entryOf(deviceCarrier), "remain_unlock": rule }]));

      assert.equal(event?.kind, "doorStateChanged", JSON.stringify(rule));
      assert.deepEqual(event.states[0].remain_unlock, rule);
    }

    for(const rule of [ { "until": "soon" }, { "type": 7 }, "keep_lock" ]) {

      assert.equal(classifyPacket(withStates([{ ...entryOf(deviceCarrier), "remain_unlock": rule }]))?.kind, "deviceChanged", JSON.stringify(rule));
    }
  });

  test("an entry carrying the gate and schedule facts in the shapes the controller's definitions marshal them is admitted with each, and each alone is a report", () => {

    /* No capture carries these, so the shapes are the definitions': the schedule and the gate mode strings, the enable flag a boolean, the button count a number,
     * and each operator a record carrying every member, as the definitions always send one, its reader list arriving as null where the controller holds none.
     */
    const operators = [ { "direction": "in", "is_gate_button": true, "lock": "locked", "operator": "oper1", "reader_ids": null },
      { "direction": "out", "is_gate_button": false, "lock": "unlocked", "operator": "oper2", "reader_ids": [READER_ID] } ];
    const gate = { "enable": true, "hub_gate_door_mode": "2_2", "manually_action_button_number": 3, operators, "unlock_schedule": "" };
    const entry = { ...entryOf(deviceCarrier), ...gate };
    const event = classifyPacket(withStates([entry]));

    assert.equal(event?.kind, "doorStateChanged");
    assert.deepEqual(event.states[0], { ...entry, "remain_unlock": { "type": "" } }, "every fact reaches the admitted entry as it arrived, beside the rule it left out");

    for(const [ member, fact ] of Object.entries(gate)) {

      assert.equal(classifyPacket(withStates([{ "location_id": DOOR_MINI, [member]: fact }]))?.kind, "doorStateChanged", member + " alone states a fact");
    }
  });

  test("a gate or schedule fact of another shape rejects the entry, an operator's members and its reader list among them", () => {

    const malformed: [ string, unknown ][] = [ [ "enable", "yes" ], [ "hub_gate_door_mode", 2 ], [ "manually_action_button_number", "3" ],
      [ "unlock_schedule", false ], [ "operators", "oper1" ], [ "operators", ["oper1"] ], [ "operators", [{ "operator": 1 }] ],
      [ "operators", [{ "is_gate_button": "yes" }] ], [ "operators", [{ "lock": 0 }] ], [ "operators", [{ "direction": [] }] ],
      [ "operators", [{ "reader_ids": "reader" }] ], [ "operators", [{ "reader_ids": [7] }] ] ];

    for(const [ member, fact ] of malformed) {

      assert.equal(classifyPacket(withStates([{ ...entryOf(deviceCarrier), [member]: fact }]))?.kind, "deviceChanged", member + " " + JSON.stringify(fact));
    }
  });

  test("the port-binding window's device update reports its door's state and leaves its port extension out of the device's payload", () => {

    const packet = findPacket((entry) => (entry.event === "access.data.v2.device.update") && isPlainObject(entry.data) &&
      (entry.data["port_extension"] !== undefined), "the port-binding window's device update");
    const event = classifyPacket(packet);

    assert.equal(event?.kind, "doorStateChanged");
    assert.equal(event.states[0].location_id, DOOR_MINI);
    assert.deepEqual(event.states[0].remain_unlock, { "state": "locked", "type": "keep_lock", "until": 3680199856 });

    // A report stating its rule and carrying no null member is admitted as the very object the packet delivered: a copy is made only to leave a member out or to
    // supply the no-rule value, and everything else is stored as delivered, the way every other wire record is.
    assert.equal(Object.is(event.states[0], (packet.data?.["location_states"] as unknown[])[0]), true,
      "an entry with nothing to leave out or supply passes through as itself");
    assert.equal(event.device?.id, MINI_ID);
    assert.equal(Object.hasOwn(event.device.payload, "port_extension"), false, "the binding restatement reaches stored state at the next refresh instead");
  });

  test("the lock-rule window's location update reports the rule its door is held by", () => {

    const packet = findPacket((entry) => (entry.event === "access.data.v2.location.update") && isPlainObject(entry.data?.["state"]) &&
      (entry.data["state"]["remain_unlock"] !== undefined), "the lock-rule window's location update");
    const event = classifyPacket(packet);

    assert.equal(event?.kind, "doorStateChanged");
    assert.equal(event.states[0].location_id, DOOR_MINI);
    assert.deepEqual(event.states[0].remain_unlock, { "state": "locked", "type": "keep_lock", "until": 3680199856 });
  });
});

describe("the dashboard read's door states", () => {

  /* Synthetic entries on the key set the dashboard read answers each door with, which is the set a notification carrier's entry carries, the lock rule present
   * only while one stands. One door is held under a rule and the other stands under none, so a row shows each reading the admission gives.
   */
  const held = { "dps": "close", "dps_connected": true, "emergency": { "hardware": "none", "software": "none" }, "is_unavailable": false, "location_id": DOOR_HUB,
    "lock": "locked", "remain_unlock": { "state": "locked", "type": "keep_lock", "until": 3680199856 }, "unlock_suspend": { "status": "end", "unlock_type": "" } };
  const idle = { "dps": "open", "dps_connected": true, "emergency": { "hardware": "none", "software": "none" }, "is_unavailable": false, "location_id": DOOR_MINI,
    "lock": "unlocked", "unlock_suspend": { "status": "end", "unlock_type": "" } };
  const location = (id: string, devices: unknown[]): Record<string, unknown> => ({ devices, "unique_id": id });
  const device = (id: string, states: unknown): Record<string, unknown> => ({ "location_states": states, "unique_id": id });

  test("reads every door each device of each location states, through the admission a report passes", () => {

    const document = { "locations": [ location(DOOR_HUB, [device(UAH_ID, [held])]), location(DOOR_MINI, [device(MINI_ID, [idle])]) ] };

    // The held door keeps the rule it stated, and the idle one reads the no-rule value its report would, because one admission serves every surface.
    assert.deepEqual(dashboardDoorStates(document), [ held, { ...idle, "remain_unlock": { "type": "" } } ]);
  });

  test("a payload naming no locations reads as no door states", () => {

    for(const [ index, payload ] of [ {}, { "locations": "none" }, { "locations": [] }, null, undefined, "not-a-record" ].entries()) {

      assert.deepEqual(dashboardDoorStates(payload), [], "payload " + index.toString());
    }
  });

  test("a malformed location or device is skipped and the rest are read", () => {

    // A location that is no record, one whose devices are no list, a device that is no record, one whose states are no list, and an entry naming only its door,
    // each beside the one well-formed device whose entry is the only statement in the document.
    const document = { "locations": [ "not-a-location", { "devices": "none" }, location(DOOR_MINI, [ 42, device(ULTRA_ID, "none"),
      device(MINI_ID, [ { "location_id": DOOR_ULTRA }, idle ]) ]) ] };

    assert.deepEqual(dashboardDoorStates(document), [{ ...idle, "remain_unlock": { "type": "" } }]);
  });

  test("a door named more than once is stated once, by the last device to name it", () => {

    // The later statement wins as a later report would, and the door appears once, so a read that restated it unchanged gives the reducer one entry to compare.
    const later = { ...held, "lock": "unlocked" };
    const document = { "locations": [ location(DOOR_HUB, [device(UAH_ID, [held])]), location(DOOR_MINI, [ device(MINI_ID, [idle]), device(UAH_ID, [later]) ]) ] };

    assert.deepEqual(dashboardDoorStates(document), [ later, { ...idle, "remain_unlock": { "type": "" } } ]);
  });
});

describe("packets the classifier declines", () => {

  test("the unmodeled names classify as null", () => {

    for(const name of [ "access.data.camera.update", "access.base.info", "access.data.top_log.update", "access.logs.add", "access.logs.insights.add" ]) {

      const packet = findPacket((entry) => entry.event === name, "a " + name + " packet");

      assert.equal(classifyPacket(packet), null);
    }
  });

  test("a name outside the vocabulary classifies as null rather than throwing", () => {

    const packet = findPacket((entry) => entry.event === "access.data.device.update", "a legacy device update");

    for(const name of [ "access.data.user.update", "access.logs.add", "access.something.invented" ]) {

      assert.equal(classifyPacket({ ...packet, event: name }), null);
    }
  });

  test("an update whose payload is not a record classifies as null", () => {

    const legacyUpdate = findPacket((entry) => entry.event === "access.data.device.update", "a legacy device update");
    const v2Update = findPacket((entry) => entry.event === "access.data.v2.device.update", "a v2 device update");
    const legacyLocation = findPacket((entry) => entry.event === "access.data.location.update", "a legacy location update");
    const v2Location = findPacket((entry) => entry.event === "access.data.v2.location.update", "a v2 location update");

    for(const packet of [ legacyUpdate, v2Update, legacyLocation, v2Location ]) {

      assert.equal(classifyPacket({ ...packet, data: null }), null, packet.event + " with no payload should decline");
    }
  });

  test("a v2 packet with no metadata to identify its subject classifies as null", () => {

    const update = findPacket((entry) => entry.event === "access.data.v2.device.update", "a v2 device update");
    const remove = findPacket((entry) => entry.event === "access.data.v2.device.delete", "a v2 device delete");
    const location = findPacket((entry) => entry.event === "access.data.v2.location.update", "a v2 location update");

    for(const packet of [ update, remove, location ]) {

      assert.equal(classifyPacket({ ...packet, meta: undefined }), null, packet.event + " without metadata should decline");
    }
  });

  test("a v2 packet whose metadata identifier is not text classifies as null, as one with no identifier does", () => {

    const update = findPacket((entry) => entry.event === "access.data.v2.device.update", "a v2 device update");
    const remove = findPacket((entry) => entry.event === "access.data.v2.device.delete", "a v2 device delete");
    const location = findPacket((entry) => entry.event === "access.data.v2.location.update", "a v2 location update");

    for(const packet of [ update, remove, location ]) {

      // The envelope check leaves the metadata unread, so a numeric identifier arrives typed as the string it is not.
      const numeric = { ...packet, meta: { ...packet.meta, id: 42 } } as unknown as AccessEventPacket;

      assert.equal(classifyPacket(numeric), null, packet.event + " with a numeric metadata identifier should decline");
    }
  });
});

describe("isAccessEventPacket", () => {

  test("accepts every captured packet in the corpus", () => {

    // The corpus is the positive half of the proof, and it is what keeps the check from drifting toward over-strictness: a guard that rejected any real
    // notification would silently drop live traffic, so every specimen the controller actually sent has to pass.
    for(const packet of capturedPackets) {

      assert.equal(isAccessEventPacket(packet), true, packet.event + " is a packet the controller really sent");
    }
  });

  test("accepts a delete-shaped packet whose payload is null", () => {

    // A deletion legitimately carries no payload, so requiring a record here would reject a whole class of real notifications.
    const packet = findPacket((entry) => entry.event === "access.data.v2.device.delete", "a v2 device delete");

    assert.equal(packet.data, null);
    assert.equal(isAccessEventPacket(packet), true);
  });

  test("rejects a record missing the envelope identifier", () => {

    /* The case the check exists for. Asserting this value into the packet type instead would hand consumers an identifier that is undefined while typed as a
     * string, and it would be published under that identifier as though it were real.
     */
    const packet = findPacket((entry) => entry.event === "access.data.device.update", "a legacy device update");

    assert.equal(isAccessEventPacket(withoutKey(packet as unknown as Record<string, unknown>, "event_object_id")), false);
    assert.equal(isAccessEventPacket(withoutKey(packet as unknown as Record<string, unknown>, "event")), false);
    assert.equal(isAccessEventPacket(withoutKey(packet as unknown as Record<string, unknown>, "data")), false, "an absent payload member is not the same as a null one");
  });

  test("rejects a record whose envelope members are of the wrong type", () => {

    const packet = findPacket((entry) => entry.event === "access.data.device.update", "a legacy device update");

    assert.equal(isAccessEventPacket({ ...packet, "event": 42 }), false);
    assert.equal(isAccessEventPacket({ ...packet, "event_object_id": null }), false);
    assert.equal(isAccessEventPacket({ ...packet, "data": "a string payload" }), false);
  });

  test("rejects values that are not records at all", () => {

    for(const value of [ null, undefined, 42, "a string", true, [ 1, 2, 3 ] ]) {

      assert.equal(isAccessEventPacket(value), false, String(value) + " is not a notification packet");
    }
  });
});
