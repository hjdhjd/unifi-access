[**unifi-access**](../README.md)

***

[Home](../README.md) / AccessDoorStateRemainUnlockInterface

# Interface: AccessDoorStateRemainUnlockInterface

A description of the lock rule a door reports itself held by: `state` is the lock condition the rule holds the door in, `type` is the rule's name in the lock-rule
vocabulary, and `until` is when the rule ends, in epoch seconds. Every member is optional, because the capture in hand establishes the shape and none shows which
members the controller leaves out when it has nothing to report.

## Properties

| Property | Type |
| ------ | ------ |
| <a id="state"></a> `state?` | `string` |
| <a id="type"></a> `type?` | `string` |
| <a id="until"></a> `until?` | `number` |
