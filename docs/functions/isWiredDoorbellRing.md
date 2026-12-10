[**unifi-access**](../README.md)

***

[Home](../README.md) / isWiredDoorbellRing

# Function: isWiredDoorbellRing()

```ts
function isWiredDoorbellRing(eventName): boolean;
```

Whether a doorbell ring came from a doorbell wired to a hub rather than from a reader's call, read from the name the ring arrived under. A wired ring and a
reader's call share one event kind and one payload, and differ in how the controller takes a reply to them, which `answerDoorbell` and `declineDoorbell` settle
on their own, so a consumer reads this to tell the two apart rather than spelling the wired name itself.

## Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `eventName` | `string` | The name a ring arrived under: a `doorbellRing` event's `eventName`, or a raw packet's `event`. |

## Returns

`boolean`

`true` for a ring from a wired doorbell, `false` for any other name.
