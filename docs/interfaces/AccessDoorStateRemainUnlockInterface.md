[**unifi-access**](../README.md)

***

[Home](../README.md) / AccessDoorStateRemainUnlockInterface

# Interface: AccessDoorStateRemainUnlockInterface

A description of the lock rule a door reports itself held by. `type` is the rule's name in the lock-rule vocabulary: a temporary rule such as `keep_lock` or
`custom`, or `schedule` and `lock_early` where an unlock schedule, or the early end of one, governs the door, and the empty string where no rule stands, which is
the library's spelling of a report naming none. `until` is when the rule ends, in epoch seconds. `state` is the door's own lock as the controller derived it from
the hardware when it read the rule, not the condition the rule holds the door in: a door held under `keep_lock` reads `locked` because its relay is off.

Every member is optional, because the controller leaves out each one it holds no value for, and the no-rule value carries `type` alone.

## Properties

| Property | Type |
| ------ | ------ |
| <a id="state"></a> `state?` | `string` |
| <a id="type"></a> `type?` | `string` |
| <a id="until"></a> `until?` | `number` |
