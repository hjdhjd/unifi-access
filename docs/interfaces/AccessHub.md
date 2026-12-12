[**unifi-access**](../README.md)

***

[Home](../README.md) / AccessHub

# Interface: AccessHub

A hub-capable device driving one door, as a live projection carrying the commands that act on that door.

The distinction from [AccessDevice](AccessDevice.md) is what the commands address. A device command targets the hardware; a hub's door commands target the *door*, which
is a separate resource on the controller. That is what lets one multi-door hub drive several doors independently: each port is bound to its own door, and the
registry mints a handle per door whose door commands resolve to that door while its device-addressed writes go to the hub's own hardware, published as
[AccessHub.hubId](#hubid).

Every command here is write-through, like every other command in the tier: the controller acts, and the projection reflects it once the realtime stream reports
the change.

## Extends

- [`AccessDevice`](AccessDevice.md)

## Properties

| Property | Modifier | Type | Description | Inherited from |
| ------ | ------ | ------ | ------ | ------ |
| <a id="id"></a> `id` | `readonly` | `string` | The device's stable identity, the `unique_id` the controller assigned it. | [`AccessDevice`](AccessDevice.md).[`id`](AccessDevice.md#id) |

## Accessors

### accessMethodStates

#### Get Signature

```ts
get accessMethodStates(): Partial<Readonly<Record<AccessMethod, boolean>>>;
```

What this device's own configuration rows say about each access method, read through the state tier's own `deviceAccessMethodStates` selector: `true` for a
method its row reports enabled, `false` for one reported disabled, and no entry where no row establishes a reading - a method the device has no row for, a
record carrying no configuration rows at all as every token-only census produces, or a row carrying a value outside the `"yes"` and `"no"` pair. That
selector's own documentation is the full statement of the contract.

##### Throws

If the device is no longer present in the controller state.

##### Returns

`Partial`\<`Readonly`\<`Record`\<[`AccessMethod`](../type-aliases/AccessMethod.md), `boolean`\>\>\>

#### Inherited from

[`AccessDevice`](AccessDevice.md).[`accessMethodStates`](AccessDevice.md#accessmethodstates)

***

### config

#### Get Signature

```ts
get config(): Readonly<TConfig>;
```

The record's current configuration, read through to the live store snapshot.

##### Throws

If the record is no longer present in the controller state.

##### Returns

`Readonly`\<`TConfig`\>

The current configuration.

#### Inherited from

[`AccessDevice`](AccessDevice.md).[`config`](AccessDevice.md#config)

***

### door

#### Get Signature

```ts
get door(): AccessStateDoor | undefined;
```

The door record this hub drives, as the census of the controller's doors carried it - its names above all, which is what a consumer naming this door in its own
output reads rather than reaching around the projection into the state snapshot for it. Reading it through the hub keeps a consumer from re-deriving which
door this hardware acts on, exactly as [AccessHub.doorState](#doorstate) does, and both getters resolve that door the same way - through [AccessHub.doorId](#doorid).

It is `undefined` where the state holds no record for the door, which is what a census that never carried the door looks like from here.

##### Throws

If the device is no longer present in the controller state.

##### Returns

[`AccessStateDoor`](../type-aliases/AccessStateDoor.md) \| `undefined`

***

### doorId

#### Get Signature

```ts
get doorId(): string;
```

The door this handle acts on - the identity its commands address and its [AccessHub.doorState](#doorstate) reads - read through the protocol tier's one door rule,
`hubDoorScopes`: the door the record's port binding names where it binds one, and the device's own location where it binds none and that location is a door.

Every handle drives exactly one door, which is what the registry mints them by. A single-door hub's record has one door scope, whether its port binding names its
door - a UA Hub Door Mini, a UA Ultra - or its location is its door - a UA Hub. A door of a multi-door hub is a record carrying the one port extension binding
that door, so it has that one scope by construction rather than by a special case. Publishing the resolution keeps it single-sourced: a consumer matching a
topology door to the handle that drives it reads this rather than restating the port-extension rule.

##### Throws

If the device is no longer present in the controller state, or no longer drives exactly one door.

##### Returns

`string`

***

### doorState

#### Get Signature

```ts
get doorState(): 
  | AccessDoorStateEntryInterface
  | undefined;
```

The door's live state: what it last reported, what the controller's dashboard read stated of it, the facts the official API's door listing gave, the lock rule
a token-only client's rule read established, or, before any of those said anything, what its serving hardware was read to establish.

A door reached this way is `undefined` only when no source had anything to say about it. The members are individually optional for the same reason, so a
reading established from hardware flags states what those flags proved and stays silent on the rest. Reading it through the hub is what keeps a consumer from
having to re-derive which door this hardware drives, which is a resolution the hub already owns.

##### Throws

If the device is no longer present in the controller state.

##### Returns

  \| [`AccessDoorStateEntryInterface`](AccessDoorStateEntryInterface.md)
  \| `undefined`

***

### hubId

#### Get Signature

```ts
get hubId(): string;
```

The hardware this handle's device-addressed writes go to: the hub's own `unique_id`. On a whole hub it is the handle's own [AccessDevice.id](AccessDevice.md#id); on one door
of a hub driving several it is the hub's, where the handle's own identity is the port extension's, so a consumer grouping the doors of one piece of hardware
groups them by this.

Every write the handle makes to the hardware - a lock rule, a configuration write, an access-method switch, a restart, a doorbell reply - and every routing
decision it asks for addresses this, so a door's routing reads the hub's firmware and the hub's official settings. The door commands address the door itself.
Writes at a multi-door hub's own address act on the whole hub; the lock rule names its door beside the address, which is the form the controller's own web
interface sends, and the configuration, access-method and restart writes rest on the port extension's `device_id` naming the hub, with no capture of one sent
from such a hub's door.

##### Returns

`string`

***

### isOnline

#### Get Signature

```ts
get isOnline(): boolean;
```

Whether the controller currently reports this device as online.

This reads the controller's own `is_online` and nothing else. The record carries neighboring flags - adopted, managed, connected - that describe how the
device is enrolled rather than whether it is reachable now, and a consumer wanting a stricter definition composes them itself off `config`. Folding them in
here would make this getter one consumer's policy rather than the controller's report.

##### Throws

If the device is no longer present in the controller state.

##### Returns

`boolean`

#### Inherited from

[`AccessDevice`](AccessDevice.md).[`isOnline`](AccessDevice.md#isonline)

***

### isTamperCapable

#### Get Signature

```ts
get isTamperCapable(): boolean;
```

Whether this device's hardware can detect tampering, read through the state tier's own `isTamperCapable` predicate.

It is mirrored here where the role classification is not, because a hub's role produces a projection class a consumer can ask about directly and this one
produces none: there is no tamper-capable subclass to test, so the handle is where a consumer asks. Both censuses establish the capability, so this answers
whichever way the client connected.

##### Throws

If the device is no longer present in the controller state.

##### Returns

`boolean`

#### Inherited from

[`AccessDevice`](AccessDevice.md).[`isTamperCapable`](AccessDevice.md#istampercapable)

***

### name

#### Get Signature

```ts
get name(): string;
```

The device's display name, as [deviceDisplayName](../functions/deviceDisplayName.md) answers it: the alias an administrator gave it when there is one, and the controller's own name
for the hardware otherwise. The rule and its rationale live with that selector, so a consumer labelling a device from its record and a handle reading its
own name cannot drift apart.

##### Throws

If the device is no longer present in the controller state.

##### Returns

`string`

#### Inherited from

[`AccessDevice`](AccessDevice.md).[`name`](AccessDevice.md#name)

***

### portBindings

#### Get Signature

```ts
get portBindings(): readonly AccessPortBinding[];
```

The doors this hub's ports are bound to, read through the state tier's own `portBindings` selector: one binding per port that names a door, in the order the
controller delivered them. That selector's own documentation is the full statement of the contract.

It is mirrored here for the reason [AccessHub.terminalInput](#terminalinput) is: the port bindings are hub hardware and the hub is the projection a consumer holds for
it. The handle of one door of a multi-door hub answers the one binding that names its door, and a UA Hub, which binds its door through no port, answers none.

What each binding means is the consumer's to decide - which of a gate's doors is the main one is policy this library holds no opinion about - so this answers
the list the controller delivered and ranks nothing.

##### Throws

If the device is no longer present in the controller state.

##### Returns

readonly [`AccessPortBinding`](AccessPortBinding.md)[]

Every door this hub's ports are bound to, in delivered order.

***

### tamperState

#### Get Signature

```ts
get tamperState(): boolean | undefined;
```

What this device reports about tampering, read through the state tier's own `tamperState` selector: `true` with the condition raised, `false` with it clear,
and `undefined` where nothing has established a reading - a record with no tamper row, one carrying no configuration rows at all as every token-only census
produces, a device whose tampering alert is switched off and so reports no tamper input, or a value outside the vocabulary the controller has been observed to
write. That selector's own documentation is the full statement of the contract.

##### Throws

If the device is no longer present in the controller state.

##### Returns

`boolean` \| `undefined`

#### Inherited from

[`AccessDevice`](AccessDevice.md).[`tamperState`](AccessDevice.md#tamperstate)

***

### uplinkId

#### Get Signature

```ts
get uplinkId(): string | null;
```

The identifier of the distinct device this one reaches the controller through, or `null` for a device that connects in its own right.

This is the dependency an operator has to respect: hardware behind an Enterprise Access Hub takes both its uplink and its power from that hub, so it is
reachable only while the hub is. A caller sequencing commands across a fleet restarts what is attached before what carries it, and a caller displaying an
inventory can render the same relationship as a tree.

##### Throws

If the device is no longer present in the controller state.

##### Returns

`string` \| `null`

The carrying device's identifier, or `null` when there is none.

#### Inherited from

[`AccessDevice`](AccessDevice.md).[`uplinkId`](AccessDevice.md#uplinkid)

## Methods

### answerDoorbell()

```ts
answerDoorbell(ring, opts?): Promise<void>;
```

Answer a doorbell ring, accepting the call. Write-through: the controller ends the ring, and the realtime stream reports it.

The ring is the reply's argument, so the caller never chooses how the reply is carried: it goes to the device that rang, on the resource that ring's source
takes - a reader's call on one, a doorbell wired to a hub on another - told apart by the name the ring arrived under. Call it on a handle whose hardware is the
device the ring's `id` names - that device's own handle, or the handle of any door of a hub driving several, whose hardware is the hub; a ring naming a device
the registry does not hold has no handle to answer it through.

A reply to a reader's call names the account the credential session belongs to, so the controller attributes it to that account, and goes without one while
none is held. A reply to a wired doorbell takes the shape the controller's own web interface sends, naming the ring's door and no account, and no capture or
wired hardware confirms it.

#### Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `ring` | \{ `eventName`: `string`; `id`: `string`; `kind`: `"doorbellRing"`; `payload`: [`AccessEventDoorbellRingInterface`](AccessEventDoorbellRingInterface.md); \} | The `doorbellRing` event to answer. |
| `ring.eventName` | `string` | - |
| `ring.id` | `string` | - |
| `ring.kind` | `"doorbellRing"` | - |
| `ring.payload` | [`AccessEventDoorbellRingInterface`](AccessEventDoorbellRingInterface.md) | - |
| `opts?` | \{ `signal?`: `AbortSignal`; \} | Optional abort signal. |
| `opts.signal?` | `AbortSignal` | - |

#### Returns

`Promise`\<`void`\>

#### Throws

If this handle's hardware is not the device that rang, or a wired doorbell's ring names no door - raised before anything is sent.

#### Throws

[AccessCapabilityError](../classes/AccessCapabilityError.md) when this client has no path that can carry the reply - one held to the official API, which cannot express it, or one
  holding only a token, whose credentials the Access application's own endpoints require. [AccessApiError](../classes/AccessApiError.md) when the controller accepts the request but
  refuses the reply, the classified `FatalError` on a non-2xx, or a transport-level `AccessError` on failure.

#### Inherited from

[`AccessDevice`](AccessDevice.md).[`answerDoorbell`](AccessDevice.md#answerdoorbell)

***

### close()

```ts
close(opts?): Promise<void>;
```

Close the door this hub drives, ending an unlock that is holding it open. This is the other half of the two-button surface a gate or a door with a held-open
unlock presents: `unlock` begins, this ends.

The request carries the `control_cmd=close` query parameter and deliberately no body at all, where the unlock on the same resource carries an empty JSON body and
no parameter. That is the field-proven shape for this command, proven from hardware rather than from a capture, so no recorded specimen confirms it.

**Which API carries this depends on the client and on what is asked.** An unattributed close on a client holding a direct path takes the hardware-proven command
above. A client with none - one holding only a token, or one held to the official API - reaches the published API's gate control command instead, which the
reference documents for UA Hub Gate hardware in three-button mode on UniFi Access 4.2.16 or later and no capture confirms on other door families.

Supplying `actor` attributes the close as it does an unlock, and only the official API can express it, so an attributed close takes the gate control command
alone even on a client holding a direct path, and a client without a working official path refuses it rather than quietly dropping what it cannot say.

**Close belongs to gate hardware.** A door hub refuses the command on both APIs - field-verified against live hardware - which fits the functional split:
a gate has a close motion to command, and a door's lock does not. Ending a held-open unlock on a door hub is [AccessHub.setLockRule](#setlockrule) with the
`reset` rule, which restores the door's own schedule.

The door closed is this handle's own unless `doorId` names another. Both paths take the target as given - the direct command's own door resource and the
official control command's door argument alike - because which doors exist is the controller's to say rather than this library's.

#### Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `opts?` | \{ `actor?`: [`AccessOfficialDoorUnlockActor`](AccessOfficialDoorUnlockActor.md); `doorId?`: `string`; `signal?`: `AbortSignal`; \} | Who to attribute the close to, which door to close, and an optional abort signal. |
| `opts.actor?` | [`AccessOfficialDoorUnlockActor`](AccessOfficialDoorUnlockActor.md) | - |
| `opts.doorId?` | `string` | - |
| `opts.signal?` | `AbortSignal` | - |

#### Returns

`Promise`\<`void`\>

#### Throws

[AccessCapabilityError](../classes/AccessCapabilityError.md) when no available path can carry the close as asked, [AccessApiError](../classes/AccessApiError.md) when the controller accepts the
  request but reports the close unsuccessful, the classified `FatalError` on a non-2xx, or a transport-level `AccessError` on failure.

***

### declineDoorbell()

```ts
declineDoorbell(ring, opts?): Promise<void>;
```

Decline a doorbell ring. Write-through: the controller ends the ring, and the realtime stream reports it.

The reply is addressed and shaped exactly as [AccessDevice.answerDoorbell](AccessDevice.md#answerdoorbell)'s is, with the decline in place of the acceptance. A decline of a reader's call
needs the account the credential session belongs to: the controller refuses one sent without it, so a decline fails while no account is held - after a
connect-time privilege check that could not read the account, until the next check does.

#### Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `ring` | \{ `eventName`: `string`; `id`: `string`; `kind`: `"doorbellRing"`; `payload`: [`AccessEventDoorbellRingInterface`](AccessEventDoorbellRingInterface.md); \} | The `doorbellRing` event to decline. |
| `ring.eventName` | `string` | - |
| `ring.id` | `string` | - |
| `ring.kind` | `"doorbellRing"` | - |
| `ring.payload` | [`AccessEventDoorbellRingInterface`](AccessEventDoorbellRingInterface.md) | - |
| `opts?` | \{ `signal?`: `AbortSignal`; \} | Optional abort signal. |
| `opts.signal?` | `AbortSignal` | - |

#### Returns

`Promise`\<`void`\>

#### Throws

If this handle's hardware is not the device that rang, or a wired doorbell's ring names no door - raised before anything is sent.

#### Throws

[AccessCapabilityError](../classes/AccessCapabilityError.md) when this client has no path that can carry the reply - one held to the official API, which cannot express it, or one
  holding only a token, whose credentials the Access application's own endpoints require. [AccessApiError](../classes/AccessApiError.md) when the controller accepts the request but
  refuses the reply, as it does a reader's decline sent with no account, the classified `FatalError` on a non-2xx, or a transport-level `AccessError` on failure.

#### Inherited from

[`AccessDevice`](AccessDevice.md).[`declineDoorbell`](AccessDevice.md#declinedoorbell)

***

### lockRule()

```ts
lockRule(opts?): Promise<AccessOfficialLockRule>;
```

Read the lock rule in force on the door this hub drives.

**Which API carries this depends on the client.** The read takes the official path where one is available, and the Access application's own endpoint
otherwise, which is what answers a client holding credentials alone. A read performs no act, so an official failure that is no verdict on the client's
capabilities, a timeout or the token refused the permission to view a door among them, is answered from the direct path on a client that holds it, and a
refusal of that permission leaves every door command its official path. Both answer in the official shape, so a caller reads one shape whichever path answered.

**A read can name the door it asks about.** `doorId` defaults to this handle's own door, and a read naming any other door takes the official path alone:
the direct resource is keyed by the hardware at [AccessHub.hubId](#hubid) and names the door it asks about, so the door this handle drives, a whole hub's or one
door of a hub driving several, is read there exactly as the default is, while a door the handle does not drive is a read the direct path holds no claim to. A
client with no working official path refuses such a read rather than answering with another door's rule, and an official failure of such a read reaches the
caller as itself, the token's refused permission among them. That the direct resource answers for the door it names, one door of a hub driving several among
them, rests on the controller's own handler rather than on a capture, which covers a hub driving one door alone.

#### Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `opts?` | \{ `doorId?`: `string`; `signal?`: `AbortSignal`; \} | Which door's rule to read, and an optional abort signal. |
| `opts.doorId?` | `string` | - |
| `opts.signal?` | `AbortSignal` | - |

#### Returns

`Promise`\<[`AccessOfficialLockRule`](AccessOfficialLockRule.md)\>

The rule in force, in the official shape.

#### Throws

[AccessCapabilityError](../classes/AccessCapabilityError.md) when no available path can carry the read, [AccessApiError](../classes/AccessApiError.md) when the controller refuses it in its own vocabulary,
  [AccessAuthorizationError](../classes/AccessAuthorizationError.md) when the official API refuses the token the permission to read another door's rule, [AccessProtocolError](../classes/AccessProtocolError.md) when the
  direct path answers with something that is not a lock rule, the classified `FatalError` on a non-2xx, or a transport-level `AccessError` on failure.

***

### observe()

```ts
observe(opts?): AsyncGenerator<AccessHub>;
```

Observe this projection. The returned async iterable yields `this` each time the record changes by reference, and stays silent on dispatches that did not touch
it. Pair it with the synchronous getters: those answer "what is it now", this answers "tell me when it changes".

#### Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `opts?` | \{ `signal?`: `AbortSignal`; \} | Optional abort signal that terminates the iteration. |
| `opts.signal?` | `AbortSignal` | - |

#### Returns

`AsyncGenerator`\<`AccessHub`\>

An async iterable of this projection, yielding once per change.

#### Inherited from

[`AccessDevice`](AccessDevice.md).[`observe`](AccessDevice.md#observe)

***

### open()

```ts
open(opts?): Promise<void>;
```

Open this hub's gate: the motion a three-button gate's close reverses and its stop halts.

**Which API carries this depends on the client and on what is asked.** The official path takes it where one is available: the published API's gate control
command, which the reference documents for UA Hub Gate hardware in three-button mode on UniFi Access 4.2.16 or later. The direct path takes it otherwise: the
`control_cmd=open` parameter on the door's own resource with no body, which is the request the controller's own web interface sends. No capture or gate hardware
confirms either, so what a gate, or any other hardware, makes of it is what field reports will establish.

Supplying `actor` attributes the open as it does an unlock, and only the official API can express it, so an attributed open has no direct-path fallback and a
client without a working official path refuses it rather than quietly dropping what it cannot say.

The door opened is this handle's own unless `doorId` names another, and both paths take the target as given, as [AccessHub.close](#close) does.

#### Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `opts?` | \{ `actor?`: [`AccessOfficialDoorUnlockActor`](AccessOfficialDoorUnlockActor.md); `doorId?`: `string`; `signal?`: `AbortSignal`; \} | Who to attribute the open to, which door to open, and an optional abort signal. |
| `opts.actor?` | [`AccessOfficialDoorUnlockActor`](AccessOfficialDoorUnlockActor.md) | - |
| `opts.doorId?` | `string` | - |
| `opts.signal?` | `AbortSignal` | - |

#### Returns

`Promise`\<`void`\>

#### Throws

[AccessCapabilityError](../classes/AccessCapabilityError.md) when no available path can carry the open as asked, [AccessApiError](../classes/AccessApiError.md) when the controller refuses it in its own
  vocabulary, the classified `FatalError` on a non-2xx, or a transport-level `AccessError` on failure.

***

### peek()

```ts
peek(): 
  | Readonly<AccessStateDevice>
  | undefined;
```

The record's current configuration if it is present, or `undefined` if it is not - the non-throwing companion to `config`. Reach for this to
ask "is it still here, and if so what is it?": a record leaving the state is an ordinary runtime condition, so it is reported as `undefined` rather than as an
error. Reach for `config` where the record's presence is a precondition and its absence is a defect that should fail loudly.

Like every projection read this goes through to the current snapshot rather than to anything captured at construction. It is the single home of that raw read;
`config` is this read plus the absent-record guard.

#### Returns

  \| `Readonly`\<[`AccessStateDevice`](../type-aliases/AccessStateDevice.md)\>
  \| `undefined`

The current configuration, or `undefined` when the record is not in the controller state.

#### Inherited from

[`AccessDevice`](AccessDevice.md).[`peek`](AccessDevice.md#peek)

***

### restart()

```ts
restart(opts?): Promise<void>;
```

Restart this device. Write-through: the controller drops and re-establishes the device, and the projection reflects the cycle as the realtime stream reports
it.

This endpoint answers in the same result envelope the door commands do, captured from a live restart on 2026-08-16, so its verdict is read the same way: a
non-2xx classifies and throws, and a 2xx whose envelope reports anything other than success throws rather than reading as an accepted restart.

#### Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `opts?` | \{ `signal?`: `AbortSignal`; \} | Optional abort signal. |
| `opts.signal?` | `AbortSignal` | - |

#### Returns

`Promise`\<`void`\>

#### Throws

[AccessCapabilityError](../classes/AccessCapabilityError.md) when this client has no path that can carry the restart - one held to the official API, which cannot express it, or one
  holding only a token, whose credentials the Access application's own endpoints require. [AccessApiError](../classes/AccessApiError.md) when the controller accepts the request but
  reports the restart unsuccessful, the classified `FatalError` on a non-2xx, or a transport-level `AccessError` on failure.

#### Inherited from

[`AccessDevice`](AccessDevice.md).[`restart`](AccessDevice.md#restart)

***

### setAccessMethod()

```ts
setAccessMethod(
   method, 
   enabled, 
   opts?
): Promise<void>;
```

Switch one of this device's access methods - the ways a credential presented at it can open a door - on or off, by name. Write-through: it writes to the
controller and returns, and the change is reflected once the realtime stream or the next refresh delivers it.

The library knows which keys a method spans on each path and which endpoint each path writes, so the caller names the method and nothing more. The official
path goes first where the client has one: its device settings write, and then a read of the settings back, because that write answers success for a method
the controller declines. The method reading the state asked for completes the switch, and reading the other state throws [AccessDeclinedError](../classes/AccessDeclinedError.md). A
device whose official settings do not list the method, or list it with a value outside the `"yes"` and `"no"` pair, sends the switch to the Access
application's own endpoints on a client that holds credentials, and so does an official failure other than a decline or an abort. There, camera-class
hardware, as [isCamera](../functions/isCamera.md) answers it, takes its rows on the camera configuration endpoint, `configs?is_camera=true`, and every other device on its
`settings` collection, hubs included, each row in the shape the controller's access-method rows take: its key, the `open_door_mode` tag, and a `"yes"` or
`"no"` value. Any 2xx there is success whatever its body, because no capture records what the controller answers a row array with.

#### Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `method` | `"face"` \| `"mobile"` \| `"nfc"` \| `"pin"` \| `"qr"` \| `"touchPass"` \| `"wave"` | The access method, by the library's own name for it. |
| `enabled` | `boolean` | `true` to switch the method on, `false` to switch it off. |
| `opts?` | \{ `signal?`: `AbortSignal`; \} | Optional abort signal. |
| `opts.signal?` | `AbortSignal` | - |

#### Returns

`Promise`\<`void`\>

#### Throws

[AccessDeclinedError](../classes/AccessDeclinedError.md) when the controller accepts the official write and the read-back shows the method in the other state.
  [AccessCapabilityError](../classes/AccessCapabilityError.md) when no path this client holds can carry the switch, as on a client with no direct path whose device's official settings do not
  list the method or list it with a value outside the `"yes"` and `"no"` pair. Any other official failure as itself on a client with no direct path to take
  instead. On the direct path, the classified `FatalError` on a non-2xx - [AccessAuthorizationError](../classes/AccessAuthorizationError.md) when the account lacks the privilege the write
  requires - or a transport-level `AccessError` on failure.

#### Inherited from

[`AccessDevice`](AccessDevice.md).[`setAccessMethod`](AccessDevice.md#setaccessmethod)

***

### setLockRule()

```ts
setLockRule(rule, opts?): Promise<void>;
```

Set the rule governing this hub's lock.

**Which API carries this depends on the rule.** The official path serves every verb where one is available; the direct path serves every verb the Access
application's own endpoint can express, which is all of them but `lock_early`. That verb is official-only, so a client with no working official path refuses it
rather than approximating.

**A rule can name the door it governs.** `doorId` defaults to this handle's own door, and a rule targeting any other door takes the official path alone: the Access
application's own rule resource is keyed by the hardware, at [AccessHub.hubId](#hubid), and while its request names the door the rule governs, it is proven only for
the door the handle drives. A client with no working official path refuses such a rule rather than sending it where it is unproven. A target that resolves to
this handle's own door is the same write the default is, and takes the direct path exactly as the default does.

#### Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `rule` | [`AccessOfficialLockRuleSet`](../type-aliases/AccessOfficialLockRuleSet.md) | The rule to establish. A `custom` rule's interval is a positive whole number of minutes. |
| `opts?` | \{ `doorId?`: `string`; `signal?`: `AbortSignal`; \} | Which door the rule governs, and an optional abort signal. |
| `opts.doorId?` | `string` | - |
| `opts.signal?` | `AbortSignal` | - |

#### Returns

`Promise`\<`void`\>

#### Throws

If a custom rule's interval is not a positive whole number - caller misuse, raised before anything is sent.

#### Throws

[AccessCapabilityError](../classes/AccessCapabilityError.md) when no available path can carry the rule, [AccessApiError](../classes/AccessApiError.md) when the controller accepts the request but reports the
  rule unsuccessful, the classified `FatalError` on a non-2xx, or a transport-level `AccessError` on failure.

***

### stop()

```ts
stop(opts?): Promise<void>;
```

Halt this hub's gate mid-transition, leaving it where it stands rather than completing the travel it is running.

**Which API carries this depends on the client and on what is asked.** The official path takes it where one is available: the published API's gate control
command, which the reference documents for UA Hub Gate hardware in three-button mode on UniFi Access 4.2.16 or later. The direct path takes it otherwise: the
`control_cmd=stop` parameter on the door's own resource with no body, which is the request the controller's own web interface sends. No capture or gate hardware
confirms either, so what a gate, or any other hardware, makes of it is what field reports will establish.

Supplying `actor` attributes the stop as it does an unlock, and only the official API can express it, so an attributed stop has no direct-path fallback and a
client without a working official path refuses it rather than quietly dropping what it cannot say.

Which gate is halted is this handle's own door unless `doorId` names another.

#### Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `opts?` | \{ `actor?`: [`AccessOfficialDoorUnlockActor`](AccessOfficialDoorUnlockActor.md); `doorId?`: `string`; `signal?`: `AbortSignal`; \} | Who to attribute the stop to, which door to halt, and an optional abort signal. |
| `opts.actor?` | [`AccessOfficialDoorUnlockActor`](AccessOfficialDoorUnlockActor.md) | - |
| `opts.doorId?` | `string` | - |
| `opts.signal?` | `AbortSignal` | - |

#### Returns

`Promise`\<`void`\>

#### Throws

[AccessCapabilityError](../classes/AccessCapabilityError.md) when no available path can carry the stop as asked, [AccessApiError](../classes/AccessApiError.md) when the controller refuses it in its own
  vocabulary, the classified `FatalError` on a non-2xx, or a transport-level `AccessError` on failure.

***

### terminalInput()

```ts
terminalInput(input): AccessTerminalInputFacts;
```

What this hub reports about one of the terminals on its back, read through the state tier's own `terminalInput` selector: whether the hardware has something in
service on that terminal, and what it currently reads. That selector's own documentation is the full statement of the contract.

It is mirrored here rather than on [AccessDevice](AccessDevice.md) because terminals are hub hardware and the hub is the projection a consumer holds for it, exactly as
the door reads are. The handle of one door of a multi-door hub answers for the terminals its own port binding selects and none of its siblings'.

#### Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `input` | `"dps"` \| `"rel"` \| `"ren"` \| `"rex"` | Which terminal to read. |

#### Returns

[`AccessTerminalInputFacts`](../type-aliases/AccessTerminalInputFacts.md)

What the hardware established about it.

#### Throws

If the device is no longer present in the controller state.

***

### unlock()

```ts
unlock(opts?): Promise<void>;
```

Unlock the door this hub drives.

**Which API carries this depends on the client and on what is asked.** A plain unlock takes the official path where one is available and the direct path otherwise,
which is the routing default; on a client holding both identities that means the controller attributes the unlock to the token's own identity rather than to the
credential account. Set `api` at connect to hold it to one channel.

Supplying `actor` is what makes an automation legible in the controller's logs and webhook deliveries as the automation rather than as whatever it
authenticated with. Only the official API can express it, so an attributed unlock has no direct-path fallback and a client without a working official path
refuses it rather than quietly dropping what it cannot say.

`entryMethod` is which of a double-driveway gate's two approaches the unlock is for, and both paths carry it: the official unlock's own option, and on the direct
path the `entry_method` parameter on the door's own resource with no body, which is the request the controller's own web interface sends for it. No capture or
gate hardware confirms either, so what a gate makes of it is what field reports will establish.

On a token-only client this projection exists over the official inventory, and this unlock takes the official path - the only path such a client holds. So does its
`close`, which reaches that path as the gate control command.

`doorId` names another door to unlock, and it defaults to the door this handle drives. Both paths address the door rather than the hardware, so the target
holds whichever one carries the unlock, and the id travels as given: the controller is the authority on what a door id names, and nothing here checks it
against the state first.

#### Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `opts?` | \{ `actor?`: [`AccessOfficialDoorUnlockActor`](AccessOfficialDoorUnlockActor.md); `doorId?`: `string`; `entryMethod?`: [`AccessOfficialDoorEntryMethod`](../type-aliases/AccessOfficialDoorEntryMethod.md); `signal?`: `AbortSignal`; \} | Who to attribute the unlock to, which door to unlock, which approach of a driveway gate it is for, and an optional abort signal. |
| `opts.actor?` | [`AccessOfficialDoorUnlockActor`](AccessOfficialDoorUnlockActor.md) | - |
| `opts.doorId?` | `string` | - |
| `opts.entryMethod?` | [`AccessOfficialDoorEntryMethod`](../type-aliases/AccessOfficialDoorEntryMethod.md) | - |
| `opts.signal?` | `AbortSignal` | - |

#### Returns

`Promise`\<`void`\>

#### Throws

[AccessCapabilityError](../classes/AccessCapabilityError.md) when no available path can carry the unlock as asked, [AccessApiError](../classes/AccessApiError.md) when the controller accepts the request but
  reports the unlock unsuccessful, the classified `FatalError` on a non-2xx, or a transport-level `AccessError` on failure.

***

### updateDevice()

```ts
updateDevice(payload, opts?): Promise<AccessDeviceConfigInterface>;
```

Apply a configuration change to this device. Write-through: it writes to the controller and returns the record the controller echoed back, without folding it
into the store - the change is reflected once the realtime stream or the next refresh delivers it. The echoed record is a convenience for a caller that wants
to see what the controller made of the write, not a second source of state.

There is no envelope to check here, which is what sets this apart from the door commands. The device-settings endpoint answers with the device record itself
rather than with the result envelope the rest of the surface wraps its answers in, so a domain-level verdict is not something this response carries: a non-2xx
classifies and throws, and a 2xx is the echoed record.

#### Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `payload` | [`AccessDeviceConfigPayload`](../type-aliases/AccessDeviceConfigPayload.md) | The configuration to apply. |
| `opts?` | \{ `signal?`: `AbortSignal`; \} | Optional abort signal. |
| `opts.signal?` | `AbortSignal` | - |

#### Returns

`Promise`\<[`AccessDeviceConfigInterface`](AccessDeviceConfigInterface.md)\>

The device record as the controller echoed it.

#### Throws

[AccessCapabilityError](../classes/AccessCapabilityError.md) when this client has no path that can carry the write - one held to the official API, which cannot express it, or one
  holding only a token, whose credentials the Access application's own endpoints require. The classified `FatalError` on a non-2xx -
  [AccessAuthorizationError](../classes/AccessAuthorizationError.md) when the account lacks the privilege the write requires - or a transport-level `AccessError` on failure.

#### Inherited from

[`AccessDevice`](AccessDevice.md).[`updateDevice`](AccessDevice.md#updatedevice)
