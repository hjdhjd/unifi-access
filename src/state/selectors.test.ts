/* Copyright(C) 2019-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * selectors.test.ts: Unit tests for the memoized derived views. Two things are asserted throughout: the values each view derives, against named entries of the real
 * topology documents rather than counts re-derived from the same fixture, and the reference identity that makes the observer dedup work - stable across a change the
 * view does not depend on, fresh across one it does.
 */
import type { AccessBootstrapConfig, AccessControllerConfig, AccessDeviceConfig, AccessDeviceConfigPayload, AccessDeviceEntryConfig } from "../types/index.ts";
import type { AccessState, AccessStateDevice } from "../protocol/reducer.ts";
import { DOORBELL_ID, DOOR_HUB, DOOR_MINI, DOOR_ULTRA, EAH_BINDINGS, EAH_DOOR_2, EAH_DOOR_FRONT, EAH_DOOR_GARAGE, EAH_DOOR_NORTHEAST, EAH_DOOR_NORTHWEST,
  EAH_GARAGE_HUB_ID, EAH_GARAGE_READER_ID, EAH_ID, EAH_NORTHEAST_READER_ID, EAH_NORTHWEST_READER_ID, EAH_PORT_2, EAH_PORT_3, EAH_READER_ID, EAH_ROOT, ELEVATOR_ID,
  FLOOR_2026, G2_MINI_ID, GATE_ID, GATE_PORT_1, GATE_PORT_2, MINI_ID, READER_ID, RETROFIT_ID, RETROFIT_PORT_1, RETROFIT_PORT_2, UAH_ID, ULTRA_ID, captured, classify,
  documentWithRoot, elevatorHub, findPacket, gateHub, retrofitHub } from "../protocol/capture.helpers.ts";
import { accessBootstrap2026Fixture, accessBootstrapEahFixture, accessControllerInfoFixture } from "../protocol/topology.fixtures.ts";
import { applyBootstrap, createInitialState, reduce } from "../protocol/reducer.ts";
import { deviceAccessMethodStates as barrelDeviceAccessMethodStates, deviceDisplayName as barrelDeviceDisplayName, hubDoorScopes as barrelHubDoorScopes,
  isCamera as barrelIsCamera, isHub as barrelIsHub, isReader as barrelIsReader, isTamperCapable as barrelIsTamperCapable,
  portBindings as barrelPortBindings, selectAccessPoints as barrelSelectAccessPoints, selectController as barrelSelectController,
  selectControllerName as barrelSelectControllerName, selectControllerUptime as barrelSelectControllerUptime, selectDevicesByType as barrelSelectDevicesByType,
  selectDoorDevices as barrelSelectDoorDevices, selectDoorStates as barrelSelectDoorStates, selectHubs as barrelSelectHubs, tamperState as barrelTamperState,
  terminalInput as barrelTerminalInput, ACCESS_TERMINAL_INPUTS as barrelTerminalInputs } from "../index.ts";
import { describe, test } from "node:test";
import { deviceAccessMethodStates, deviceDisplayName, isCamera, isHub, isReader, isTamperCapable, portBindings, selectAccessPointEntries, selectAccessPoints,
  selectController, selectControllerName, selectControllerUptime, selectDevicesByType, selectDoorDevices, selectDoorStates, selectHubs, soleHubDoor, tamperState,
  terminalInput } from "./selectors.ts";
import { ACCESS_TERMINAL_INPUTS } from "../protocol/terminal-inputs.ts";
import type { AccessTypedEvent } from "../protocol/events.ts";
import assert from "node:assert/strict";
import { cameraBootstrap } from "../devices/device.helpers.ts";
import { hubDoorScopes } from "../protocol/port-bindings.ts";
import { present } from "homebridge-plugin-utils/testing";
import { topologyDevices } from "../testing.helpers.ts";

// A second Enterprise Access Hub and two of its ports, synthesized for the isolation case: no captured topology carries two of them, and the question of whether
// one hub's expansion is cached independently of another's needs two, each driving several doors.
const SECOND_EAH_HUB = "02ffee00b004";
const SECOND_EAH_PORT = "00000000-0000-4000-8000-000000000002";
const SECOND_EAH_PORT_B = "00000000-0000-4000-8000-000000000003";

// Every extension identity the hub carries, in the order the document lists them, which is the order the expansion produces.
const EAH_EXTENSIONS = [ EAH_PORT_2, EAH_PORT_3, "00000000-0000-0000-0000-00000000002c",
  "00000000-0000-0000-0000-00000000002d", "00000000-0000-0000-0000-00000000002e", "00000000-0000-0000-0000-00000000002f",
  "00000000-0000-0000-0000-000000000030", "00000000-0000-0000-0000-000000000031" ];

// The identity carried by the record that arrives without a capabilities array. No captured document holds a record in that shape, so it is synthesized below under
// an identity of its own, where it can never be confused with a device a fixture supplied.
const CAPABILITY_LESS_ID = "02ffee00b001";

const stateFrom = (bootstrap: AccessBootstrapConfig): AccessState => applyBootstrap(createInitialState(), structuredClone(bootstrap));

/* The 2026 document with one record more: a clone of its UA Ultra under an identity of its own, arriving without the capabilities array at all - a shape the
 * field has produced. The member is excluded by naming it in the rest destructure, so the binding exists to be discarded rather than read and the underscore prefix
 * says so, and the downcast admits the result as a device record because the rest type is missing a member the record type requires. It is attached at root level,
 * as hardware the building hosts directly, so every door-hosted record stays exactly as the capture holds it.
 */
const capabilityLessBootstrap = (): AccessBootstrapConfig => {

  const bootstrap = structuredClone(accessBootstrap2026Fixture);
  const template = structuredClone(bootstrap.floors?.[0]?.doors?.[0]?.device_groups[0]?.[0]);

  assert.ok(template, "the 2026 document should carry a device record to clone");

  const { capabilities: _stripped, ...bare } = { ...template, "unique_id": CAPABILITY_LESS_ID };

  return { ...bootstrap, "device_groups": [[bare as AccessDeviceConfig]] };
};

const deviceChange = (id: string, payload: AccessDeviceConfigPayload): AccessTypedEvent => ({ eventName: "access.data.device.update", id,
  kind: "deviceChanged", payload });

const locationChange = (id: string, name: string): AccessTypedEvent => ({ eventName: "access.data.location.update", id, kind: "locationChanged",
  payload: { name } });

const idsOf = (devices: readonly AccessStateDevice[] | undefined): string[] => (devices ?? []).map((device) => device.unique_id);

const controllerEvent = (controller: AccessControllerConfig): AccessTypedEvent => ({ data: controller, kind: "controllerChanged" });

// A door reporting its lock state, with an empty device facet so the report advances door state and nothing else.
const doorState = (locationId: string, lock: string): AccessTypedEvent => ({ device: { id: UAH_ID, payload: {} }, eventName: "access.data.v2.device.update",
  kind: "doorStateChanged", states: [{ "dps": "close", "dps_connected": true, "emergency": { "hardware": "none", "software": "none" }, "is_unavailable": false,
    "location_id": locationId, "lock": lock }] });

/* A device record as the official inventory's projection produces one: identity, roles, and enrollment, and no configuration rows at all. It stands for what a
 * token-only client holds before an original-dialect device update delivers its rows, where the capability is established and the reading it gates is not.
 */
const TOKEN_CENSUS_RECORD: AccessStateDevice = {

  "alias": "",
  "capabilities": [ "tamper_proofing", "is_hub" ],
  "connected_uah_id": "",
  "device_type": "UA-ULTRA",
  "is_adopted": true,
  "is_connected": true,
  "is_managed": true,
  "is_online": true,
  "location_id": DOOR_ULTRA,
  "name": "Test Name 6",
  "unique_id": ULTRA_ID
};

// One device out of a state, failing loudly rather than asserting over an absence.
const deviceRecord = (state: AccessState, id: string): AccessStateDevice => {

  const device = state.devices.get(id);

  assert.ok(device, "the state should carry device " + id);

  return device;
};

// What one configuration row of a record reports, on the same terms.
const rowValue = (device: AccessStateDevice, key: string): string => {

  const row = device.configs?.find((entry) => entry.key === key);

  assert.ok(row, "the record should carry the " + key + " row");

  return row.value;
};

/* The UA Ultra's whole configuration array with named rows set to named values, which is the delivery the controller's original dialect actually sends: every
 * captured update on that dialect is a complete record rather than a patch, so a test moving one row moves it inside the whole array.
 */
const fullRowDelivery = (state: AccessState, values: Readonly<Record<string, string>>): AccessTypedEvent => {

  const rows = deviceRecord(state, ULTRA_ID).configs;

  assert.ok(rows, "the document should carry the UA Ultra's configuration rows");

  return deviceChange(ULTRA_ID, { configs: rows.map((row) => ({ ...row, "value": values[row.key] ?? row.value })) });
};

/* The same delivery as the stream hands it over: an original-dialect update restating one stored record whole, with named rows set to named values, classified
 * the way every notification is. A reading that follows one follows what the classifier admits rather than what a typed event could write.
 */
const originalUpdate = (state: AccessState, id: string, values: Readonly<Record<string, string>>): AccessTypedEvent => {

  const envelope = findPacket((entry) => entry.event === "access.data.device.update", "an original-dialect device update");
  const record = deviceRecord(state, id);

  return classify({ ...envelope, data: { ...record, "configs": (record.configs ?? []).map((row) => ({ ...row, "value": values[row.key] ?? row.value })) },
    "event_object_id": id });
};

describe("isHub", () => {

  test("reads the controller's own hub capability rather than a model name", () => {

    const state = stateFrom(accessBootstrap2026Fixture);
    const ultra = state.devices.get(ULTRA_ID);
    const reader = state.devices.get(READER_ID);

    assert.ok(ultra && reader, "the document should carry both devices");

    // The UA Ultra is where a list of hub model names would go wrong: it carries the hub capability alongside the reader capability, so a check that branched on
    // the model would have to know this one reads credentials too.
    assert.ok(ultra.capabilities.includes("is_reader"), "the UA Ultra is a reader as well as a hub");
    assert.equal(isHub(ultra), true);
    assert.equal(isHub(reader), false);
  });

  test("answers for a record the controller sent without any capabilities at all", () => {

    const state = stateFrom(capabilityLessBootstrap());
    const admitted = state.devices.get(CAPABILITY_LESS_ID);

    assert.ok(admitted, "the record has to be in the map to be classified at all");

    /* The record is a clone of the document's hub-capable UA Ultra, so the capability read is what decides it rather than anything else the record carries. Each of
     * these three reads the member off the record, directly or through the view, so reaching an answer at all is half of what they assert and the answer itself is
     * the other half.
     */
    assert.equal(isHub(admitted), false);
    assert.deepEqual(idsOf(selectHubs(state)), [ ULTRA_ID, UAH_ID, MINI_ID ], "the hub view answers over the whole map and leaves the record out of it");
    assert.deepEqual(idsOf(selectDevicesByType(state).get("UA-ULTRA")), [ CAPABILITY_LESS_ID, ULTRA_ID ], "it is still a device, grouped under the type it reported");
    assert.deepEqual(admitted.capabilities, [], "what makes all of that total is the array admission supplied");
  });
});

describe("isReader", () => {

  test("reads the controller's own reader capability rather than a model name", () => {

    const state = stateFrom(accessBootstrap2026Fixture);
    const ultra = state.devices.get(ULTRA_ID);
    const reader = state.devices.get(READER_ID);
    const hub = state.devices.get(UAH_ID);

    assert.ok(ultra && reader && hub, "the document should carry all three devices");

    // The UA Ultra is where a list of reader model names would go wrong from the other direction: it drives a door's lock and reads credentials at it, so a
    // check that branched on the model would have to know this hub is a reader too.
    assert.ok(ultra.capabilities.includes("is_hub"), "the UA Ultra is a hub as well as a reader");
    assert.equal(isReader(ultra), true);
    assert.equal(isReader(reader), true);
    assert.equal(isReader(hub), false);
  });

  test("answers for a record the controller sent without any capabilities at all", () => {

    const state = stateFrom(capabilityLessBootstrap());
    const admitted = state.devices.get(CAPABILITY_LESS_ID);

    assert.ok(admitted, "the record has to be in the map to be classified at all");

    // The record is a clone of the document's UA Ultra, which carries the reader capability, so the capability read is what decides the answer rather than
    // anything else the record carries.
    assert.equal(isReader(admitted), false);
  });
});

describe("isCamera", () => {

  test("reads the controller's own camera flag on the captured camera-class record", () => {

    assert.equal(isCamera(deviceRecord(stateFrom(cameraBootstrap()), DOORBELL_ID)), true);
  });

  test("answers false for every captured reader and hub", () => {

    const devices = [ ...stateFrom(accessBootstrap2026Fixture).devices.values(), ...stateFrom(accessBootstrapEahFixture).devices.values() ];

    // The captured documents together hold every reader and hub the captures carry, the 2026 document spelling the flag false and the EAH document leaving it out.
    assert.ok(devices.some(isReader) && devices.some(isHub), "the documents carry readers and hubs to classify");

    for(const device of devices) {

      assert.equal(isCamera(device), false, device.device_type + " is not camera-class hardware");
    }
  });

  test("answers false for the camera-class record without its flag, whatever else it carries", () => {

    const { is_camera: _flag, ...unflagged } = deviceRecord(stateFrom(cameraBootstrap()), DOORBELL_ID);

    // The record keeps everything a wrong reading could mistake for the flag, so the flag is what decides the answer.
    assert.ok(unflagged.capabilities.includes("identity_is_camera"), "the record still carries the camera capability");
    assert.equal(unflagged.device_type, "UVC G6 Pro Entry", "and its camera model");
    assert.equal(isCamera(unflagged), false);
  });

  test("answers false over a record a token-only census produced", () => {

    // The official inventory never projects the flag, so a record the token-only census produced cannot be camera-class here, whatever its hardware is, until an
    // original-dialect device update delivers the flag.
    assert.equal(isCamera(TOKEN_CENSUS_RECORD), false);
  });
});

describe("deviceDisplayName", () => {

  test("the alias wins where one is set, and the hardware name answers where it is empty", () => {

    const hub = deviceRecord(stateFrom(accessBootstrap2026Fixture), UAH_ID);

    assert.equal(hub.alias, "Test alias 13", "the document's hub is the record that carries both an alias and a hardware name");
    assert.equal(hub.name, "Test Name 12");
    assert.equal(deviceDisplayName(hub), "Test alias 13");

    // Clearing an alias in the controller's interface reads on the wire as the empty string rather than as an absent member, so the fall-through has to treat it
    // as unset.
    assert.equal(deviceDisplayName({ ...hub, alias: "" }), "Test Name 12");
  });
});

describe("isTamperCapable", () => {

  test("reads the controller's own tamper capability rather than any other one the record carries", () => {

    const state = stateFrom(accessBootstrap2026Fixture);
    const ultra = state.devices.get(ULTRA_ID);
    const hub = state.devices.get(UAH_ID);
    const reader = state.devices.get(READER_ID);

    assert.ok(ultra && hub && reader, "the document should carry all three devices");

    /* The UAH is what tells this predicate from its neighbors: it carries the hub capability and not the tamper one, so a check that had reached for the wrong
     * capability string answers true here and fails.
     */
    assert.ok(hub.capabilities.includes("is_hub"), "the UAH is a hub");
    assert.equal(isTamperCapable(ultra), true);
    assert.equal(isTamperCapable(hub), false);
    assert.equal(isTamperCapable(reader), false);
  });

  test("answers for a record the controller sent without any capabilities at all", () => {

    const state = stateFrom(capabilityLessBootstrap());
    const admitted = state.devices.get(CAPABILITY_LESS_ID);

    assert.ok(admitted, "the record has to be in the map to be classified at all");

    // The record is a clone of the document's tamper-capable UA Ultra, so the capability read is what decides the answer rather than anything else it carries.
    assert.equal(isTamperCapable(admitted), false);
  });

  test("answers over a record a census with no configuration rows produced", () => {

    // The pairing that matters in token mode: the capability is established while the reading is not, and the two questions answer independently.
    assert.equal(isTamperCapable(TOKEN_CENSUS_RECORD), true);
    assert.equal(tamperState(TOKEN_CENSUS_RECORD), undefined);
  });
});

describe("tamperState", () => {

  test("reads the captured document's device as unestablished, because its tampering alert is switched off", () => {

    const state = stateFrom(accessBootstrap2026Fixture);
    const ultra = present(state.devices.get(ULTRA_ID), "the Ultra");

    assert.equal(rowValue(ultra, "tampering"), "false", "the captured document has this device's tampering alert switched off");
    assert.equal(tamperState(ultra), undefined);
  });

  test("the alert setting gates the input reading", () => {

    /* The setting row qualifies the reading beside it: the hardware reports no tamper input while the alert is off, so an input row read in that state carries
     * what the hardware last had rather than what it has now. Each pairing arrives inside the whole row array, which is the delivery the original dialect sends.
     */
    const state = stateFrom(accessBootstrap2026Fixture);
    const raised = deviceRecord(reduce(state, fullRowDelivery(state, { "tamper_event": "true", "tampering": "true" })), ULTRA_ID);

    assert.equal(tamperState(raised), true);

    const cleared = deviceRecord(reduce(state, fullRowDelivery(state, { "tamper_event": "false", "tampering": "true" })), ULTRA_ID);

    assert.equal(tamperState(cleared), false);

    const gated = deviceRecord(reduce(state, fullRowDelivery(state, { "tamper_event": "true", "tampering": "false" })), ULTRA_ID);

    assert.equal(rowValue(gated, "tamper_event"), "true", "the input row itself reads raised");
    assert.equal(tamperState(gated), undefined, "and it is a stale reading while the alert is off");

    /* The same document with the UA Ultra's setting row taken out of it before it is applied, which is the record a controller that keeps no such row delivers.
     * The clone is walked with the document's own helper rather than indexed, so the removal follows the structure the document actually has.
     */
    const bare = structuredClone(accessBootstrap2026Fixture);
    const record = topologyDevices(bare).find((device) => device.unique_id === ULTRA_ID);

    assert.ok(record, "the document should carry the UA Ultra");

    record.configs = record.configs.filter((row) => row.key !== "tampering");

    const bareState = stateFrom(bare);

    assert.equal(deviceRecord(bareState, ULTRA_ID).configs?.some((row) => row.key === "tampering"), false, "the record should carry no setting row at all");
    assert.equal(tamperState(deviceRecord(reduce(bareState, fullRowDelivery(bareState, { "tamper_event": "true" })), ULTRA_ID)), true,
      "an absent setting is no evidence of gating, so it gates nothing");
  });

  test("reads a record with no such row as unestablished rather than as quiet", () => {

    const state = stateFrom(accessBootstrap2026Fixture);
    const reader = state.devices.get(READER_ID);

    assert.ok(reader?.configs, "the reader should carry configuration rows");
    assert.equal(reader.configs.some((row) => row.key === "tamper_event"), false, "just not this one");
    assert.equal(tamperState(reader), undefined, "a caller telling a first observation from a change needs this apart from false");
  });

  test("reads a value outside the vocabulary the controller writes as unestablished", () => {

    // The one place this parts company with a consumer reading anything but "true" as false. No captured value is affected, and guessing at an unobserved
    // spelling would be inventing a verdict rather than reporting one.
    const state = stateFrom(accessBootstrap2026Fixture);
    const odd = deviceRecord(reduce(state, fullRowDelivery(state, { "tamper_event": "maybe", "tampering": "true" })), ULTRA_ID);

    assert.equal(rowValue(odd, "tamper_event"), "maybe");
    assert.equal(tamperState(odd), undefined);
  });

  test("an alert setting outside the observed vocabulary is not guessed at", () => {

    // The setting row is held to the same discipline as the reading it gates: only the spelling the capture established opens the gate, because a value nobody
    // has seen says nothing about whether the hardware is reporting.
    const state = stateFrom(accessBootstrap2026Fixture);
    const odd = deviceRecord(reduce(state, fullRowDelivery(state, { "tamper_event": "true", "tampering": "maybe" })), ULTRA_ID);

    assert.equal(rowValue(odd, "tampering"), "maybe");
    assert.equal(tamperState(odd), undefined);
  });

  test("leaves the established reading standing across an update that says nothing about the rows", () => {

    const state = stateFrom(accessBootstrap2026Fixture);
    const raised = reduce(state, fullRowDelivery(state, { "tamper_event": "true", "tampering": "true" }));
    const later = reduce(raised, deviceChange(ULTRA_ID, { "is_online": false }));

    assert.equal(later.devices.get(ULTRA_ID)?.is_online, false, "the update landed what it did carry");
    assert.equal(tamperState(deviceRecord(later, ULTRA_ID)), true, "and the reading is still the one the rows establish");
  });

  test("follows an original-dialect update through the classifier", () => {

    const state = stateFrom(accessBootstrap2026Fixture);

    assert.equal(tamperState(deviceRecord(reduce(state, originalUpdate(state, ULTRA_ID, { "tamper_event": "true", "tampering": "true" })), ULTRA_ID)), true);
  });
});

describe("terminalInput", () => {

  test("reads what each captured hub reports about the terminals on its back", () => {

    const state = stateFrom(accessBootstrap2026Fixture);

    // The UA Hub reports all four of its terminals with their wiring pairs dark, which is a hub whose screw terminals have nothing attached to them.
    assert.deepEqual(terminalInput(deviceRecord(state, UAH_ID), "rex"), { "wired": false });
    assert.deepEqual(terminalInput(deviceRecord(state, UAH_ID), "rel"), { "wired": false });

    /* The UA Ultra is what tells the input argument's threading apart from a constant answer: it detects no wiring at all, and its port setting assigns its one
     * terminal to door-position duty, so its two terminals answer differently on the very same record where the UA Hub answers every one of them alike.
     */
    assert.deepEqual(terminalInput(deviceRecord(state, ULTRA_ID), "dps"), { "state": false, "wired": true });
    assert.deepEqual(terminalInput(deviceRecord(state, ULTRA_ID), "rex"), { "wired": false });
  });

  test("follows the Door Mini's captured original-dialect update through the classifier", () => {

    // The document has the Door Mini's position sensor dark; the captured update finds a sensor wired to it and reading, in the rows that update carries.
    const state = stateFrom(accessBootstrap2026Fixture);
    const update = findPacket((entry) => (entry.event === "access.data.device.update") && (entry.event_object_id === MINI_ID),
      "the original-dialect Door Mini update");

    assert.deepEqual(terminalInput(deviceRecord(state, MINI_ID), "dps"), { "wired": false });
    assert.deepEqual(terminalInput(deviceRecord(reduce(state, classify(update)), MINI_ID), "dps"), { "state": true, "wired": true });
  });

  test("answers over a record a census with no configuration rows produced", () => {

    // A record the token-only census produced carries no rows at all, so nothing establishes either verdict for any terminal. That is a different answer from a
    // hub reporting that nothing is wired to one, and the union is what keeps them apart.
    for(const input of ACCESS_TERMINAL_INPUTS) {

      assert.deepEqual(terminalInput(TOKEN_CENSUS_RECORD, input), {}, input + " should establish nothing on a record the token-only census produced");
    }
  });
});

describe("portBindings", () => {

  test("reads which door each of an Enterprise hub's ports is bound to, in the order the controller delivered them", () => {

    // The ports arrive out of numeric order in the capture, and that is the order this answers in: the delivery order is the controller's own and the read
    // states it rather than tidying it.
    const state = stateFrom(accessBootstrapEahFixture);

    assert.deepEqual(portBindings(deviceRecord(state, EAH_ID)), EAH_BINDINGS);
  });

  test("answers nothing for a record whose census carried no extensions", () => {

    // A record the token-only census produced carries no extensions at all, so nothing binds a port there, exactly as nothing establishes a terminal reading. The
    // single-door hub of the topology document answers the same way for a different reason: its census did carry extensions and it has none.
    assert.deepEqual(portBindings(TOKEN_CENSUS_RECORD), []);
    assert.deepEqual(portBindings(deviceRecord(stateFrom(accessBootstrap2026Fixture), UAH_ID)), [], "and a captured hub that binds its door through no extension");
  });
});

describe("deviceAccessMethodStates", () => {

  test("reads each captured reader's access methods from its own rows, by the library's name for each", () => {

    const state = stateFrom(accessBootstrap2026Fixture);

    // The UA Ultra reports mobile unlock and NFC on and TouchPass off, which is also what its official settings report.
    assert.deepEqual(deviceAccessMethodStates(deviceRecord(state, ULTRA_ID)), { mobile: true, nfc: true, touchPass: false });

    /* The G2 Pro reports face unlock and QR codes beside those. It carries a pin row, and pin is absent from the answer because every capture scrubs that row's
     * value to a placeholder outside the pair: the scrub, not the wire, is what leaves it unestablished here.
     */
    assert.match(rowValue(deviceRecord(state, READER_ID), "pin_code"), /^REDACTED-/);
    assert.deepEqual(deviceAccessMethodStates(deviceRecord(state, READER_ID)), { face: true, mobile: true, nfc: true, qr: true, touchPass: false });

    // The G2 Mini is the hardware that reports hand wave.
    assert.deepEqual(deviceAccessMethodStates(deviceRecord(state, G2_MINI_ID)), { mobile: true, nfc: true, touchPass: false, wave: true });
  });

  test("reads a hub carrying no access-method rows as no method at all, and an Enterprise hub by the rows it does carry", () => {

    const state = stateFrom(accessBootstrap2026Fixture);

    assert.deepEqual(deviceAccessMethodStates(deviceRecord(state, UAH_ID)), {});
    assert.deepEqual(deviceAccessMethodStates(deviceRecord(state, MINI_ID)), {});
    assert.deepEqual(deviceAccessMethodStates(deviceRecord(stateFrom(accessBootstrapEahFixture), EAH_ID)), { mobile: true, nfc: false },
      "the Enterprise hub's own rows switch NFC off");
  });

  test("reads a method with no row as unestablished, which says nothing about whether the hardware can do it", () => {

    // The EAH document's G2 Pro carries the face-unlock capability and no face row, so the absent answer is no row establishing a reading rather than hardware
    // unable to do the method - the meaning absence takes in the official settings reading.
    const reader = deviceRecord(stateFrom(accessBootstrapEahFixture), EAH_READER_ID);

    assert.ok(reader.capabilities.includes("identity_face_unlock"), "the hardware offers face unlock");
    assert.deepEqual(deviceAccessMethodStates(reader), { mobile: true, nfc: true });
  });

  test("reads a value outside the pair as unestablished rather than as switched off", () => {

    const state = stateFrom(accessBootstrap2026Fixture);
    const odd = deviceRecord(reduce(state, fullRowDelivery(state, { "nfc": "maybe" })), ULTRA_ID);

    assert.equal(rowValue(odd, "nfc"), "maybe");
    assert.deepEqual(deviceAccessMethodStates(odd), { mobile: true, touchPass: false }, "a guessed false would be a verdict the controller never gave");
  });

  test("reads a method only from the row filed under the access-method tag", () => {

    // A row carrying a method's key under another tag is some other setting. It is not read when it stands alone, and it does not shadow the access-method row
    // when it comes first.
    const row = (key: string, tag: string, value: string): AccessDeviceEntryConfig => ({ "device_id": ULTRA_ID, key, tag, value });
    const holding = (...configs: AccessDeviceEntryConfig[]): AccessStateDevice => ({ ...TOKEN_CENSUS_RECORD, configs });

    assert.deepEqual(deviceAccessMethodStates(holding(row("nfc", "test_only_tag", "yes"), row("qr_code", "open_door_mode", "no"))), { qr: false });
    assert.deepEqual(deviceAccessMethodStates(holding(row("nfc", "test_only_tag", "no"), row("nfc", "open_door_mode", "yes"))), { nfc: true });
  });

  test("answers over a record a census with no configuration rows produced", () => {

    assert.deepEqual(deviceAccessMethodStates(TOKEN_CENSUS_RECORD), {});
  });

  test("follows a full-row delivery on the original dialect", () => {

    const state = stateFrom(accessBootstrap2026Fixture);

    assert.equal(deviceAccessMethodStates(deviceRecord(reduce(state, fullRowDelivery(state, { "nfc": "no" })), ULTRA_ID)).nfc, false);
  });

  test("follows an original-dialect update through the classifier, the owner switching QR codes off on a G2 Pro", () => {

    const state = stateFrom(accessBootstrap2026Fixture);

    assert.equal(deviceAccessMethodStates(deviceRecord(reduce(state, originalUpdate(state, READER_ID, { "qr_code": "no" })), READER_ID)).qr, false);
  });

  test("follows the newer dialect's access-method map, which establishes nothing on a record holding no rows", () => {

    // The map lands value only on the rows a record already holds, so it moves the G2 Pro's reading and establishes none on a token-only record, whose census
    // carried no rows. The map is delivered before the token record is read, so the empty answer is the one a token client reads after a map arrives, while no
    // original-dialect update has delivered the record's rows.
    const specimen = findPacket((entry) => (entry.event === "access.data.v2.device.update") && (entry.data?.["access_method"] !== undefined),
      "the v2 G2 Pro update carrying its access-method map");
    const nfcOff = (id: string): AccessTypedEvent => classify({ ...specimen, data: { "access_method": { "nfc": "no" }, id },
      meta: { ...present(specimen.meta, "the specimen's metadata"), id } });
    const state = stateFrom(accessBootstrap2026Fixture);

    assert.equal(deviceAccessMethodStates(deviceRecord(state, READER_ID)).nfc, true);
    assert.equal(deviceAccessMethodStates(deviceRecord(reduce(state, nfcOff(READER_ID)), READER_ID)).nfc, false);

    const token = reduce(createInitialState(), { complete: false, devices: [TOKEN_CENSUS_RECORD], doorStates: [], doors: [], kind: "censusApplied" });

    assert.deepEqual(deviceAccessMethodStates(deviceRecord(reduce(token, nfcOff(ULTRA_ID)), ULTRA_ID)), {});
  });
});

describe("the barrel's per-record reads", () => {

  test("publishes the very functions this module defines", () => {

    /* Nothing else in the suite establishes that a selector reached the public surface, and typedoc reads the barrel alone - a symbol missing from it has no
     * page and no consumer. Identity rather than behavior is the assertion, because a re-export that resolved to something else would still answer correctly.
     */
    assert.equal(Object.is(barrelDeviceAccessMethodStates, deviceAccessMethodStates), true);
    assert.equal(Object.is(barrelDeviceDisplayName, deviceDisplayName), true);
    assert.equal(Object.is(barrelIsCamera, isCamera), true);
    assert.equal(Object.is(barrelHubDoorScopes, hubDoorScopes), true);
    assert.equal(Object.is(barrelIsHub, isHub), true);
    assert.equal(Object.is(barrelIsReader, isReader), true);
    assert.equal(Object.is(barrelIsTamperCapable, isTamperCapable), true);
    assert.equal(Object.is(barrelPortBindings, portBindings), true);
    assert.equal(Object.is(barrelSelectAccessPoints, selectAccessPoints), true);
    assert.equal(Object.is(barrelSelectController, selectController), true);
    assert.equal(Object.is(barrelSelectControllerName, selectControllerName), true);
    assert.equal(Object.is(barrelSelectControllerUptime, selectControllerUptime), true);
    assert.equal(Object.is(barrelSelectDevicesByType, selectDevicesByType), true);
    assert.equal(Object.is(barrelSelectDoorDevices, selectDoorDevices), true);
    assert.equal(Object.is(barrelSelectDoorStates, selectDoorStates), true);
    assert.equal(Object.is(barrelSelectHubs, selectHubs), true);
    assert.equal(Object.is(barrelTamperState, tamperState), true);
    assert.equal(Object.is(barrelTerminalInput, terminalInput), true);
    assert.equal(Object.is(barrelTerminalInputs, ACCESS_TERMINAL_INPUTS), true, "and the vocabulary a consumer iterates is the catalog's own list");
  });
});

describe("selectDevicesByType", () => {

  test("groups the 2026 document's devices under the types the controller reported", () => {

    const byType = selectDevicesByType(stateFrom(accessBootstrap2026Fixture));

    assert.deepEqual([...byType.keys()], [ "UA-ULTRA", "UAH", "UA-G2-PRO", "UA-G2-MINI", "UA-Hub-Door-Mini" ]);
    assert.deepEqual(idsOf(byType.get("UA-ULTRA")), [ULTRA_ID]);
    assert.deepEqual(idsOf(byType.get("UAH")), [UAH_ID]);
    assert.deepEqual(idsOf(byType.get("UA-G2-PRO")), [READER_ID]);
    assert.deepEqual(idsOf(byType.get("UA-G2-MINI")), [G2_MINI_ID]);
    assert.deepEqual(idsOf(byType.get("UA-Hub-Door-Mini")), [MINI_ID]);
  });

  test("groups the EAH document's devices, including the hub the building hosts directly", () => {

    const byType = selectDevicesByType(stateFrom(accessBootstrapEahFixture));

    assert.deepEqual(idsOf(byType.get(captured(EAH_ID, accessBootstrapEahFixture).device_type)), [EAH_ID]);
    assert.deepEqual(idsOf(byType.get("UAH")), [EAH_GARAGE_HUB_ID]);
    assert.deepEqual(idsOf(byType.get("UA-G2-PRO")), [ EAH_READER_ID, EAH_NORTHEAST_READER_ID ]);
    assert.deepEqual(idsOf(byType.get("UA-G2-MINI")), [ EAH_GARAGE_READER_ID, EAH_NORTHWEST_READER_ID ]);
  });

  test("returns the same reference on repeat reads and across a change it does not depend on", () => {

    const state = stateFrom(accessBootstrap2026Fixture);
    const first = selectDevicesByType(state);

    assert.ok(Object.is(first, selectDevicesByType(state)), "repeat reads of an unchanged state return the identical map");

    // A door rename leaves the devices map alone, so this view must not recompute.
    const renamed = reduce(state, locationChange(DOOR_HUB, "Renamed"));

    assert.ok(!Object.is(renamed, state), "the rename is a real state change");
    assert.ok(Object.is(first, selectDevicesByType(renamed)), "a change to a collection this view does not read must not recompute it");
  });

  test("recomputes when the devices map changes", () => {

    const state = stateFrom(accessBootstrap2026Fixture);
    const before = selectDevicesByType(state);
    const relabeled = reduce(state, deviceChange(READER_ID, { "device_type": "UA-G2-PRO-2" }));

    assert.ok(!Object.is(before, selectDevicesByType(relabeled)), "a changed devices map recomputes the view");
    assert.deepEqual(idsOf(selectDevicesByType(relabeled).get("UA-G2-PRO-2")), [READER_ID]);
    assert.equal(selectDevicesByType(relabeled).has("UA-G2-PRO"), false, "the emptied bucket is gone rather than left behind");
  });
});

describe("selectHubs", () => {

  test("selects the 2026 document's hub-capable devices and none of its readers", () => {

    assert.deepEqual(idsOf(selectHubs(stateFrom(accessBootstrap2026Fixture))), [ ULTRA_ID, UAH_ID, MINI_ID ]);
  });

  test("selects both of the EAH document's hubs and neither of its readers", () => {

    assert.deepEqual(idsOf(selectHubs(stateFrom(accessBootstrapEahFixture))), [ EAH_ID, EAH_GARAGE_HUB_ID ]);
  });

  test("memoizes on the devices map", () => {

    const state = stateFrom(accessBootstrap2026Fixture);
    const first = selectHubs(state);

    assert.ok(Object.is(first, selectHubs(state)), "the same devices map answers the same array");

    // A drift-free re-bootstrap reconciles to the same devices map, so the derived array survives it.
    const rebootstrapped = applyBootstrap(state, structuredClone(accessBootstrap2026Fixture));

    assert.ok(Object.is(first, selectHubs(rebootstrapped)), "a re-bootstrap that found no drift preserves the derived reference");
  });
});

describe("selectDoorDevices", () => {

  test("groups the 2026 document's hardware under the door it serves", () => {

    const byDoor = selectDoorDevices(stateFrom(accessBootstrap2026Fixture));

    assert.deepEqual([...byDoor.keys()], [ DOOR_ULTRA, DOOR_HUB, DOOR_MINI ]);
    assert.deepEqual(idsOf(byDoor.get(DOOR_ULTRA)), [ULTRA_ID]);
    assert.deepEqual(idsOf(byDoor.get(DOOR_HUB)), [ UAH_ID, READER_ID, G2_MINI_ID ]);
    assert.deepEqual(idsOf(byDoor.get(DOOR_MINI)), [MINI_ID]);
  });

  test("lists every EAH door, leaves the hardware-less ones empty, and excludes the building-hosted hub", () => {

    const state = stateFrom(accessBootstrapEahFixture);
    const byDoor = selectDoorDevices(state);

    assert.equal(byDoor.size, state.doors.size, "every door in the state is a key");
    assert.equal(byDoor.size, 9);
    assert.deepEqual(idsOf(byDoor.get(EAH_DOOR_FRONT)), [EAH_READER_ID]);
    assert.deepEqual(idsOf(byDoor.get(EAH_DOOR_GARAGE)), [ EAH_GARAGE_HUB_ID, EAH_GARAGE_READER_ID ]);
    assert.deepEqual(idsOf(byDoor.get(EAH_DOOR_NORTHEAST)), [EAH_NORTHEAST_READER_ID]);
    assert.deepEqual(idsOf(byDoor.get(EAH_DOOR_NORTHWEST)), [EAH_NORTHWEST_READER_ID]);
    assert.deepEqual(idsOf(byDoor.get(EAH_DOOR_2)), [], "a door with no hardware maps to an empty array rather than being absent");

    // The Enterprise Access Hub is hosted by the building, so it belongs to no door and appears in no entry.
    for(const [ door, devices ] of byDoor) {

      assert.ok(!idsOf(devices).includes(EAH_ID), "the building-hosted hub must not appear under " + door);
    }
  });

  test("joins on the device's live location rather than the door snapshot the device record carries", () => {

    const state = stateFrom(accessBootstrap2026Fixture);

    // Relocating the reader updates its live location_id and leaves the door record embedded in it naming the door it came from - the exact disagreement a join
    // that read the embedded snapshot would resolve the wrong way.
    const relocated = reduce(state, deviceChange(READER_ID, { "location_id": DOOR_ULTRA }));
    const moved = relocated.devices.get(READER_ID);

    assert.ok(moved, "the reader should still be in the devices map");
    assert.equal(moved.location_id, DOOR_ULTRA, "the live field names the new door");
    assert.equal(moved.door?.unique_id, DOOR_HUB, "the embedded snapshot still names the old door");

    const byDoor = selectDoorDevices(relocated);

    assert.deepEqual(idsOf(byDoor.get(DOOR_ULTRA)), [ ULTRA_ID, READER_ID ], "the device groups under the door its live location names");
    assert.deepEqual(idsOf(byDoor.get(DOOR_HUB)), [ UAH_ID, G2_MINI_ID ], "and no longer under the door its stale snapshot names");
  });

  test("recomputes on a doors-only change and on a devices-only change alike", () => {

    const state = stateFrom(accessBootstrap2026Fixture);
    const first = selectDoorDevices(state);

    assert.ok(Object.is(first, selectDoorDevices(state)), "repeat reads of an unchanged state return the identical map");

    // Doors churn while the devices map stays put: a view keyed on devices alone would answer this from cache.
    const renamed = reduce(state, locationChange(DOOR_HUB, "Renamed"));

    assert.ok(Object.is(renamed.devices, state.devices), "the rename left the devices map alone");
    assert.ok(!Object.is(first, selectDoorDevices(renamed)), "a doors-only change refreshes the join");

    // Devices churn while the doors map stays put: a view keyed on doors alone would answer this from cache.
    const relocated = reduce(state, deviceChange(READER_ID, { "location_id": DOOR_ULTRA }));

    assert.ok(Object.is(relocated.doors, state.doors), "the relocation left the doors map alone");
    assert.ok(!Object.is(first, selectDoorDevices(relocated)), "a devices-only change refreshes the join");
  });

  test("holds its reference across a change to neither of its inputs", () => {

    const state = stateFrom(accessBootstrap2026Fixture);
    const first = selectDoorDevices(state);
    const renamedFloor = reduce(state, locationChange(FLOOR_2026, "Ground"));

    assert.ok(!Object.is(renamedFloor, state), "the floor rename is a real state change");
    assert.ok(Object.is(first, selectDoorDevices(renamedFloor)), "a floor rename touches neither input, so the join is served from cache");
  });

  test("keeps two independently-advancing states in separate cache entries", () => {

    const first = stateFrom(accessBootstrap2026Fixture);
    const second = stateFrom(accessBootstrapEahFixture);

    // Reading the two states in alternation through the one selector: each must keep answering with its own cached result rather than evicting the other's.
    const firstInitial = selectDoorDevices(first);
    const secondInitial = selectDoorDevices(second);

    assert.ok(Object.is(firstInitial, selectDoorDevices(first)), "the first state's result survived a read of the second");
    assert.ok(Object.is(secondInitial, selectDoorDevices(second)), "the second state's result survived a read of the first");
    assert.ok(Object.is(firstInitial, selectDoorDevices(first)), "and survives the alternation repeating");
    assert.ok(!Object.is(firstInitial, secondInitial), "the two states have their own results");
  });
});

describe("soleHubDoor", () => {

  // The Enterprise document with the stand-in retrofit, gate and elevator hubs the building hosts beside the Enterprise hub, which is every way a hub splits.
  const everyHub = (): AccessState => stateFrom(documentWithRoot(documentWithRoot(documentWithRoot(accessBootstrapEahFixture, retrofitHub()), gateHub()),
    elevatorHub()));

  test("answers the one door a hub drives, and nothing for a hub driving several or none, or for a reader", () => {

    const state = everyHub();
    const doorOf = (id: string): string | undefined => soleHubDoor(present(state.devices.get(id), "device " + id), state)?.doorId;

    assert.equal(doorOf(EAH_GARAGE_HUB_ID), EAH_DOOR_GARAGE, "a UA Hub drives the door it stands at");
    assert.equal(doorOf(EAH_ID), undefined, "the Enterprise hub drives eight doors");
    assert.equal(doorOf(RETROFIT_ID), undefined, "the retrofit hub drives two");
    assert.equal(doorOf(GATE_ID), undefined, "and so does the gate hub");
    assert.equal(doorOf(ELEVATOR_ID), undefined, "the elevator drives none");
    assert.equal(doorOf(EAH_READER_ID), undefined, "and a reader is not a hub, whatever door it stands at");
  });

  test("splits every hub-capable record into exactly one of the hub views, the access points, or neither", () => {

    /* The partition by door count: a record driving one door is a hub, one driving several is expanded into its doors, and one driving none is neither. No record
     * lands in both, which is what keeps a door from being driven through two handles, and the device views hold every record whichever way it splits.
     */
    const state = everyHub();
    const expanded = new Set(selectAccessPoints(state).map((point) => point.extensions?.[0]?.device_id));

    for(const device of selectHubs(state)) {

      const sole = soleHubDoor(device, state) !== undefined;
      const several = expanded.has(device.unique_id);

      assert.equal(sole && several, false, device.unique_id + " sits in one view at most");
      assert.equal(sole || several, device.unique_id !== ELEVATOR_ID, device.unique_id + " drives a door unless it is the elevator, so it sits in one view");
    }

    assert.deepEqual([...expanded].sort(), [ EAH_ID, GATE_ID, RETROFIT_ID ].sort());
  });

  test("answers nothing for a hub binding no port at the building, as a token-only census seeds one", () => {

    // An Enterprise hub with its extensions taken away, standing at the building as the topology places it: it binds no door and stands at none.
    const { extensions: _extensions, ...bare } = captured(EAH_ID, accessBootstrapEahFixture);
    const state = stateFrom(documentWithRoot(accessBootstrap2026Fixture, bare));

    assert.equal(soleHubDoor(present(state.devices.get(EAH_ID), "the bare hub"), state), undefined);
    assert.deepEqual(selectAccessPoints(state), [], "and the expansion has no binding to expand");
  });
});

describe("selectAccessPoints", () => {

  test("expands every port of the Enterprise Access Hub, one access point per extension", () => {

    const points = selectAccessPoints(stateFrom(accessBootstrapEahFixture));

    assert.equal(points.length, 8);
    assert.deepEqual(points.map((point) => point.unique_id), EAH_EXTENSIONS, "each access point takes the extension's own identity, not the hub's");
  });

  test("maps the port-2 access point field by field", () => {

    const points = selectAccessPoints(stateFrom(accessBootstrapEahFixture));
    const port2 = points.find((point) => point.unique_id === EAH_PORT_2);
    const hub = stateFrom(accessBootstrapEahFixture).devices.get(EAH_ID);

    assert.ok(port2 && hub, "the port-2 access point and its hub should both be present");

    assert.equal(port2.alias, "Test Name 29", "the alias is the door the port serves");
    assert.equal(port2.name, "Test alias 60", "the name is the hub's alias");
    assert.equal(port2.location_id, EAH_DOOR_2, "the location is the door the port targets");
    assert.equal(port2.display_model, "EAH 8 Port2", "the model label carries the hub's model and the titlecased port");
    assert.equal(port2.device_type, hub.device_type, "every other hardware field comes from the hub");
    assert.equal(port2.mac, hub.mac);

    assert.equal(port2["device_id"], EAH_ID, "and the port's own device_id names the hub's hardware");

    // The door record carries its own port extension and none of its siblings, so its bindings read its door alone; the destructures keep the targeting fields
    // the mapping already consumed off its top level.
    assert.deepEqual(port2.extensions, hub.extensions?.filter((extension) => extension.unique_id === EAH_PORT_2));
    assert.deepEqual(portBindings(port2), [EAH_BINDINGS[0]], "so its bindings read the one door it drives");
    assert.equal(Object.hasOwn(port2, "target_name"), false, "an access point does not leak the extension's target name");
    assert.equal(Object.hasOwn(port2, "target_value"), false, "an access point does not leak the extension's target value");
  });

  test("expands every multi-door hub into its doors, each reading its own port, and no single-door or door-less hub", () => {

    const state = stateFrom(documentWithRoot(documentWithRoot(documentWithRoot(accessBootstrapEahFixture, retrofitHub()), gateHub()), elevatorHub()));
    const points = selectAccessPoints(state);

    assert.deepEqual(points.map((point) => point.unique_id), [ ...EAH_EXTENSIONS, RETROFIT_PORT_1, RETROFIT_PORT_2, GATE_PORT_1, GATE_PORT_2 ]);

    // The gate's pedestrian door reads its own sensor, open where the gate's reads closed, which is the door scope carried onto the record.
    const pedestrian = present(points.find((point) => point.unique_id === GATE_PORT_2), "the gate's pedestrian door");
    const gate = present(points.find((point) => point.unique_id === GATE_PORT_1), "the gate itself");

    assert.deepEqual(terminalInput(pedestrian, "dps"), { "state": false, "wired": true });
    assert.deepEqual(terminalInput(gate, "dps"), { "state": true, "wired": true });
    assert.equal(pedestrian["device_id"], GATE_ID, "and both name the gate hub as their hardware");
  });

  test("leaves the source records untouched", () => {

    const state = stateFrom(accessBootstrapEahFixture);
    const hub = state.devices.get(EAH_ID);

    assert.ok(hub, "the hub should be in the devices map");

    selectAccessPoints(state);

    assert.ok(Object.is(hub, state.devices.get(EAH_ID)), "the device record is the same object after the view is derived");
    assert.equal(hub.extensions?.length, 8, "the hub still carries its own extensions");
    assert.equal(hub.alias, "Test alias 60", "and its own alias");
    assert.equal(hub.location_id, EAH_ROOT, "and its own location");
  });

  test("expands nothing on a controller with no Enterprise Access Hub, and nothing before a document has been applied", () => {

    assert.deepEqual(selectAccessPoints(stateFrom(accessBootstrap2026Fixture)), []);

    const empty = createInitialState();
    const first = selectAccessPoints(empty);

    assert.deepEqual(first, []);
    assert.ok(Object.is(first, selectAccessPoints(createInitialState())), "the pre-bootstrap answer is one shared reference, so nobody is woken by it");
  });

  test("expands only port extensions, because which extensions are port bindings is stated once", () => {

    /* A synthetic extension, marked as such: no Enterprise Access Hub in any capture carries anything but port extensions, so this case is constructed rather than
     * captured. An intercom pairing is not a port, so the expansion passes it over rather than synthesizing an access point that stands for nothing.
     */
    const bootstrap = structuredClone(accessBootstrapEahFixture);
    const hub = bootstrap.device_groups?.[0]?.[0];

    assert.ok(hub?.extensions, "the EAH document should host its hub at the building level");
    assert.equal(hub.unique_id, EAH_ID);

    hub.extensions.push({ "device_id": EAH_ID, "extension_name": "intercom_pair", "target_config": [], "target_type": "admin",
      "unique_id": "00000000-0000-4000-8000-000000000001" });

    const points = selectAccessPoints(applyBootstrap(createInitialState(), bootstrap));

    assert.equal(points.length, 8, "the eight ports expand and the pairing does not");
    assert.ok(points.every((point) => point.unique_id !== "00000000-0000-4000-8000-000000000001"), "no access point carries the pairing's identity");
    assert.deepEqual(points.map((point) => point.unique_id), EAH_EXTENSIONS, "and the eight that do expand are the ports, in delivered order");
  });

  test("expands a port binding no door into nothing, and one naming its door alone with the fallbacks", () => {

    /* Two ports no capture holds. One names no door, so it binds nothing and expands into nothing: a door command through it would have no door to resolve to.
     * The other binds the garage door, the one door the hub leaves unbound, and names neither its target nor its port, so its point falls back on the hub for
     * the name and the model label.
     */
    const bootstrap = structuredClone(accessBootstrapEahFixture);
    const hub = bootstrap.device_groups?.[0]?.[0];

    assert.ok(hub?.extensions?.[0], "the EAH document should host its hub at the building level");

    const { source_id: _sourceId, target_name: _targetName, target_value: _targetValue, ...bare } = hub.extensions[0];

    hub.extensions.push({ ...bare, "unique_id": "00000000-0000-4000-8000-000000000000" },
      { ...bare, "target_value": EAH_DOOR_GARAGE, "unique_id": "00000000-0000-4000-8000-000000000001" });

    const points = selectAccessPoints(applyBootstrap(createInitialState(), bootstrap));
    const synthetic = points.at(-1);

    assert.equal(points.length, 9, "the port binding no door is not expanded, and the one binding the garage door is");
    assert.equal(synthetic?.unique_id, "00000000-0000-4000-8000-000000000001");
    assert.equal(synthetic.alias, "Unknown", "with no target name, the alias falls back");
    assert.equal(synthetic.location_id, EAH_DOOR_GARAGE, "the location is the door the port binds");
    assert.equal(synthetic.display_model, "EAH 8", "and with no port, the model label gains no suffix");
  });

  test("carries no model label on the ports of a hub whose census never established one", () => {

    /* The census-width consequence, at the one place the expansion composes a string from a member. The official inventory carries no model at all, so a port of a
     * hub seeded that way must carry no label rather than one reading "undefined Port2".
     */
    const bootstrap = structuredClone(accessBootstrapEahFixture);
    const hub = bootstrap.device_groups?.[0]?.[0];

    assert.ok(hub, "the EAH document should host its hub at the building level");

    const { display_model: _stripped, ...bare } = hub;
    const stripped = { ...bootstrap, "device_groups": [[bare as AccessDeviceConfig]] };
    const points = selectAccessPoints(applyBootstrap(createInitialState(), stripped));
    const port2 = points.find((point) => point.unique_id === EAH_PORT_2);

    assert.ok(port2, "the port is still expanded");
    assert.equal(Object.hasOwn(port2, "display_model"), false, "a label composed around an unestablished member is not a label");
    assert.equal(port2.alias, "Test Name 29", "and every other member of the port is unchanged");
  });

  test("recomputes when the hub's extensions change", () => {

    const state = stateFrom(accessBootstrapEahFixture);
    const before = selectAccessPoints(state);

    assert.ok(Object.is(before, selectAccessPoints(state)), "repeat reads of an unchanged state return the identical array");

    const hub = state.devices.get(EAH_ID);

    assert.ok(hub?.extensions, "the hub should carry its extensions");

    const trimmed = reduce(state, deviceChange(EAH_ID, { "extensions": hub.extensions.slice(0, 7) }));
    const after = selectAccessPoints(trimmed);

    assert.ok(!Object.is(before, after), "a device update that changed the extensions refreshes the expansion");
    assert.equal(after.length, 7);
  });

  test("keeps its answer through a change that leaves the devices map alone", () => {

    // Which doors a record drives through its bindings is a fact of the record, so the expansion is keyed on the devices map alone and a rename of the building
    // wakes nothing observing it.
    const state = stateFrom(accessBootstrapEahFixture);
    const before = selectAccessPoints(state);
    const renamedRoot = reduce(state, locationChange(EAH_ROOT, "Renamed Building"));

    assert.ok(Object.is(renamedRoot.devices, state.devices), "the rename left the devices map alone");
    assert.ok(Object.is(before, selectAccessPoints(renamedRoot)), "a root-only change leaves the expansion's reference standing");
  });

  test("keeps two independently-advancing states in separate cache entries", () => {

    const first = stateFrom(accessBootstrapEahFixture);
    const second = stateFrom(accessBootstrapEahFixture);
    const firstInitial = selectAccessPoints(first);
    const secondInitial = selectAccessPoints(second);

    assert.ok(!Object.is(firstInitial, secondInitial), "two separately-built states are two cache entries");
    assert.ok(Object.is(firstInitial, selectAccessPoints(first)), "the first state's result survived a read of the second");
    assert.ok(Object.is(secondInitial, selectAccessPoints(second)), "the second state's result survived a read of the first");
  });

  test("answers each door beside its hub through the entries, by the very records and on the same reference terms", () => {

    // The registry mints every door's handle from these entries, so they hold the records the expansion answers and keep their reference as the records do.
    const state = stateFrom(accessBootstrapEahFixture);
    const points = selectAccessPoints(state);
    const entries = selectAccessPointEntries(state);
    const renamedRoot = reduce(state, locationChange(EAH_ROOT, "Renamed Building"));

    assert.equal(entries.length, points.length);
    assert.ok(entries.every((entry, index) => Object.is(entry.record, points[index])), "each entry carries the very record the expansion answers");
    assert.ok(entries.every((entry) => entry.hubId === EAH_ID), "and names the captured hub as its hardware");
    assert.ok(Object.is(entries, selectAccessPointEntries(state)), "repeat reads of an unchanged state return the identical entries");
    assert.ok(Object.is(entries, selectAccessPointEntries(renamedRoot)), "a root-only change leaves the entries' reference standing");
  });

  test("an unrelated device changing leaves each port object reference-identical", () => {

    /* The property a consumer holding a per-port handle depends on. Such a handle reads its port by identity out of this expansion, so if an unrelated device's
     * update rebuilt the port objects, every handle's observer would wake on every packet the controller sends. The array itself is expected to be fresh - it is
     * rebuilt whenever the devices map changes, exactly as every sibling collection view behaves - so the assertion is about the entries.
     */
    const state = stateFrom(accessBootstrapEahFixture);
    const before = selectAccessPoints(state);
    const port2 = before.find((point) => point.unique_id === EAH_PORT_2);

    // A reader that has nothing to do with the Enterprise Access Hub changes.
    const touched = reduce(state, deviceChange(EAH_READER_ID, { "ip": "172.16.9.9" }));
    const after = selectAccessPoints(touched);

    assert.ok(!Object.is(touched.devices, state.devices), "the unrelated device really did change");
    assert.ok(Object.is(after.find((point) => point.unique_id === EAH_PORT_2), port2),
      "the port object survives an unrelated device's change by reference");
  });

  test("one hub's change refreshes its own ports and leaves a sibling hub's untouched", () => {

    // Two Enterprise Access Hubs on one building, so the isolation between their cached expansions is a real question rather than a vacuous one.
    const bootstrap = structuredClone(accessBootstrapEahFixture);
    const hub = bootstrap.device_groups?.[0]?.[0];

    assert.ok(hub?.extensions, "the first Enterprise hub carries its port extensions");

    const [ template, templateB ] = hub.extensions;

    assert.ok(template && templateB, "the hub carries port extensions to clone");

    const siblingPorts = [ { ...structuredClone(template), "device_id": SECOND_EAH_HUB, "unique_id": SECOND_EAH_PORT },
      { ...structuredClone(templateB), "device_id": SECOND_EAH_HUB, "unique_id": SECOND_EAH_PORT_B } ];
    const sibling = { ...structuredClone(hub), "alias": "Sibling Access Hub", "extensions": siblingPorts, "unique_id": SECOND_EAH_HUB };

    bootstrap.device_groups?.[0]?.push(sibling);

    const state = applyBootstrap(createInitialState(), bootstrap);
    const before = selectAccessPoints(state);
    const siblingBefore = before.find((point) => point.unique_id === SECOND_EAH_PORT);
    const firstBefore = before.find((point) => point.unique_id === EAH_PORT_2);

    assert.ok(siblingBefore && firstBefore, "both hubs expanded");

    // Change the first hub only.
    const touched = reduce(state, deviceChange(EAH_ID, { "ip": "172.16.9.8" }));
    const after = selectAccessPoints(touched);

    assert.ok(!Object.is(after.find((point) => point.unique_id === EAH_PORT_2), firstBefore), "the changed hub's ports are rebuilt from its new record");
    assert.equal(after.find((point) => point.unique_id === EAH_PORT_2)?.ip, "172.16.9.8");
    assert.ok(Object.is(after.find((point) => point.unique_id === SECOND_EAH_PORT), siblingBefore), "the untouched hub's ports keep their references");
  });
});

describe("selectDoorStates", () => {

  test("carries what the topology established before any door reports, and what a door reported after one does", () => {

    const state = stateFrom(accessBootstrap2026Fixture);
    const seeded = selectDoorStates(state).get(DOOR_HUB);

    // The connect seed reads the serving hardware's own flags, so a door that has never reported still has something honest to show.
    assert.equal(seeded?.lock, "locked");
    assert.equal(seeded.dps, "none");

    const reported = reduce(state, doorState(DOOR_HUB, "unlocked"));
    const entry = selectDoorStates(reported).get(DOOR_HUB);

    assert.equal(entry?.lock, "unlocked");
    assert.equal(entry.dps, "close");
  });

  test("returns the reducer's own map, so it is reference-stable across a dispatch that touched no door", () => {

    const state = reduce(stateFrom(accessBootstrap2026Fixture), doorState(DOOR_HUB, "locked"));
    const before = selectDoorStates(state);

    assert.ok(Object.is(before, selectDoorStates(state)), "repeat reads of an unchanged state return the identical map");

    const renamed = reduce(state, locationChange(DOOR_MINI, "Renamed"));

    assert.ok(!Object.is(renamed, state), "the rename is a real state change");
    assert.ok(Object.is(before, selectDoorStates(renamed)), "a change that touched no door state leaves the map reference alone");
  });
});

describe("the controller selectors", () => {

  test("read null before a controller document has been fetched", () => {

    const state = stateFrom(accessBootstrap2026Fixture);

    assert.equal(selectController(state), null);
    assert.equal(selectControllerName(state), null);
    assert.equal(selectControllerUptime(state), null);
  });

  test("read the document, its display name, and its uptime once one has been fetched", () => {

    const state = reduce(stateFrom(accessBootstrap2026Fixture), controllerEvent(structuredClone(accessControllerInfoFixture)));

    assert.ok(Object.is(selectController(state), state.controller), "the document selector is the direct read");

    // The display name is the host's own hostname - what an administrator named the console - rather than the shortname beside it, which names the model.
    assert.equal(selectControllerName(state), "host-2.test.local");
    assert.equal(accessControllerInfoFixture.host.shortname, "Test shortname 63", "the shortname really is a different value, so the choice above is a choice");
    assert.equal(selectControllerUptime(state), accessControllerInfoFixture.host.uptime);
  });

  test("hold their values across a dispatch that did not touch the controller", () => {

    const state = reduce(stateFrom(accessBootstrap2026Fixture), controllerEvent(structuredClone(accessControllerInfoFixture)));
    const document = selectController(state);
    const renamed = reduce(state, locationChange(DOOR_HUB, "Renamed"));

    assert.ok(!Object.is(renamed, state), "the rename is a real state change");
    assert.ok(Object.is(selectController(renamed), document), "an unrelated change leaves the controller document reference alone");
    assert.equal(selectControllerUptime(renamed), selectControllerUptime(state));
  });
});
