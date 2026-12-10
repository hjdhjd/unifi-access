[**unifi-access**](../README.md)

***

[Home](../README.md) / selectAccessPoints

# Function: selectAccessPoints()

```ts
function selectAccessPoints(state): readonly AccessStateDevice[];
```

The logical access points: one entry per door of each hub that drives several, presented as a device in its own right so that a consumer sees one piece of
hardware per door rather than one hub standing in for all of them.

Which hubs expand is the door rule [hubDoorScopes](hubDoorScopes.md) states, read without a model name: a hub-capable record whose port bindings name several doors - an
Enterprise Access Hub, a UA Retrofit Hub, a UA Gate hub - expands into one record per door, and is exactly the record the hub views withhold. Each synthesized
record takes its identity from the port extension binding its door, its `location_id` from that door, its `alias` from the name the controller wrote beside the
binding, and its `name` from the hub's alias, and it carries that one extension as its whole extension list, with every remaining hardware field coming from the
hub itself - the extension's `device_id` among them, which names the hub's own hardware. The controller's own records are left untouched: this is a derived
view, not a rewrite of state.

The result is empty on a controller with no multi-door hub, and on a client a token-only census seeded, whose records carry no port extensions.

## Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `state` | [`AccessState`](../type-aliases/AccessState.md) | The current state. |

## Returns

readonly [`AccessStateDevice`](../type-aliases/AccessStateDevice.md)[]

The synthesized access-point devices.
