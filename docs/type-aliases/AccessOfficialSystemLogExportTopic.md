[**unifi-access**](../README.md)

***

[Home](../README.md) / AccessOfficialSystemLogExportTopic

# Type Alias: AccessOfficialSystemLogExportTopic

```ts
type AccessOfficialSystemLogExportTopic = 
  | AccessOfficialSystemLogTopic
  | "all";
```

The activity categories a log export can ask for: every category a query can, and `all`, which exports every category together. The OpenAPI document the
controller bundles (`integration.json`, API version 3.3.21) lists `all` among the export's topics and leaves it out of the query's, so a query keeps the narrower
vocabulary.
