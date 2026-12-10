[**unifi-access**](../README.md)

***

[Home](../README.md) / AccessHubDoorScopeSource

# Interface: AccessHubDoorScopeSource

What the door-scope read reads off a device record: its port bindings, each beside the identity of the extension carrying it and the hardware that extension
belongs to, and the record's own identity and placement for the hub that binds no port.

Declared structurally on the same terms as [AccessPortBindingSource](AccessPortBindingSource.md), which it extends. Both the wire's device record and the reducer's stored form satisfy it.

## Extends

- [`AccessPortBindingSource`](AccessPortBindingSource.md)

## Properties

| Property | Modifier | Type | Overrides |
| ------ | ------ | ------ | ------ |
| <a id="extensions"></a> `extensions?` | `readonly` | readonly (\{ `extension_name`: `string`; `source_id?`: `string`; `target_config?`: readonly \{ `config_key`: `string`; `config_value`: `string` \| `number` \| `boolean`; \}[]; `target_name?`: `string`; `target_value?`: `string`; \} & \{ `device_id`: `string`; `unique_id`: `string`; \})[] | [`AccessPortBindingSource`](AccessPortBindingSource.md).[`extensions`](AccessPortBindingSource.md#extensions) |
| <a id="location_id"></a> `location_id` | `readonly` | `string` | - |
| <a id="unique_id"></a> `unique_id` | `readonly` | `string` | - |
