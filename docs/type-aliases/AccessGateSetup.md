[**unifi-access**](../README.md)

***

[Home](../README.md) / AccessGateSetup

# Type Alias: AccessGateSetup

```ts
type AccessGateSetup = 
  | {
  mode: "1_1" | "1_2" | "2_1" | "not_setup";
}
  | {
  buttons: 1 | 2 | 3;
  mode: "2_2";
};
```

A gate's setup, as [gateSetup](../functions/gateSetup.md) reads it from the gate's port configuration: the mode the controller files the gate under, and, for a gate its users operate
by hand, how many buttons drive it.

`mode` is the controller's own name for the setup, the one its device definition files the port's rows under, and the arms are told apart by it:

- `not_setup` - an empty close action, a gate the controller holds as not yet set up.
- `1_1` - the close action `by_operator` on any driveway but a double one.
- `1_2` - the close action `by_operator` on a double driveway, whose approaches an unlock tells apart by its entry method.
- `2_1` - the close action `by_gate`.
- `2_2` - the close action `by_user`, a gate its users operate by hand, carrying `buttons`: how many buttons drive it. The controller's web interface offers open
  and close for two, and open, stop and close for three.
