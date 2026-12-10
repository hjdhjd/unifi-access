[**unifi-access**](../README.md)

***

[Home](../README.md) / gateSetup

# Function: gateSetup()

```ts
function gateSetup(device): AccessGateSetup | undefined;
```

A gate's setup, read from the configuration of the port that binds the gate.

The reader is declared from the controller's own sources rather than from a capture, because no capture in hand carries a gate's rows: the UA Gate's device
definition, which maps a gate port's close action and driveway to a mode, and the web interface, whose settings form and gate controls read the same rows on the
gate's port, the button count as a number.

Where the sources differ, the definition is followed: an empty close action is `not_setup`, as the definition files it, and a record whose ports carry no close
action row answers `undefined`, since such a port cannot be told from one that serves no gate, where the web interface's gate controls read each as `by_operator`.
Where the definition is silent, the web interface is followed: a `by_user` close action on any driveway but a single one, a pairing no definition row names, is
`2_2`, as the web interface's gate controls read every `by_user` gate, and a button count other than the number two or three reads as one, the count the web
interface defaults to.

The setup is read from the first port extension carrying a close action row, whatever the row carries. A whole UA Gate record therefore answers with the setup
its gate's port, `port1`, carries, and so does that record narrowed to the gate's own door, while the pedestrian door's record, narrowed to `port2`, names no
close action and answers `undefined`, as does a record a token-only census produced, which carries no extensions at all.

## Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `device` | [`AccessPortBindingSource`](../interfaces/AccessPortBindingSource.md) | Any device record (only its port extensions are read). |

## Returns

[`AccessGateSetup`](../type-aliases/AccessGateSetup.md) \| `undefined`

The gate's setup, or `undefined` where no port extension carries a close action row or the first to carry one names a close action outside the definition's.
