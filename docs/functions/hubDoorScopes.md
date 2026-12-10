[**unifi-access**](../README.md)

***

[Home](../README.md) / hubDoorScopes

# Function: hubDoorScopes()

```ts
function hubDoorScopes(device, doors): Generator<AccessHubDoorScope>;
```

The doors a hub drives, one scope per distinct door, in the order the controller delivered the bindings naming them.

This is the one rule for which doors a piece of hardware drives. The reducer's door-state seed reads each door from the hardware this answers drives it, so a door
a building-hosted hub serves through a port binding is seeded from that hub's own port. It reads no model name, so a hub this library has never seen answers by the
same rule the day it ships.

A port binding names its door, and the first binding naming a door is that door's scope, so two ports bound to one door make one scope rather than two handles
for one door. A port extension naming no door binds nothing and makes no scope. A record binding no port at all - a UA Hub, which records no port extension, or
a record a token-only census produced, which carries no extensions - drives the location it is placed at when that location is a door, and nothing otherwise:
hardware the building hosts directly and binds no port to drives no door, which is what an elevator controller is. The door test is the caller's, because the
doors a state holds are the state's to say rather than this tier's.

It yields rather than answering a list because a reader asking whether a record drives exactly one door has its answer at the second scope and need read no
further.

## Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `device` | [`AccessHubDoorScopeSource`](../interfaces/AccessHubDoorScopeSource.md) | Any device record (its extensions, its identity and its placement are read). |
| `doors` | `Pick`\<`ReadonlySet`\<`string`\>, `"has"`\> | The doors the state holds, read for membership alone. |

## Returns

`Generator`\<[`AccessHubDoorScope`](../type-aliases/AccessHubDoorScope.md)\>

Each door the record drives, yielded as it is met.
