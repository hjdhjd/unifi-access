/* Copyright(C) 2019-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * client-modes-token.test.ts: Tests for what a client that connects with a token alone can reach - which endpoints it touches, what it seeds door state from,
 * which of its accessors answer, and what it tears down.
 */
import { AccessAbortedError, AccessCapabilityError } from "../errors.ts";
import { DEVICES_PATH, DOORS_PATH, HOST, connectCapturing, connectCapturingWithDispatch, countDoorReads, devicesBody, doorsBody, identityEnterpriseBody,
  interceptOfficialListings, interceptOfficialPass, lockRuleBody, lockRulePath, mockController, officialDoor } from "./client-modes.helpers.ts";
import { DOOR_HUB, DOOR_MINI, DOOR_ULTRA, EAH_ID, EAH_ROOT, MINI_ID, READER_ID, UAH_ID, ULTRA_ID } from "../protocol/capture.helpers.ts";
import { TestClock, capturingLog, logCount, present, settle, settleUntil } from "homebridge-plugin-utils/testing";
import { accessOfficialDevicesFixture, accessOfficialDoorsFixture } from "../official/devices.fixtures.ts";
import { describe, test } from "node:test";
import { doorStateEntry, officialDeviceRecord, officialDoorRecord } from "./census.ts";
import { ACCESS_API_ERROR_LIMIT } from "../settings.ts";
import { AccessClient } from "./client.ts";
import type { AccessHttpRequestStartPayload } from "../diagnostics.ts";
import type { AccessOfficialDevice } from "../official/devices.ts";
import { FakeWebSocket } from "../transport/events-stream.helpers.ts";
import type { Interceptable } from "undici";
import { accessOfficialTokenRefusalFixture } from "../official/refusals.fixtures.ts";
import assert from "node:assert/strict";
import { channels } from "../diagnostics.ts";
import { selectHubs } from "../state/selectors.ts";
import { subscribeTo } from "../testing.helpers.ts";

describe("a token-only client", () => {

  test("reaches the official API alone, and never touches the Access application's own endpoints", async () => {

    /* The guarantee this mode rests on. The Access application's address is mocked and left with no interceptors at all, so any request to it would fail loudly
     * rather than passing unnoticed - which is what makes "no legacy endpoint was touched" an assertion rather than an assumption.
     */
    const { agent, official } = mockController();

    interceptOfficialPass(official, { doors: doorsBody([officialDoor({ id: DOOR_MINI, position: "open" })]) });

    await using client = (await connectCapturing(agent, { token: "t0ken" })).client;

    assert.equal(client.capabilities.mode, "token");
    assert.equal(client.capabilities.official, true);
    assert.ok(client.official, "the facade is this mode's command surface");
  });

  test("upgrades the notification socket against the official endpoint with the bearer token", async () => {

    const { agent, official } = mockController();

    interceptOfficialPass(official, { doors: doorsBody([]) });

    const captured = await connectCapturing(agent, { token: "t0ken" });

    await using client = captured.client;

    assert.equal(captured.url, "wss://" + HOST + ":12445/api/v1/developer/devices/notifications");
    // The whole header set, which is what says the credential session's cookie has no place on this socket rather than merely that the token is present too.
    assert.deepEqual(captured.headers, { authorization: "Bearer t0ken" });
  });

  test("seeds door state from the official read, translating the lock spelling onto the stream's own", async () => {

    /* The translation row. The official channel says `lock` and `unlock` where the stream says `locked` and `unlocked`, and a seed that skipped the fold would put
     * a foreign spelling into a member consumers read against the stream's vocabulary.
     */
    const { agent, official } = mockController();

    interceptOfficialPass(official, { doors: doorsBody([ officialDoor({ id: DOOR_MINI, lock: "unlock", position: "close" }),
      officialDoor({ id: DOOR_ULTRA, position: null }), officialDoor({ id: DOOR_HUB, position: "none" }) ]) });

    await using client = (await connectCapturing(agent, { token: "t0ken" })).client;

    // Each door's rule read answered the idle rule, so beside the translated lock and position each reads no rule.
    assert.deepEqual(client.doorStates.get(DOOR_MINI), { "dps": "close", "location_id": DOOR_MINI, "lock": "unlocked", "remain_unlock": { "type": "" } });
    assert.deepEqual(client.doorStates.get(DOOR_HUB), { "dps": "none", "location_id": DOOR_HUB, "lock": "locked", "remain_unlock": { "type": "" } });

    // A door the read has no position for carries no position member at all, rather than a null or an invented one.
    const ultra = present(client.doorStates.get(DOOR_ULTRA), "the Ultra's door state");

    assert.equal(Object.hasOwn(ultra, "dps"), false, "a null position is absence rather than a value");
    assert.equal(ultra.lock, "locked");
  });

  test("answers the mode's documented limitations rather than pretending to have what it has not", async () => {

    const { agent, official } = mockController();

    interceptOfficialPass(official, { doors: doorsBody([officialDoor({ id: DOOR_MINI, position: "open" })]) });

    await using client = (await connectCapturing(agent, { token: "t0ken" })).client;

    // The per-port expansion and a hub's own placement are read from topology, which the listings do not carry, so this view is the one that stays empty.
    assert.deepEqual(client.accessPoints, []);
    assert.equal(client.accessPoint(UAH_ID), undefined);

    // No account, so no privilege verdict; no controller document, so no name and no information - which is also why restart detection is inert in this mode.
    assert.equal(client.isAdmin, null);
    assert.equal(client.controllerName, null);
    assert.equal(client.controllerInfo, null);

    // The escape hatch belongs to the credential surface, and the official API's own hatches go through the facade instead.
    assert.equal(client.transport, null);
  });

  test("seeds its device and door inventory from the official listings, reachable through the same views the credential path uses", async () => {

    /* The contract this mode's inventory rests on: the SAME selectors, projections, and accessors answer, over records the official listings established. Reading
     * through `selectHubs` as well as through the client's own accessors is deliberate - a consumer reaches the inventory both ways, and both have to answer.
     */
    const { agent, official } = mockController();

    interceptOfficialPass(official);

    await using client = (await connectCapturing(agent, { token: "t0ken" })).client;

    assert.equal(client.state.snapshot().devices.size, 5);
    assert.equal(client.state.snapshot().doors.size, 3);

    const hubs = selectHubs(client.state.snapshot());

    assert.deepEqual(hubs.map((device) => device.unique_id).sort(), [ ULTRA_ID, MINI_ID, UAH_ID ].sort(), "every hub-capable record the listing carried");

    const hub = client.hub(UAH_ID);

    assert.ok(hub, "a hub-capable projected record is reachable as a hub");
    assert.equal(hub.doorId, DOOR_HUB, "with no port extensions, the door is the record's own location");
    assert.deepEqual(hub.doorState, { "dps": "none", "location_id": DOOR_HUB, "lock": "locked", "remain_unlock": { "type": "" } },
      "and its state came from the pass that seeded it and the rule read after it");

    assert.equal(client.device(READER_ID)?.name, "Test Name 68", "a reader that is not hub-capable is still a device");
    assert.equal(client.devices.length, 5);
    assert.equal(client.state.snapshot().doors.get(DOOR_HUB)?.name, "Test Name 10", "the door record carries the listing's own name");
  });

  test("seeds the whole inventory in exactly one dispatch, and the lock rules its reads establish in one more", async () => {

    /* The cardinality, which is why every collection the census establishes travels as one event: an observer of the hubs must never wake to find the door state
     * a hub reads still absent. Two dispatches would be observable here even though the end state would look identical. The rules read door by door afterwards
     * land together in one more.
     */
    const { agent, official } = mockController();

    interceptOfficialPass(official);

    const kinds: string[] = [];

    await using client = (await connectCapturingWithDispatch(agent, { token: "t0ken" }, kinds)).client;

    assert.deepEqual(kinds, [ "censusApplied", "doorStateFactsApplied" ], "one dispatch for the census and one for the rules, and nothing else at connect");
    assert.equal(client.state.snapshot().devices.size, 5);
  });

  test("gives a hub the listing places at the building no door handle while keeping it reachable as a device", async () => {

    /* A record no capture places in an official listing, carried as any other: a hub standing at the building, as a multi-door hub's topology record does. The
     * listing carries no port bindings, so the hub binds no door and stands at none, and a door handle over it would command the building rather than a door.
     */
    const { agent, official } = mockController();
    const enterprise = { ...accessOfficialDevicesFixture[0]?.[0], "capabilities": ["is_hub"], "id": EAH_ID, "location_id": EAH_ROOT };

    interceptOfficialPass(official, { devices: devicesBody([[enterprise]]) });

    await using client = (await connectCapturing(agent, { token: "t0ken" })).client;

    assert.equal(client.hub(EAH_ID), undefined, "a hub driving no door is not a hub handle");
    assert.deepEqual(client.hubs, [], "and it is absent from the hub roster for the same reason");
    assert.ok(client.device(EAH_ID), "while the record itself stays reachable for configuration");
    assert.deepEqual(client.accessPoints, [], "and the expansion has no port binding to expand");
  });

  test("merges a socket device frame onto a seeded record, and drops a frame naming an identity it never seeded", async () => {

    /* The other half of the census contract. The listings establish membership; the stream advances what it can, member by member, onto records the listings
     * admitted - and a frame for something no census named has no full record to merge onto, exactly as on the credential path.
     */
    const { agent, official } = mockController();

    interceptOfficialPass(official);

    const captured = await connectCapturing(agent, { token: "t0ken" });

    await using client = captured.client;

    captured.ws.emitMessage(JSON.stringify({ "data": { "firmware": "v4.12.19.0", "unique_id": UAH_ID }, "event": "access.data.device.update",
      "event_object_id": UAH_ID, "receiver_id": "", "save_to_history": false }));
    await settleUntil(() => client.device(UAH_ID)?.config.firmware === "v4.12.19.0", { description: "the frame's firmware to merge onto the seeded hub" });

    // A member the listing carries is untouched by a frame that never mentions it, which is what says the frame merged rather than replaced.
    assert.equal(client.device(UAH_ID)?.config.alias, "Test alias 13");

    const before = client.state.snapshot().devices.size;

    captured.ws.emitMessage(JSON.stringify({ "data": { "firmware": "v9.9.9", "unique_id": "aabbccddeeff" }, "event": "access.data.device.update",
      "event_object_id": "aabbccddeeff", "receiver_id": "", "save_to_history": false }));
    await settle();

    assert.equal(client.state.snapshot().devices.size, before, "a frame for an identity no census named changes nothing");
  });

  test("reconciles a re-seed: a vanished device leaves, a new one is admitted, and what the socket established survives", async () => {

    // The path the recovery loop and the refresh failsafe share, driven directly so the reconciliation is what is under test rather than the loop that calls it.
    const { agent, official } = mockController();

    interceptOfficialPass(official);

    const captured = await connectCapturing(agent, { token: "t0ken" });

    await using client = captured.client;

    captured.ws.emitMessage(JSON.stringify({ "data": { "firmware": "v4.12.19.0", "unique_id": UAH_ID }, "event": "access.data.device.update",
      "event_object_id": UAH_ID, "receiver_id": "", "save_to_history": false }));
    await settleUntil(() => client.device(UAH_ID)?.config.firmware === "v4.12.19.0", { description: "the frame's firmware to merge onto the seeded hub" });

    const surviving = accessOfficialDevicesFixture.flat().filter((device) => device.id !== READER_ID).map(officialDeviceRecord);
    const admitted = officialDeviceRecord({ ...accessOfficialDevicesFixture.flat()[0], "alias": "New Reader", "id": "aabbccddeeff" } as unknown as AccessOfficialDevice);

    client.state.applyCensus({ devices: [ ...surviving, admitted ], doorStates: accessOfficialDoorsFixture.map(doorStateEntry),
      doors: accessOfficialDoorsFixture.map(officialDoorRecord) }, { complete: true });

    assert.equal(client.device(READER_ID), undefined, "the device the enumeration no longer names left with it");
    assert.equal(client.device("aabbccddeeff")?.name, "New Reader", "and the one it newly named was admitted whole");
    assert.equal(client.device(UAH_ID)?.config.firmware, "v4.12.19.0", "while the member only the socket established survived the pass");
  });

  test("re-reads both listings on the refresh interval, which is a cadence this mode honors like any other", async () => {

    /* The failsafe is mode-agnostic: it re-seeds each mode from what that mode seeded from. Here that is the two official reads, so a listing that drifted between
     * passes is reconciled on the wake rather than waiting for a notification the controller may never send.
     */
    const { agent, official } = mockController();
    const clock = new TestClock();

    interceptOfficialPass(official);

    await using client = (await connectCapturing(agent, { clock, refreshIntervalMs: 1000, token: "t0ken" })).client;

    assert.equal(client.device(UAH_ID)?.config.alias, "Test alias 13");

    const renamed = accessOfficialDevicesFixture.map((group) => group.map((device) => (device.id === UAH_ID) ? { ...device, "alias": "Front Hub" } : device));

    interceptOfficialPass(official, { devices: devicesBody(renamed) });
    clock.advance(1000);
    await settle();
    await settleUntil(() => client.device(UAH_ID)?.config.alias === "Front Hub", { description: "the refresh pass to re-seed the renamed hub" });
  });

  test("refuses to produce the topology document, which is credential surface", async () => {

    const { agent, official } = mockController();

    interceptOfficialPass(official, { doors: doorsBody([]) });

    await using client = (await connectCapturing(agent, { token: "t0ken" })).client;

    await assert.rejects(async () => client.fetchBootstrap(), AccessCapabilityError);
  });

  test("routes a hub's unlock onto the official path, which is the only path this mode holds", async () => {

    const { agent, official } = mockController();

    interceptOfficialPass(official);
    official.intercept({ method: "PUT", path: "/api/v1/developer/doors/" + DOOR_HUB + "/unlock" })
      .reply(200, JSON.stringify({ code: "SUCCESS", data: {}, msg: "success" }));

    await using client = (await connectCapturing(agent, { token: "t0ken" })).client;
    const hub = present(client.hub(UAH_ID), "the hub");

    await hub.unlock();
  });

  test("closes a hub's door through the official gate control command, the only path this mode holds", async () => {

    const { agent, official } = mockController();

    interceptOfficialPass(official);
    official.intercept({ method: "PUT", path: "/api/v1/developer/doors/" + DOOR_HUB + "/unlock?control_cmd=close" })
      .reply(200, JSON.stringify({ code: "SUCCESS", data: {}, msg: "success" }));

    await using client = (await connectCapturing(agent, { token: "t0ken" })).client;
    const hub = present(client.hub(UAH_ID), "the hub");

    await hub.close();

    // The mock rejects anything it was not told to expect, so a close reaching any other resource - or carrying any other control command - fails here.
    agent.assertNoPendingInterceptors();
  });

  test("refuses every direct-only command in routing's own vocabulary, without a request leaving", async () => {

    /* The commands the Access application's own endpoints alone express. No interceptor is registered for any of them, so the mock's unmatched-request
     * rejection is what proves nothing was sent - a refusal decided after a request went out would fail here with a network error rather than a capability one.
     */
    const { agent, official } = mockController();

    interceptOfficialPass(official);

    await using client = (await connectCapturing(agent, { token: "t0ken" })).client;
    const device = present(client.device(UAH_ID), "the hub");

    for(const attempt of [ { label: "a restart", run: async (): Promise<void> => device.restart() },
      { label: "a configuration write", run: async (): Promise<void> => { await device.updateDevice({}); } } ]) {

      // eslint-disable-next-line no-await-in-loop
      await assert.rejects(attempt.run, (error: unknown) => {

        assert.ok(error instanceof AccessCapabilityError, attempt.label + " should refuse as a capability verdict");
        assert.match(error.message, new RegExp(attempt.label));
        assert.match(error.message, /holds no credentials for the Access application's own endpoints/);

        return true;
      }, attempt.label + " should refuse as a capability verdict");
    }
  });

  test("switches an access method through the official settings write and its read-back, the only path this mode holds", async () => {

    /* The access-method write has an official half, so this mode carries it where it refuses every direct-only command. The mock answers the settings write and
     * a read-back reporting the method in the state asked for, and rejects anything else, so a write reaching the Access application's own endpoints, or one that
     * skipped its read-back, fails here.
     */
    const { agent, official } = mockController();

    interceptOfficialPass(official);
    official.intercept({ method: "PUT", path: DEVICES_PATH + "/" + UAH_ID + "/settings" }).reply(200, JSON.stringify({ code: "SUCCESS", data: {}, msg: "success" }));
    official.intercept({ method: "GET", path: DEVICES_PATH + "/" + UAH_ID + "/settings" })
      .reply(200, JSON.stringify({ code: "SUCCESS", data: { "access_methods": { nfc: { enabled: "no" } }, "device_id": UAH_ID }, msg: "success" }));

    await using client = (await connectCapturing(agent, { token: "t0ken" })).client;
    const device = present(client.device(UAH_ID), "the hub");
    const starts: AccessHttpRequestStartPayload[] = [];

    // The capture opens once the connect's own reads are done, so anything it records is a request the write itself started.
    using startSub = subscribeTo(channels.httpRequestStart, (message) => void starts.push(message));

    await device.setAccessMethod("nfc", false);

    assert.deepEqual(starts.map((start) => start.method), [ "PUT", "GET" ], "the write went out, and then its read-back");
    agent.assertNoPendingInterceptors();
  });

  test("connects with an empty inventory when the token is refused the device listing, saying so once", async () => {

    /* A token is scoped per endpoint, so one that reads doors may still be refused devices. That is a smaller client rather than a failed connection, and every spelling
     * this library reads as a privilege refusal folds the same way. The cases below are a refused status, the 401 the controller answers a missing permission with,
     * which the token session settles by a second door listing the token can still read, and the envelope's own code.
     */
    const refusals = [
      { doorReads: 1, label: "a refused status", reply: (target: Interceptable): void => void target.intercept({ method: "GET", path: DEVICES_PATH }).reply(403, "") },
      { doorReads: 2, label: "a 401 the door listing settles as a missing permission", reply: (target: Interceptable): void => {

        target.intercept({ method: "GET", path: DEVICES_PATH }).reply(accessOfficialTokenRefusalFixture.statusCode, accessOfficialTokenRefusalFixture.body);
        target.intercept({ method: "GET", path: DOORS_PATH }).reply(200, doorsBody(accessOfficialDoorsFixture));
      } },
      { doorReads: 1, label: "the envelope's own code", reply: (target: Interceptable): void => void target.intercept({ method: "GET", path: DEVICES_PATH })
        .reply(200, JSON.stringify({ code: "CODE_OPERATION_FORBIDDEN", msg: "insufficient permission" })) }
    ];

    for(const refusal of refusals) {

      const { agent, official } = mockController();
      const log = capturingLog();

      using doorReads = countDoorReads();

      official.intercept({ method: "GET", path: DOORS_PATH }).reply(200, doorsBody(accessOfficialDoorsFixture));
      refusal.reply(official);

      // eslint-disable-next-line no-await-in-loop
      await using client = (await connectCapturing(agent, { token: "t0ken" }, { log })).client;

      assert.equal(client.devices.length, 0, refusal.label + " leaves the inventory empty");
      assert.equal(client.state.snapshot().doorStates.size, 3, "while the doors the token could read are still seeded");
      assert.equal(client.state.snapshot().doors.size, 3);
      assert.equal(logCount(log.entries, "warn", "refused this token the device listing"), 1, refusal.label + " is reported exactly once");
      assert.equal(doorReads.count(), refusal.doorReads, refusal.label + " reads the door listing " + String(refusal.doorReads) + " time(s)");
      agent.assertNoPendingInterceptors();
    }
  });

  test("remembers the refusal rather than re-asking on every re-seed", async () => {

    /* The latch, asserted by positive observability rather than by a swallowed rejection: the refresh loop absorbs a failed re-seed, so an unmatched request would
     * prove nothing. Registering a second devices interceptor that must never be consumed, and watching the doors one get consumed on the same wake, does.
     */
    const { agent, official } = mockController();
    const clock = new TestClock();

    official.intercept({ method: "GET", path: DOORS_PATH }).reply(200, doorsBody(accessOfficialDoorsFixture));
    official.intercept({ method: "GET", path: DEVICES_PATH }).reply(403, "");

    await using client = (await connectCapturing(agent, { clock, refreshIntervalMs: 1000, token: "t0ken" })).client;

    assert.equal(client.devices.length, 0);

    official.intercept({ method: "GET", path: DOORS_PATH }).reply(200, doorsBody([officialDoor({ id: DOOR_MINI, lock: "unlock", position: "close" })]));
    official.intercept({ method: "GET", path: DEVICES_PATH }).reply(200, devicesBody());

    clock.advance(1000);
    await settle();
    await settleUntil(() => client.doorStates.get(DOOR_MINI)?.lock === "unlocked", { description: "the re-seed wake to report the door unlocked" });

    const pending = agent.pendingInterceptors().map((interceptor) => interceptor.path);

    assert.equal(pending.includes(DEVICES_PATH), true, "the second devices read never happened, because the refusal is remembered");
    assert.equal(pending.includes(DOORS_PATH), false, "while the doors read on the same wake did");
  });

  test("takes any other device-listing failure as the fault it is", async () => {

    // The negative control on the latch: only a privilege refusal is folded, and a controller failing the request is a genuine failure of the connect.
    const { agent, official } = mockController();

    official.intercept({ method: "GET", path: DOORS_PATH }).reply(200, doorsBody(accessOfficialDoorsFixture));
    official.intercept({ method: "GET", path: DEVICES_PATH }).reply(500, "");

    await assert.rejects(async () => connectCapturing(agent, { token: "t0ken" }), { name: "AccessRequestError", statusCode: 500 });
  });

  test("takes a token the controller has no official API for as fatal, because nothing else can serve it", async () => {

    const { agent, official } = mockController();

    official.intercept({ method: "GET", path: DOORS_PATH }).reply(200, identityEnterpriseBody());

    await assert.rejects(async () => connectCapturing(agent, { token: "t0ken" }), { code: "CODE_OTHERS_UID_ADOPTED_NOT_SUPPORTED", name: "AccessApiError" });
  });

  test("takes a token refused the door listing as fatal, once the listing it is settled by refuses it too", async () => {

    /* A credential session answers a 401 by re-running its handshake; a token has no handshake to re-run, so its 401 hook asks the door listing instead, and a
     * listing refused as well is the token itself refused. The settling listing is sent with the hook disabled, so it is the one extra door read, and its own 401
     * comes back as the answer rather than asking again. Connect then fails rather than retrying against a controller that has already refused.
     */
    const { agent, official } = mockController();

    using doorReads = countDoorReads();

    official.intercept({ method: "GET", path: DOORS_PATH }).reply(401, "").times(2);

    await assert.rejects(async () => connectCapturing(agent, { token: "t0ken" }), {

      identity: "token",

      // The refusal reaches the caller through the whole official stack, so this asserts the exact sentence a consumer rendering the message verbatim shows a user.
      message: "The UniFi Access controller refused the configured API token. Please check that the token is valid, has not been revoked, and is allowed to view " +
        "doors, which this library requires of every token.",
      name: "AccessAuthError",
      statusCode: 401
    });

    assert.equal(doorReads.count(), 2, "the refused read, and the one listing that settled it");
  });

  test("takes the reachability probe's own 401 as the token refused, sending no listing to settle it", async () => {

    // The probe goes out through the same send the token session settles a 401 by, with the hook disabled, so its 401 is the refusal itself and nothing re-asks.
    const { agent, official } = mockController();

    interceptOfficialPass(official);

    await using client = (await connectCapturing(agent, { token: "t0ken" })).client;

    using doorReads = countDoorReads();

    official.intercept({ method: "GET", path: DOORS_PATH }).reply(401, "");

    await assert.rejects(client.connection.verify(), { identity: "token", name: "AccessAuthError", statusCode: 401 });

    assert.equal(doorReads.count(), 1, "the probe alone reached the door listing");
  });

  test("propagates a failure that is not the capability signal as itself", async () => {

    // The negative control at connect: a token-only client has nothing to fall back to, so the controller's own refusal of the token is a real failure of the
    // connect that must not be mistaken for a capability verdict, and it reaches the caller as itself.
    const { agent, official } = mockController();

    official.intercept({ method: "GET", path: DOORS_PATH }).reply(200, JSON.stringify({ code: "CODE_AUTH_FAILED", msg: "the token is not valid" }));

    await assert.rejects(async () => connectCapturing(agent, { token: "t0ken" }), { code: "CODE_AUTH_FAILED", name: "AccessApiError" });
  });
});

describe("a token-only client's lock rules", () => {

  // The rule read's path for one door, as the request channels report it, so a row counts the reads it sent rather than the ones the mock happened to answer.
  const isRuleRead = (url: string): boolean => url.includes("/lock_rule");
  const HELD = lockRuleBody({ "ended_time": 3680199856, "type": "keep_lock" });
  const OTHER_DOOR = "00000000-0000-0000-0000-0000000000f1";
  const UNBOUND_DOOR = "00000000-0000-0000-0000-0000000000f2";

  // Count the rule reads sent while the returned handle is held, and the most that were ever in flight at once.
  const watchRuleReads = (): Disposable & { inFlightMost: () => number; sent: () => number } => {

    let inFlight = 0;
    let most = 0;
    let sent = 0;
    const start = subscribeTo(channels.httpRequestStart, (message) => {

      if(isRuleRead(message.url)) {

        sent++;
        inFlight++;
        most = Math.max(most, inFlight);
      }
    });
    const end = subscribeTo(channels.httpRequestEnd, (message) => {

      if(isRuleRead(message.url)) {

        inFlight--;
      }
    });

    return { inFlightMost: (): number => most, sent: (): number => sent, [Symbol.dispose]: (): void => {

      start[Symbol.dispose]();
      end[Symbol.dispose]();
    } };
  };

  test("reads each bound door's rule one at a time at connect, leaving a refused, a non-rule and an unbound door without one, in one dispatch", async () => {

    const { agent, official } = mockController();
    const log = capturingLog();
    const kinds: string[] = [];

    interceptOfficialPass(official, {

      doors: doorsBody([ officialDoor({ id: DOOR_HUB, position: "close" }), officialDoor({ id: DOOR_MINI, position: "close" }),
        officialDoor({ id: DOOR_ULTRA, position: "close" }), officialDoor({ id: OTHER_DOOR, position: "close" }),
        officialDoor({ bound: false, id: UNBOUND_DOOR, position: "close" }) ]),
      rules: { [DOOR_HUB]: HELD, [DOOR_ULTRA]: JSON.stringify({ code: "CODE_DEVICE_API_NOT_SUPPORTED", msg: "The API is currently not available for this device." }),
        [OTHER_DOOR]: JSON.stringify({ code: "SUCCESS", data: { "type": 7 }, msg: "success" }) }
    });

    using reads = watchRuleReads();
    using dispatchSub = subscribeTo(channels.storeDispatch, (message) => void kinds.push(message.kind));
    await using client = (await connectCapturing(agent, { token: "t0ken" }, { log })).client;

    assert.deepEqual(client.doorStates.get(DOOR_HUB)?.remain_unlock, { "type": "keep_lock", "until": 3680199856 }, "the held door carries its rule and its end");
    assert.deepEqual(client.doorStates.get(DOOR_MINI)?.remain_unlock, { "type": "" }, "the idle door reads no rule");

    for(const door of [ DOOR_ULTRA, OTHER_DOOR, UNBOUND_DOOR ]) {

      assert.equal(Object.hasOwn(present(client.doorStates.get(door), door), "remain_unlock"), false, door + " has no rule established");
    }

    assert.equal(reads.sent(), 4, "every bound door was read, and the unbound one was not");
    assert.equal(reads.inFlightMost(), 1, "one read at a time");
    assert.deepEqual(kinds, [ "censusApplied", "doorStateFactsApplied" ], "the rules land in one dispatch after the census");
    assert.deepEqual(log.entries.filter((entry) => (entry.level === "debug") && entry.message.startsWith("Read the lock rules")).map((entry) => entry.params[0]),
      [{ "absent": 2, "read": 2 }], "and one debug line says how many were read and how many were left without a rule");
  });

  test("a controller limiting requests ends the reads at its first answer, and the doors after it have no rule established", async () => {

    const { agent, official } = mockController();
    const limited = JSON.stringify({ code: "CODE_TOO_MANY_REQUESTS", msg: "Too many requests were sent to the API in a short amount of time." });

    interceptOfficialListings(official, { doors: doorsBody([ officialDoor({ id: DOOR_HUB, position: "close" }), officialDoor({ id: DOOR_MINI, position: "close" }),
      officialDoor({ id: DOOR_ULTRA, position: "close" }) ]) });
    official.intercept({ method: "GET", path: lockRulePath(DOOR_HUB) }).reply(429, limited);

    using reads = watchRuleReads();
    await using client = (await connectCapturing(agent, { token: "t0ken" })).client;

    assert.equal(reads.sent(), 1, "the 429 ended the reads before the next went out");

    for(const door of [ DOOR_HUB, DOOR_MINI, DOOR_ULTRA ]) {

      assert.equal(Object.hasOwn(present(client.doorStates.get(door), door), "remain_unlock"), false, door + " has no rule established");
    }
  });

  /* Answers that end the reads at the first door, as a controller limiting requests does: a server error the transport retries as a controller not ready yet, a
   * server error it does not retry, which no readiness reading names, and a 400 or a 404 carrying no refusal, which the transport retries as a controller not
   * ready yet. Every server error ends the reads on its status alone, so the readiness reading alone ends them at the 400 and the 404.
   */
  const unserved = [
    { ended: "the 503 ended the reads before the next went out", label: "a server error the transport retries as a controller not ready yet", status: 503 },
    { ended: "the 501 ended the reads before the next went out", label: "a server error the transport does not retry", status: 501 },
    { ended: "the 400 ended the reads before the next went out", label: "a 400 carrying no refusal, which the transport retries as a controller not ready yet,",
      status: 400 },
    { ended: "the 404 ended the reads before the next went out", label: "a 404 carrying no refusal, which the transport retries as a controller not ready yet,",
      status: 404 }
  ];

  for(const row of unserved) {

    test(row.label + " ends the reads at its first answer, and the doors after it have no rule established", async () => {

      const { agent, official } = mockController();

      interceptOfficialListings(official, { doors: doorsBody([ officialDoor({ id: DOOR_HUB, position: "close" }), officialDoor({ id: DOOR_MINI, position: "close" }),
        officialDoor({ id: DOOR_ULTRA, position: "close" }) ]) });
      official.intercept({ method: "GET", path: lockRulePath(DOOR_HUB) }).reply(row.status, "");

      using reads = watchRuleReads();
      await using client = (await connectCapturing(agent, { token: "t0ken" })).client;

      assert.equal(reads.sent(), 1, row.ended);

      for(const door of [ DOOR_HUB, DOOR_MINI, DOOR_ULTRA ]) {

        assert.equal(Object.hasOwn(present(client.doorStates.get(door), door), "remain_unlock"), false, door + " has no rule established");
      }
    });
  }

  test("a run of failing reads ends at its first, so the reads never open the breaker every request of this client goes through", async () => {

    // More bound doors than the breaker's limit, each read failing with no answer: read through, they would book enough failures to open it on this client.
    const { agent, official } = mockController();
    const doors = Array.from({ length: ACCESS_API_ERROR_LIMIT + 1 }, (_, index) => "00000000-0000-0000-0000-0000000001" + index.toString().padStart(2, "0"));

    interceptOfficialListings(official, { doors: doorsBody(doors.map((id) => officialDoor({ id, position: "close" }))) });

    for(const id of doors) {

      official.intercept({ method: "GET", path: lockRulePath(id) }).replyWithError(new Error("The connection dropped."));
    }

    using reads = watchRuleReads();
    await using client = (await connectCapturing(agent, { token: "t0ken" })).client;

    assert.equal(reads.sent(), 1, "the first failure ended the reads");
    assert.equal(client.connection.isThrottled, false, "and the breaker stands closed");
  });

  test("an abort while a rule read is in flight tears the connect down as the abort it is", async () => {

    const { agent, official } = mockController();
    const clock = new TestClock();
    const controller = new AbortController();
    let built = false;

    interceptOfficialListings(official, { doors: doorsBody([officialDoor({ id: DOOR_HUB, position: "close" })]) });
    official.intercept({ method: "GET", path: lockRulePath(DOOR_HUB) }).reply(200, HELD).delay(2000);

    using reads = watchRuleReads();
    using doorReads = countDoorReads();
    const connecting = AccessClient.connect({ clock, dispatcher: agent, host: HOST, refreshIntervalMs: 1000, signal: controller.signal, token: "t0ken",
      webSocket: () => {

        built = true;

        return new FakeWebSocket();
      } });

    await settleUntil(() => reads.sent() === 1, { description: "the rule read to be in flight" });
    controller.abort();

    await assert.rejects(connecting, AccessAbortedError);
    assert.equal(built, false, "no notification socket was opened for a connect that never completed");

    clock.advance(5000);
    await settle();

    assert.equal(doorReads.count(), 1, "the failsafe was disposed with the store, so no refresh pass followed the rejection");
  });

  test("the refresh failsafe re-reads the listings and no lock rule", async () => {

    const { agent, official } = mockController();
    const clock = new TestClock();
    let listings = 0;

    interceptOfficialPass(official, { rules: { [DOOR_HUB]: HELD } });

    await using client = (await connectCapturing(agent, { clock, refreshIntervalMs: 1000, token: "t0ken" })).client;

    using reads = watchRuleReads();
    using startSub = subscribeTo(channels.httpRequestStart, (message) => {

      if(message.url.endsWith(DEVICES_PATH)) {

        listings++;
      }
    });

    interceptOfficialListings(official);
    clock.advance(1000);
    await settleUntil(() => listings === 1, { description: "the refresh pass to read the listings" });
    await settle();

    assert.equal(reads.sent(), 0, "the refresh read no rule");
    assert.deepEqual(client.doorStates.get(DOOR_HUB)?.remain_unlock, { "type": "keep_lock", "until": 3680199856 }, "and the rule connect read stands");
  });
});
