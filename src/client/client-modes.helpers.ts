/* Copyright(C) 2019-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * client-modes.helpers.ts: The shared rig the client-mode suites are driven through - the two addresses the mocked controller answers on, the wire bodies of both
 * of its channels, the interception of the reads each mode's connect makes, and the capturing connect that hands back the notification socket it built.
 *
 * A mocked controller answering on both of its addresses and an injected notification socket are what let every mode run end to end without a live controller.
 * One copy exists because the two addresses have to be mocked separately for a test to assert that a mode never touched the other one, and that arrangement is
 * the same whichever mode is under test.
 */
import { FLOOR_2026, UAH_ID } from "../protocol/capture.helpers.ts";
import type { Interceptable, MockAgent } from "undici";
import { accessBootstrap2026Fixture, accessControllerInfoFixture } from "../protocol/topology.fixtures.ts";
import { accessOfficialDevicesFixture, accessOfficialDoorsFixture } from "../official/devices.fixtures.ts";
import { AccessClient } from "./client.ts";
import type { AccessLogging } from "../logging.ts";
import type { ConnectOptions } from "./client.ts";
import { FakeWebSocket } from "../transport/events-stream.helpers.ts";
import type { Nullable } from "../types/index.ts";
import { MockAgent as UndiciMockAgent } from "undici";
import assert from "node:assert/strict";
import { channels } from "../diagnostics.ts";
import { silentLog } from "homebridge-plugin-utils/testing";
import { subscribeTo } from "../testing.helpers.ts";

export const HOST = "10.0.0.1";
export const DEVICES_PATH = "/api/v1/developer/devices";
export const DOORS_PATH = "/api/v1/developer/doors";
export const LOGIN_PATH = "/api/auth/login";
export const SELF_PATH = "/api/users/self";
export const CONTROLLER_PATH = "/proxy/access/api/v2/access/info";
export const DASHBOARD_PATH = "/proxy/access/api/v2/dashboard/locations?expand[]=device.lock_state";
export const TOPOLOGY_PATH = "/proxy/access/api/v2/devices/topology4";

export const controllerBody = (): string => JSON.stringify({ code: 200, codeS: "SUCCESS", data: accessControllerInfoFixture, error: "", msg: "" });
export const topologyBody = (): string => JSON.stringify({ code: 200, codeS: "SUCCESS", data: [accessBootstrap2026Fixture], error: "", msg: "" });

/* The dashboard read, in the shape a live controller answers it: locations, each carrying its devices, each carrying the states of the doors it drives. The
 * default names no location, so it states no door and every door is left to the topology seed, which is what lets a row about the other documents read them as it
 * always has; a row about the dashboard hands in the locations it means.
 */
export const dashboardBody = (locations: readonly object[] = []): string => JSON.stringify({ code: 200, codeS: "SUCCESS", data: { locations }, error: "", msg: "" });

// One dashboard location whose single device states the entries given, which is the nesting every synthetic dashboard row builds on.
export const dashboardLocation = (id: string, states: readonly object[]): object => ({ "devices": [{ "location_states": states, "unique_id": UAH_ID }],
  "unique_id": id });
export const selfBody = (): string => JSON.stringify({ scopes: [ "edit:access.device", "view:access.device" ] });

/* The official door list, transcribed from a live controller. The lock spelling here is the official channel's own - `lock` and `unlock` - which is precisely what
 * the seed has to translate before it reaches a member the notification stream fills with `locked` and `unlocked`.
 */
export const officialDoor = (options: { bound?: boolean; id: string; lock?: string; position: string | null }): Record<string, unknown> => ({

  "door_lock_relay_status": options.lock ?? "lock", "door_position_status": options.position, "extras": {}, "floor_id": FLOOR_2026,
  "full_name": "Acme HQ - 1F - " + options.id, "id": options.id, "is_bind_hub": options.bound ?? true, "name": options.id, "type": "door"
});

export const doorsBody = (doors: readonly object[]): string => JSON.stringify({ code: "SUCCESS", data: doors, msg: "success" });

// The official device listing, which the wire nests one level deeper: an outer array of per-door groups. The default is the captured listing, so a token-only
// connect seeds from real wire material rather than from a restatement of it.
export const devicesBody = (groups: readonly (readonly object[])[] = accessOfficialDevicesFixture): string => JSON.stringify({ code: "SUCCESS", data: groups,
  msg: "success" });

// The path one door's lock-rule read goes to, and the answer it gives: by default the idle rule a live controller answers a door no rule holds with.
export const lockRulePath = (id: string): string => DOORS_PATH + "/" + encodeURIComponent(id) + "/lock_rule";
export const lockRuleBody = (rule: { ended_time: number; type: string } = { "ended_time": 0, "type": "" }): string => JSON.stringify({ code: "SUCCESS", data: rule,
  msg: "success" });

// Intercept the listings every official seed reads, the refresh failsafe's among them: the doors read, then the devices read.
export function interceptOfficialListings(official: Interceptable, bodies: { devices?: string; doors?: string } = {}): void {

  official.intercept({ method: "GET", path: DOORS_PATH }).reply(200, bodies.doors ?? doorsBody(accessOfficialDoorsFixture));
  official.intercept({ method: "GET", path: DEVICES_PATH }).reply(200, bodies.devices ?? devicesBody());
}

/* Intercept the reads a token-only connect makes, in the order it makes them: the listings, then the lock rule of each door the listing binds to a hub, each
 * answering the idle rule unless `rules` hands in what that door's read answers. Every token-only connect that is expected to succeed goes through this, which is
 * what keeps the mock's unmatched-request rejection meaningful: a mode that asked for something else would fail loudly rather than passing unnoticed.
 */
export function interceptOfficialPass(official: Interceptable, bodies: { devices?: string; doors?: string; rules?: Readonly<Record<string, string>> } = {}): void {

  const doors = bodies.doors ?? doorsBody(accessOfficialDoorsFixture);

  interceptOfficialListings(official, { ...bodies, doors });

  for(const door of (JSON.parse(doors) as { data: { id: string; is_bind_hub: boolean }[] }).data.filter((listed) => listed.is_bind_hub)) {

    official.intercept({ method: "GET", path: lockRulePath(door.id) }).reply(200, bodies.rules?.[door.id] ?? lockRuleBody());
  }
}

/* Count the door listings sent while the returned handle is held. A token 401 is settled by a second door listing, so a row asserts the settling read went out
 * exactly as often as it should: once beside a refused read, and never beside the reachability probe's own 401 or beside a listing the hook itself sent. The
 * count is read off the request-start channel, which publishes a request the mock goes on to refuse as well, so a request no interceptor answered is counted too.
 */
export function countDoorReads(): Disposable & { count: () => number } {

  const paths: string[] = [];
  const subscription = subscribeTo(channels.httpRequestStart, (message) => void paths.push(new URL(message.url).pathname));

  return { count: (): number => paths.filter((path) => (path === DOORS_PATH)).length, [Symbol.dispose]: (): void => subscription[Symbol.dispose]() };
}

// The refusal an Identity Enterprise controller answers every official call with: a 2xx whose envelope declines in the API's own vocabulary.
export const identityEnterpriseBody = (): string => JSON.stringify({ code: "CODE_OTHERS_UID_ADOPTED_NOT_SUPPORTED", msg: "not supported on this controller" });

/* A mocked controller with net connections disabled, so an unmocked request fails loudly rather than reaching a network. Both of the controller's addresses are
 * mocked separately, which is what lets a test assert that a mode never touched the other one.
 *
 * `host` is the URL authority the console answers on, an IPv6 literal bracketed and any port kept. The developer API answers on the same host at its own port, and
 * that host is read here through the platform's URL parser rather than through the library's own derivation, so a row on an authority carrying a port tests that
 * derivation rather than restating it.
 */
export function mockController(host = HOST): { agent: MockAgent; official: Interceptable; pool: Interceptable } {

  const agent = new UndiciMockAgent();

  agent.disableNetConnect();

  return { agent, official: agent.get("https://" + new URL("https://" + host).hostname + ":12445"), pool: agent.get("https://" + host) };
}

// Intercept the reads a credential connect makes, in the order it makes them, on the official pass's terms. The dashboard answers the default read, stating no
// door, unless a row hands in the locations it means.
export function interceptCredentialPass(pool: Interceptable, bodies: { dashboard?: readonly object[] } = {}): void {

  pool.intercept({ method: "GET", path: "/" }).reply(200, "", { headers: { "x-csrf-token": "csrf0" } });
  pool.intercept({ method: "POST", path: LOGIN_PATH }).reply(200, "", { headers: { "set-cookie": "TOKEN=abc", "x-csrf-token": "csrf1" } });
  pool.intercept({ method: "GET", path: CONTROLLER_PATH }).reply(200, controllerBody());
  pool.intercept({ method: "GET", path: TOPOLOGY_PATH }).reply(200, topologyBody());
  pool.intercept({ method: "GET", path: DASHBOARD_PATH }).reply(200, dashboardBody(bodies.dashboard));
  pool.intercept({ method: "GET", path: SELF_PATH }).reply(200, selfBody());
}

// What a connect captured: the client, the notification socket its factory built, and the URL and headers that socket was built with.
export interface CapturedConnect {

  client: AccessClient;
  headers: Record<string, string>;
  url: string;
  ws: FakeWebSocket;
}

// Connect against the mocked controller and capture the socket the factory built. `host` is the address the connect is configured with, exactly as a consumer
// would type it, and it defaults to the address the mocked controller answers on.
export async function connectCapturing(agent: MockAgent, identity: Partial<ConnectOptions>,
  { host = HOST, log = silentLog() }: { host?: string; log?: AccessLogging } = {}): Promise<CapturedConnect> {

  let ws: Nullable<FakeWebSocket> = null;
  let url = "";
  let headers: Record<string, string> = {};
  const client = await AccessClient.connect({ dispatcher: agent, host, log, refreshIntervalMs: false,
    webSocket: (socketUrl: string, socketHeaders: Record<string, string>) => {

      url = socketUrl;
      headers = socketHeaders;

      return (ws = new FakeWebSocket());
    }, ...identity } as ConnectOptions);

  assert.ok(ws, "the notification socket factory must have been invoked during connect");

  return { client, headers, url, ws };
}

// A connect that also records every event kind the store dispatched, which is how the write-path cardinality is asserted rather than inferred.
export async function connectCapturingWithDispatch(agent: MockAgent, identity: Partial<ConnectOptions>, kinds: string[]): Promise<CapturedConnect> {

  using dispatchSub = subscribeTo(channels.storeDispatch, (message) => void kinds.push(message.kind));

  /* The await belongs here rather than being dropped for a bare return of the promise. A `using` disposal runs at scope exit, so returning the promise itself
   * would take the subscription off before the connect has dispatched anything at all, and the recorder would answer empty.
   */
  return await connectCapturing(agent, identity);
}
