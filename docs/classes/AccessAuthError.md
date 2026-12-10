[**unifi-access**](../README.md)

***

[Home](../README.md) / AccessAuthError

# Class: AccessAuthError

Authentication failed: the controller refused the sign-in, an expired session could not be renewed, a CSRF-token rotation did not complete, or the controller
refused an API token. A refused sign-in carries the controller's reason as `signInReason` when its answer named one, and its message names that reason in the
library's words, which can be a condition of the console rather than of the account, such as a console with no internet connection. Fatal because retrying with
the same identity reproduces the failure until the identity is corrected or the console's condition clears. [AccessAuthError.identity](#identity) names which
identity was the refused one, so a caller reporting the failure can point at the right one. At connect and on a routed command alike, a client whose direct path
can serve folds a refused token into credentials-only operation with a warning, so a consumer meets this error for a token only from a token-only client, from a
client held to the official API, or from the official facade called directly.

The controller answers a token it refuses and a token missing the permission an endpoint requires with the same 401, so the library asks it for the door listing,
which every token must be allowed, to tell the two apart. A token refused that listing as well is refused here, whether the controller rejects it outright or it
may not view doors, while one the listing still serves is refused a permission and reported as [AccessAuthorizationError](AccessAuthorizationError.md). Where the official API's
refusal carries its result envelope, the error carries that refusal as an [AccessApiError](AccessApiError.md) in its `cause`.

## Extends

- [`FatalError`](FatalError.md)

## Constructors

### Constructor

```ts
new AccessAuthError(message, options?): AccessAuthError;
```

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `message` | `string` |
| `options?` | \{ `cause?`: `unknown`; `identity?`: [`AccessIdentityLeg`](../type-aliases/AccessIdentityLeg.md); `signInReason?`: [`AccessSignInReason`](../interfaces/AccessSignInReason.md); `statusCode?`: `number`; \} |
| `options.cause?` | `unknown` |
| `options.identity?` | [`AccessIdentityLeg`](../type-aliases/AccessIdentityLeg.md) |
| `options.signInReason?` | [`AccessSignInReason`](../interfaces/AccessSignInReason.md) |
| `options.statusCode?` | `number` |

#### Returns

`AccessAuthError`

#### Overrides

`FatalError.constructor`

## Properties

| Property | Modifier | Type | Description |
| ------ | ------ | ------ | ------ |
| <a id="identity"></a> `identity` | `readonly` | [`AccessIdentityLeg`](../type-aliases/AccessIdentityLeg.md) \| `undefined` | Which identity leg the controller refused - `"credentials"` for the direct login session, `"token"` for the official API's bearer token - or `undefined` when the constructing caller attributed none. A token-tagged failure reaches a consumer from a token-only client, at connect or on any routed command; from a client held to the official API by its override, whichever identities it holds, at connect or on any routed command; and from the official facade called directly, on any client. Everywhere else the client holds a direct path that can carry on without the token, and it folds the refusal into credentials-only operation with a warning rather than raising it. |
| <a id="signinreason"></a> `signInReason` | `readonly` | [`AccessSignInReason`](../interfaces/AccessSignInReason.md) \| `undefined` | The controller's reason for refusing the sign-in, when the failure is a refused sign-in whose answer named one. |
| <a id="statuscode"></a> `statusCode` | `readonly` | `number` \| `undefined` | The HTTP status that triggered the classification, when the failure originated from a response: typically `401` for a request, and the login's own status for a refused sign-in, `403` for most reasons and `499` for an account that requires multi-factor authentication. |
