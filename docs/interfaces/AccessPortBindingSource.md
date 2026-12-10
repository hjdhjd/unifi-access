[**unifi-access**](../README.md)

***

[Home](../README.md) / AccessPortBindingSource

# Interface: AccessPortBindingSource

What the port-binding reads read off a device record.

Declared structurally rather than as the stored device record, so this module depends on exactly the members it consults and takes no type edge to the reducer.
Each member serves one read. `extension_name` is what tells a port binding from every other extension kind a record can carry; `target_value` is the bound door's
identity; `target_name` is what the controller wrote beside it; `source_id` names the port the binding belongs to; and `target_config` holds the rows the relay and
door-position keys are read from. Both the wire's device record and the reducer's stored form satisfy this.

## Extended by

- [`AccessHubDoorScopeSource`](AccessHubDoorScopeSource.md)

## Properties

| Property | Modifier | Type |
| ------ | ------ | ------ |
| <a id="extensions"></a> `extensions?` | `readonly` | readonly \{ `extension_name`: `string`; `source_id?`: `string`; `target_config?`: readonly \{ `config_key`: `string`; `config_value`: `string` \| `number` \| `boolean`; \}[]; `target_name?`: `string`; `target_value?`: `string`; \}[] |
