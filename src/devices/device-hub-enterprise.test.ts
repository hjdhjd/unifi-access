/* Copyright(C) 2019-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * device-hub-enterprise.test.ts: Tests for the multi-door hub matrix - each door surfacing as its own handle while the whole-hub record stays out of the hub
 * views, the door a given handle addresses and the hardware its writes go to, a held handle whose record changed door count, and the uplink each synthesized door
 * and the hardware carrying it report.
 */
import { EAH_DOOR_2, EAH_DOOR_GARAGE, EAH_GARAGE_HUB_ID, EAH_ID, EAH_PORT_2, EAH_PORT_3, MINI_ID, READER_ID, UAH_ID, classifyAs,
  findPacket } from "../protocol/capture.helpers.ts";
import { SUCCESS, deviceFixture, doorStateEvent, intercept } from "./device.helpers.ts";
import { accessBootstrap2026Fixture, accessBootstrapEahFixture } from "../protocol/topology.fixtures.ts";
import { describe, test } from "node:test";
import { expectAt, present, settle, settleUntil } from "homebridge-plugin-utils/testing";
import { AccessCapabilityError } from "../errors.ts";
import { AccessDeviceRegistry } from "./registry.ts";
import type { AccessOfficialLockRule } from "../official/spaces.ts";
import type { AccessRoutingView } from "../client/routing.ts";
import type { AccessTypedEvent } from "../protocol/events.ts";
import assert from "node:assert/strict";

// The captured ring specimen, a reader's call, as though the named hardware had rung: the device it names is the member the reply's guard and path read.
const ringOf = (device: string): Extract<AccessTypedEvent, { kind: "doorbellRing" }> => {

  const ring = classifyAs(findPacket((entry) => entry.event === "access.remote_view", "the historical ring specimen"), "doorbellRing");

  return { ...ring, payload: { ...ring.payload, "device_id": device } };
};

describe("the multi-door hub matrix", () => {

  test("every port surfaces as its own handle while the whole-hub record is withheld from the hub views", () => {

    const { registry } = deviceFixture(accessBootstrapEahFixture);
    const points = registry.accessPoints();

    assert.equal(points.length, 8, "one handle per door-serving port");
    assert.ok(points.every((point) => point.id !== EAH_ID), "no handle carries the whole hub's identity");

    // The two hub accessors share one predicate, so both must withhold the record - and both are asserted, because a consumer can arrive through either.
    assert.equal(registry.hub(EAH_ID), undefined, "the whole-hub record answers no hub handle");
    assert.ok(!registry.hubs().some((hub) => hub.id === EAH_ID), "and it is absent from the collection too");

    // It stays fully reachable for configuration, which is what makes the withholding a routing decision rather than a hidden record.
    assert.equal(registry.device(EAH_ID)?.id, EAH_ID);
    assert.equal(registry.device(EAH_ID)?.config.extensions?.length, points.length, "its record carries every port the handles split");

    assert.equal(registry.accessPoint(EAH_PORT_2)?.id, EAH_PORT_2);
    assert.equal(registry.accessPoint("no-such-port"), undefined);
  });

  test("two ports' unlocks address two different doors", async () => {

    const fixture = deviceFixture(accessBootstrapEahFixture);
    const port2 = present(fixture.registry.accessPoint(EAH_PORT_2), "port 2");
    const port3 = present(fixture.registry.accessPoint(EAH_PORT_3), "port 3");

    const door2 = port2.config.location_id;
    const door3 = port3.config.location_id;

    assert.equal(door2, EAH_DOOR_2);
    assert.notEqual(door2, door3, "the two ports serve different doors");

    intercept(fixture, { method: "PUT", path: "/proxy/access/api/v2/location/" + door2 + "/unlock" });
    intercept(fixture, { method: "PUT", path: "/proxy/access/api/v2/location/" + door3 + "/unlock" });

    await port2.unlock();
    await port3.unlock();

    // The synthesized record carries the port's own door and no extensions, so each handle resolves to its own door by construction.
    assert.deepEqual(fixture.captured.map((request) => request.path),
      [ "/proxy/access/api/v2/location/" + door2 + "/unlock", "/proxy/access/api/v2/location/" + door3 + "/unlock" ]);
  });

  test("a door's device-addressed writes go to the hub's own hardware, naming the door where the request does", async () => {

    const fixture = deviceFixture(accessBootstrapEahFixture);
    const port2 = present(fixture.registry.accessPoint(EAH_PORT_2), "port 2");

    assert.equal(port2.config.unique_id, EAH_PORT_2, "the handle reads the synthesized record rather than the hub's");
    assert.equal(port2.id, EAH_PORT_2, "and keeps the port's own identity");
    assert.equal(port2.hubId, EAH_ID, "while its hardware is the hub's");

    intercept(fixture, { method: "PUT", path: "/proxy/access/api/v2/device/" + EAH_ID + "/lock_rule?get_result=true&location_id=" + EAH_DOOR_2 });
    intercept(fixture, { body: SUCCESS, method: "PUT", path: "/proxy/access/api/v2/device/" + EAH_ID + "/restart" });
    intercept(fixture, { method: "PUT", path: "/proxy/access/api/v2/device/" + EAH_ID + "/configs" });
    intercept(fixture, { method: "PUT", path: "/proxy/access/api/v2/device/" + EAH_ID + "/settings" });

    await port2.setLockRule({ type: "reset" });
    await port2.restart();
    await port2.updateDevice({ "alias": "Test Name 99" });
    await port2.setAccessMethod("nfc", true);

    assert.deepEqual(fixture.captured.map((request) => request.path), [
      "/proxy/access/api/v2/device/" + EAH_ID + "/lock_rule?get_result=true&location_id=" + EAH_DOOR_2, "/proxy/access/api/v2/device/" + EAH_ID + "/restart",
      "/proxy/access/api/v2/device/" + EAH_ID + "/configs", "/proxy/access/api/v2/device/" + EAH_ID + "/settings" ]);
  });

  test("every routing decision a door asks for names the hub's own hardware", async () => {

    /* A routing view that records the device each request names and carries nothing, so the firmware floor, the official access-method write and every refusal
     * the service would compose read the hub's identity rather than a port's, which has no firmware and no official settings of its own.
     */
    const fixture = deviceFixture(accessBootstrapEahFixture);
    const named: string[] = [];
    const record = async (request: { deviceId: string }): Promise<void> => {

      named.push(request.deviceId);
    };
    const routing: AccessRoutingView = { routedAccessMethod: record, routedClose: record, routedDirect: record,
      routedLockRule: async (request: { deviceId: string }): Promise<AccessOfficialLockRule> => {

        named.push(request.deviceId);

        return { "ended_time": 0, "type": "reset" };
      }, routedOpen: record, routedSetLockRule: record, routedStop: record, routedUnlock: record };
    const port2 = present(new AccessDeviceRegistry({ ...fixture.ctx, routing }).accessPoint(EAH_PORT_2), "port 2");

    await port2.unlock();
    await port2.close();
    await port2.open();
    await port2.stop();
    await port2.setLockRule({ type: "reset" });
    await port2.lockRule();
    await port2.setAccessMethod("nfc", true);
    await port2.restart();
    await port2.answerDoorbell(ringOf(EAH_ID));

    assert.equal(named.length, 9);
    assert.ok(named.every((device) => device === EAH_ID), "every request names the hub: " + named.join(", "));
  });

  test("a door of a multi-door hub reads its own rule on the hub's direct resource, naming its door, as a whole hub does", async () => {

    /* A credential-only client holds no official path, so the direct read is the only one, and it names the door it asks about beside the hub's address: the
     * controller's handler reads the rule of the door the query names, each door of a hub driving several among them. A door the handle does not drive stays a
     * read the direct path makes no claim to, and is refused without a request.
     */
    const fixture = deviceFixture(accessBootstrapEahFixture);
    const port2 = present(fixture.registry.accessPoint(EAH_PORT_2), "port 2");
    const garage = present(fixture.registry.hub(EAH_GARAGE_HUB_ID), "the garage door's UA Hub");
    const answer = JSON.stringify({ "code": 1, "codeS": "SUCCESS", "data": { "end_time_interval": 0, "type": "reset" }, "msg": "success" });

    await assert.rejects(port2.lockRule({ doorId: garage.doorId }), AccessCapabilityError);
    assert.equal(fixture.captured.length, 0, "nothing was sent for a door the handle does not drive");

    intercept(fixture, { body: answer, method: "GET", path: "/proxy/access/api/v2/device/" + EAH_ID + "/lock?location_id=" + port2.doorId });
    intercept(fixture, { body: answer, method: "GET", path: "/proxy/access/api/v2/device/" + EAH_GARAGE_HUB_ID + "/lock?location_id=" + garage.doorId });

    assert.deepEqual(await port2.lockRule(), { "ended_time": 0, "type": "reset" }, "the door reads its own rule on its hub's resource");
    assert.deepEqual(await garage.lockRule(), { "ended_time": 0, "type": "reset" }, "and the whole hub reads its door's rule the same way");
    assert.deepEqual(fixture.captured.map((request) => request.path), [ "/proxy/access/api/v2/device/" + EAH_ID + "/lock?location_id=" + port2.doorId,
      "/proxy/access/api/v2/device/" + EAH_GARAGE_HUB_ID + "/lock?location_id=" + garage.doorId ]);
  });

  test("a door answers its own hub's doorbell ring", async () => {

    // The ring names the hub's hardware, which is the door handle's hardware too, so the guard compares the address rather than the port's own identity.
    const fixture = deviceFixture(accessBootstrapEahFixture);
    const port2 = present(fixture.registry.accessPoint(EAH_PORT_2), "port 2");
    const ring = ringOf(EAH_ID);

    intercept(fixture, { method: "POST", path: "/proxy/access/api/v2/device/" + EAH_ID + "/reply_remote" });

    await port2.answerDoorbell(ring);

    assert.deepEqual(fixture.captured.map((request) => request.path), ["/proxy/access/api/v2/device/" + EAH_ID + "/reply_remote"]);
    await assert.rejects(port2.answerDoorbell(ringOf(EAH_GARAGE_HUB_ID)), TypeError, "and refuses a ring another hub's hardware raised");
  });

  test("a held whole-hub handle reads as absent once its record drives several doors", () => {

    /* The garage door's UA Hub drives one door, so it is a hub handle. A refresh that binds two ports of it to two doors makes it a multi-door hub, and the handle
     * held across that refresh reads as absent rather than commanding one of the two.
     */
    const { registry, store } = deviceFixture(accessBootstrapEahFixture);
    const garage = present(registry.hub(EAH_GARAGE_HUB_ID), "the garage door's UA Hub");
    const ports = present(store.snapshot().devices.get(EAH_ID)?.extensions, "the Enterprise hub's ports").slice(0, 2)
      .map((port, index) => ({ ...port, "device_id": EAH_GARAGE_HUB_ID, "unique_id": "00000000-0000-4000-8000-00000000000" + String(index) }));

    assert.equal(garage.doorId, EAH_DOOR_GARAGE);

    store.dispatch({ eventName: "access.data.device.update", id: EAH_GARAGE_HUB_ID, kind: "deviceChanged", payload: { "extensions": ports } });

    assert.equal(garage.peek(), undefined, "the held handle no longer reads a record");
    assert.throws(() => garage.doorId, ReferenceError, "so a door command through it fails loudly rather than picking a door");
    assert.equal(registry.hub(EAH_GARAGE_HUB_ID), undefined, "and the registry mints none for it");
    assert.equal(registry.accessPoints().filter((point) => point.hubId === EAH_GARAGE_HUB_ID).length, 2, "its doors are access points now");
  });

  test("a door takes the hardware its port names as its address, rather than the record the port sits on", () => {

    /* A port extension names the hardware it belongs to, and every write through its door's handle goes there. No capture holds a record whose ports name other
     * hardware, so the row builds one from the captured hub to hold the address to the port's word rather than to the record carrying it.
     */
    const { registry, store } = deviceFixture(accessBootstrapEahFixture);
    const ports = present(store.snapshot().devices.get(EAH_ID)?.extensions, "the Enterprise hub's ports").map((port) => ({ ...port, "device_id": "ffeeddccbbaa" }));

    store.dispatch({ eventName: "access.data.device.update", id: EAH_ID, kind: "deviceChanged", payload: { "extensions": ports } });

    assert.equal(present(registry.accessPoint(EAH_PORT_2), "port 2").hubId, "ffeeddccbbaa");
  });

  test("a held UA Hub handle reads as absent once its door leaves the state, because that door is its location", () => {

    /* A UA Hub binds no port, so its one door is its own location, and once the state no longer holds that door the hub drives none. A Mini keeps its handle in the
     * same case, because its port binding names its door whatever the state holds: the door rule takes a binding at its word and holds a location to the doors it knows.
     */
    const { registry, store } = deviceFixture(accessBootstrapEahFixture);
    const garage = present(registry.hub(EAH_GARAGE_HUB_ID), "the garage door's UA Hub");

    store.applyCensus({ devices: [], doorStates: [], doors: [...store.snapshot().doors.values()].filter((door) => door.unique_id !== EAH_DOOR_GARAGE) },
      { complete: true });

    assert.equal(garage.peek(), undefined, "the held handle no longer reads a record");
    assert.equal(registry.hub(EAH_GARAGE_HUB_ID), undefined, "and the registry mints none for it");
    assert.equal(registry.device(EAH_GARAGE_HUB_ID)?.id, EAH_GARAGE_HUB_ID, "while the hardware itself is still a device");
  });

  test("each port handle reads its own door's state and not a sibling's", () => {

    const { registry, store } = deviceFixture(accessBootstrapEahFixture);
    const port2 = present(registry.accessPoint(EAH_PORT_2), "port 2");
    const port3 = present(registry.accessPoint(EAH_PORT_3), "port 3");

    const door2 = port2.config.location_id;
    const door3 = port3.config.location_id;

    // Two doors reporting different states, so reading one handle's state cannot accidentally satisfy the other's assertion.
    store.dispatch(doorStateEvent(door2, "unlocked"));
    store.dispatch(doorStateEvent(door3, "locked"));

    assert.equal(port2.doorState?.lock, "unlocked");
    assert.equal(port2.doorState.location_id, door2);
    assert.equal(port3.doorState?.lock, "locked");
    assert.equal(port3.doorState.location_id, door3);
  });

  test("a port handle observes through the expansion and survives an unrelated device's change", async () => {

    const { registry, store } = deviceFixture(accessBootstrapEahFixture);
    const port2 = present(registry.accessPoint(EAH_PORT_2), "port 2");

    const ac = new AbortController();
    const seen: string[] = [];
    const done = (async (): Promise<void> => {

      for await(const updated of port2.observe({ signal: ac.signal })) {

        seen.push(updated.config.ip ?? "");
      }
    })();

    await settle();

    // A device that is not this port's hub changes: the port's own record is rebuilt from an unchanged hub record, so its observer must stay asleep.
    store.dispatch({ eventName: "access.data.device.update", id: EAH_GARAGE_HUB_ID, kind: "deviceChanged", payload: { "ip": "172.16.9.9" } });
    await settle();
    assert.equal(seen.length, 0, "an unrelated device must not wake a port handle");

    // Its own hub changing does wake it.
    store.dispatch({ eventName: "access.data.device.update", id: EAH_ID, kind: "deviceChanged", payload: { "ip": "172.16.9.8" } });
    await settleUntil(() => seen.length === 1, { description: "port 2's observer to see its own hub's change" });
    assert.deepEqual(seen, ["172.16.9.8"]);

    ac.abort();
    await done;
  });

  /* The uplink assertions live beside the port matrix because the port is what makes the question hard. Every other record answers it out of its own fields; a
   * synthesized port cannot, so the whole classification is asserted here against real synthesis and against the captured devices that give it its contrast.
   */
  test("a synthesized port reports no uplink, and neither does the hub whose hardware it is", () => {

    const { registry } = deviceFixture(accessBootstrapEahFixture);
    const points = registry.accessPoints();

    assert.equal(points.length, 8, "one handle per door-serving port");

    // Each port record inherits the hub's own self-referential uplink field beside an identifier of its own, so reading that field raw would report every
    // port as attached to the hub it is part of.
    assert.ok(points.every((point) => point.uplinkId === null), "a port is hub hardware wearing a port's identity, so nothing carries it");

    // The whole-hub record is the same fact from the other side: the controller writes its uplink as a reference to itself.
    assert.equal(registry.device(EAH_ID)?.uplinkId, null);
  });

  test("a device reports the identifier of the hub that carries it", () => {

    const { registry } = deviceFixture(accessBootstrap2026Fixture);

    // Captured material rather than a constructed case - the reader on this door genuinely runs its uplink through the hub beside it.
    assert.equal(registry.device(READER_ID)?.uplinkId, UAH_ID);
    assert.equal(registry.device(UAH_ID)?.uplinkId, null, "the hub connects in its own right");
  });

  test("an empty uplink field reads as a device that connects in its own right", () => {

    const bootstrap = structuredClone(accessBootstrap2026Fixture);
    const group = present(bootstrap.floors?.[0]?.doors?.[1]?.device_groups[0], "the second door's device group");
    const reader = expectAt(group, 1, "the reader");

    assert.equal(reader.unique_id, READER_ID);

    // The controller spells the same thing two ways, and no capture carries the empty spelling - so this one is constructed.
    group[1] = { ...reader, "connected_uah_id": "" };

    const { registry } = deviceFixture(bootstrap);

    assert.equal(registry.device(READER_ID)?.uplinkId, null);
  });

  test("a hub-capable device still reports the device that carries it", () => {

    const bootstrap = structuredClone(accessBootstrap2026Fixture);
    const group = present(bootstrap.floors?.[0]?.doors?.[1]?.device_groups[0], "the second door's device group");
    const hub = expectAt(group, 0, "the hub");

    assert.equal(hub.unique_id, UAH_ID);
    assert.ok(hub.capabilities.includes("is_hub"), "this assertion needs a record the controller marks hub-capable");

    group[0] = { ...hub, "connected_uah_id": MINI_ID };

    const { registry } = deviceFixture(bootstrap);

    // Hub capability is not the question. A port is exempt because of how it came to exist, not because of what it can do, and every port inherits its hub's
    // capabilities through the expansion - so classifying on capability would pass every other assertion here and fail this one.
    assert.equal(registry.device(UAH_ID)?.uplinkId, MINI_ID);
  });
});
