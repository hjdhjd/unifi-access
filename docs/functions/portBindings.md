[**unifi-access**](../README.md)

***

[Home](../README.md) / portBindings

# Function: portBindings()

```ts
function portBindings(device): readonly AccessPortBinding[];
```

The doors a hub's ports are bound to: one binding per port that names a door, in the order the controller delivered them.

A hub records which door each of its ports serves as an extension of its own record, and the protocol tier's `readPortBindings` is where which extensions are port
bindings and what one of them says both live. This is that read over the stored record, so a consumer asking which ports a hub binds reads the rule the hub
handle's own door and the access-point expansion read too, rather than parsing the list separately. A per-door record of the expansion carries the one port
extension that binds its door, so it answers that one binding.

There are two quite different ways to get an empty list back, and both are honest. A record a token-only census produced carries no extensions, so it answers
empty until a device update of the original dialect delivers them. And single-door hardware that binds its port through no extension, a UA Hub, answers empty
because there is nothing to answer with, its door being its own location.

It is re-evaluated on every call rather than memoized, joining [tamperState](tamperState.md), [terminalInput](terminalInput.md) and [deviceAccessMethodStates](deviceAccessMethodStates.md) in the
per-record group the memo discipline does not cover: the answer is derived from one record a caller already holds rather than being a collection an observer
dedups against.

What a binding means is the consumer's to decide. Which of a multi-door hub's doors is the one it cares about is policy this library holds no opinion about, and
commanding a particular door of such hardware is that door's own access point rather than anything the order of this list implies.

## Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `device` | [`AccessStateDevice`](../type-aliases/AccessStateDevice.md) | Any device configuration record (only its extensions are read). |

## Returns

readonly [`AccessPortBinding`](../interfaces/AccessPortBinding.md)[]

The bindings in delivered order, one per port that names a door.
