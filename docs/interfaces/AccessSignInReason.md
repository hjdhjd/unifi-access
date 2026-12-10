[**unifi-access**](../README.md)

***

[Home](../README.md) / AccessSignInReason

# Interface: AccessSignInReason

The reason a UniFi OS console gave for refusing a sign-in, carried as `signInReason` on the [AccessAuthError](../classes/AccessAuthError.md) or [AccessAuthorizationError](../classes/AccessAuthorizationError.md) the
refusal throws. It holds the `code` and `message` of the controller's answer and nothing else from it. The error's own message is the library's sentence for the
code, so the controller's text is read here rather than from that message.

## Properties

| Property | Modifier | Type | Description |
| ------ | ------ | ------ | ------ |
| <a id="code"></a> `code` | `readonly` | `string` | The controller's code for the refusal, such as `"AUTHENTICATION_FAILED_INVALID_CREDENTIALS"`. |
| <a id="message"></a> `message` | `readonly` | `string` | The controller's own description of the refusal, in its words. |
