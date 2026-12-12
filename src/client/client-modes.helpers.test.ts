/* Copyright(C) 2019-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * client-modes.helpers.test.ts: Unit tests for the shared rig the client-mode suites are driven through - the mocked controller and the two addresses it answers
 * on, the two interception passes, the wire-body builders, and the capturing connect.
 *
 * The defaults are what have never been driven: the suites that care about a particular listing hand the official pass and the builders their own bodies, so a
 * default that stopped answering the captured listings would still pass every one of them. The supplied logger is the same case read from the other side - a
 * suite that passes one reads a refusal through it, and the default silent logger is what every other test in the tree already drives, so it is stated here
 * rather than asserted a second time.
 *
 * The socket guard inside the capturing connect has no failing direction to drive: every mode builds a notification socket during connect, so the assertion that
 * one was built cannot be made to fire from a test and is recorded here rather than asserted vacuously.
 *
 * No real socket anywhere in this file: net connect is disabled on every agent the rig builds, so a request that escaped the mock would fail rather than leave.
 */
import { CONTROLLER_PATH, DASHBOARD_PATH, DEVICES_PATH, DOORS_PATH, HOST, LOGIN_PATH, SELF_PATH, TOPOLOGY_PATH, connectCapturing,
  connectCapturingWithDispatch, dashboardBody, dashboardLocation, devicesBody, doorsBody, interceptCredentialPass, interceptOfficialListings, interceptOfficialPass,
  lockRuleBody, lockRulePath, mockController, officialDoor } from "./client-modes.helpers.ts";
import { DOOR_HUB, DOOR_MINI, UAH_ID } from "../protocol/capture.helpers.ts";
import { accessOfficialDevicesFixture, accessOfficialDoorsFixture } from "../official/devices.fixtures.ts";
import { capturingLog, logCount } from "homebridge-plugin-utils/testing";
import { describe, test } from "node:test";
import { mockErrors, request } from "undici";
import { FakeWebSocket } from "../transport/events-stream.helpers.ts";
import assert from "node:assert/strict";
import { channels } from "../diagnostics.ts";

// The two addresses the rig's controller answers on, spelled out here rather than imported, so a test reads the address it expects rather than the one the rig
// composed for itself.
const OFFICIAL = "https://" + HOST + ":12445";
const DIRECT = "https://" + HOST;

describe("mockController", () => {

  test("the mocked controller refuses any origin but its own two", async () => {

    const { agent, official, pool } = mockController();

    official.intercept({ method: "GET", path: "/probe" }).reply(200, "the official address");
    pool.intercept({ method: "GET", path: "/probe" }).reply(200, "the direct address");

    assert.equal(await (await request(OFFICIAL + "/probe", { dispatcher: agent })).body.text(), "the official address");
    assert.equal(await (await request(DIRECT + "/probe", { dispatcher: agent })).body.text(), "the direct address");
    agent.assertNoPendingInterceptors();

    // Net connect is off, so a request to any third origin is refused locally rather than leaving the process to find out whether anything is there.
    await assert.rejects(async () => request("https://10.9.9.8/elsewhere", { dispatcher: agent }), mockErrors.MockNotMatchedError);
  });
});

describe("the interception passes", () => {

  test("the credential pass arms every request a credential connect makes, the controller root first", async () => {

    const { agent, pool } = mockController();

    interceptCredentialPass(pool);

    const root = await request(DIRECT + "/", { dispatcher: agent });
    const login = await request(DIRECT + LOGIN_PATH, { dispatcher: agent, method: "POST" });
    const controller = await request(DIRECT + CONTROLLER_PATH, { dispatcher: agent });
    const topology = await request(DIRECT + TOPOLOGY_PATH, { dispatcher: agent });
    const dashboard = await request(DIRECT + DASHBOARD_PATH, { dispatcher: agent });
    const scopes = await request(DIRECT + SELF_PATH, { dispatcher: agent });

    assert.equal(root.headers["x-csrf-token"], "csrf0", "the controller root answers with the CSRF token the login carries");
    assert.deepEqual([login.headers["set-cookie"]].flat(), ["TOKEN=abc"], "the login leg answers with the cookie the credential session reads");
    assert.deepEqual([ controller.statusCode, topology.statusCode, dashboard.statusCode, scopes.statusCode ], [ 200, 200, 200, 200 ],
      "and every read that follows it is armed, in the order the connect makes them");
    assert.deepEqual((await dashboard.body.json() as { data: unknown }).data, { "locations": [] }, "the dashboard read states no door by default");
    agent.assertNoPendingInterceptors();
  });

  test("the credential pass answers the dashboard with the locations a row hands in", async () => {

    const { agent, pool } = mockController();
    const location = dashboardLocation(DOOR_MINI, [{ "location_id": DOOR_MINI, "lock": "locked" }]);

    interceptCredentialPass(pool, { dashboard: [location] });

    for(const path of [ "/", LOGIN_PATH, CONTROLLER_PATH, TOPOLOGY_PATH ]) {

      // eslint-disable-next-line no-await-in-loop
      await request(DIRECT + path, { dispatcher: agent, method: (path === LOGIN_PATH) ? "POST" : "GET" });
    }

    const dashboard = await request(DIRECT + DASHBOARD_PATH, { dispatcher: agent });

    await request(DIRECT + SELF_PATH, { dispatcher: agent });

    assert.deepEqual((await dashboard.body.json() as { data: unknown }).data, { "locations": [location] });
    agent.assertNoPendingInterceptors();
  });

  test("the official pass answers the captured listings when no bodies are given, and the supplied bodies when they are", async () => {

    const defaulted = mockController();
    const supplied = mockController();

    interceptOfficialPass(defaulted.official);
    interceptOfficialPass(supplied.official, { doors: doorsBody([]) });

    const captured = await (await request(OFFICIAL + DOORS_PATH, { dispatcher: defaulted.agent })).body.json() as { data: unknown[] };
    const overridden = await (await request(OFFICIAL + DOORS_PATH, { dispatcher: supplied.agent })).body.json() as { data: unknown[] };

    assert.equal(captured.data.length, accessOfficialDoorsFixture.length, "the defaulted doors body is the captured listing");
    assert.deepEqual(overridden.data, [], "and a supplied body is answered in its place");

    // The devices leg of each pass is read too, so the assertions above are about the doors leg alone rather than about a pass left half-consumed.
    await request(OFFICIAL + DEVICES_PATH, { dispatcher: defaulted.agent });
    await request(OFFICIAL + DEVICES_PATH, { dispatcher: supplied.agent });

    // And so is the lock rule of each door the captured listing binds to a hub, each answering the idle rule, while a listing naming no door arms no rule read.
    for(const door of accessOfficialDoorsFixture) {

      // eslint-disable-next-line no-await-in-loop
      const rule = await (await request(OFFICIAL + lockRulePath(door.id), { dispatcher: defaulted.agent })).body.json() as { data: unknown };

      assert.deepEqual(rule.data, { "ended_time": 0, "type": "" }, "door " + door.id);
    }

    defaulted.agent.assertNoPendingInterceptors();
    supplied.agent.assertNoPendingInterceptors();
  });

  test("the official pass arms a lock-rule read for each bound door alone, answering a rule a row hands in, and the listings alone arm none", async () => {

    const { agent, official } = mockController();
    const listings = mockController();
    const held = lockRuleBody({ "ended_time": 3680199856, "type": "keep_lock" });

    interceptOfficialPass(official, { doors: doorsBody([ officialDoor({ id: DOOR_MINI, position: "close" }), officialDoor({ bound: false, id: DOOR_HUB,
      position: "close" }) ]), rules: { [DOOR_MINI]: held } });
    interceptOfficialListings(listings.official);

    await request(OFFICIAL + DOORS_PATH, { dispatcher: agent });
    await request(OFFICIAL + DEVICES_PATH, { dispatcher: agent });

    const rule = await (await request(OFFICIAL + lockRulePath(DOOR_MINI), { dispatcher: agent })).body.json() as { data: unknown };

    assert.deepEqual(rule.data, { "ended_time": 3680199856, "type": "keep_lock" });
    agent.assertNoPendingInterceptors();

    await request(OFFICIAL + DOORS_PATH, { dispatcher: listings.agent });
    await request(OFFICIAL + DEVICES_PATH, { dispatcher: listings.agent });
    listings.agent.assertNoPendingInterceptors();
  });
});

describe("the wire-body builders", () => {

  test("the door and device builders default to the official channel's own spellings and take a supplied one", () => {

    const defaulted = officialDoor({ id: DOOR_MINI, position: "close" });
    const supplied = officialDoor({ id: DOOR_MINI, lock: "unlock", position: "close" });

    assert.equal(defaulted["door_lock_relay_status"], "lock", "the default is the official channel's own locked spelling rather than the stream's");
    assert.equal(supplied["door_lock_relay_status"], "unlock");
    assert.deepEqual((JSON.parse(devicesBody()) as { data: unknown }).data, accessOfficialDevicesFixture, "the defaulted device listing is the captured one");
    assert.deepEqual((JSON.parse(devicesBody([])) as { data: unknown }).data, [], "and a supplied listing is answered in its place");
  });

  test("the dashboard builders nest a door's states under one device of one location, and answer them in the envelope a live read does", () => {

    const states = [{ "location_id": DOOR_MINI, "lock": "locked" }];
    const location = dashboardLocation(DOOR_MINI, states);

    assert.deepEqual(location, { "devices": [{ "location_states": states, "unique_id": UAH_ID }], "unique_id": DOOR_MINI });
    assert.deepEqual(JSON.parse(dashboardBody([location])), { "code": 200, "codeS": "SUCCESS", "data": { "locations": [location] }, "error": "", "msg": "" });
  });
});

describe("connectCapturing", () => {

  test("the capturing connect hands back the socket it built and carries a supplied logger", async () => {

    const { agent, official } = mockController();
    const log = capturingLog();

    official.intercept({ method: "GET", path: DOORS_PATH }).reply(200, doorsBody(accessOfficialDoorsFixture));
    official.intercept({ method: "GET", path: DEVICES_PATH }).reply(403, "");

    const captured = await connectCapturing(agent, { token: "t0ken" }, { log });

    await using client = captured.client;

    assert.ok(captured.ws instanceof FakeWebSocket, "the socket handed back is the one the injected factory built");
    assert.equal(captured.url, "wss://" + HOST + ":12445/api/v1/developer/devices/notifications");
    assert.equal(logCount(log.entries, "warn", "refused this token the device listing"), 1,
      "and the refusal the client reported went to the supplied logger rather than to the silent default");
    assert.equal(client.devices.length, 0, "which is the refusal that warning describes");
  });
});

describe("connectCapturingWithDispatch", () => {

  test("the dispatch recorder collects every kind the store dispatched during connect and stops when the connect settles", async () => {

    const { agent, official } = mockController();
    const kinds: string[] = [];

    interceptOfficialPass(official);

    await using client = (await connectCapturingWithDispatch(agent, { token: "t0ken" }, kinds)).client;

    assert.deepEqual(kinds, [ "censusApplied", "doorStateFactsApplied" ], "the census and the lock rules reached the recorder while the connect was running");

    /* The released direction. The recorder's subscription ends with the call that opened it, so a publication made after the connect returned reaches nobody.
     * Publishing on the channel directly rather than driving the store is what makes the release observable without a second connect.
     */
    channels.storeDispatch.publish({ host: HOST, kind: "bootstrapLoaded" });

    assert.deepEqual(kinds, [ "censusApplied", "doorStateFactsApplied" ], "and nothing published after it returned was recorded");
    assert.ok(client.capabilities.official, "with the client still held open, so the release is the recorder's own rather than disposal's");
  });
});
