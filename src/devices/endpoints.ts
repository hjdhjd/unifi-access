/* Copyright(C) 2019-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * endpoints.ts: The single source of truth for the Access device and location REST endpoint URLs.
 */
import type { AccessOfficialDoorEntryMethod, AccessOfficialDoorUnlockOptions } from "../official/spaces.ts";
import { ACCESS_API_PATH_PREFIX } from "../settings.ts";

/* The base every builder below composes from. It is a private function rather than a repeated literal so the controller address and the application path meet in
 * one place for this tier: a change to either is a single edit here, and no builder in this file can drift onto a different base. The prefix itself is not
 * re-spelled - it comes from the constant that owns it, which is what makes that constant a single home rather than a second copy of the same string.
 */
function apiBase(host: string): string {

  return "https://" + host + ACCESS_API_PATH_PREFIX;
}

/**
 * The REST endpoint for one device.
 *
 * @param host - The controller's URL authority: the address without a scheme, an IPv6 literal bracketed and any port kept.
 * @param id   - The device's `unique_id`.
 *
 * @returns The fully-qualified endpoint URL.
 *
 * @category Devices
 */
export function deviceEndpoint(host: string, id: string): string {

  return apiBase(host) + "/device/" + id;
}

/**
 * The endpoint a device's configuration write targets. The controller keeps two collections for a device's settings and picks between them by what the device is:
 * hub-capable hardware writes to `configs`, everything else to `settings`. The caller decides which, because the choice is a read of the device's live capability
 * rather than anything this module can see. Access methods are written to the same collections by a rule of their own, which `accessMethodsEndpoint` owns.
 *
 * @param host - The controller's URL authority: the address without a scheme, an IPv6 literal bracketed and any port kept.
 * @param id   - The device's `unique_id`.
 * @param kind - Which collection to address.
 *
 * @returns The fully-qualified endpoint URL.
 *
 * @category Devices
 */
export function deviceSettingsEndpoint(host: string, id: string, kind: "configs" | "settings"): string {

  return deviceEndpoint(host, id) + "/" + kind;
}

/**
 * The endpoint a device's access-method write targets. Camera-class hardware takes its access methods on the Access application's camera configuration endpoint -
 * its `configs` collection, with the camera flag the record carries repeated as a query parameter - and every other device takes them on its `settings` collection,
 * hubs included. That is a different rule from the one a configuration write follows, so it has a builder of its own, composed on the collection builder above so
 * the collection names keep one home. The caller decides which, because the choice is a read of the device's own record rather than anything this module can see.
 *
 * @param host - The controller's URL authority: the address without a scheme, an IPv6 literal bracketed and any port kept.
 * @param id   - The device's `unique_id`.
 * @param kind - `"camera"` for the camera configuration endpoint, `"settings"` for the settings collection.
 *
 * @returns The fully-qualified endpoint URL.
 *
 * @category Devices
 */
export function accessMethodsEndpoint(host: string, id: string, kind: "camera" | "settings"): string {

  return (kind === "camera") ? deviceSettingsEndpoint(host, id, "configs") + "?is_camera=true" : deviceSettingsEndpoint(host, id, "settings");
}

/**
 * The endpoint that restarts a device.
 *
 * @param host - The controller's URL authority: the address without a scheme, an IPv6 literal bracketed and any port kept.
 * @param id   - The device's `unique_id`.
 *
 * @returns The fully-qualified endpoint URL.
 *
 * @category Devices
 */
export function deviceRestartEndpoint(host: string, id: string): string {

  return deviceEndpoint(host, id) + "/restart";
}

/**
 * The endpoint that sets a device's lock rule on the door it names. The first query parameter asks the controller to answer with the resulting rule rather than an
 * empty acknowledgement, which is how the rule write reports what it actually established. The second names the door the rule governs, because the resource is
 * keyed by the device rather than by the door, and the request says which door it means rather than leaving the controller to infer one.
 *
 * @param host       - The controller's URL authority: the address without a scheme, an IPv6 literal bracketed and any port kept.
 * @param id         - The device's `unique_id`.
 * @param locationId - The `unique_id` of the door the rule governs.
 *
 * @returns The fully-qualified endpoint URL.
 *
 * @category Devices
 */
export function lockRuleEndpoint(host: string, id: string, locationId: string): string {

  return deviceEndpoint(host, id) + "/lock_rule?get_result=true&location_id=" + encodeURIComponent(locationId);
}

/**
 * The endpoint that reads the lock rule in force on the door a device drives - the read beside {@link lockRuleEndpoint}'s write. It is keyed by the device as that
 * resource is, and it names the door it asks about the same way, because the controller's handler reads the rule of the door the query names, each door of a hub
 * driving several among them. That reading rests on the controller's own handler rather than on a capture, which covers a hub driving one door alone.
 *
 * @param host       - The controller's URL authority: the address without a scheme, an IPv6 literal bracketed and any port kept.
 * @param id         - The device's `unique_id`.
 * @param locationId - The `unique_id` of the door whose rule is read.
 *
 * @returns The fully-qualified endpoint URL.
 *
 * @category Devices
 */
export function deviceLockEndpoint(host: string, id: string, locationId: string): string {

  return deviceEndpoint(host, id) + "/lock?location_id=" + encodeURIComponent(locationId);
}

/**
 * The endpoint that answers or declines a doorbell ring, addressed to the device that rang. A reader's call is replied to on one resource and a doorbell wired to
 * a hub on another, because the controller takes each of those replies in a shape of its own; the caller decides which, from the name the ring arrived under.
 *
 * @param host - The controller's URL authority: the address without a scheme, an IPv6 literal bracketed and any port kept.
 * @param id   - The `unique_id` of the device that rang.
 * @param kind - `"wired"` for a ring from a doorbell wired to a hub, `"reader"` for a reader's call.
 *
 * @returns The fully-qualified endpoint URL.
 *
 * @category Devices
 */
export function doorbellReplyEndpoint(host: string, id: string, kind: "reader" | "wired"): string {

  return deviceEndpoint(host, id) + ((kind === "wired") ? "/reply_remote_hw" : "/reply_remote");
}

/**
 * What a door command adds to the door's unlock resource: a gate control command, or which approach of a double-driveway gate an unlock is for. The controller's
 * own web interface sends one or the other and never both, and each member is declared only beside the other's absence, so the two cannot be written together.
 *
 * Each vocabulary is the official surface's own union, because the direct parameters take the same words the published API documents for its unlock.
 *
 * @category Devices
 */
export type AccessDoorCommand = { controlCmd: NonNullable<AccessOfficialDoorUnlockOptions["controlCmd"]>; entryMethod?: never } |
  { controlCmd?: never; entryMethod: AccessOfficialDoorEntryMethod };

/**
 * The endpoint that unlocks a door, or carries a door command to it.
 *
 * The resource is the door rather than the hardware driving it, which is what lets one multi-door hub address each of its doors independently - the device endpoint
 * could only name the hub. A command adds its one query parameter: `control_cmd` for a gate control command - the close that ends an unlock, and a gate's open and
 * stop - or `entry_method` for the approach of a double-driveway gate an unlock is for.
 *
 * @param host       - The controller's URL authority: the address without a scheme, an IPv6 literal bracketed and any port kept.
 * @param locationId - The door's `unique_id`.
 * @param command    - The door command to carry, or nothing for a plain unlock.
 *
 * @returns The fully-qualified endpoint URL.
 *
 * @category Devices
 */
export function locationUnlockEndpoint(host: string, locationId: string, command?: AccessDoorCommand): string {

  const url = apiBase(host) + "/location/" + encodeURIComponent(locationId) + "/unlock";

  if(command === undefined) {

    return url;
  }

  return url + ((command.controlCmd !== undefined) ? "?control_cmd=" + command.controlCmd : "?entry_method=" + command.entryMethod);
}
