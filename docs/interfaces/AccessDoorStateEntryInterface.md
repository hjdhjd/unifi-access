[**unifi-access**](../README.md)

***

[Home](../README.md) / AccessDoorStateEntryInterface

# Interface: AccessDoorStateEntryInterface

A description of one door's live state, as the controller reports it on its newer notification dialect. Verified against live captures: a door hub sends an array of
these under `location_states` on a device update, and a door location sends the identical shape as its `state` member on a location update. The controller's
dashboard read answers each device's doors in the same shape, built by the same builder, which is how a client holding credentials states every door a hub
drives at connect.

`lock` and `dps` are the two members a consumer reads first. `lock` reports the lock's own condition, observed as `locked` and `unlocked`. `dps` reports the door
position sensor, observed as `close`, `open`, and `none` - the last on a door whose sensor is not wired, which is also what `dps_connected` reports as `false`.
Both vocabularies are open strings the controller chooses rather than closed unions, because a hub class this library has never seen may report a value neither
capture generation carries, and a closed union would make that value unrepresentable rather than merely unfamiliar.

The alarm and suspension members reflect per-hub-class presence rather than a sparse payload: a door reporting no alarm and no suspension omits them entirely, and
the same door carries them on a later report when the condition arises. A carrier's report states its door's whole condition, so on a report an absent alarm or
suspension means the condition has cleared.

`remain_unlock` is the lock rule the door reports itself held by, which each carrier and the dashboard read deliver beside the door's own lock and position. Each
is built by the controller's one door-state builder, which includes the rule exactly while a rule or a live unlock schedule stands and leaves it out otherwise,
so the library admits an entry naming no rule with the empty `type`: its spelling of the controller's omission on a whole statement, and the spelling the
official lock-rule read answers an idle door with. That reading rests on the builder of UniFi Access 4.3.24 and later. An absent `remain_unlock` therefore
means "not established" on every entry, a report's included, while every other member keeps the meaning the paragraphs here give it.

The gate members and the schedule members are declared from the controller's own type definitions rather than from a capture, and no capture in hand carries
any of them, so each is typed as those definitions marshal it and no value of any is known. `hub_gate_door_mode` is a gate's operating mode and
`manually_action_button_number` its button count, both absent on hardware that is no gate: the controller's own web interface reads a door as a gate when its mode
is set to anything but `none`. [AccessGateSetup](../type-aliases/AccessGateSetup.md) states what each mode and button count means, and [gateSetup](../functions/gateSetup.md) reads them from the gate port's own
configuration, which the topology and an original-dialect device update carry where an entry seeded from the topology or the official API carries neither
member. `operators` describes the operators a gate drives, and `unlock_schedule` and `enable` are the definitions' schedule string and enable flag. Which buttons
a consumer offers for a gate is policy this library holds no opinion about, so these members are published as the controller reports them.

Every member but the door's own identity is optional, which describes what an entry's source established rather than a sparse wire. A door hub reports the whole
record on every notification, so an entry born from one of its reports carries them all, while hardware this library holds no capture of may report fewer members and
its entries carry what it sent. The dashboard read's entries are read exactly as reports are. An entry can also be seeded at connect from what a controller's other
surfaces answer about a door, and those surfaces answer less: hardware flags establish position only where a sensor is wired, and the official API knows nothing
about wiring at all. Requiring a member would force such an entry to invent a value for something nothing asked, so an entry states what its source established
and stays silent on the rest. On a seeded or fact entry a consumer therefore reads an absent member as "not established", distinct from a `dps` of `none` or an
`is_unavailable` of `false`, which are the controller positively reporting a condition.

## Properties

| Property | Type |
| ------ | ------ |
| <a id="alarms"></a> `alarms?` | [`AccessDoorStateAlarmInterface`](AccessDoorStateAlarmInterface.md)[] |
| <a id="dps"></a> `dps?` | `string` |
| <a id="dps_connected"></a> `dps_connected?` | `boolean` |
| <a id="emergency"></a> `emergency?` | [`AccessDoorStateEmergencyInterface`](AccessDoorStateEmergencyInterface.md) |
| <a id="enable"></a> `enable?` | `boolean` |
| <a id="hub_gate_door_mode"></a> `hub_gate_door_mode?` | `string` |
| <a id="is_unavailable"></a> `is_unavailable?` | `boolean` |
| <a id="location_id"></a> `location_id` | `string` |
| <a id="lock"></a> `lock?` | `string` |
| <a id="manually_action_button_number"></a> `manually_action_button_number?` | `number` |
| <a id="operators"></a> `operators?` | [`AccessDoorStateOperatorInterface`](AccessDoorStateOperatorInterface.md)[] |
| <a id="remain_unlock"></a> `remain_unlock?` | [`AccessDoorStateRemainUnlockInterface`](AccessDoorStateRemainUnlockInterface.md) |
| <a id="unlock_schedule"></a> `unlock_schedule?` | `string` |
| <a id="unlock_suspend"></a> `unlock_suspend?` | [`AccessDoorStateSuspendInterface`](AccessDoorStateSuspendInterface.md) |
