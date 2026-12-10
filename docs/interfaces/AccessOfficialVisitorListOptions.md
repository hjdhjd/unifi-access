[**unifi-access**](../README.md)

***

[Home](../README.md) / AccessOfficialVisitorListOptions

# Interface: AccessOfficialVisitorListOptions

List visitors. A `keyword` prefix-matches the first and last name, and disables the status filter while it is present. `status` names the state to narrow to by
the reference's integer code for it: 1 `UPCOMING`, 2 `VISITED`, 3 `VISITING`, 4 `CANCELLED`, 5 `NO_VISIT`, and 6 `ACTIVE`.

## Extends

- [`AccessOfficialPageOptions`](AccessOfficialPageOptions.md)

## Properties

| Property | Type | Inherited from |
| ------ | ------ | ------ |
| <a id="expand"></a> `expand?` | readonly [`AccessOfficialVisitorExpand`](../type-aliases/AccessOfficialVisitorExpand.md)[] | - |
| <a id="keyword"></a> `keyword?` | `string` | - |
| <a id="pagenum"></a> `pageNum?` | `number` | [`AccessOfficialPageOptions`](AccessOfficialPageOptions.md).[`pageNum`](AccessOfficialPageOptions.md#pagenum) |
| <a id="pagesize"></a> `pageSize?` | `number` | [`AccessOfficialPageOptions`](AccessOfficialPageOptions.md).[`pageSize`](AccessOfficialPageOptions.md#pagesize) |
| <a id="status"></a> `status?` | `1` \| `4` \| `2` \| `5` \| `6` \| `3` | - |
