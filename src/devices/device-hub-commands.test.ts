/* Copyright(C) 2019-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * device-hub-commands.test.ts: Tests for the door commands a hub drives down the direct path - unlock, close, a gate's open and stop, the lock rules and their
 * read, and the envelope every one of them reads before resolving. Every command test asserts the wire shape through an intercepted request rather than through
 * the projection's own return value, so what is being checked is what the controller would actually receive, and an attribution, which the direct wire cannot
 * carry, is read off the request the routing decision receives.
 */
import type { AccessRoutedDoorControlRequest, AccessRoutingView } from "../client/routing.ts";
import { DOOR_HUB, DOOR_MINI, READER_ID, UAH_ID } from "../protocol/capture.helpers.ts";
import { REFUSED, deviceFixture, intercept } from "./device.helpers.ts";
import { describe, test } from "node:test";
import { expectAt, present } from "homebridge-plugin-utils/testing";
import { locationUnlockEndpoint, lockRuleEndpoint } from "./endpoints.ts";
import { AccessDeviceRegistry } from "./registry.ts";
import { AccessProtocolError } from "../errors.ts";
import { accessBootstrap2026Fixture } from "../protocol/topology.fixtures.ts";
import assert from "node:assert/strict";

describe("the hub commands", () => {

  test("unlock puts to the door's own resource with an empty object body", async () => {

    const fixture = deviceFixture(accessBootstrap2026Fixture);

    intercept(fixture, { method: "PUT", path: "/proxy/access/api/v2/location/" + DOOR_HUB + "/unlock" });

    const hub = present(fixture.registry.hub(UAH_ID), "the hub");

    await hub.unlock();

    // The command addresses the door rather than the hardware, which is what lets one hub drive several doors independently.
    assert.equal(fixture.captured[0]?.method, "PUT");
    assert.equal(fixture.captured[0].path, "/proxy/access/api/v2/location/" + DOOR_HUB + "/unlock");
    assert.equal(String(fixture.captured[0].body), "{}");
  });

  test("close puts to the same resource with the control parameter and no body at all", async () => {

    const fixture = deviceFixture(accessBootstrap2026Fixture);

    intercept(fixture, { method: "PUT", path: "/proxy/access/api/v2/location/" + DOOR_HUB + "/unlock?control_cmd=close" });

    const hub = present(fixture.registry.hub(UAH_ID), "the hub");

    await hub.close();

    assert.equal(fixture.captured[0]?.method, "PUT");
    assert.ok(fixture.captured[0].path.includes("control_cmd=close"), "the close command names its control verb on the path");

    // Body ABSENCE is the claim, and it is asserted directly rather than inferred from the presence of one elsewhere.
    assert.equal(fixture.captured[0].body, undefined, "the close command carries no body at all");
  });

  test("open and stop put to the same resource with their own control parameter and no body at all", async () => {

    // The request the controller's own web interface sends for each, which no capture or gate hardware confirms: close's request with its own verb.
    const fixture = deviceFixture(accessBootstrap2026Fixture);

    intercept(fixture, { method: "PUT", path: "/proxy/access/api/v2/location/" + DOOR_HUB + "/unlock?control_cmd=open" });
    intercept(fixture, { method: "PUT", path: "/proxy/access/api/v2/location/" + DOOR_HUB + "/unlock?control_cmd=stop" });

    const hub = present(fixture.registry.hub(UAH_ID), "the hub");

    await hub.open();
    await hub.stop();

    assert.deepEqual(fixture.captured.map((request) => [ request.method, request.path, request.body ]), [
      [ "PUT", "/proxy/access/api/v2/location/" + DOOR_HUB + "/unlock?control_cmd=open", undefined ],
      [ "PUT", "/proxy/access/api/v2/location/" + DOOR_HUB + "/unlock?control_cmd=stop", undefined ] ]);
  });

  test("an unlock for one approach of a driveway gate puts the entry parameter alone to the same resource, with no body at all", async () => {

    // The web interface sends an entry direction or a control command and never both, and an entry direction travels without the plain unlock's empty body.
    const fixture = deviceFixture(accessBootstrap2026Fixture);

    intercept(fixture, { method: "PUT", path: "/proxy/access/api/v2/location/" + DOOR_HUB + "/unlock?entry_method=in" });
    intercept(fixture, { method: "PUT", path: "/proxy/access/api/v2/location/" + DOOR_HUB + "/unlock?entry_method=out" });

    const hub = present(fixture.registry.hub(UAH_ID), "the hub");

    await hub.unlock({ entryMethod: "in" });
    await hub.unlock({ entryMethod: "out" });

    assert.deepEqual(fixture.captured.map((request) => [ request.method, request.path, request.body ]), [
      [ "PUT", "/proxy/access/api/v2/location/" + DOOR_HUB + "/unlock?entry_method=in", undefined ],
      [ "PUT", "/proxy/access/api/v2/location/" + DOOR_HUB + "/unlock?entry_method=out", undefined ] ]);
  });

  test("an attributed unlock has no direct expression, whatever entry direction travels beside it", async () => {

    // The direct resource cannot say who acted, so an actor leaves a client holding no official path nothing to send, an entry direction beside it or not.
    const fixture = deviceFixture(accessBootstrap2026Fixture);
    const hub = present(fixture.registry.hub(UAH_ID), "the hub");

    await assert.rejects(async () => hub.unlock({ actor: { id: "a1", name: "Nightly Automation" }, entryMethod: "in" }), {

      message: /an unlock attributed to an actor/,
      name: "AccessCapabilityError"
    });

    assert.equal(fixture.captured.length, 0, "and nothing reached the direct transport");
  });

  test("an open, a close and a stop each hand the routing decision the caller's actor, and none where the caller named none", async () => {

    /* The direct path cannot say who acted, so an actor never reaches the wire the rows here read: what a gate command owes is to hand the routing decision the
     * caller's actor beside the command, and which path then carries it is the routing suite's to assert. A routing view that records each gate command's request
     * and carries nothing is what lets this row read exactly that.
     */
    const fixture = deviceFixture(accessBootstrap2026Fixture);
    const requests: { command: string; request: AccessRoutedDoorControlRequest }[] = [];
    const record = (command: string) => async (request: AccessRoutedDoorControlRequest): Promise<void> => void requests.push({ command, request });
    const unrouted = async (): Promise<never> => {

      throw new Error("A gate command routed something other than itself.");
    };
    const routing: AccessRoutingView = { routedAccessMethod: unrouted, routedClose: record("close"), routedDirect: unrouted, routedLockRule: unrouted,
      routedOpen: record("open"), routedSetLockRule: unrouted, routedStop: record("stop"), routedUnlock: unrouted };
    const hub = present(new AccessDeviceRegistry({ ...fixture.ctx, routing }).hub(UAH_ID), "the hub");
    const actor = { id: "a1", name: "Nightly Automation" };

    await hub.open({ actor });
    await hub.close({ actor });
    await hub.stop({ actor });
    await hub.open();
    await hub.close();
    await hub.stop();

    assert.deepEqual(requests.map(({ command, request }) => [ command, request.actor ]), [ [ "open", actor ], [ "close", actor ], [ "stop", actor ],
      [ "open", undefined ], [ "close", undefined ], [ "stop", undefined ] ]);
    assert.equal(fixture.captured.length, 0, "and the view carried nothing, so nothing reached the direct transport");
  });

  test("each lock rule sends its own payload to the rule resource, naming the door it governs", async () => {

    const fixture = deviceFixture(accessBootstrap2026Fixture);
    const path = "/proxy/access/api/v2/device/" + UAH_ID + "/lock_rule?get_result=true&location_id=" + DOOR_HUB;

    for(let i = 0; i < 5; i++) {

      intercept(fixture, { method: "PUT", path });
    }

    const hub = present(fixture.registry.hub(UAH_ID), "the hub");

    await hub.setLockRule({ type: "reset" });
    await hub.setLockRule({ type: "keep_unlock" });
    await hub.setLockRule({ type: "keep_lock" });
    await hub.setLockRule({ type: "lock_now" });

    // The valid-custom case is the validator's other polarity: a well-formed interval passes the guard and reaches the wire.
    await hub.setLockRule({ interval: 30, type: "custom" });

    // One query carries both parameters, so the door follows the result parameter rather than opening a second query.
    assert.deepEqual(fixture.captured.map((request) => request.method), [ "PUT", "PUT", "PUT", "PUT", "PUT" ]);
    assert.deepEqual(fixture.captured.map((request) => request.path), [ path, path, path, path, path ]);
    assert.deepEqual(fixture.captured.map((request) => String(request.body)), [ JSON.stringify({ type: "reset" }), JSON.stringify({ type: "keep_unlock" }),
      JSON.stringify({ type: "keep_lock" }), JSON.stringify({ type: "lock_now" }), JSON.stringify({ interval: 30, type: "custom" }) ]);
  });

  test("the rule resource carries the door it names encoded, after the result parameter", () => {

    // A door id is the controller's to spell, so the builder encodes it rather than trusting it to be URL-safe.
    assert.equal(lockRuleEndpoint("controller.test", UAH_ID, "door/1 &2"),
      "https://controller.test/proxy/access/api/v2/device/" + UAH_ID + "/lock_rule?get_result=true&location_id=door%2F1%20%262");
  });

  test("the door command resource carries the door it names encoded, with or without a command", () => {

    // The door id a caller names reaches the path, so the builder encodes it as the rule resource does rather than trusting it to be URL-safe.
    assert.equal(locationUnlockEndpoint("controller.test", "door/1 &2"), "https://controller.test/proxy/access/api/v2/location/door%2F1%20%262/unlock");
    assert.equal(locationUnlockEndpoint("controller.test", "door/1 &2", { controlCmd: "close" }),
      "https://controller.test/proxy/access/api/v2/location/door%2F1%20%262/unlock?control_cmd=close");
  });

  test("a custom rule whose interval is not a positive whole number is refused before anything is sent", async () => {

    const fixture = deviceFixture(accessBootstrap2026Fixture);
    const hub = present(fixture.registry.hub(UAH_ID), "the hub");

    // A caller's own bad argument is a programming error, so it raises the language's own type rather than the library's request error, which exists to carry a
    // status the controller answered with. No request is registered, so a dispatched one would fail the mock agent's own net-connect guard.
    const rejected = [ 0, -5, 1.5, Number.NaN, Number.POSITIVE_INFINITY ].map((interval) => assert.rejects(() => hub.setLockRule({ interval, type: "custom" }),
      TypeError));

    await Promise.all(rejected);

    assert.equal(fixture.captured.length, 0, "nothing reached the wire");
  });

  test("a refusal inside a 200 body throws, carrying the controller's own words", async () => {

    const fixture = deviceFixture(accessBootstrap2026Fixture);

    intercept(fixture, { body: REFUSED, method: "PUT", path: "/proxy/access/api/v2/location/" + DOOR_HUB + "/unlock" });

    const hub = present(fixture.registry.hub(UAH_ID), "the hub");

    /* What reaches the caller is what the controller said: its own result code as the vocabulary string rather than the number beside it, its own message with
     * the wire's trailing space removed, and the structured diagnostic it sent alongside, byte for byte.
     */
    await assert.rejects(() => hub.unlock(), {

      // The diagnostic is a fact the controller reported rather than an exception this library caught, so the chain stays empty.
      cause: undefined,
      code: "CODE_SYSTEM_ERROR",
      detail: "CODE[-3];Mesg:;CauseBy:",
      message: "Server system error.",
      name: "AccessApiError"
    });
  });

  test("a refusal that carries no message of its own falls back to the door commands' own sentence", async () => {

    const fixture = deviceFixture(accessBootstrap2026Fixture);

    // The controller declined and said nothing about why, so the sentence the caller reads is the one the command supplied, naming what was refused.
    intercept(fixture, { body: JSON.stringify({ "code": -3, "codeS": "CODE_SYSTEM_ERROR" }), method: "PUT",
      path: "/proxy/access/api/v2/location/" + DOOR_HUB + "/unlock" });

    const hub = present(fixture.registry.hub(UAH_ID), "the hub");

    await assert.rejects(() => hub.unlock(), {

      code: "CODE_SYSTEM_ERROR",
      detail: undefined,
      message: "The UniFi Access controller refused the door command.",
      name: "AccessApiError"
    });
  });

  test("a 200 carrying a document that is not an envelope is a protocol error rather than a refusal or a success", async () => {

    const fixture = deviceFixture(accessBootstrap2026Fixture);

    /* An empty object parses, so the decode has nothing to object to, and it carries no result code at all - so it reports neither success nor refusal. Reading it
     * either way would be inventing a verdict the controller never gave.
     */
    intercept(fixture, { body: "{}", method: "PUT", path: "/proxy/access/api/v2/location/" + DOOR_HUB + "/unlock" });

    const hub = present(fixture.registry.hub(UAH_ID), "the hub");

    await assert.rejects(() => hub.unlock(), AccessProtocolError);
  });

  test("a refusal written in the documented dialect reads by the same rule the official surface reads it by", async () => {

    const fixture = deviceFixture(accessBootstrap2026Fixture);

    // One writer serves both of the controller's surfaces, so a direct endpoint answering in the dialect the vendor reference documents is read, not rejected.
    intercept(fixture, { body: JSON.stringify({ "code": "CODE_SYSTEM_ERROR", "msg": "Server system error." }), method: "PUT",
      path: "/proxy/access/api/v2/location/" + DOOR_HUB + "/unlock" });

    const hub = present(fixture.registry.hub(UAH_ID), "the hub");

    await assert.rejects(() => hub.unlock(), { code: "CODE_SYSTEM_ERROR", message: "Server system error.", name: "AccessApiError" });
  });

  test("a 200 carrying no envelope at all is a protocol error rather than a quiet success", async () => {

    const fixture = deviceFixture(accessBootstrap2026Fixture);

    /* A controller that answers a command with 200 and an empty body has reported a status and nothing about the outcome, and the one thing a door command must
     * never do is resolve on that. The envelope read is where it surfaces, as the typed protocol error the caller catches by class - and the rejection being
     * typed is also what shows nothing escaped as an unhandled one.
     */
    intercept(fixture, { body: "", method: "PUT", path: "/proxy/access/api/v2/location/" + DOOR_HUB + "/unlock" });

    const hub = present(fixture.registry.hub(UAH_ID), "the hub");

    await assert.rejects(() => hub.unlock(), AccessProtocolError);
  });

  test("every door command reads the envelope, so a refusal inside a 200 throws whichever one drew it", async () => {

    /* The door commands share one reading of the result envelope, and this is what that sharing is worth: a refusal is reported identically whichever command
     * met it, rather than each command having its own idea of what the controller's answer meant.
     */
    const fixture = deviceFixture(accessBootstrap2026Fixture);

    for(const query of [ "control_cmd=close", "control_cmd=open", "control_cmd=stop", "entry_method=in" ]) {

      intercept(fixture, { body: REFUSED, method: "PUT", path: "/proxy/access/api/v2/location/" + DOOR_HUB + "/unlock?" + query });
    }

    intercept(fixture, { body: REFUSED, method: "PUT", path: "/proxy/access/api/v2/device/" + UAH_ID + "/lock_rule?get_result=true&location_id=" + DOOR_HUB });

    const hub = present(fixture.registry.hub(UAH_ID), "the hub");

    for(const command of [ (): Promise<void> => hub.close(), (): Promise<void> => hub.open(), (): Promise<void> => hub.stop(),
      (): Promise<void> => hub.unlock({ entryMethod: "in" }), (): Promise<void> => hub.setLockRule({ type: "reset" }) ]) {

      // eslint-disable-next-line no-await-in-loop
      await assert.rejects(command, { code: "CODE_SYSTEM_ERROR", detail: "CODE[-3];Mesg:;CauseBy:", message: "Server system error.", name: "AccessApiError" });
    }
  });

  test("a successful envelope resolves each door command quietly", async () => {

    // The other polarity of the same check: the commands are not merely throwing on everything, they are reading the verdict the envelope carries.
    const fixture = deviceFixture(accessBootstrap2026Fixture);

    intercept(fixture, { method: "PUT", path: "/proxy/access/api/v2/location/" + DOOR_HUB + "/unlock" });
    intercept(fixture, { method: "PUT", path: "/proxy/access/api/v2/location/" + DOOR_HUB + "/unlock?control_cmd=close" });
    intercept(fixture, { method: "PUT", path: "/proxy/access/api/v2/device/" + UAH_ID + "/lock_rule?get_result=true&location_id=" + DOOR_HUB });

    const hub = present(fixture.registry.hub(UAH_ID), "the hub");

    await hub.unlock();
    await hub.close();
    await hub.setLockRule({ type: "reset" });

    assert.equal(fixture.captured.length, 3);
  });

  test("updateDevice is exempt, because its endpoint answers the record rather than an envelope", async () => {

    /* The device-settings endpoint does not wrap its answer, so there is no verdict to read: what comes back is the device record itself. A body that would read
     * as a refusal anywhere else is simply not an envelope here, and it reaches the caller as the echoed record rather than throwing.
     */
    const fixture = deviceFixture(accessBootstrap2026Fixture);

    intercept(fixture, { body: REFUSED, method: "PUT", path: "/proxy/access/api/v2/device/" + UAH_ID + "/configs" });

    const hub = present(fixture.registry.hub(UAH_ID), "the hub");

    const echoed = await hub.updateDevice({ "alias": "Echoed" });

    assert.equal(Object.hasOwn(echoed, "codeS"), true, "whatever the endpoint answered is what the caller receives");
  });

  test("restart reads the envelope, resolving on the shape a live restart answers with", async () => {

    /* The body here is what a real device restart answered on 2026-08-16, verbatim: the same result envelope the door commands read, with a success code inside a
     * 200. That is what makes reading it correct rather than presumptuous.
     */
    const fixture = deviceFixture(accessBootstrap2026Fixture);

    intercept(fixture, { body: JSON.stringify({ "code": 1, "codeS": "SUCCESS", "data": "success", "error": "", "msg": "success" }), method: "PUT",
      path: "/proxy/access/api/v2/device/" + READER_ID + "/restart" });

    const reader = present(fixture.registry.device(READER_ID), "the reader");

    await reader.restart();

    assert.equal(fixture.captured[0]?.path, "/proxy/access/api/v2/device/" + READER_ID + "/restart");
  });

  test("restart throws when the envelope refuses inside a 200, carrying the controller's own words", async () => {

    // The other polarity. A restart the controller declined is a failure the caller has to see, and a reader that took the status alone would resolve it as though
    // the device were rebooting.
    const fixture = deviceFixture(accessBootstrap2026Fixture);

    intercept(fixture, { body: REFUSED, method: "PUT", path: "/proxy/access/api/v2/device/" + READER_ID + "/restart" });

    const reader = present(fixture.registry.device(READER_ID), "the reader");

    await assert.rejects(async () => reader.restart(), {

      code: "CODE_SYSTEM_ERROR",
      detail: "CODE[-3];Mesg:;CauseBy:",
      message: "Server system error.",
      name: "AccessApiError"
    });
  });

  test("a refused restart that carries no message falls back to the restart's own sentence rather than the door commands'", async () => {

    const fixture = deviceFixture(accessBootstrap2026Fixture);

    // Each command supplies its own fallback, so a silent refusal still says which operation was refused rather than reporting a generic one.
    intercept(fixture, { body: JSON.stringify({ "code": -3, "codeS": "CODE_SYSTEM_ERROR" }), method: "PUT",
      path: "/proxy/access/api/v2/device/" + READER_ID + "/restart" });

    const reader = present(fixture.registry.device(READER_ID), "the reader");

    await assert.rejects(async () => reader.restart(), { detail: undefined, message: "The UniFi Access controller refused the device restart.", name: "AccessApiError" });
  });

  test("unlocks the door the caller named rather than the hub's own", async () => {

    /* The named door has to reach the URL itself, which is the half a change threading the target into the routed request alone would miss - the direct
     * expression builds its own endpoint. The id is another of the fixture's doors, so a resolution that ignored the target would address a visibly different one
     * and find no interceptor waiting.
     */
    const fixture = deviceFixture(accessBootstrap2026Fixture);

    intercept(fixture, { method: "PUT", path: "/proxy/access/api/v2/location/" + DOOR_MINI + "/unlock" });

    const hub = present(fixture.registry.hub(UAH_ID), "the hub");

    assert.notEqual(DOOR_MINI, hub.doorId, "the target names a different door from the one this handle resolves for itself");
    await hub.unlock({ doorId: DOOR_MINI });

    assert.equal(fixture.captured[0]?.path, "/proxy/access/api/v2/location/" + DOOR_MINI + "/unlock");
    assert.equal(String(fixture.captured[0].body), "{}", "and the unlock's own body is what it always is");
  });

  test("closes the door the caller named rather than the hub's own", async () => {

    const fixture = deviceFixture(accessBootstrap2026Fixture);

    intercept(fixture, { method: "PUT", path: "/proxy/access/api/v2/location/" + DOOR_MINI + "/unlock?control_cmd=close" });

    const hub = present(fixture.registry.hub(UAH_ID), "the hub");

    assert.notEqual(DOOR_MINI, hub.doorId, "the target names a different door from the one this handle resolves for itself");
    await hub.close({ doorId: DOOR_MINI });

    assert.equal(fixture.captured[0]?.path, "/proxy/access/api/v2/location/" + DOOR_MINI + "/unlock?control_cmd=close");
    assert.equal(fixture.captured[0].body, undefined, "and the body-absent shape of a close is untouched by naming a door");
  });

  test("opens, halts and unlocks for an approach the door the caller named rather than the hub's own", async () => {

    // Each direct expression builds its own endpoint, so the named door has to reach every one of them rather than the routed request alone.
    const fixture = deviceFixture(accessBootstrap2026Fixture);
    const paths = [ "control_cmd=open", "control_cmd=stop", "entry_method=out" ].map((query) => "/proxy/access/api/v2/location/" + DOOR_MINI + "/unlock?" + query);

    for(const path of paths) {

      intercept(fixture, { method: "PUT", path });
    }

    const hub = present(fixture.registry.hub(UAH_ID), "the hub");

    assert.notEqual(DOOR_MINI, hub.doorId, "the target names a different door from the one this handle resolves for itself");
    await hub.open({ doorId: DOOR_MINI });
    await hub.stop({ doorId: DOOR_MINI });
    await hub.unlock({ doorId: DOOR_MINI, entryMethod: "out" });

    assert.deepEqual(fixture.captured.map((request) => request.path), paths);
  });

  test("sends a lock rule naming this hub's own door to the direct resource, exactly as the untargeted call does", async () => {

    /* The one row here whose target is the hub's own door, deliberately: what decides the direct path is the door the target resolves to rather than whether a
     * target was named at all, so a caller spelling out the door this handle would have chosen reaches the same device-keyed resource with the same bytes.
     */
    const fixture = deviceFixture(accessBootstrap2026Fixture);
    const path = "/proxy/access/api/v2/device/" + UAH_ID + "/lock_rule?get_result=true&location_id=" + DOOR_HUB;

    intercept(fixture, { method: "PUT", path });

    const hub = present(fixture.registry.hub(UAH_ID), "the hub");

    await hub.setLockRule({ interval: 2, type: "custom" }, { doorId: hub.doorId });

    assert.equal(fixture.captured[0]?.path, path);
    assert.equal(String(fixture.captured[0].body), JSON.stringify({ interval: 2, type: "custom" }));
  });

  test("refuses a lock rule aimed at another door on a client holding no official path", async () => {

    /* The direct rule resource is keyed by the device and is proven only for the door that device resolves for itself. A rule aimed elsewhere therefore has no
     * direct expression to fall back on, whichever verb it carries, and a client holding nothing else refuses it rather than sending it where it is unproven.
     */
    const fixture = deviceFixture(accessBootstrap2026Fixture);
    const hub = present(fixture.registry.hub(UAH_ID), "the hub");

    assert.notEqual(DOOR_MINI, hub.doorId, "the target names a different door from the one this handle resolves for itself");
    await assert.rejects(async () => hub.setLockRule({ interval: 2, type: "custom" }, { doorId: DOOR_MINI }), {

      // The refusal names the door the rule was aimed at.
      message: /the custom lock rule for door "Test Name 23"/,
      name: "AccessCapabilityError"
    });

    await assert.rejects(async () => hub.setLockRule({ type: "lock_now" }, { doorId: DOOR_MINI }), {

      message: /the lock_now lock rule for door "Test Name 23"/,
      name: "AccessCapabilityError"
    });

    assert.equal(fixture.captured.length, 0, "and nothing reached the direct transport, which is proven only for this device's own door");
  });

  describe("the lock-rule read", () => {

    // The direct record in the members the controller answers it with, synthetic in its values. Only the rule and its end reach the official shape.
    const directRecord = (members: Record<string, unknown> = {}): string => JSON.stringify({ "code": 1, "codeS": "SUCCESS", "data": { "door_status": "lock",
      "end_time_interval": 1755300000, "location_id": DOOR_HUB, "schedule_end_time": 0, "temp_lock_type": "", "type": "keep_unlock", "unlock_period": 0,
      "unlock_period_start": 0, ...members }, "error": "", "msg": "success" });
    const path = "/proxy/access/api/v2/device/" + UAH_ID + "/lock?location_id=" + DOOR_HUB;

    test("reads the device's own resource for the door it names and answers in the official shape, the rule's end mapped onto ended_time", async () => {

      const fixture = deviceFixture(accessBootstrap2026Fixture);

      intercept(fixture, { body: directRecord(), method: "GET", path });

      const rule = await present(fixture.registry.hub(UAH_ID), "the hub").lockRule();

      // Exactly the official members, so a consumer reads one shape whichever path answered and none of the direct record's other members comes with it.
      assert.deepEqual(rule, { "ended_time": 1755300000, "type": "keep_unlock" });
      assert.equal(expectAt(fixture.captured, 0, "the read").method, "GET");
      assert.equal(fixture.captured[0]?.path, path);
      assert.equal(fixture.captured[0].body, undefined, "a read carries no body");
    });

    test("a record that does not carry the rule and its end in their types is a protocol error rather than a rule", async () => {

      for(const members of [ { "type": 1 }, { "end_time_interval": "soon" }, { "end_time_interval": undefined } ]) {

        const fixture = deviceFixture(accessBootstrap2026Fixture);

        intercept(fixture, { body: directRecord(members), method: "GET", path });

        // eslint-disable-next-line no-await-in-loop
        await assert.rejects(async () => present(fixture.registry.hub(UAH_ID), "the hub").lockRule(), AccessProtocolError, JSON.stringify(members));
      }

      const missing = deviceFixture(accessBootstrap2026Fixture);

      intercept(missing, { body: JSON.stringify({ "code": 1, "codeS": "SUCCESS", "data": null, "msg": "success" }), method: "GET", path });

      await assert.rejects(async () => present(missing.registry.hub(UAH_ID), "the hub").lockRule(), AccessProtocolError, "a success carrying no record");
    });

    test("a refusal inside a 200 throws, falling back to the read's own sentence", async () => {

      const fixture = deviceFixture(accessBootstrap2026Fixture);

      intercept(fixture, { body: JSON.stringify({ "code": -3, "codeS": "CODE_SYSTEM_ERROR" }), method: "GET", path });

      await assert.rejects(async () => present(fixture.registry.hub(UAH_ID), "the hub").lockRule(), {

        code: "CODE_SYSTEM_ERROR",
        message: "The UniFi Access controller refused the lock rule read.",
        name: "AccessApiError"
      });
    });

    test("refuses a read of another door on a client holding no official path", async () => {

      const fixture = deviceFixture(accessBootstrap2026Fixture);

      await assert.rejects(async () => present(fixture.registry.hub(UAH_ID), "the hub").lockRule({ doorId: DOOR_MINI }), {

        message: /a lock rule read for door "Test Name 23"/,
        name: "AccessCapabilityError"
      });

      assert.equal(fixture.captured.length, 0, "and the device-keyed resource, which answers for this device's own door, was never reached");
    });
  });

  test("each door command still fails loudly on a handle whose device has left the state, named target or not", async () => {

    /* Every verb reads the handle's own door before it does anything else, and that read is what asserts the record is still there. A caller naming a target must
     * not be able to route around it, so each verb is issued with one after the device is gone.
     */
    const fixture = deviceFixture(accessBootstrap2026Fixture);
    const hub = present(fixture.registry.hub(UAH_ID), "the hub");

    fixture.store.dispatch({ eventName: "access.data.v2.device.delete", id: UAH_ID, kind: "deviceRemoved" });

    const commands: { issue: () => Promise<unknown>; verb: string }[] = [
      { issue: async (): Promise<void> => hub.unlock({ doorId: DOOR_MINI }), verb: "unlock" },
      { issue: async (): Promise<void> => hub.close({ doorId: DOOR_MINI }), verb: "close" },
      { issue: async (): Promise<void> => hub.open({ doorId: DOOR_MINI }), verb: "open" },
      { issue: async (): Promise<void> => hub.stop({ doorId: DOOR_MINI }), verb: "stop" },
      { issue: async (): Promise<void> => hub.setLockRule({ type: "reset" }, { doorId: DOOR_MINI }), verb: "setLockRule" },
      { issue: async (): Promise<unknown> => hub.lockRule({ doorId: DOOR_MINI }), verb: "lockRule" }
    ];

    for(const command of commands) {

      // eslint-disable-next-line no-await-in-loop
      await assert.rejects(command.issue, ReferenceError, command.verb + " reads the departed record before anything the caller supplied can matter");
    }

    // A caller's own bad argument still comes first of all, ahead of that read: a malformed interval is a TypeError whether or not the record is still there.
    await assert.rejects(async () => hub.setLockRule({ interval: 0.5, type: "custom" }, { doorId: DOOR_MINI }), TypeError);

    assert.equal(fixture.captured.length, 0, "and none of it reached a transport");
  });
});
