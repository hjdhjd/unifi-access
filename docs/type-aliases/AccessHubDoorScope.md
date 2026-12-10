[**unifi-access**](../README.md)

***

[Home](../README.md) / AccessHubDoorScope

# Type Alias: AccessHubDoorScope

```ts
type AccessHubDoorScope = 
  | {
  binding: AccessPortBinding;
  doorId: string;
  extensionId: string;
  hubId: string;
}
  | {
  binding?: undefined;
  doorId: string;
  extensionId?: undefined;
  hubId: string;
};
```

One door a hub drives, as [hubDoorScopes](../functions/hubDoorScopes.md) answers it: the door, the hardware that drives it, and, where a port binding names the door, that binding and the
identity of the port extension carrying it.

The arms are told apart by `binding`. A door a port binding names carries the binding, the extension's own `unique_id` as `extensionId` - the identity the
per-door handle of a multi-door hub takes - and the extension's `device_id` as `hubId`. A door that is the record's own location, on a hub binding no port,
carries neither the binding nor an extension identity, and its `hubId` is the record's own `unique_id`. Either way `hubId` is the hardware's own address, which
is the identity every device-addressed write to it takes.
