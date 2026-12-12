/* Copyright(C) 2019-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * device-hub-routing.test.ts: Tests for the same door commands and the lock-rule read under the routing decision - which path each one takes, what it sends once
 * the decision is made, which commands a client held to one API refuses outright, and how a caller's abort signal reaches the official call - and for the
 * access-method write beside them, official first with its read-back. Every command test asserts the wire shape through an intercepted request rather than
 * through the projection's own return value, so what is being checked is what the controller would actually receive.
 */
import { AccessApiError, AccessCapabilityError, AccessDeclinedError } from "../errors.ts";
import type { AccessOfficialAccessMethods, AccessOfficialDeviceSettings, AccessOfficialDeviceSettingsUpdate } from "../official/devices.ts";
import type { AccessOfficialDoorUnlockOptions, AccessOfficialLockRule } from "../official/spaces.ts";
import { DOORBELL_ID, DOOR_HUB, DOOR_MINI, UAH_ID } from "../protocol/capture.helpers.ts";
import { cameraBootstrap, deviceFixture, intercept } from "./device.helpers.ts";
import { describe, test } from "node:test";
import { expectAt, present, silentLog } from "homebridge-plugin-utils/testing";
import { ACCESS_METHODS } from "../protocol/vocabulary.ts";
import type { AccessApiOverride } from "../client/routing.ts";
import type { AccessBootstrapConfig } from "../types/index.ts";
import { AccessDeviceRegistry } from "./registry.ts";
import type { AccessMethod } from "../protocol/vocabulary.ts";
import type { AccessOfficialCallOptions } from "../official/dispatch.ts";
import { AccessRoutingService } from "../client/routing.ts";
import { accessBootstrap2026Fixture } from "../protocol/topology.fixtures.ts";
import assert from "node:assert/strict";

describe("the hub commands under routing", () => {

  /* What each path puts on the wire, asserted per path. The direct bodies here are the same bytes the direct-path rows above assert, which is the point: routing
   * chooses between two expressions of a command and changes neither of them.
   */
  /* The record shape carries a name of its own so that the factory below still declares its return type on one line - spelling the widened unlock options out
   * inline pushes the annotation past the arrow, which is the linebreak the arrow-linebreak rule refuses.
   */
  interface RoutedOfficialCalls {

    lockRuleReads: { call: AccessOfficialCallOptions | undefined; id: string }[];
    lockRules: { call: AccessOfficialCallOptions | undefined; id: string; rule: unknown }[];
    settingsReads: string[];
    settingsWrites: { id: string; opts: AccessOfficialDeviceSettingsUpdate }[];
    unlocks: { call: AccessOfficialCallOptions | undefined; id: string; opts: AccessOfficialDoorUnlockOptions | undefined }[];
  }

  const officialCalls = (): RoutedOfficialCalls => ({ lockRuleReads: [], lockRules: [], settingsReads: [], settingsWrites: [], unlocks: [] });

  // What the official lock-rule read answers in this fixture: a rule in force, so a read that took the other path cannot satisfy an assertion on it by accident.
  const OFFICIAL_RULE: AccessOfficialLockRule = { "ended_time": 1755300000, "type": "keep_lock" };

  // A device listing every official key the vocabulary's methods span, each switched on.
  const EVERY_METHOD_ON: AccessOfficialAccessMethods = { "bt_button": { enabled: "yes" }, "bt_tap": { enabled: "yes" }, face: { enabled: "yes" },
    nfc: { enabled: "yes" }, "pin_code": { enabled: "yes", "pin_code_shuffle": "no" }, "qr_code": { enabled: "yes" }, "touch_pass": { enabled: "yes" },
    wave: { enabled: "yes" } };

  /* The official settings a device reports and how a write moves them: `listed` is what the device reports, every method enabled unless a test says otherwise,
   * and a write applies to the keys it lists unless `declines` is set, which is the silent decline the read-back exists to catch.
   */
  function routedFixture(options: { bootstrap?: AccessBootstrapConfig; declines?: boolean; listed?: AccessOfficialAccessMethods; override?: AccessApiOverride;
    refuse?: () => Error; } = {}): ReturnType<typeof deviceFixture> & { official: ReturnType<typeof officialCalls> } {

    const fixture = deviceFixture(options.bootstrap ?? accessBootstrap2026Fixture);
    const calls = officialCalls();
    const held: Record<string, object> = structuredClone({ ...(options.listed ?? EVERY_METHOD_ON) });
    const routing = new AccessRoutingService({

      capabilities: { mode: "dual", official: true, override: options.override ?? "auto" },
      log: silentLog(),
      official: {

        devices: {

          fetchSettings: async (id: string): Promise<AccessOfficialDeviceSettings> => {

            calls.settingsReads.push(id);

            return { "access_methods": structuredClone(held), "device_id": id };
          },
          updateSettings: async (id: string, opts: AccessOfficialDeviceSettingsUpdate): Promise<void> => {

            calls.settingsWrites.push({ id, opts });

            for(const key of Object.keys(held)) {

              const value = opts.access_methods[key as keyof AccessOfficialDeviceSettingsUpdate["access_methods"]];

              if((options.declines !== true) && (value !== undefined)) {

                held[key] = { ...held[key], ...value };
              }
            }
          }
        },
        spaces: {

          fetchLockRule: async (id: string, call?: AccessOfficialCallOptions): Promise<AccessOfficialLockRule> => {

            if(options.refuse !== undefined) {

              throw options.refuse();
            }

            calls.lockRuleReads.push({ call, id });

            return OFFICIAL_RULE;
          },
          setLockRule: async (id: string, rule: unknown, call?: AccessOfficialCallOptions): Promise<void> => {

            if(options.refuse !== undefined) {

              throw options.refuse();
            }

            calls.lockRules.push({ call, id, rule });
          },
          unlock: async (id: string, opts?: AccessOfficialDoorUnlockOptions, call?: AccessOfficialCallOptions): Promise<void> => {

            if(options.refuse !== undefined) {

              throw options.refuse();
            }

            calls.unlocks.push({ call, id, opts });
          }
        }
      },
      store: fixture.store
    });

    return { ...fixture, ctx: { ...fixture.ctx, routing }, official: calls,
      registry: new AccessDeviceRegistry({ ...fixture.ctx, routing }) };
  }

  test("sends a plain unlock down the official path, addressed by door", async () => {

    const fixture = routedFixture();
    const hub = present(fixture.registry.hub(UAH_ID), "the hub");

    await hub.unlock();

    assert.deepEqual(fixture.official.unlocks, [{ call: {}, id: DOOR_HUB, opts: {} }]);
    assert.equal(fixture.captured.length, 0, "nothing went out on the direct path");
  });

  test("carries an actor onto the official call", async () => {

    const fixture = routedFixture();
    const hub = present(fixture.registry.hub(UAH_ID), "the hub");

    await hub.unlock({ actor: { id: "a1", name: "Nightly Automation" } });

    assert.deepEqual(fixture.official.unlocks, [{ call: {}, id: DOOR_HUB, opts: { actor: { id: "a1", name: "Nightly Automation" } } }]);
  });

  test("falls back to the direct path's own body when the device sits below the endpoint's firmware floor", async () => {

    /* The floor case end to end: the official path is attempted first, refused for this device, and the direct expression is what the door actually receives -
     * byte for byte the same request the direct-path row above asserts.
     */
    const fixture = routedFixture({ refuse: () => new AccessApiError("too old", { code: "CODE_DEVICE_API_NOT_SUPPORTED" }) });

    intercept(fixture, { method: "PUT", path: "/proxy/access/api/v2/location/" + DOOR_HUB + "/unlock" });

    const hub = present(fixture.registry.hub(UAH_ID), "the hub");

    await hub.unlock();

    assert.deepEqual(fixture.official.unlocks, [], "the official attempt was refused rather than recorded");
    assert.equal(fixture.captured[0]?.method, "PUT");
    assert.equal(fixture.captured[0].path, "/proxy/access/api/v2/location/" + DOOR_HUB + "/unlock");
    assert.equal(String(fixture.captured[0].body), "{}");
  });

  test("routes each lock rule by what its own path can express", async () => {

    const fixture = routedFixture();
    const hub = present(fixture.registry.hub(UAH_ID), "the hub");

    await hub.setLockRule({ interval: 2, type: "custom" });
    await hub.setLockRule({ type: "lock_early" });

    // Both took the official path, addressed by door, with the rule carried through unchanged in each case.
    assert.deepEqual(fixture.official.lockRules,
      [ { call: {}, id: DOOR_HUB, rule: { interval: 2, type: "custom" } }, { call: {}, id: DOOR_HUB, rule: { type: "lock_early" } } ]);
  });

  test("sends the direct lock rule's proven bytes when the official path refuses the device", async () => {

    const fixture = routedFixture({ refuse: () => new AccessApiError("too old", { code: "CODE_DEVICE_API_NOT_SUPPORTED" }) });

    intercept(fixture, { method: "PUT", path: "/proxy/access/api/v2/device/" + UAH_ID + "/lock_rule?get_result=true&location_id=" + DOOR_HUB });

    const hub = present(fixture.registry.hub(UAH_ID), "the hub");

    await hub.setLockRule({ interval: 2, type: "custom" });

    // The direct wire shape is unchanged by routing: the same device-keyed resource and the same body the direct-path rows assert.
    assert.equal(fixture.captured[0]?.path, "/proxy/access/api/v2/device/" + UAH_ID + "/lock_rule?get_result=true&location_id=" + DOOR_HUB);
    assert.equal(String(fixture.captured[0].body), JSON.stringify({ interval: 2, type: "custom" }));
  });

  test("falls back to the direct path for keep_lock and lock_now when the official path refuses the device", async () => {

    const fixture = routedFixture({ refuse: () => new AccessApiError("too old", { code: "CODE_DEVICE_API_NOT_SUPPORTED" }) });
    const path = "/proxy/access/api/v2/device/" + UAH_ID + "/lock_rule?get_result=true&location_id=" + DOOR_HUB;

    intercept(fixture, { method: "PUT", path });
    intercept(fixture, { method: "PUT", path });

    const hub = present(fixture.registry.hub(UAH_ID), "the hub");

    await hub.setLockRule({ type: "keep_lock" });
    await hub.setLockRule({ type: "lock_now" });

    assert.deepEqual(fixture.official.lockRules, [], "the official attempts were refused rather than recorded");
    assert.deepEqual(fixture.captured.map((request) => [ request.path, String(request.body) ]),
      [ [ path, JSON.stringify({ type: "keep_lock" }) ], [ path, JSON.stringify({ type: "lock_now" }) ] ]);
  });

  test("refuses an official-only rule outright when the device is floor-refused and no direct expression exists", async () => {

    const fixture = routedFixture({ refuse: () => new AccessApiError("too old", { code: "CODE_DEVICE_API_NOT_SUPPORTED" }) });
    const hub = present(fixture.registry.hub(UAH_ID), "the hub");

    await assert.rejects(async () => hub.setLockRule({ type: "lock_early" }), AccessCapabilityError);
    assert.equal(fixture.captured.length, 0, "and nothing reached the direct path, which cannot express it");
  });

  test("closes on the direct path even where the official one is preferred", async () => {

    const fixture = routedFixture();

    intercept(fixture, { method: "PUT", path: "/proxy/access/api/v2/location/" + DOOR_HUB + "/unlock?control_cmd=close" });

    const hub = present(fixture.registry.hub(UAH_ID), "the hub");

    await hub.close();

    const captured = expectAt(fixture.captured, 0, "the captured close request");

    assert.ok(captured.path.includes("control_cmd=close"), "the close command names its control verb on the path");
    assert.equal(captured.body, undefined, "and the close command's body-absent shape is untouched by routing");
  });

  test("refuses the direct-only commands outright on a client held to the official API", async () => {

    // The override reaches the projections whole: a command that channel cannot express is refused where it is issued, before the direct transport sees it.
    const fixture = routedFixture({ override: "official-only" });
    const hub = present(fixture.registry.hub(UAH_ID), "the hub");

    const commands: { issue: () => Promise<unknown>; operation: RegExp }[] = [
      { issue: async (): Promise<unknown> => hub.restart(), operation: /a restart for device "Test alias 13"/ },
      { issue: async (): Promise<unknown> => hub.updateDevice({}), operation: /a configuration write for device "Test alias 13"/ }
    ];

    for(const command of commands) {

      // eslint-disable-next-line no-await-in-loop
      await assert.rejects(command.issue, (error: unknown) => {

        assert.ok(error instanceof AccessCapabilityError);
        assert.match(error.message, command.operation, "the message names the operation");
        assert.match(error.message, /held to the official API/, "and the override that left it nowhere to go");

        return true;
      });
    }

    assert.equal(fixture.captured.length, 0, "nothing reached the direct transport");
  });

  test("closes through the official gate control command on a client held away from the direct path", async () => {

    // The override leaves no direct expression, and the published API's own control command is what carries the close instead.
    const fixture = routedFixture({ override: "official-only" });
    const hub = present(fixture.registry.hub(UAH_ID), "the hub");

    await hub.close();

    assert.deepEqual(fixture.official.unlocks, [{ call: {}, id: DOOR_HUB, opts: { controlCmd: "close" } }]);
    assert.equal(fixture.captured.length, 0, "nothing went out on the direct path");
  });

  test("opens and halts a gate with the official control commands first, the direct path untouched", async () => {

    const fixture = routedFixture();
    const hub = present(fixture.registry.hub(UAH_ID), "the hub");

    await hub.open();
    await hub.stop();

    assert.deepEqual(fixture.official.unlocks, [ { call: {}, id: DOOR_HUB, opts: { controlCmd: "open" } }, { call: {}, id: DOOR_HUB, opts: { controlCmd: "stop" } } ]);
    assert.equal(fixture.captured.length, 0, "the official path carried each, so nothing went out on the direct path");
  });

  test("carries an entry direction onto the official call", async () => {

    const fixture = routedFixture();
    const hub = present(fixture.registry.hub(UAH_ID), "the hub");

    await hub.unlock({ entryMethod: "out" });

    assert.deepEqual(fixture.official.unlocks, [{ call: {}, id: DOOR_HUB, opts: { entryMethod: "out" } }]);
    assert.equal(fixture.captured.length, 0, "the official path carried it, so nothing went out on the direct path");
  });

  test("falls back to the direct open, stop and entry-direction unlock, each with its own parameter and no body, when the official path refuses the device", async () => {

    // The floor case for each new direct expression: the official attempt is refused for this device, and the door receives the web interface's own request.
    const fixture = routedFixture({ refuse: () => new AccessApiError("not a gate", { code: "CODE_DEVICE_API_NOT_SUPPORTED" }) });
    const paths = [ "control_cmd=open", "control_cmd=stop", "entry_method=in" ].map((query) => "/proxy/access/api/v2/location/" + DOOR_HUB + "/unlock?" + query);

    for(const path of paths) {

      intercept(fixture, { method: "PUT", path });
    }

    const hub = present(fixture.registry.hub(UAH_ID), "the hub");

    await hub.open();
    await hub.stop();
    await hub.unlock({ entryMethod: "in" });

    assert.deepEqual(fixture.official.unlocks, [], "each official attempt was refused rather than recorded");
    assert.deepEqual(fixture.captured.map((request) => [ request.method, request.path, request.body ]), paths.map((path) => [ "PUT", path, undefined ]));
  });

  test("validates a custom interval before routing decides anything", async () => {

    // The caller's own bad argument is caught ahead of the routing decision, so a malformed rule reaches neither path.
    const fixture = routedFixture();
    const hub = present(fixture.registry.hub(UAH_ID), "the hub");

    await assert.rejects(async () => hub.setLockRule({ interval: 0.5, type: "custom" }), TypeError);

    assert.deepEqual(fixture.official.lockRules, []);
    assert.equal(fixture.captured.length, 0);
  });

  test("carries a named door onto the official call beside an actor and an entry direction", async () => {

    /* All three options travel on one unlock: the target is the door the call addresses, while the other two travel in the payload beside it. A change that
     * threaded one of them through at the cost of another shows here rather than in the rows that exercise each alone.
     */
    const fixture = routedFixture();
    const hub = present(fixture.registry.hub(UAH_ID), "the hub");

    assert.notEqual(DOOR_MINI, hub.doorId, "the target names a different door from the one this handle resolves for itself");
    await hub.unlock({ actor: { id: "a1", name: "Nightly Automation" }, doorId: DOOR_MINI, entryMethod: "out" });

    assert.deepEqual(fixture.official.unlocks,
      [{ call: {}, id: DOOR_MINI, opts: { actor: { id: "a1", name: "Nightly Automation" }, entryMethod: "out" } }]);
    assert.equal(fixture.captured.length, 0, "nothing went out on the direct path");
  });

  test("closes a named door through the official gate control command on a client with no direct path", async () => {

    const fixture = routedFixture({ override: "official-only" });
    const hub = present(fixture.registry.hub(UAH_ID), "the hub");

    assert.notEqual(DOOR_MINI, hub.doorId, "the target names a different door from the one this handle resolves for itself");
    await hub.close({ doorId: DOOR_MINI });

    assert.deepEqual(fixture.official.unlocks, [{ call: {}, id: DOOR_MINI, opts: { controlCmd: "close" } }]);
    assert.equal(fixture.captured.length, 0, "nothing went out on the direct path");
  });

  test("halts a named door's gate with the stop control command", async () => {

    const fixture = routedFixture();
    const hub = present(fixture.registry.hub(UAH_ID), "the hub");

    assert.notEqual(DOOR_MINI, hub.doorId, "the target names a different door from the one this handle resolves for itself");
    await hub.stop({ doorId: DOOR_MINI });

    assert.deepEqual(fixture.official.unlocks, [{ call: {}, id: DOOR_MINI, opts: { controlCmd: "stop" } }]);
    assert.equal(fixture.captured.length, 0, "the official path carried it, so nothing went out on the direct path");
  });

  test("puts a lock rule aimed at another door on the official path alone, whichever verb it is", async () => {

    /* The direct rule resource addresses the device rather than the door, so a rule naming a different door has no direct expression even when its verb is one
     * the direct endpoint speaks. Both rules here take the official path, addressed by the door the caller named.
     */
    const fixture = routedFixture();
    const hub = present(fixture.registry.hub(UAH_ID), "the hub");

    assert.notEqual(DOOR_MINI, hub.doorId, "the target names a different door from the one this handle resolves for itself");

    await hub.setLockRule({ interval: 2, type: "custom" }, { doorId: DOOR_MINI });
    await hub.setLockRule({ type: "lock_early" }, { doorId: DOOR_MINI });

    assert.deepEqual(fixture.official.lockRules,
      [ { call: {}, id: DOOR_MINI, rule: { interval: 2, type: "custom" } }, { call: {}, id: DOOR_MINI, rule: { type: "lock_early" } } ]);
    assert.equal(fixture.captured.length, 0, "and the device-keyed direct resource was never reached");
  });

  describe("the lock-rule read", () => {

    test("reads the rule on the official path, addressed by door, and answers with what that path read", async () => {

      const fixture = routedFixture();
      const hub = present(fixture.registry.hub(UAH_ID), "the hub");

      assert.deepEqual(await hub.lockRule(), OFFICIAL_RULE);
      assert.deepEqual(await hub.lockRule({ doorId: DOOR_MINI }), OFFICIAL_RULE);

      assert.deepEqual(fixture.official.lockRuleReads, [ { call: {}, id: DOOR_HUB }, { call: {}, id: DOOR_MINI } ]);
      assert.equal(fixture.captured.length, 0, "nothing went out on the direct path");
    });

    test("falls back to the device's own resource when the official path refuses the device", async () => {

      const fixture = routedFixture({ refuse: () => new AccessApiError("too old", { code: "CODE_DEVICE_API_NOT_SUPPORTED" }) });

      intercept(fixture, { body: JSON.stringify({ "code": 1, "codeS": "SUCCESS", "data": { "end_time_interval": 0, "type": "" }, "msg": "success" }), method: "GET",
        path: "/proxy/access/api/v2/device/" + UAH_ID + "/lock?location_id=" + DOOR_HUB });

      assert.deepEqual(await present(fixture.registry.hub(UAH_ID), "the hub").lockRule(), { "ended_time": 0, "type": "" });
      assert.deepEqual(fixture.official.lockRuleReads, [], "the official attempt was refused rather than recorded");
      assert.equal(expectAt(fixture.captured, 0, "the direct read").path, "/proxy/access/api/v2/device/" + UAH_ID + "/lock?location_id=" + DOOR_HUB);
    });

    test("reads through the device's own resource alone on a client held to the direct API", async () => {

      const fixture = routedFixture({ override: "direct-only" });

      intercept(fixture, { body: JSON.stringify({ "code": 1, "codeS": "SUCCESS", "data": { "end_time_interval": 0, "type": "" }, "msg": "success" }), method: "GET",
        path: "/proxy/access/api/v2/device/" + UAH_ID + "/lock?location_id=" + DOOR_HUB });

      await present(fixture.registry.hub(UAH_ID), "the hub").lockRule();

      assert.deepEqual(fixture.official.lockRuleReads, [], "a client held to the direct API never reaches for the official one");
      assert.equal(fixture.captured.length, 1);
    });

    test("threads the caller's signal through the official read", async () => {

      const fixture = routedFixture();
      const controller = new AbortController();

      await present(fixture.registry.hub(UAH_ID), "the hub").lockRule({ signal: controller.signal });

      assert.equal(fixture.official.lockRuleReads[0]?.call?.signal, controller.signal, "and the official call holds the caller's own signal");
    });
  });

  describe("the access-method write", () => {

    test("writes each name's official keys and nothing else, reads the settings back, and leaves the direct path alone while the method holds", async () => {

      // The vocabulary's official column restated by hand, so the table and the request it produces are checked against each other rather than against themselves.
      const officialKeys: Record<AccessMethod, string[]> = { face: ["face"], mobile: [ "bt_button", "bt_tap" ], nfc: ["nfc"], pin: ["pin_code"],
        qr: ["qr_code"], touchPass: ["touch_pass"], wave: ["wave"] };

      for(const method of ACCESS_METHODS) {

        const fixture = routedFixture();

        // eslint-disable-next-line no-await-in-loop
        await present(fixture.registry.device(UAH_ID), "the hub").setAccessMethod(method, false);

        assert.deepEqual(fixture.official.settingsWrites, [{ id: UAH_ID, opts: { "access_methods": Object.fromEntries(officialKeys[method].map((key) => [ key,
          { enabled: "no" } ])) } }], method + " writes its own official keys");
        assert.deepEqual(fixture.official.settingsReads, [UAH_ID], method + " was read back");
        assert.equal(fixture.captured.length, 0, method + " held, so nothing went out on the direct path");
      }
    });

    test("takes a camera-class record to the camera keys once its official settings do not list the method", async () => {

      /* A dual client's camera end to end: the official write goes first, the read-back does not list the method, and the direct write is the camera configuration
       * endpoint's own Bluetooth family - bt, bt_button and bt_tap - rather than the bt_button key alone that every other device takes.
       */
      const fixture = routedFixture({ bootstrap: cameraBootstrap(), listed: {} });

      intercept(fixture, { method: "PUT", path: "/proxy/access/api/v2/device/" + DOORBELL_ID + "/configs?is_camera=true" });

      await present(fixture.registry.device(DOORBELL_ID), "the camera-class reader").setAccessMethod("mobile", true);

      assert.deepEqual(fixture.official.settingsWrites,
        [{ id: DOORBELL_ID, opts: { "access_methods": { "bt_button": { enabled: "yes" }, "bt_tap": { enabled: "yes" } } } }]);
      assert.deepEqual(fixture.official.settingsReads, [DOORBELL_ID], "the official path was tried first");

      const captured = expectAt(fixture.captured, 0, "the direct write");

      assert.equal(captured.path, "/proxy/access/api/v2/device/" + DOORBELL_ID + "/configs?is_camera=true");
      assert.equal(captured.body, "[{\"key\":\"bt\",\"tag\":\"open_door_mode\",\"value\":\"yes\"},{\"key\":\"bt_button\",\"tag\":\"open_door_mode\",\"value\":\"yes\"}," +
        "{\"key\":\"bt_tap\",\"tag\":\"open_door_mode\",\"value\":\"yes\"}]");
    });

    test("reads its verdict off the read-back: a held method completes, an unlisted one goes direct, and the other state is the controller's decline", async () => {

      const held = routedFixture();

      await present(held.registry.device(UAH_ID), "the hub").setAccessMethod("nfc", false);

      assert.equal(held.captured.length, 0, "a held method completes on the official path");

      const unlisted = routedFixture({ listed: {} });

      intercept(unlisted, { method: "PUT", path: "/proxy/access/api/v2/device/" + UAH_ID + "/settings" });

      await present(unlisted.registry.device(UAH_ID), "the hub").setAccessMethod("nfc", false);

      assert.equal(expectAt(unlisted.captured, 0, "the direct write").body, "[{\"key\":\"nfc\",\"tag\":\"open_door_mode\",\"value\":\"no\"}]",
        "an unlisted method goes to the direct path");

      const declined = routedFixture({ declines: true });

      await assert.rejects(async () => present(declined.registry.device(UAH_ID), "the hub").setAccessMethod("nfc", false), (error: unknown) => {

        assert.ok(error instanceof AccessDeclinedError);
        assert.equal(error.message, "The UniFi Access controller declined to disable the nfc access method for device \"Test alias 13\": the settings write answered " +
          "success, and the method still reads enabled.", "the message names the method and the device by its display name");
        assert.equal(error.method, "nfc");
        assert.equal(error.reported, true);

        return true;
      });

      assert.equal(declined.captured.length, 0, "and a decline is final, with no direct attempt");
    });

    test("switches through the official path alone on a client held to it, and through the direct path alone on one held to that", async () => {

      const officialOnly = routedFixture({ override: "official-only" });

      await present(officialOnly.registry.device(UAH_ID), "the hub").setAccessMethod("pin", true);

      assert.deepEqual(officialOnly.official.settingsWrites, [{ id: UAH_ID, opts: { "access_methods": { "pin_code": { enabled: "yes" } } } }]);
      assert.equal(officialOnly.captured.length, 0, "nothing went out on the direct path");

      const directOnly = routedFixture({ override: "direct-only" });

      intercept(directOnly, { method: "PUT", path: "/proxy/access/api/v2/device/" + UAH_ID + "/settings" });

      await present(directOnly.registry.device(UAH_ID), "the hub").setAccessMethod("pin", true);

      assert.deepEqual(directOnly.official.settingsWrites, [], "a client held to the direct API never reaches for the official one");
      assert.equal(expectAt(directOnly.captured, 0, "the direct write").body, "[{\"key\":\"pin_code\",\"tag\":\"open_door_mode\",\"value\":\"yes\"}]");
    });
  });

  describe("the caller's abort signal", () => {

    test("threads the caller's signal through the official unlock", async () => {

      const fixture = routedFixture();
      const hub = present(fixture.registry.hub(UAH_ID), "the hub");
      const controller = new AbortController();

      await hub.unlock({ signal: controller.signal });

      assert.deepEqual(fixture.official.unlocks, [{ call: { signal: controller.signal }, id: DOOR_HUB, opts: {} }]);
      assert.equal(fixture.captured.length, 0, "nothing went out on the direct path");

      // Two unaborted signals compare equal under deepEqual, so the identity check is what rules out a stand-in minted somewhere along the way.
      assert.equal(fixture.official.unlocks[0]?.call.signal, controller.signal, "and the official call holds the caller's own signal");
    });

    test("threads the caller's signal through a gate stop", async () => {

      const fixture = routedFixture();
      const hub = present(fixture.registry.hub(UAH_ID), "the hub");
      const controller = new AbortController();

      await hub.stop({ signal: controller.signal });

      assert.deepEqual(fixture.official.unlocks, [{ call: { signal: controller.signal }, id: DOOR_HUB, opts: { controlCmd: "stop" } }]);
      assert.equal(fixture.official.unlocks[0]?.call.signal, controller.signal, "and the official call holds the caller's own signal");
    });
  });
});
