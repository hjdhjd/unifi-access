/* Copyright(C) 2019-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * client.test.ts: Tests for AccessClient.connect() - the atomic connect sequence, the single-flight document fetch every path shares, the projection surface over a
 * real controller document, the typed error for each failure stage, the diagnostics the client publishes, and clean teardown. Driven against a mocked controller
 * and an injected notification socket, so the whole composition runs without a live controller.
 */
import { AccessAbortedError, AccessApiError, AccessBootstrapError, AccessNetworkError, AccessProtocolError } from "../errors.ts";
import type { AccessConnectionTransitionPayload, AccessStoreDispatchPayload } from "../diagnostics.ts";
import { CONTROLLER_PATH, DASHBOARD_PATH, HOST, LOGIN_PATH, SELF_PATH, TOPOLOGY_PATH, dashboardBody, dashboardLocation, mockController } from "./client-modes.helpers.ts";
import { DOOR_HUB, DOOR_MINI, DOOR_ULTRA, READER_ID, UAH_ID, findPacket } from "../protocol/capture.helpers.ts";
import type { Interceptable, MockAgent } from "undici";
import { TestClock, capturingLog, expectAt, present, settle, settleUntil, silentLog } from "homebridge-plugin-utils/testing";
import { accessBootstrap2026Fixture, accessControllerInfoFixture } from "../protocol/topology.fixtures.ts";
import { describe, test } from "node:test";
import { ACCESS_API_ERROR_LIMIT } from "../settings.ts";
import { AccessClient } from "./client.ts";
import type { AccessDeviceContext } from "../devices/context.ts";
import type { AccessEventPacket } from "../types/index.ts";
import type { AccessLogging } from "../logging.ts";
import type { AccessWireEvent } from "../protocol/events.ts";
import { FakeWebSocket } from "../transport/events-stream.helpers.ts";
import assert from "node:assert/strict";
import { channels } from "../diagnostics.ts";
import { heldReply } from "../transport/mock-controller.helpers.ts";
import { subscribeTo } from "../testing.helpers.ts";

// The controller wraps every REST result in an envelope, and the two documents sit in it differently: the controller's own information is the payload itself, while
// the topology arrives as a single-element collection. Both unwraps are what connect has to get right.
const controllerBody = (uptime?: number): string => JSON.stringify({ code: 200, codeS: "SUCCESS",
  data: (uptime === undefined) ? accessControllerInfoFixture : { ...accessControllerInfoFixture, host: { ...accessControllerInfoFixture.host, uptime } },
  error: "", msg: "" });
const topologyBody = (documents: unknown[] = [accessBootstrap2026Fixture]): string => JSON.stringify({ code: 200, codeS: "SUCCESS", data: documents,
  error: "", msg: "" });

/* A topology document the reducer cannot fold: its first floor leads with a null door, which the floor walk cannot destructure. The fetch accepts it, because it
 * reads nothing deeper than the collection's first element, so the throw comes from applying the document rather than from reading it.
 */
const poisonedTopology = (): unknown => {

  const document = JSON.parse(JSON.stringify(accessBootstrap2026Fixture)) as { floors: { doors: unknown[] }[] };

  expectAt(document.floors, 0, "the first floor").doors.unshift(null);

  return document;
};

/* Two envelopes a bootstrap read can meet inside a 200. The first is the refusal a door hub answered a close command with on 2026-09-16, carried verbatim, standing
 * here for the controller declining to hand a document over; the second reports success and then carries no document at all.
 */
const REFUSAL_BODY = JSON.stringify({ "cloud_code": "", "code": -3, "codeS": "CODE_SYSTEM_ERROR", "error": "CODE[-3];Mesg:;CauseBy:",
  "msg": "Server system error. " });
const DOCUMENTLESS_BODY = JSON.stringify({ "code": 1, "codeS": "SUCCESS", "msg": "success" });

// The account record the privilege check reads, with the grant that marks an administrator.
const selfBody = (admin: boolean): string => JSON.stringify({ scopes: admin ? [ "edit:access.device", "view:access.device" ] : ["view:access.device"] });

// Stub a successful UniFi OS sign-in on the pool: the controller root answering with a CSRF token, then the login that carries it.
function interceptLogin(pool: Interceptable): void {

  pool.intercept({ method: "GET", path: "/" }).reply(200, "", { headers: { "x-csrf-token": "csrf0" } });
  pool.intercept({ method: "POST", path: LOGIN_PATH }).reply(200, "", { headers: { "set-cookie": "TOKEN=abc", "x-csrf-token": "csrf1" } });
}

// The documents one connect or refresh pass fetches, plus the privilege check that follows a connect. The dashboard answers the shared rig's default, stating no
// door, unless a row hands in the locations it means.
function interceptPass(pool: Interceptable, options: { admin?: boolean; dashboard?: readonly object[]; topology?: unknown[] } = {}): void {

  pool.intercept({ method: "GET", path: CONTROLLER_PATH }).reply(200, controllerBody());
  pool.intercept({ method: "GET", path: TOPOLOGY_PATH }).reply(200, topologyBody(options.topology));
  pool.intercept({ method: "GET", path: DASHBOARD_PATH }).reply(200, dashboardBody(options.dashboard));
  pool.intercept({ method: "GET", path: SELF_PATH }).reply(200, selfBody(options.admin ?? true));
}

// Connect with the test defaults: the mocked dispatcher, an injected socket that opens on its own so the atomic connect completes, the refresh failsafe disabled,
// and a silent logger.
function connect(agent: MockAgent, options: { clock?: TestClock; refreshIntervalMs?: number | false } = {}): Promise<AccessClient> {

  return AccessClient.connect({ dispatcher: agent, host: HOST, log: silentLog(), password: "p",
    refreshIntervalMs: options.refreshIntervalMs ?? false, username: "u", webSocket: () => new FakeWebSocket(),
    ...((options.clock !== undefined) && { clock: options.clock }) });
}

// What a capturing connect hands back: the client, and the notification socket its factory built.
interface CapturedConnect {

  client: AccessClient;
  ws: FakeWebSocket;
}

// Connect while capturing the notification socket the factory builds, so a test can drive realtime frames into the live client. A test that reads what the client
// logged hands its own logger in, and one that reads what the connect signal governs hands its signal in.
async function connectCapturing(agent: MockAgent, options: { clock?: TestClock; log?: AccessLogging; refreshIntervalMs?: number | false;
  signal?: AbortSignal; } = {}): Promise<CapturedConnect> {

  let ws: Nullable<FakeWebSocket> = null;
  const client = await AccessClient.connect({ dispatcher: agent, host: HOST, log: options.log ?? silentLog(), password: "p",
    refreshIntervalMs: options.refreshIntervalMs ?? false, username: "u", webSocket: () => (ws = new FakeWebSocket()),
    ...((options.clock !== undefined) && { clock: options.clock }), ...((options.signal !== undefined) && { signal: options.signal }) });

  assert.ok(ws, "the notification socket factory must have been invoked during connect");

  return { client, ws };
}

// A device-update frame, as the controller frames one. The wire's own key names and ordering are preserved, because what these tests drive has to be what the
// controller actually sends.
function deviceFrame(id: string, payload: Record<string, unknown> = {}): string {

  return JSON.stringify({

    "data": { "unique_id": id, ...payload },
    "event": "access.data.device.update",
    "event_object_id": id,
    "receiver_id": "",
    "save_to_history": false
  });
}

// A frame carrying a notification the library deliberately does not model, for the raw rail.
function unmodeledFrame(): string {

  return JSON.stringify({

    "data": { "top_log_count": 1 },
    "event": "access.base.info",
    "event_object_id": "00000000-0000-4000-8000-000000000001",
    "receiver_id": "",
    "save_to_history": false
  });
}

// A door-state frame, as the controller frames one, so a test can drive the door-state path end to end through the real decode.
function doorStateFrame(locationId: string, lock: string): string {

  return JSON.stringify({

    "data": { "id": UAH_ID, "location_states": [{ "dps": "close", "dps_connected": true, "emergency": { "hardware": "none", "software": "none" },
      "is_unavailable": false, "location_id": locationId, "lock": lock }] },
    "event": "access.data.v2.device.update",
    "event_object_id": "00000000-0000-4000-8000-000000000000",
    "meta": { "all_field": false, "id": UAH_ID, "object_type": "device", "source": "", "target_field": ["location_states"] },
    "receiver_id": "",
    "save_to_history": false
  });
}

type Nullable<T> = T | null;

describe("AccessClient.connect", () => {

  describe("the connect sequence", () => {

    test("returns a ready client whose projections reflect both documents", async () => {

      const { agent, pool } = mockController();

      interceptLogin(pool);
      interceptPass(pool);

      await using client = await connect(agent);

      // The topology document reached the state model, unwrapped from its single-element collection.
      assert.equal(client.state.snapshot().devices.size, 5);
      assert.equal(client.device(UAH_ID)?.name, "Test alias 13");
      assert.equal(client.device("no-such-device"), undefined);

      // And the controller's own document reached it too, unwrapped from the envelope's payload.
      assert.equal(client.controllerName, "host-2.test.local");
      assert.equal(client.controllerInfo?.host.uptime, accessControllerInfoFixture.host.uptime);

      // The privilege check ran as part of connect, so a consumer reading it at return gets an answer rather than "not yet determined".
      assert.equal(client.isAdmin, true);
    });

    test("exposes every projection view and the escape hatch", async () => {

      const { agent, pool } = mockController();

      interceptLogin(pool);
      interceptPass(pool);

      await using client = await connect(agent);

      assert.equal(client.devices.length, 5);
      assert.equal(client.hubs.length, 3);
      assert.deepEqual(client.accessPoints, [], "the 2026 topology carries no Enterprise Access Hub to expand");
      assert.equal(client.hub(UAH_ID)?.id, UAH_ID);
      assert.equal(client.accessPoint("no-such-port"), undefined);
      assert.equal(client.doorStates.size, 3, "every door the topology's own hardware establishes something about carries an entry from the connect seed");
      assert.ok(client.transport, "the transport escape hatch is exposed");
      assert.ok(client.connection.isHealthy, "the connection reports healthy once the connect completes");
    });

    test("wires the notification socket with the session cookie and nothing else", async () => {

      /* The stream's own suite proves that whatever closure it is handed becomes the upgrade's headers. This proves what the composition root hands it, which is a
       * separate question with a tempting wrong answer: the authenticated session's full header set is right there, and wiring it would add the CSRF token to
       * every notification connection this library opens. An exact comparison is the only shape of assertion that catches that.
       */
      const { agent, pool } = mockController();

      interceptLogin(pool);
      interceptPass(pool);

      let captured: Record<string, string> = {};

      await using client = await AccessClient.connect({ dispatcher: agent, host: HOST, log: silentLog(), password: "p", refreshIntervalMs: false, username: "u",
        webSocket: (_target, headers) => {

          captured = headers;

          return new FakeWebSocket();
        } });

      assert.ok(client.connection.isHealthy, "the connection reports healthy once the connect completes");

      // The login interception answers with this cookie, so the value here is the one the session really holds rather than one the test asserted into place.
      assert.deepEqual(captured, { Cookie: "TOKEN=abc" });
    });

    test("a non-administrator session reads its verdict honestly", async () => {

      const { agent, pool } = mockController();

      interceptLogin(pool);
      interceptPass(pool, { admin: false });

      await using client = await connect(agent);

      assert.equal(client.isAdmin, false);
    });

    test("a privilege check the controller refuses leaves the verdict undetermined without failing the connect", async () => {

      const { agent, pool } = mockController();

      interceptLogin(pool);
      pool.intercept({ method: "GET", path: CONTROLLER_PATH }).reply(200, controllerBody());
      pool.intercept({ method: "GET", path: TOPOLOGY_PATH }).reply(200, topologyBody());
      pool.intercept({ method: "GET", path: DASHBOARD_PATH }).reply(200, dashboardBody());
      pool.intercept({ method: "GET", path: SELF_PATH }).reply(401, "unauthorized");

      await using client = await connect(agent);

      // Not learning whether the account is privileged is different from learning that it is not, so the verdict stays undetermined and the client is still usable.
      assert.equal(client.isAdmin, null);
      assert.equal(client.controllerName, "host-2.test.local");
    });

    test("a connect signal aborted after the connect resolves leaves the realtime channel open and the connection healthy", async () => {

      const { agent, pool } = mockController();
      const controller = new AbortController();

      interceptLogin(pool);
      interceptPass(pool);

      const captured = await connectCapturing(agent, { signal: controller.signal });

      await using client = captured.client;
      const { ws } = captured;

      /* The signal cancels the initial connect and nothing after it. The monitor hears only the stream's fault rail, which a caller's cancel never reaches, so a
       * stream that obeyed the signal past its open would end the realtime channel with no recovery to bring it back, while the connection still read healthy.
       */
      controller.abort();
      await settle();

      ws.emitMessage(deviceFrame(UAH_ID, { "alias": "Still live" }));

      assert.equal(ws.closeRequested, false, "the notification socket is not asked to close");
      assert.equal(client.device(UAH_ID)?.name, "Still live", "the realtime channel still carries frames into the state model");
      assert.equal(client.connection.state, "healthy");
    });
  });

  describe("failures are typed and leave no client behind", () => {

    test("bad credentials reject with the authentication error", async () => {

      const { agent, pool } = mockController();

      // The controller root answers without a CSRF token and the one login is refused, so the sign-in fails as bad credentials.
      pool.intercept({ method: "GET", path: "/" }).reply(200, "");
      pool.intercept({ method: "POST", path: LOGIN_PATH }).reply(401, "bad");

      // A credential-only connect can only have been refused its credentials.
      await assert.rejects(connect(agent), { identity: "credentials", name: "AccessAuthError" });
      agent.assertNoPendingInterceptors();
    });

    test("a refused document fetch rejects at the fetch stage", async () => {

      const { agent, pool } = mockController();

      interceptLogin(pool);
      pool.intercept({ method: "GET", path: CONTROLLER_PATH }).reply(200, controllerBody());
      pool.intercept({ method: "GET", path: TOPOLOGY_PATH }).reply(500, "boom");

      await assert.rejects(connect(agent), { name: "AccessBootstrapError", stage: "fetch" });
    });

    test("a topology collection with no document rejects at the parse stage", async () => {

      const { agent, pool } = mockController();

      interceptLogin(pool);
      pool.intercept({ method: "GET", path: CONTROLLER_PATH }).reply(200, controllerBody());

      // The endpoint answers with an empty collection. Taking that as an empty topology would silently model a controller with no doors at all, so it is a parse
      // failure instead.
      pool.intercept({ method: "GET", path: TOPOLOGY_PATH }).reply(200, topologyBody([]));

      await assert.rejects(connect(agent), { name: "AccessBootstrapError", stage: "parse" });
    });

    test("a body that will not parse rejects at the parse stage", async () => {

      const { agent, pool } = mockController();

      interceptLogin(pool);
      pool.intercept({ method: "GET", path: CONTROLLER_PATH }).reply(200, controllerBody());
      pool.intercept({ method: "GET", path: TOPOLOGY_PATH }).reply(200, "not-json{");

      await assert.rejects(connect(agent), { name: "AccessBootstrapError", stage: "parse" });
    });

    test("a document read the controller refuses inside a 200 rejects at the fetch stage, with the refusal as the cause", async () => {

      const { agent, pool } = mockController();

      /* A refusal in the envelope is the controller declining to hand the document over, which is the same event as the non-2xx the fetch stage already reports -
       * so it classifies there rather than as a document that arrived and could not be read. The controller's own code travels one link down the chain.
       */
      interceptLogin(pool);
      pool.intercept({ method: "GET", path: CONTROLLER_PATH }).reply(200, REFUSAL_BODY);
      pool.intercept({ method: "GET", path: TOPOLOGY_PATH }).reply(200, topologyBody());

      await assert.rejects(connect(agent), (error: unknown) => {

        assert.ok(error instanceof AccessBootstrapError);
        assert.equal(error.stage, "fetch");
        assert.ok(error.cause instanceof AccessApiError, "the controller's refusal is the cause rather than a message this layer composed");
        assert.equal(error.cause.code, "CODE_SYSTEM_ERROR");

        return true;
      });
    });

    test("a refused topology read rejects at the fetch stage exactly as a refused controller read does", async () => {

      const { agent, pool } = mockController();

      // The pair is read by one rule, so which of the two documents the controller declined does not change how the failure reports.
      interceptLogin(pool);
      pool.intercept({ method: "GET", path: CONTROLLER_PATH }).reply(200, controllerBody());
      pool.intercept({ method: "GET", path: TOPOLOGY_PATH }).reply(200, REFUSAL_BODY);

      await assert.rejects(connect(agent), (error: unknown) => {

        assert.ok(error instanceof AccessBootstrapError);
        assert.equal(error.stage, "fetch");
        assert.ok(error.cause instanceof AccessApiError, "the controller's refusal is the cause");
        assert.equal(error.cause.code, "CODE_SYSTEM_ERROR");

        return true;
      });
    });

    test("a 200 carrying a document that is not an envelope rejects at the parse stage", async () => {

      const { agent, pool } = mockController();

      // The other polarity of the read: a body that parses but reports no verdict at all is the document arriving and not being the document.
      interceptLogin(pool);
      pool.intercept({ method: "GET", path: CONTROLLER_PATH }).reply(200, "{}");
      pool.intercept({ method: "GET", path: TOPOLOGY_PATH }).reply(200, topologyBody());

      await assert.rejects(connect(agent), (error: unknown) => {

        assert.ok(error instanceof AccessBootstrapError);
        assert.equal(error.stage, "parse");
        assert.ok(error.cause instanceof AccessProtocolError, "a body that is not an envelope surfaces as the protocol error the reader raised");

        return true;
      });
    });

    test("a success envelope carrying no document rejects at the parse stage, for either document", async () => {

      const first = mockController();

      /* The controller reported success and then sent nothing to read. Taking that as a document would hand the store an undefined controller record, which is the
       * silence this presence test exists to end - and it reads the same way whichever of the two documents came back empty.
       */
      interceptLogin(first.pool);
      first.pool.intercept({ method: "GET", path: CONTROLLER_PATH }).reply(200, DOCUMENTLESS_BODY);
      first.pool.intercept({ method: "GET", path: TOPOLOGY_PATH }).reply(200, topologyBody());

      await assert.rejects(connect(first.agent), (error: unknown) => {

        assert.ok(error instanceof AccessBootstrapError);
        assert.equal(error.stage, "parse");
        assert.ok(error.cause instanceof TypeError, "the absent controller document surfaces as the presence test's own refusal");

        return true;
      });

      const second = mockController();

      interceptLogin(second.pool);
      second.pool.intercept({ method: "GET", path: CONTROLLER_PATH }).reply(200, controllerBody());
      second.pool.intercept({ method: "GET", path: TOPOLOGY_PATH }).reply(200, DOCUMENTLESS_BODY);

      await assert.rejects(connect(second.agent), (error: unknown) => {

        assert.ok(error instanceof AccessBootstrapError);
        assert.equal(error.stage, "parse");
        assert.ok(error.cause instanceof TypeError, "the absent topology document surfaces the same way");

        return true;
      });
    });

    test("a notification socket that never opens rejects with AccessNetworkError", async () => {

      const { agent, pool } = mockController();

      interceptLogin(pool);
      interceptPass(pool);

      await assert.rejects(AccessClient.connect({ dispatcher: agent, host: HOST, log: silentLog(), password: "p", refreshIntervalMs: false, username: "u",
        webSocket: () => {

          const ws = new FakeWebSocket({ autoOpen: false });

          queueMicrotask(() => ws.emitClose(1006, "connection refused"));

          return ws;
        } }), AccessNetworkError);
    });

    test("a topology document the store cannot apply rejects at the apply stage and stops the refresh failsafe it started", async () => {

      const { agent, pool } = mockController();
      const clock = new TestClock();

      /* The store and its failsafe exist by the time the document is applied, so the throw is what proves the seed runs under the connect's teardown. Every response
       * persists, so a refresh pass that survived the rejection would be served rather than failing for want of an interceptor, which is what makes the count below
       * a real measurement.
       */
      const poisoned = poisonedTopology();
      let topologyRequests = 0;

      interceptLogin(pool);
      pool.intercept({ method: "GET", path: CONTROLLER_PATH }).reply(200, () => controllerBody()).persist();
      pool.intercept({ method: "GET", path: TOPOLOGY_PATH }).reply(200, () => {

        topologyRequests++;

        return topologyBody([poisoned]);
      }).persist();
      pool.intercept({ method: "GET", path: DASHBOARD_PATH }).reply(200, () => dashboardBody()).persist();

      await assert.rejects(connect(agent, { clock, refreshIntervalMs: 1000 }), (error: unknown) => {

        assert.ok(error instanceof AccessBootstrapError);
        assert.equal(error.stage, "apply");
        assert.ok(error.cause instanceof TypeError, "the reducer's own throw is the cause rather than a message this layer composed");

        return true;
      });
      assert.equal(topologyRequests, 1, "the connect read the topology once");

      clock.advance(5000);
      await settle();

      assert.equal(topologyRequests, 1, "the failsafe was disposed with the store, so no refresh pass followed the rejection");
    });
  });

  describe("the single-flight document fetch", () => {

    test("two overlapping passes share one fetch rather than issuing two", async () => {

      const { agent, pool } = mockController();
      const clock = new TestClock();

      interceptLogin(pool);
      interceptPass(pool);

      /* The controller document is held on a gate this test releases, so the first pass is provably still in flight when the second reaches for the pair - a
       * real-time delay makes that ordering a race against the machine's load, and it was lost once under a concurrent suite run. Every response persists, so a
       * second fetch would be served rather than failing for want of an interceptor, which is what makes the count below a real measurement rather than an
       * artifact of the mock.
       */
      const release = Promise.withResolvers<undefined>();

      pool.intercept({ method: "GET", path: CONTROLLER_PATH }).reply(async () => {

        await release.promise;

        return { data: controllerBody(), statusCode: 200 };
      }).persist();
      pool.intercept({ method: "GET", path: TOPOLOGY_PATH }).reply(200, () => topologyBody()).persist();
      pool.intercept({ method: "GET", path: DASHBOARD_PATH }).reply(200, () => dashboardBody()).persist();
      pool.intercept({ method: "GET", path: SELF_PATH }).reply(200, () => selfBody(true)).persist();

      const captured = await connectCapturing(agent, { clock, refreshIntervalMs: 1000 });

      await using client = captured.client;
      const { ws } = captured;

      /* Count the controller-information requests as they are dispatched rather than as they are answered, which is what lets a request still in flight be counted
       * at all. Only the document fetch asks for that endpoint - the reachability probe asks for the topology - so it is what cleanly tells one shared fetch from
       * two. The connection's edges are read from the same diagnostics surface, because the reconnecting edge is what marks recovery reaching for the pair.
       */
      let controllerRequests = 0;
      const phases: string[] = [];

      using startSub = subscribeTo(channels.httpRequestStart, (message) => {

        if(message.url.includes("/access/info")) {

          controllerRequests++;
        }
      });
      using transitionSub = subscribeTo(channels.connectionTransition, (message) => void phases.push(message.to));

      clock.advance(1000);
      await settle();
      assert.equal(controllerRequests, 1, "expected the refresh pass to be dispatched");

      /* The pass is now in flight and parked on the gate. Fault the channel so recovery probes and then re-bootstraps, which reaches for the same pair while the
       * first is still outstanding. Joining it is what makes two passes unable to settle out of order, and so unable to land a stale controller document on top
       * of a fresher one. Recovery parks on the clock before its first attempt, so the clock is released on every poll until the reconnecting edge appears; the
       * edge is announced immediately before recovery reaches for the pair, and one more turn of the event loop is the join.
       */
      ws.emitError(new Error("socket dropped"));

      await settleUntil(() => {

        clock.advance(0);

        return phases.includes("reconnecting");
      }, { description: "recovery to reach the re-bootstrap" });
      await settle();

      assert.equal(controllerRequests, 1, "the second caller joined the fetch already in flight rather than dispatching its own");

      release.resolve(undefined);

      await settleUntil(() => client.connection.state === "healthy", { description: "recovery to complete" });

      assert.equal(controllerRequests, 1, "and the shared pass settled both callers without a second fetch");
    });

    test("a rejected fetch clears the slot so the next pass starts fresh", async () => {

      const { agent, pool } = mockController();
      const clock = new TestClock();

      interceptLogin(pool);
      interceptPass(pool);

      // The first pass after connect is refused; the next must be a genuinely new fetch rather than joining the failed one for the rest of the client's life. The
      // second pass carries a moved uptime, so that its documents reaching the state model is observable rather than merely assumed.
      pool.intercept({ method: "GET", path: CONTROLLER_PATH }).reply(500, "boom");
      pool.intercept({ method: "GET", path: TOPOLOGY_PATH }).reply(200, topologyBody());
      pool.intercept({ method: "GET", path: DASHBOARD_PATH }).reply(200, dashboardBody());
      pool.intercept({ method: "GET", path: CONTROLLER_PATH }).reply(200, controllerBody(accessControllerInfoFixture.host.uptime + 3600));
      pool.intercept({ method: "GET", path: TOPOLOGY_PATH }).reply(200, topologyBody());
      pool.intercept({ method: "GET", path: DASHBOARD_PATH }).reply(200, dashboardBody());

      await using client = await connect(agent, { clock, refreshIntervalMs: 1000 });

      // Count dispatches rather than replies, which is independent of how the mock chooses to serve them.
      let controllerRequests = 0;
      let controllerSettled = 0;

      using startSub = subscribeTo(channels.httpRequestStart, (message) => {

        if(message.url.includes("/access/info")) {

          controllerRequests++;
        }
      });
      using endSub = subscribeTo(channels.httpRequestEnd, (message) => {

        if(message.url.includes("/access/info")) {

          controllerSettled++;
        }
      });

      clock.advance(1000);
      await settle();
      assert.equal(controllerRequests, 1, "expected the first pass to be dispatched");

      // The refusal has to settle before the next pass can start fresh: the slot clears when the refused fetch rejects, and the transport announces every
      // request's end on one signal whatever its outcome. Waiting on that signal rather than on the wall clock makes the second dispatch a measurement of the
      // slot, not of timing.
      await settleUntil(() => controllerSettled === 1, { description: "the refused fetch to settle" });
      await settle();

      clock.advance(1000);
      await settle();
      assert.equal(controllerRequests, 2, "the pass after a failure must dispatch its own fetch rather than joining the failed one");

      await settleUntil(() => client.controllerInfo?.host.uptime === (accessControllerInfoFixture.host.uptime + 3600),
        { description: "the second pass's documents to reach the state model" });
    });

    test("a refreshed topology the store cannot apply is reported at the apply stage, and the client carries on", async () => {

      const { agent, pool } = mockController();
      const clock = new TestClock();
      const log = capturingLog();

      interceptLogin(pool);
      interceptPass(pool);

      // The pass after connect serves a document the reducer cannot fold. The failsafe absorbs every failure into a debug line, so that line is where the stage
      // shows, and the state the connect seeded is what the client keeps.
      pool.intercept({ method: "GET", path: CONTROLLER_PATH }).reply(200, controllerBody());
      pool.intercept({ method: "GET", path: TOPOLOGY_PATH }).reply(200, topologyBody([poisonedTopology()]));
      pool.intercept({ method: "GET", path: DASHBOARD_PATH }).reply(200, dashboardBody());

      await using client = await AccessClient.connect({ clock, dispatcher: agent, host: HOST, log, password: "p", refreshIntervalMs: 1000, username: "u",
        webSocket: () => new FakeWebSocket() });

      clock.advance(1000);

      const failure = (): unknown => log.entries.find((entry) => (entry.level === "debug") && entry.message.startsWith("State refresh failed"))?.params[0];

      await settleUntil(() => failure() !== undefined, { description: "the refresh pass to report its failure" });

      const error = failure();

      assert.ok(error instanceof AccessBootstrapError, "the failure is reported as a bootstrap error");
      assert.equal(error.stage, "apply");
      assert.ok(error.cause instanceof TypeError, "with the reducer's own throw as the cause");
      assert.equal(client.state.snapshot().doors.size, 3, "and the state the connect seeded stands");
    });

    test("a pass still in flight at disposal neither hangs nor dispatches into the disposed store", async () => {

      const { agent, pool } = mockController();
      const clock = new TestClock();

      interceptLogin(pool);
      interceptPass(pool);

      // Every document is held on one gate, so the pass is provably in flight at disposal, and every one of its requests is provably settled before the wakes are read.
      const release = Promise.withResolvers<undefined>();
      const held = async (body: string): Promise<{ data: string; statusCode: number }> => {

        await release.promise;

        return { data: body, statusCode: 200 };
      };

      pool.intercept({ method: "GET", path: CONTROLLER_PATH }).reply(() => held(controllerBody()));
      pool.intercept({ method: "GET", path: TOPOLOGY_PATH }).reply(() => held(topologyBody()));
      pool.intercept({ method: "GET", path: DASHBOARD_PATH }).reply(() => held(dashboardBody()));

      const client = await connect(agent, { clock, refreshIntervalMs: 1000 });

      // Watch for any observer wake at all, so a late dispatch reaching the store would be visible rather than merely improbable.
      const ac = new AbortController();
      const wakes: number[] = [];
      const watching = (async (): Promise<void> => {

        for await(const _state of client.state.observe((state) => state, { signal: ac.signal })) {

          wakes.push(1);
        }
      })();

      // The pass's requests are counted as they settle, on the transport's end-of-request signal, which fires for an answered request and an aborted one alike.
      let settled = 0;

      using endSub = subscribeTo(channels.httpRequestEnd, () => { settled++; });

      await settle();
      clock.advance(1000);
      await settle();

      // Dispose while the pass is parked on the gate, then release the gate and let every request settle. Whatever the pass does next meets the store's terminal
      // guard and changes nothing.
      await client[Symbol.asyncDispose]();
      release.resolve(undefined);

      await settleUntil(() => settled === 3, { description: "every one of the pass's requests to settle" });
      await settle();

      assert.equal(wakes.length, 0, "the late settlement woke no observer");

      ac.abort();
      await watching;
    });
  });

  describe("door state from the dashboard read", () => {

    // A door held under a rule and one standing under none, on the key set the dashboard answers each door with, the rule present only while one stands.
    const held = { "dps": "close", "dps_connected": true, "emergency": { "hardware": "none", "software": "none" }, "is_unavailable": false, "location_id": DOOR_HUB,
      "lock": "locked", "remain_unlock": { "state": "locked", "type": "keep_lock", "until": 3680199856 }, "unlock_suspend": { "status": "end", "unlock_type": "" } };
    const idle = { "dps": "close", "dps_connected": true, "emergency": { "hardware": "none", "software": "none" }, "is_unavailable": false, "location_id": DOOR_MINI,
      "lock": "locked", "unlock_suspend": { "status": "end", "unlock_type": "" } };

    // What the topology's own hardware establishes for the door the dashboard rows leave unnamed, the seed a failed read falls back to for every door.
    const ULTRA_SEED = { "dps": "open", "dps_connected": true, "location_id": DOOR_ULTRA, "lock": "locked" };
    const HUB_SEED = { "dps": "none", "dps_connected": false, "location_id": DOOR_HUB, "lock": "locked" };

    test("a credential connect states each door the read names, its lock rule included, in the dispatch that lands the topology", async () => {

      const { agent, pool } = mockController();
      const kinds: string[] = [];

      interceptLogin(pool);
      interceptPass(pool, { dashboard: [ dashboardLocation(DOOR_HUB, [held]), dashboardLocation(DOOR_MINI, [idle]) ] });

      using dispatchSub = subscribeTo(channels.storeDispatch, (message) => void kinds.push(message.kind));
      await using client = await connect(agent);

      assert.deepEqual(client.doorStates.get(DOOR_HUB), held, "the held door carries the rule the controller reports");
      assert.deepEqual(client.doorStates.get(DOOR_MINI), { ...idle, "remain_unlock": { "type": "" } }, "the idle door reads no rule rather than an unknown one");
      assert.deepEqual(client.doorStates.get(DOOR_ULTRA), ULTRA_SEED, "a door the read did not name is seeded from the topology");
      assert.deepEqual(kinds, [ "controllerChanged", "bootstrapLoaded" ], "and the door states add no dispatch of their own");
    });

    test("a dashboard read that fails, is refused, or answers with no envelope leaves connect to the topology seed, said once at debug level", async () => {

      // A server error, the refusal a door hub answered inside a 200, and an HTML page in place of an envelope: each is a read that stated nothing.
      for(const [ status, body ] of [ [ 500, "boom" ], [ 200, REFUSAL_BODY ], [ 200, "<html><body>Not Found</body></html>" ] ] as const) {

        const { agent, pool } = mockController();
        const log = capturingLog();

        interceptLogin(pool);
        pool.intercept({ method: "GET", path: CONTROLLER_PATH }).reply(200, controllerBody());
        pool.intercept({ method: "GET", path: TOPOLOGY_PATH }).reply(200, topologyBody());
        pool.intercept({ method: "GET", path: DASHBOARD_PATH }).reply(status, body);
        pool.intercept({ method: "GET", path: SELF_PATH }).reply(200, selfBody(true));

        // eslint-disable-next-line no-await-in-loop
        await using client = (await connectCapturing(agent, { log })).client;

        assert.deepEqual(client.doorStates.get(DOOR_HUB), HUB_SEED, body + ": the door is seeded from the topology, its rule not established");
        assert.equal(log.entries.filter((entry) => (entry.level === "debug") && entry.message.startsWith("Unable to read the door states")).length, 1,
          body + ": the failed read is said once");
      }
    });

    test("a success envelope carrying no list of locations leaves connect to the topology seed, said once at debug level, while an empty list says nothing", async () => {

      // A payload with no list is not the shape the read answers in, and an empty list is the controller stating no door: each seeds every door from the topology.
      for(const [ body, said, reading ] of [ [ JSON.stringify({ code: 200, codeS: "SUCCESS", data: {}, error: "", msg: "" }), 1, "the unreadable read is said once" ],
        [ dashboardBody(), 0, "the empty list is read silently" ] ] as const) {

        const { agent, pool } = mockController();
        const log = capturingLog();

        interceptLogin(pool);
        pool.intercept({ method: "GET", path: CONTROLLER_PATH }).reply(200, controllerBody());
        pool.intercept({ method: "GET", path: TOPOLOGY_PATH }).reply(200, topologyBody());
        pool.intercept({ method: "GET", path: DASHBOARD_PATH }).reply(200, body);
        pool.intercept({ method: "GET", path: SELF_PATH }).reply(200, selfBody(true));

        // eslint-disable-next-line no-await-in-loop
        await using client = (await connectCapturing(agent, { log })).client;

        assert.deepEqual(client.doorStates.get(DOOR_HUB), HUB_SEED, body + ": the door is seeded from the topology, its rule not established");
        assert.equal(log.entries.filter((entry) => (entry.level === "debug") && entry.message.startsWith("Unable to read the door states")).length, said,
          body + ": " + reading);
      }
    });

    test("a caller's abort while the dashboard read is in flight fails the connect as the abort it is, never as a read that failed", async () => {

      const { agent, pool } = mockController();
      const controller = new AbortController();
      const log = capturingLog();
      let documentsSettled = 0;

      // The other documents answer at once and the dashboard holds its reply open, so the abort can only land on the dashboard read.
      interceptLogin(pool);
      pool.intercept({ method: "GET", path: CONTROLLER_PATH }).reply(200, controllerBody());
      pool.intercept({ method: "GET", path: TOPOLOGY_PATH }).reply(200, topologyBody());
      pool.intercept({ method: "GET", path: DASHBOARD_PATH }).reply(200, dashboardBody()).delay(2000);

      using endSub = subscribeTo(channels.httpRequestEnd, (message) => {

        if(message.url.includes("/access/info") || message.url.includes("/topology4")) {

          documentsSettled++;
        }
      });

      const connecting = connectCapturing(agent, { log, signal: controller.signal });

      await settleUntil(() => documentsSettled === 2, { description: "the other documents to settle" });
      controller.abort();

      // The abort leaves the read as itself: a read that absorbed it would say it failed and let the connect run on to a later stage that refuses the signal.
      await assert.rejects(connecting, AccessAbortedError);
      assert.equal(log.entries.some((entry) => entry.message.startsWith("Unable to read the door states")), false, "the abort is not reported as a failed read");
    });

    test("a recovery re-reads every door the dashboard states", async () => {

      const { agent, pool } = mockController();
      const clock = new TestClock();

      // The connect reads the door held, and the recovery's read finds the rule ended: the probe, then the documents, then the privilege re-check.
      interceptLogin(pool);
      interceptPass(pool, { dashboard: [dashboardLocation(DOOR_HUB, [held])] });
      pool.intercept({ method: "GET", path: TOPOLOGY_PATH }).reply(200, topologyBody());
      interceptPass(pool, { dashboard: [dashboardLocation(DOOR_HUB, [{ ...held, "remain_unlock": undefined }])] });

      const captured = await connectCapturing(agent, { clock });

      await using client = captured.client;

      assert.equal(client.doorStates.get(DOOR_HUB)?.remain_unlock?.type, "keep_lock");

      captured.ws.emitError(new Error("socket dropped"));

      await settleUntil(() => {

        clock.advance(0);

        return client.connection.state === "healthy";
      }, { description: "recovery to complete" });

      assert.deepEqual(client.doorStates.get(DOOR_HUB)?.remain_unlock, { "type": "" }, "the recovery's read restated the door, its rule ended");
    });

    test("a report landing while a refresh's read is in flight reads that read's older entry until the door reports again", async () => {

      const { agent, pool } = mockController();
      const clock = new TestClock();
      const older = heldReply(200, dashboardBody([dashboardLocation(DOOR_HUB, [held])]));
      let dashboardStarted = false;

      interceptLogin(pool);
      interceptPass(pool, { dashboard: [dashboardLocation(DOOR_HUB, [held])] });
      pool.intercept({ method: "GET", path: CONTROLLER_PATH }).reply(200, controllerBody());
      pool.intercept({ method: "GET", path: TOPOLOGY_PATH }).reply(200, topologyBody());
      pool.intercept({ method: "GET", path: DASHBOARD_PATH }).reply(older.reply);

      const captured = await connectCapturing(agent, { clock, refreshIntervalMs: 1000 });

      await using client = captured.client;

      using startSub = subscribeTo(channels.httpRequestStart, (message) => {

        if(message.url.includes("/dashboard/")) {

          dashboardStarted = true;
        }
      });

      // The refresh's read is held open, and the door reports itself unlocked under no rule while it is: the report is the newer statement.
      clock.advance(1000);
      await settleUntil(() => dashboardStarted, { description: "the refresh's dashboard read to be in flight" });
      captured.ws.emitMessage(doorStateFrame(DOOR_HUB, "unlocked"));

      assert.equal(client.doorStates.get(DOOR_HUB)?.lock, "unlocked");

      // The read the controller answered before the report lands after it and is the window the reducer accepts: the older entry stands until the door reports again.
      older.release();
      await settleUntil(() => client.doorStates.get(DOOR_HUB)?.lock === "locked", { description: "the refresh to land its older entry" });

      assert.deepEqual(client.doorStates.get(DOOR_HUB), held);

      captured.ws.emitMessage(doorStateFrame(DOOR_HUB, "unlocked"));

      assert.equal(client.doorStates.get(DOOR_HUB)?.lock, "unlocked", "the door's next report corrects it");
    });
  });

  describe("the realtime bridge and the projection surface", () => {

    test("one frame advances the state model and reaches the firehose from a single decode", async () => {

      const { agent, pool } = mockController();

      interceptLogin(pool);
      interceptPass(pool);

      const captured = await connectCapturing(agent);

      await using client = captured.client;
      const { ws } = captured;
      const firehose: AccessWireEvent[] = [];

      client.on("packet", (event) => void firehose.push(event));

      ws.emitMessage(deviceFrame(UAH_ID, { "alias": "Renamed" }));

      // The store advanced and the same event reached the firehose, both from the one decode - and the store first, so a consumer reading state inside its handler
      // sees the post-event value.
      assert.equal(client.device(UAH_ID)?.name, "Renamed");
      assert.equal(firehose.length, 1);
      assert.equal(firehose[0]?.kind, "deviceChanged");
    });

    test("a ring off the stream is declined through the device that rang, naming the account connect's privilege check read", async () => {

      const { agent, pool } = mockController();
      const account = { id: "00000000-0000-4000-8000-0000000000a1", username: "Test Name 1" };

      interceptLogin(pool);
      pool.intercept({ method: "GET", path: CONTROLLER_PATH }).reply(200, controllerBody());
      pool.intercept({ method: "GET", path: TOPOLOGY_PATH }).reply(200, topologyBody());
      pool.intercept({ method: "GET", path: DASHBOARD_PATH }).reply(200, dashboardBody());
      pool.intercept({ method: "GET", path: SELF_PATH }).reply(200, JSON.stringify({ ...account, "scopes": ["edit:access.device"] }));

      const captured = await connectCapturing(agent);

      await using client = captured.client;
      const rings: AccessWireEvent[] = [];

      client.on("packet", (event) => void rings.push(event));
      captured.ws.emitMessage(JSON.stringify(findPacket((entry) => entry.event === "access.remote_view", "the historical ring specimen")));

      const ring = expectAt(rings, 0, "the ring");

      assert.equal(ring.kind, "doorbellRing");

      const bodies: unknown[] = [];

      pool.intercept({ method: "POST", path: "/proxy/access/api/v2/device/" + READER_ID + "/reply_remote" }).reply(200, (opts) => {

        bodies.push(opts.body);

        return JSON.stringify({ "code": 1, "codeS": "SUCCESS", "data": {}, "error": "", "msg": "success" });
      });

      // The account reaches the handle through the context the client built before the privilege check read it, so a value captured at construction would be empty.
      await present(client.device(ring.id), "the device that rang").declineDoorbell(ring);

      assert.deepEqual(bodies, [JSON.stringify({ "device_id": READER_ID, "request_id": ring.payload.request_id, "response": "denied", "user_id": account.id,
        "user_name": account.username })]);
    });

    test("the account a handle's context reads clears when the client is disposed", async () => {

      const { agent, pool } = mockController();
      const account = { id: "00000000-0000-4000-8000-0000000000a1", username: "Test Name 1" };

      interceptLogin(pool);
      pool.intercept({ method: "GET", path: CONTROLLER_PATH }).reply(200, controllerBody());
      pool.intercept({ method: "GET", path: TOPOLOGY_PATH }).reply(200, topologyBody());
      pool.intercept({ method: "GET", path: DASHBOARD_PATH }).reply(200, dashboardBody());
      pool.intercept({ method: "GET", path: SELF_PATH }).reply(200, JSON.stringify({ ...account, "scopes": ["edit:access.device"] }));

      const captured = await connectCapturing(agent);

      await using client = captured.client;

      /* A handle minted while the client was live keeps the context the client built, and the context reads the account through to the session on every call. The
       * context is package-internal and held on the handle for its own subclasses, so the row reads it through Reflect rather than widening the handle's surface.
       */
      const context = Reflect.get(present(client.device(READER_ID), "the reader"), "ctx") as AccessDeviceContext;

      assert.deepEqual(context.account(), account, "the context reads the account connect's privilege check recorded");

      await client[Symbol.asyncDispose]();

      assert.equal(context.account(), null, "disposal ends the session, and the account with it");
    });

    test("a throwing rawPacket listener is logged through the client's logger while the frame still reaches the store and the packet rail", async () => {

      const { agent, pool } = mockController();
      const log = capturingLog();

      interceptLogin(pool);
      interceptPass(pool);

      const captured = await connectCapturing(agent, { log });

      await using client = captured.client;
      const { ws } = captured;
      const failure = new Error("the consumer's raw handler failed");
      const firehose: AccessWireEvent[] = [];

      // The raw rail fires inside the stream's decode, one step ahead of the dispatch into the store and the packet rail, so a throw that escaped it would leave
      // the frame short of both.
      using thrower = client.on("rawPacket", () => {

        throw failure;
      });

      client.on("packet", (event) => void firehose.push(event));

      ws.emitMessage(deviceFrame(UAH_ID, { "alias": "Contained" }));

      assert.equal(client.device(UAH_ID)?.name, "Contained", "the frame still advanced the store");
      assert.equal(firehose.length, 1, "and still reached the packet rail");

      const thrown = log.entries.filter((entry) => (entry.level === "error") && (entry.message === "An event listener threw; the remaining listeners still run."));

      assert.equal(thrown.length, 1, "the throw is logged once, through the logger the client was connected with");
      assert.deepEqual(thrown[0]?.params, [{ error: failure, event: "rawPacket" }]);
    });

    test("a door-state frame reaches both the door-state view and the hub that drives that door", async () => {

      const { agent, pool } = mockController();

      interceptLogin(pool);
      interceptPass(pool);

      const captured = await connectCapturing(agent);

      await using client = captured.client;
      const { ws } = captured;
      const hub = present(client.hub(UAH_ID), "the hub");

      // What the connect seed established for this door from the hub's own flags: a lock at rest, and no report-only members.
      const before = hub.doorState;

      assert.equal(before?.lock, "locked");
      assert.equal(Object.hasOwn(before, "emergency"), false);

      ws.emitMessage(doorStateFrame(DOOR_HUB, "unlocked"));

      const reported = hub.doorState;

      assert.equal(client.doorStates.get(DOOR_HUB)?.lock, "unlocked", "the door-state view carries it");
      assert.equal(reported?.lock, "unlocked", "and the hub reads its own door's entry without the consumer resolving the door");
    });

    test("a handle taken from the connected client observes through the real wiring", async () => {

      const { agent, pool } = mockController();

      interceptLogin(pool);
      interceptPass(pool);

      const captured = await connectCapturing(agent);

      await using client = captured.client;
      const { ws } = captured;
      const hub = present(client.hub(UAH_ID), "the hub");

      /* The composition check: the handle's observation runs through the read-only store slice the client built into its context, so this fails if that wiring is
       * wrong in a way no unit test with a hand-built context would catch.
       */
      const ac = new AbortController();
      const seen: string[] = [];
      const watching = (async (): Promise<void> => {

        for await(const updated of hub.observe({ signal: ac.signal })) {

          seen.push(updated.name);
        }
      })();

      await settle();

      ws.emitMessage(deviceFrame(UAH_ID, { "alias": "Observed" }));

      await settleUntil(() => seen.length === 1, { description: "the hub's observer to see the frame" });
      assert.deepEqual(seen, ["Observed"]);

      ac.abort();
      await watching;
    });

    test("the raw firehose carries the frames the classifier declines", async () => {

      const { agent, pool } = mockController();

      interceptLogin(pool);
      interceptPass(pool);

      const captured = await connectCapturing(agent);

      await using client = captured.client;
      const { ws } = captured;
      const controller = new AbortController();
      const raw: string[] = [];
      const task = (async (): Promise<void> => {

        for await(const packet of client.rawPackets({ signal: controller.signal })) {

          raw.push(packet.event);
        }
      })();

      // One modeled frame and one the library deliberately does not model: the typed rail drops the second, the raw rail carries both.
      ws.emitMessage(deviceFrame(UAH_ID));
      ws.emitMessage(unmodeledFrame());

      await settleUntil(() => raw.length === 2, { description: "the raw firehose to carry the modeled frame and the unmodeled one" });

      controller.abort();
      await task;

      assert.deepEqual(raw, [ "access.data.device.update", "access.base.info" ]);
    });

    test("the typed firehose ends quietly on the caller's own abort", async () => {

      const { agent, pool } = mockController();

      interceptLogin(pool);
      interceptPass(pool);

      const captured = await connectCapturing(agent);

      await using client = captured.client;
      const { ws } = captured;
      const controller = new AbortController();
      const collected: AccessWireEvent[] = [];
      const task = (async (): Promise<void> => {

        for await(const event of client.events({ signal: controller.signal })) {

          collected.push(event);
        }
      })();

      ws.emitMessage(deviceFrame(UAH_ID));
      await settleUntil(() => collected.length === 1, { description: "the typed firehose to deliver the frame" });

      controller.abort();
      await task;

      assert.equal(collected.length, 1);
    });

    test("the typed firehose rethrows a failure that is not the caller's abort", async () => {

      const { agent, pool } = mockController();

      interceptLogin(pool);
      interceptPass(pool);

      const { client, ws } = await connectCapturing(agent);
      const iterator = client.events();
      const pending = iterator.next();

      // One frame resolves the first read and leaves the generator resting at its yield, which is where a thrown failure has to land to reach the catch at all.
      ws.emitMessage(deviceFrame(UAH_ID));
      await pending;

      /* The catch finds no aborted signal - this consumer passed none - so the rethrow is what rejects the call. That is the arm the abort sugar is defined
       * against: a caller's own cancellation ends the loop quietly and everything else reaches the consumer intact. The disposal is in a finally because a
       * failing assertion that skipped it would leave the mock dispatcher and the notification stream holding the event loop, and the file would run to the
       * runner's ceiling rather than failing fast.
       */
      try {

        await assert.rejects(iterator.throw(new Error("injected")), { message: "injected" });
      } finally {

        await client[Symbol.asyncDispose]();
      }
    });

    test("the raw firehose rethrows a failure that is not the caller's abort", async () => {

      const { agent, pool } = mockController();

      interceptLogin(pool);
      interceptPass(pool);

      const { client, ws } = await connectCapturing(agent);
      const iterator = client.rawPackets();
      const pending = iterator.next();

      ws.emitMessage(deviceFrame(UAH_ID));
      await pending;

      // The raw rail carries the same contract as the typed one, and it is a separate generator with its own catch, so it needs its own case.
      try {

        await assert.rejects(iterator.throw(new Error("injected")), { message: "injected" });
      } finally {

        await client[Symbol.asyncDispose]();
      }
    });

    test("once resolves on the next emission and stream yields the raw tuples", async () => {

      const { agent, pool } = mockController();

      interceptLogin(pool);
      interceptPass(pool);

      const captured = await connectCapturing(agent);

      await using client = captured.client;
      const { ws } = captured;

      // once registers synchronously, so it catches the emission that follows it.
      const pending = client.once("packet");

      ws.emitMessage(deviceFrame(UAH_ID));

      const [event] = await pending;

      assert.equal(event.kind, "deviceChanged");

      // The raw stream rail rejects with an `AbortError` when its signal fires - the contract the firehose sugar smooths, and which a direct consumer handles.
      const controller = new AbortController();
      const seen: string[] = [];
      const consumer = (async (): Promise<void> => {

        try {

          for await(const [packet] of client.stream("packet", { signal: controller.signal })) {

            seen.push(packet.kind);
          }
        } catch {

          // The `AbortError` ends the iteration.
        }
      })();

      await settle();
      ws.emitMessage(deviceFrame(UAH_ID, { "alias": "Streamed" }));

      await settleUntil(() => seen.length === 1, { description: "the raw stream rail to deliver the frame" });
      assert.deepEqual(seen, ["deviceChanged"]);

      controller.abort();
      await consumer;
    });

    test("an already-aborted firehose signal ends both rails quietly", async () => {

      const { agent, pool } = mockController();

      interceptLogin(pool);
      interceptPass(pool);

      await using client = await connect(agent);
      const controller = new AbortController();

      controller.abort();

      const events: unknown[] = [];
      const raw: unknown[] = [];

      for await(const event of client.events({ signal: controller.signal })) {

        events.push(event);
      }

      for await(const packet of client.rawPackets({ signal: controller.signal })) {

        raw.push(packet);
      }

      assert.deepEqual([ events.length, raw.length ], [ 0, 0 ], "an aborted firehose ends rather than throwing at its consumer");
    });

    test("fetchBootstrap reports a refused or unreadable answer at the stage it failed", async () => {

      const { agent, pool } = mockController();

      interceptLogin(pool);
      interceptPass(pool);

      await using client = await connect(agent);

      pool.intercept({ method: "GET", path: TOPOLOGY_PATH }).reply(500, "boom");

      await assert.rejects(() => client.fetchBootstrap(), { name: "AccessBootstrapError", stage: "fetch" });

      pool.intercept({ method: "GET", path: TOPOLOGY_PATH }).reply(200, "not-json{");

      await assert.rejects(() => client.fetchBootstrap(), { name: "AccessBootstrapError", stage: "parse" });
    });

    test("fetchBootstrap reports a refusal inside a 200 at the fetch stage, carrying the controller's code", async () => {

      const { agent, pool } = mockController();

      interceptLogin(pool);
      interceptPass(pool);

      await using client = await connect(agent);

      // The on-demand read of the topology document judges the envelope by the same rule the connect-time read does, so one endpoint is not read two ways.
      pool.intercept({ method: "GET", path: TOPOLOGY_PATH }).reply(200, REFUSAL_BODY);

      await assert.rejects(() => client.fetchBootstrap(), (error: unknown) => {

        assert.ok(error instanceof AccessBootstrapError);
        assert.equal(error.stage, "fetch");
        assert.ok(error.cause instanceof AccessApiError, "the controller's refusal is the cause");
        assert.equal(error.cause.code, "CODE_SYSTEM_ERROR");

        return true;
      });
    });

    test("the static classifier runs without a connection", () => {

      const packet = { "data": { "unique_id": UAH_ID }, "event": "access.data.device.update", "event_object_id": UAH_ID, "receiver_id": "",
        "save_to_history": false };

      assert.equal(AccessClient.classifyPacket(packet)?.kind, "deviceChanged");
      assert.equal(AccessClient.classifyPacket({ ...packet, "event": "access.something.invented" }), null);
    });

    test("fetchBootstrap returns the controller's own document without folding it into state", async () => {

      const { agent, pool } = mockController();

      interceptLogin(pool);
      interceptPass(pool);

      await using client = await connect(agent);

      // A different topology for the explicit fetch: it must come back verbatim and must NOT advance the state model.
      const trimmed = JSON.parse(JSON.stringify(accessBootstrap2026Fixture)) as { floors?: { doors: unknown[] }[] };

      if(trimmed.floors?.[0] !== undefined) {

        trimmed.floors[0].doors = [];
      }

      pool.intercept({ method: "GET", path: TOPOLOGY_PATH }).reply(200, topologyBody([trimmed]));

      const fetched = await client.fetchBootstrap() as { data: { floors: { doors: unknown[] }[] }[] };

      assert.equal(fetched.data[0]?.floors[0]?.doors.length, 0, "the fetch returned what the controller sent");
      assert.equal(client.state.snapshot().doors.size, 3, "and the state model is untouched by it");
    });
  });

  describe("recovery through an open breaker", () => {

    test("a recovery probe answered 404 ends the pause, logs its resumption, and then announces a controller not ready yet", async () => {

      const { agent, pool } = mockController();
      const log = capturingLog();

      interceptLogin(pool);
      interceptPass(pool);

      const captured = await connectCapturing(agent, { log });

      await using client = captured.client;

      // Server errors on the probe's own endpoint trip the breaker, each reachability check booking one failure.
      pool.intercept({ method: "GET", path: TOPOLOGY_PATH }).reply(503, "starting").times(ACCESS_API_ERROR_LIMIT);

      for(let attempt = 0; attempt < ACCESS_API_ERROR_LIMIT; attempt++) {

        // eslint-disable-next-line no-await-in-loop
        await client.connection.verify().catch(() => undefined);
      }

      assert.equal(client.connection.isThrottled, true, "consecutive server errors must have opened the breaker");

      /* The controller then answers the recovery probe 404. That is an answer from a controller that served the probe, so the breaker closes and says so, and the
       * probe's own status is what the monitor announces the loss by: a status the pool retries is a controller not ready yet rather than an unreachable one.
       */
      pool.intercept({ method: "GET", path: TOPOLOGY_PATH }).reply(404, "not found");
      captured.ws.emitError(new Error("socket dropped"));

      await settleUntil(() => client.connection.state === "lost", { description: "the probe's 404 to conclude the connection lost" });

      const resumed = log.entries.findIndex((entry) => (entry.level === "info") && entry.message.startsWith("Resumed communication"));
      const notReady = log.entries.findIndex((entry) => (entry.level === "warn") && entry.message.includes("is not ready yet"));

      assert.equal(client.connection.isThrottled, false, "the controller served the probe, so the pause ends");
      assert.notEqual(resumed, -1, "the breaker's closing edge logs its resumption");
      assert.ok(notReady > resumed, "and the not-ready line follows it");
    });

    test("a reachability probe answered 401 while the breaker is open relogs in through it, and the relogin's first serving answer closes the breaker", async () => {

      const { agent, pool } = mockController();

      interceptLogin(pool);
      interceptPass(pool);

      await using client = await connect(agent);

      pool.intercept({ method: "GET", path: TOPOLOGY_PATH }).reply(503, "starting").times(ACCESS_API_ERROR_LIMIT);

      for(let attempt = 0; attempt < ACCESS_API_ERROR_LIMIT; attempt++) {

        // eslint-disable-next-line no-await-in-loop
        await client.connection.verify().catch(() => undefined);
      }

      assert.equal(client.connection.isThrottled, true, "consecutive server errors must have opened the breaker");

      /* The session expired during the outage, so the probe meets a 401. The composition root hands the relogin the probe's mark, so its root read reaches the
       * controller through the open breaker rather than being refused locally, and that first served answer ends the pause before the login and the retried probe
       * are sent.
       */
      pool.intercept({ method: "GET", path: TOPOLOGY_PATH }).reply(401, "stale");
      interceptLogin(pool);
      pool.intercept({ method: "GET", path: TOPOLOGY_PATH }).reply(200, topologyBody());

      await client.connection.verify();

      assert.equal(client.connection.isThrottled, false, "the controller served the relogin and the retried probe");
      agent.assertNoPendingInterceptors();
    });
  });

  describe("diagnostics", () => {

    test("the store-dispatch channel reports each committed event with the controller stamped on", async () => {

      const { agent, pool } = mockController();

      interceptLogin(pool);
      interceptPass(pool);

      const captured = await connectCapturing(agent);

      await using client = captured.client;
      const { ws } = captured;
      const payloads: AccessStoreDispatchPayload[] = [];

      using dispatchSub = subscribeTo(channels.storeDispatch, (message) => void payloads.push(message));

      ws.emitMessage(deviceFrame(UAH_ID, { "alias": "Published" }));
      ws.emitMessage(doorStateFrame(DOOR_HUB, "unlocked"));

      // Content rather than counts: the host is the controller this client addresses, and the kind is the reducer's own vocabulary.
      assert.deepEqual(payloads, [ { host: HOST, kind: "deviceChanged" }, { host: HOST, kind: "doorStateChanged" } ]);
    });

    test("the connection-transition channel reports each edge with the controller stamped on", async () => {

      const { agent, pool } = mockController();
      const clock = new TestClock();

      interceptLogin(pool);
      interceptPass(pool);
      pool.intercept({ method: "GET", path: TOPOLOGY_PATH }).reply(200, topologyBody());
      pool.intercept({ method: "GET", path: CONTROLLER_PATH }).reply(200, controllerBody());
      pool.intercept({ method: "GET", path: TOPOLOGY_PATH }).reply(200, topologyBody());
      pool.intercept({ method: "GET", path: DASHBOARD_PATH }).reply(200, dashboardBody());
      pool.intercept({ method: "GET", path: SELF_PATH }).reply(200, selfBody(true));

      const payloads: AccessConnectionTransitionPayload[] = [];
      const captured = await connectCapturing(agent, { clock });

      await using client = captured.client;
      const { ws } = captured;

      using transitionSub = subscribeTo(channels.connectionTransition, (message) => void payloads.push(message));

      // Fault the channel and let recovery run: the edges are degraded, then reconnecting, then healthy.
      ws.emitError(new Error("socket dropped"));

      // Recovery parks on the clock before its first attempt, so the clock is released on every poll until the connection reads healthy again.
      await settleUntil(() => {

        clock.advance(0);

        return client.connection.state === "healthy";
      }, { description: "recovery to complete" });

      assert.deepEqual(payloads.map((payload) => payload.to), [ "degraded", "reconnecting", "healthy" ]);
      assert.ok(payloads.every((payload) => payload.host === HOST), "every edge carries the controller it belongs to");
      assert.equal(payloads[0]?.from, "healthy");
      assert.equal(typeof payloads[0].reason, "string", "the edge a fault drove carries that fault's reason");
    });
  });

  describe("teardown", () => {

    test("disposal is safe to repeat", async () => {

      const { agent, pool } = mockController();

      interceptLogin(pool);
      interceptPass(pool);

      const client = await connect(agent);

      await client[Symbol.asyncDispose]();
      await client[Symbol.asyncDispose]();
    });

    test("disposal ends the session and stops the state model", async () => {

      const { agent, pool } = mockController();

      interceptLogin(pool);
      interceptPass(pool);

      const client = await connect(agent);

      assert.equal(client.isAdmin, true);

      await client[Symbol.asyncDispose]();

      // The session was ended, so the privilege verdict it earned is gone with it rather than being reported as still held.
      assert.equal(client.isAdmin, null);
    });

    test("disposal ends events() and rawPackets() once they have delivered what came before it, and rejects a pending wait", async () => {

      const { agent, pool } = mockController();

      interceptLogin(pool);
      interceptPass(pool);

      const { client, ws } = await connectCapturing(agent);
      const events: AccessWireEvent[] = [];
      const raw: AccessEventPacket[] = [];

      // Neither firehose is handed a signal, so only the disposal can end them.
      const eventsLoop = (async (): Promise<void> => {

        for await(const event of client.events()) {

          events.push(event);
        }
      })();
      const rawLoop = (async (): Promise<void> => {

        for await(const packet of client.rawPackets()) {

          raw.push(packet);
        }
      })();

      // One frame reaches each firehose before the disposal, and the wait begins after it, so only the disposal can settle the wait.
      ws.emitMessage(deviceFrame(UAH_ID));

      const wait = client.once("packet");
      let eventsEnded = false;
      let rawEnded = false;
      let settled = false;

      void Promise.allSettled([eventsLoop]).then(() => { eventsEnded = true; });
      void Promise.allSettled([rawLoop]).then(() => { rawEnded = true; });
      void Promise.allSettled([wait]).then(() => { settled = true; });

      await client[Symbol.asyncDispose]();

      await settleUntil(() => eventsEnded, { description: "events() to end at the disposal" });
      await settleUntil(() => rawEnded, { description: "rawPackets() to end at the disposal" });
      await settleUntil(() => settled, { description: "the pending wait to settle at the disposal" });
      await Promise.all([ eventsLoop, rawLoop ]);
      assert.deepEqual(events.map(({ kind }) => kind), ["deviceChanged"], "events() delivered the frame that came before the disposal");
      assert.equal(raw.length, 1, "and so did rawPackets()");
      await assert.rejects(wait, { constructor: AccessAbortedError, message: "The UniFi Access client was disposed." });
    });
  });
});
