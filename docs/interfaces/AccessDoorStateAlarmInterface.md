[**unifi-access**](../README.md)

***

[Home](../README.md) / AccessDoorStateAlarmInterface

# Interface: AccessDoorStateAlarmInterface

A description of one alarm a door reports. The vocabulary is open: `force_unlock` - the door forced open, open while its lock is locked - is the one value in hand
across every capture, so a closed union would be a guess about what else the controller can raise rather than a description of what it does.

## Properties

| Property | Type |
| ------ | ------ |
| <a id="type"></a> `type` | `string` |
