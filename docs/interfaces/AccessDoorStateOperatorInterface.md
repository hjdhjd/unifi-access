[**unifi-access**](../README.md)

***

[Home](../README.md) / AccessDoorStateOperatorInterface

# Interface: AccessDoorStateOperatorInterface

A description of one operator a gate drives, declared from the controller's own type definitions with no capture in hand, each member under the name and type
those definitions give it. The definitions send every member, `reader_ids` as `null` where they hold no list at all, and each is optional here for the reason
every other entry member is: a report states what its source established.

## Properties

| Property | Type |
| ------ | ------ |
| <a id="direction"></a> `direction?` | `string` |
| <a id="is_gate_button"></a> `is_gate_button?` | `boolean` |
| <a id="lock"></a> `lock?` | `string` |
| <a id="operator"></a> `operator?` | `string` |
| <a id="reader_ids"></a> `reader_ids?` | `Nullable`\<`string`[]\> |
