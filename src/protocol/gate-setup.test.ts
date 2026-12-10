/* Copyright(C) 2019-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * gate-setup.test.ts: Unit tests for the gate setup read. No capture in hand carries a gate's rows, so every table case lays the rows the controller's own device
 * definition and web interface name onto the port extensions of the scrubbed UA Gate excerpt, which keeps the port selection exercised against the extension list
 * a controller actually issues while the rows themselves are declared.
 */
import { GATE_EXTENSIONS, READER_ID, captured, gateHub } from "./capture.helpers.ts";
import { describe, test } from "node:test";
import { hubDoorScopes, scopedRecord } from "./port-bindings.ts";
import type { AccessDeviceConfig } from "../types/index.ts";
import type { AccessGateSetup } from "./gate-setup.ts";
import assert from "node:assert/strict";
import { expectAt } from "homebridge-plugin-utils/testing";
import { gateSetup } from "./gate-setup.ts";

// One extension of a device record, named once for the builder below.
type Extension = NonNullable<AccessDeviceConfig["extensions"]>[number];

// The rows a case lays on a port, keyed by the row's name.
type Rows = Readonly<Record<string, boolean | number | string>>;

// The excerpt's ports: the gate's, which the definition reads a gate's setup from, and its pedestrian door's, which carries none.
const GATE_PORT = expectAt(GATE_EXTENSIONS, 0, "the excerpt's gate port");
const DOOR_PORT = expectAt(GATE_EXTENSIONS, 1, "the excerpt's pedestrian door port");

// An extension carrying the given rows after its own, in the shape the excerpt's captured rows take. The extension is copied rather than written through, because
// the excerpt is shared with every other suite in the run.
const withRows = (extension: Extension, rows: Rows): Extension => ({ ...extension, "target_config": [ ...extension.target_config,
  ...Object.entries(rows).map(([ key, value ]) => ({ "config_key": key, "config_tag": "device_setting", "config_value": value })) ] });

/* Each rule of the read, as the rows the gate's port carries and the setup they read as. The rows of the definition's own table come first, then what the web
 * interface's reading settles where the definition is silent, and then the close actions neither names. The decoy rows before and after a count are numeric rows
 * the web interface writes on the same port, so a count read from whichever numeric row comes first or last reads three where the count says two.
 */
const RULES: readonly { readonly expected: AccessGateSetup | undefined; readonly name: string; readonly rows: Rows }[] = [

  { expected: { mode: "not_setup" }, name: "an empty close action is a gate not yet set up", rows: { "gate_close_action": "" } },
  { expected: { mode: "1_1" }, name: "an operator's close on a single driveway is 1_1", rows: { "driveway": "single", "gate_close_action": "by_operator" } },
  { expected: { mode: "1_1" }, name: "an operator's close with no driveway named is 1_1", rows: { "gate_close_action": "by_operator" } },
  { expected: { mode: "1_2" }, name: "an operator's close on a double driveway is 1_2", rows: { "driveway": "double", "gate_close_action": "by_operator" } },
  { expected: { mode: "2_1" }, name: "the gate's own close is 2_1", rows: { "gate_close_action": "by_gate" } },
  { expected: { buttons: 1, mode: "2_2" }, name: "a user's close counting one button is 2_2 with one",
    rows: { "driveway": "single", "gate_close_action": "by_user", "manually_action_button_number": 1 } },
  { expected: { buttons: 2, mode: "2_2" }, name: "a user's close counting two buttons is 2_2 with two",
    rows: { "driveway": "single", "gate_close_action": "by_user", "manually_action_button_number": 2 } },
  { expected: { buttons: 3, mode: "2_2" }, name: "a user's close counting three buttons is 2_2 with three",
    rows: { "driveway": "single", "gate_close_action": "by_user", "manually_action_button_number": 3 } },
  { expected: { buttons: 1, mode: "2_2" }, name: "a user's close with no count reads one button, the count the web interface defaults to",
    rows: { "gate_close_action": "by_user" } },
  { expected: { buttons: 1, mode: "2_2" }, name: "a count carried as a string is no count, so it reads one button",
    rows: { "gate_close_action": "by_user", "manually_action_button_number": "3" } },
  { expected: { buttons: 1, mode: "2_2" }, name: "a count the web interface offers no controls for reads one button",
    rows: { "gate_close_action": "by_user", "manually_action_button_number": 4 } },
  { expected: { buttons: 2, mode: "2_2" }, name: "a user's close on a double driveway, which no definition row names, is 2_2",
    rows: { "driveway": "double", "gate_close_action": "by_user", "manually_action_button_number": 2 } },
  { expected: { buttons: 2, mode: "2_2" }, name: "the count is read from its own row, not from the numeric rows beside it",
    rows: { "auto_closed_timer": 3, "gate_close_action": "by_user", "manually_action_button_number": 2, "oper1_hold_time": 3 } },
  { expected: undefined, name: "a close action the definition does not name answers nothing", rows: { "gate_close_action": "by_schedule" } },
  { expected: undefined, name: "a close action carried as anything but a string answers nothing", rows: { "gate_close_action": 1 } }
];

describe("gateSetup's table", () => {

  for(const { expected, name, rows } of RULES) {

    test(name, () => {

      // The whole UA Gate record, its gate's port carrying the rows and its pedestrian door's port as captured, which is the record a topology delivers.
      assert.deepEqual(gateSetup({ "extensions": [ withRows(GATE_PORT, rows), DOOR_PORT ] }), expected);
    });
  }
});

describe("gateSetup's port", () => {

  test("a record carrying no port extension answers nothing", () => {

    const pairing = expectAt(captured(READER_ID).extensions ?? [], 0, "the reader's own extension");

    assert.equal(pairing.extension_name, "intercom_pair", "the reader's own extension should be the intercom pairing");

    assert.equal(gateSetup({}), undefined, "a record a token-only census produced carries no extensions at all");
    assert.equal(gateSetup({ "extensions": [] }), undefined);
    assert.equal(gateSetup({ "extensions": [withRows(pairing, { "gate_close_action": "by_gate" })] }), undefined,
      "an extension of another kind carrying a close action row is no port, so its row says nothing");
  });

  test("the pedestrian door's port carries no close action and answers nothing", () => {

    assert.equal(gateSetup({ "extensions": [DOOR_PORT] }), undefined);
    assert.equal(gateSetup({ "extensions": GATE_EXTENSIONS }), undefined, "and the excerpt as captured answers nothing too, its gate port naming no close action");
  });

  test("reads the gate's port wherever it stands among the ports", () => {

    // The pedestrian door's port first, carrying no close action, so a read that took the first port it met would answer nothing here.
    assert.deepEqual(gateSetup({ "extensions": [ DOOR_PORT, withRows(GATE_PORT, { "gate_close_action": "by_gate" }) ] }), { mode: "2_1" });
  });

  test("reads the first port carrying a close action row, whatever the row carries", () => {

    // A first port whose close action is no string still carries the row, so it is the port read, and the setup a later port names is never reached.
    assert.equal(gateSetup({ "extensions": [ withRows(GATE_PORT, { "gate_close_action": true }), withRows(DOOR_PORT, { "gate_close_action": "by_gate" }) ] }),
      undefined);
  });

  test("answers for the gate on its own door's record and nothing on the pedestrian door's", () => {

    const hub = { ...gateHub(), "extensions": [ withRows(GATE_PORT, { "driveway": "double", "gate_close_action": "by_operator" }), DOOR_PORT ] };
    const [ gate, door ] = [...hubDoorScopes(hub, new Set<string>())];

    assert.ok(gate && door, "the UA Gate binds its gate's door and its pedestrian door");

    assert.deepEqual(gateSetup(hub), { mode: "1_2" }, "the whole hub answers with its gate port's setup");
    assert.deepEqual(gateSetup(scopedRecord(hub, gate)), { mode: "1_2" }, "and so does the hub narrowed to the gate's door");
    assert.equal(gateSetup(scopedRecord(hub, door)), undefined, "while the hub narrowed to the pedestrian door carries no close action");
  });
});
