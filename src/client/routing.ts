/* Copyright(C) 2019-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * routing.ts: The capability map a client derives at connect, and the routing service that decides which API carries each command.
 */

/**
 * Which of the controller's two APIs carries a given command, decided in one place.
 *
 * The library speaks to a controller two ways - the Access application's own endpoints behind a credential session, and the published API behind a bearer token -
 * and most door operations, and switching a device's access methods, are expressible on either. Which one a command should take is not a question a command should
 * answer for itself: the answer depends on what this client was built with, on what the controller has since refused, and on the firmware of the device being
 * addressed, and a per-command answer would scatter all three across the surface and let them drift.
 *
 * So the decision lives here, split into the two things it actually is. The CAPABILITY MAP is a connect-time snapshot of what this client can do at all, published to
 * consumers as {@link AccessClient.capabilities}. The ROUTING SERVICE is the live decision, and it owns the two verdicts that can only be learned by trying: the
 * per-device firmware floor, and the session revocation that closes the official path as far as the refusal that teaches it reaches - to every command when a routed
 * command draws an Identity Enterprise controller's report that it has no official API or, on a client with a direct path to fall back to, the token rejected, and to
 * door commands alone when such a client's token is refused the permission they need. Keeping the snapshot and the live verdicts apart is what lets the map be a stable,
 * readable statement of the client's shape rather than something that mutates underfoot.
 *
 * @module AccessRouting
 */
import { ACCESS_METHOD_KEYS, accessMethodValue } from "../protocol/vocabulary.ts";
import { AccessAbortedError, AccessApiError, AccessCapabilityError, AccessDeclinedError, formatErrorChain, isIdentityRefusal,
  isPrivilegeRefusal } from "../errors.ts";
import type { AccessOfficialAccessMethodsUpdate, AccessOfficialDeviceSettings, AccessOfficialDeviceSettingsUpdate } from "../official/devices.ts";
import type { AccessOfficialDoorEntryMethod, AccessOfficialDoorUnlockActor, AccessOfficialDoorUnlockOptions, AccessOfficialLockRule,
  AccessOfficialLockRuleSet } from "../official/spaces.ts";
import type { AccessLogging } from "../logging.ts";
import type { AccessMethod } from "../protocol/vocabulary.ts";
import type { AccessOfficialCallOptions } from "../official/dispatch.ts";
import type { Nullable } from "../types/index.ts";
import type { StateReader } from "../devices/context.ts";
import { accessMethodStates } from "../official/devices.ts";
import { deviceDisplayName } from "../state/selectors.ts";

/* The official result codes that are capability verdicts rather than faults. Both arrive as ordinary refusals on the request path, and what makes them different is
 * that they describe what this controller or this device can do rather than what went wrong with the call - so they are caught here and folded into the routing
 * decision instead of reaching a consumer.
 */
const CODE_SESSION_REVOKED = "CODE_OTHERS_UID_ADOPTED_NOT_SUPPORTED";
const CODE_DEVICE_FLOOR = "CODE_DEVICE_API_NOT_SUPPORTED";

// What a type guard narrows its argument to, read off the guard itself, so a reading composed from other readings narrows to exactly what they do with nothing
// spelled a second time.
type NarrowedBy<Guard> = Guard extends (error: unknown) => error is infer Narrowed ? Narrowed : never;

/**
 * Whether a failure is the Identity Enterprise verdict: the controller answering that it has no official API at all. It is a fact about the controller rather than
 * about the request or the token, so the connect seed and the routing service both read it as the official path being unavailable for the client's life.
 *
 * @param error - The error value to classify.
 *
 * @returns `true` when the controller reported that it has no official API, narrowed to the error carrying that code; `false` for anything else.
 *
 * @category Client
 */
export function isOfficialApiAbsent(error: unknown): error is AccessApiError & { readonly code: typeof CODE_SESSION_REVOKED } {

  return (error instanceof AccessApiError) && (error.code === CODE_SESSION_REVOKED);
}

/**
 * Whether a failure the official surface answered is the controller refusing the token, in any spelling: rejecting it outright, or authenticating it and refusing
 * it a permission.
 *
 * Either class is read as a refusal of the token without asking which identity it names, because the official surface is assembled over the token session at the
 * composition root, so every refusal it answers is of the token. A token keeps the permissions it was issued with for its life, which makes a refused permission as
 * much a fact about the client as a rejected token is, for every call that needs that permission.
 *
 * @param error - The error value to classify.
 *
 * @returns `true` when the failure refuses the token, narrowed to what either reading narrows to; `false` for anything else.
 *
 * @category Client
 */
export function isTokenRefusal(error: unknown): error is NarrowedBy<typeof isIdentityRefusal> | NarrowedBy<typeof isPrivilegeRefusal> {

  return isIdentityRefusal(error) || isPrivilegeRefusal(error);
}

/**
 * Whether the Access application's own endpoints can carry a command for a client: it holds credentials, and it is not held to the official API. Each is a
 * connect-time fact, so the answer holds for the client's life, and reading it from one place is what keeps the connect seed, a close's choice of path, the routing
 * decision's fallback, and the fold of a refused token from disagreeing about whether a direct path exists.
 *
 * @param capabilities - The identities the client holds and the override in force.
 *
 * @returns `true` when the client has a direct path to take; `false` when it holds no credentials or is held to the official API.
 *
 * @category Client
 */
export function directPathServes(capabilities: Pick<AccessCapabilities, "mode" | "override">): boolean {

  return (capabilities.mode !== "token") && (capabilities.override !== "official-only");
}

/* How far a closure of the official path reaches: every command, or the door commands alone. A controller with no official API refuses whatever it is asked, and so does
 * one that rejected the token - a token refused the door listing counts as rejected, because every token must be allowed to read it - so each closes the path to every
 * command, while a refused permission speaks only for the commands that need it. Every door command needs the same one, the permission to act on a door, which the
 * lock-rule read beside them does not: the read needs only the permission to view a door.
 */
type OfficialPathReach = "door" | "every";

/**
 * The warning that reports the official path closing: the refusal that closed it, as its caller words it, followed by what closing means for the commands the closure
 * reaches. A client whose direct path serves takes that path for them; a client whose direct path does not has those only the official API can carry refused. The
 * commands are named from the reach and the consequence from the direct path, each on its own, so a closure of door commands, which arises only where the direct path
 * serves, needs no wording of its own for a client it never reaches. Composing both halves here is what lets the connect seed and the routing service report a closure in
 * the same words.
 *
 * @param options              - The closure to report.
 * @param options.directServes - Whether the client's direct path can carry its commands.
 * @param options.reach        - How far the closure reaches: `"every"` for every command, `"door"` for the door commands alone.
 * @param options.refusal      - The refusal that closed the path, as a complete sentence.
 *
 * @returns The refusal followed by its consequence, as one message.
 *
 * @category Client
 */
export function officialPathClosureSentence({ directServes, reach, refusal }: { readonly directServes: boolean; readonly reach: OfficialPathReach;
  readonly refusal: string; }): string {

  const commands = (reach === "door") ? "door commands" : "commands";

  return refusal + " " + (directServes ? "This client's " + commands + " will use the Access application's own endpoints for the life of this connection." :
    "The " + commands + " only the official API can carry will be refused for the life of this connection.");
}

/**
 * Which identities a client holds, and therefore which of the controller's APIs it can reach.
 *
 * `credential` is a username and password alone, `token` is a bearer token alone, and `dual` is both. The mode follows from what was supplied at connect and never
 * changes for the life of the client.
 *
 * @category Client
 */
export type AccessApiMode = "credential" | "dual" | "token";

/**
 * Which API a routed command should prefer.
 *
 * `auto` is the default and the ordinary case: the official path where it is available and capable, the direct path otherwise. The two overrides exist for a consumer
 * that needs to know exactly which channel its commands take - to hold attribution to one identity - and they hold routed commands to a channel rather than merely
 * preferring one, so an operation that channel cannot express fails rather than quietly taking the other one. An override governs routed commands alone: connect's
 * seed reads and the notification socket go wherever the identities the client holds reach them.
 *
 * @category Client
 */
export type AccessApiOverride = "auto" | "direct-only" | "official-only";

/**
 * What a client can do, as established at connect.
 *
 * This is a SNAPSHOT rather than a live reading, and the distinction matters. `official` says the official path was present and working when the client connected - a
 * token was supplied, and the read that verifies it succeeded. It reads `false` on a client with no token, and on one whose connect folded that read's failure: a client
 * holding credentials whose controller answered as an Identity Enterprise deployment does, that it has no official API, or a client whose direct path can serve and whose
 * token the controller refused. It deliberately does not move afterward. An official path closed mid-life changes what the routing service will attempt without rewriting
 * the client's own description of itself: closed to every command by an Identity Enterprise controller's report, or by the token rejected on a client that can fall back
 * to its credentials, or closed to door commands by the token refused the permission they need on such a client. A device found to sit below a firmware floor does the
 * same. A consumer reading this is asking what kind of client it holds, which is a question with a stable answer.
 *
 * @category Client
 */
export interface AccessCapabilities {

  readonly mode: AccessApiMode;
  readonly official: boolean;
  readonly override: AccessApiOverride;
}

/**
 * The operations a device projection may route, and the whole of what the devices tier can see of routing.
 *
 * The tier receives this rather than the official facade for the same reason it receives a read-only slice of the store: what it cannot reach, it cannot misuse.
 * A projection that held the facade could issue an official call outside the routing decision, and a projection that held the routing service could write to the
 * verdicts it keeps. This exposes the commands and reads that route and nothing else.
 *
 * Each request carries its own direct-path expression as a callback, because the direct wire shape belongs to the devices tier that owns it - the service decides
 * WHICH path a command takes and never learns what the direct one puts on the wire.
 *
 * @category Client
 */
export interface AccessRoutingView {

  routedAccessMethod(request: AccessRoutedAccessMethodRequest): Promise<void>;
  routedClose(request: AccessRoutedDoorControlRequest): Promise<void>;
  routedDirect(request: AccessRoutedDirectRequest): Promise<void>;
  routedLockRule(request: AccessRoutedLockRuleReadRequest): Promise<AccessOfficialLockRule>;
  routedOpen(request: AccessRoutedDoorControlRequest): Promise<void>;
  routedSetLockRule(request: AccessRoutedLockRuleRequest): Promise<void>;
  routedStop(request: AccessRoutedDoorControlRequest): Promise<void>;
  routedUnlock(request: AccessRoutedUnlockRequest): Promise<void>;
}

/**
 * One routed access-method write: the device it addresses, the method and the state to give it, and how to write it directly.
 *
 * The keys a method spans and the official body that carries them are the service's own knowledge, read from the vocabulary's key table, so the shape carries only
 * what the devices tier owns: the device, the method by name, and the direct expression, whose endpoint and rows follow from the device's own record.
 *
 * @category Client
 */
export interface AccessRoutedAccessMethodRequest {

  deviceId: string;
  direct: () => Promise<void>;
  enabled: boolean;
  method: AccessMethod;
  signal?: AbortSignal;
}

/**
 * One routed command that the Access application's own endpoints alone can carry: the device it addresses, how to issue it directly, and what to call it in a
 * refusal. A device restart and a device configuration write are each this shape, because the published API models neither.
 *
 * Routing a command with exactly one path is the same decision every routed command faces: a client held to the official API refuses what that channel cannot carry, a
 * client holding no credentials has no direct path to take at all, and both are the one refusal every unroutable command gets, spoken in one vocabulary.
 *
 * @category Client
 */
export interface AccessRoutedDirectRequest {

  deviceId: string;
  direct: () => Promise<void>;
  operation: string;
  signal?: AbortSignal;
}

/**
 * One routed gate control command - a close, an open or a stop: the door it addresses, the device that drives that door, how to issue it directly, and who to
 * attribute it to when the caller names someone.
 *
 * Which paths each command can take, and in which order, is the service's own knowledge rather than the caller's, so the shape carries only what the devices tier
 * owns: the door, the device driving it, the direct expression of the command, and the attribution its caller asked for.
 *
 * `actor` is what makes a gate command legible in the controller's logs as the automation that acted rather than as the account it authenticated with, exactly as
 * it is for an unlock, and only the official path can express it, so supplying one is what turns the command into one that requires that path.
 *
 * @category Client
 */
export interface AccessRoutedDoorControlRequest {

  actor?: AccessOfficialDoorUnlockActor;
  deviceId: string;
  direct: () => Promise<void>;
  doorId: string;
  signal?: AbortSignal;
}

/**
 * One routed unlock: the door to open, the device that drives it, and how to do it directly if that is the path chosen.
 *
 * `actor` is what makes an unlock legible in the controller's logs as the automation that acted rather than as the account it authenticated with, and only the
 * official path can express it, so supplying one is what turns an ordinary unlock into one that requires that path. `entryMethod` is the double-driveway gate's
 * entry direction - which of two approaches this unlock is for - and both paths carry it: the official unlock's own option, and the direct expression the devices
 * tier composes with it.
 *
 * @category Client
 */
export interface AccessRoutedUnlockRequest {

  actor?: AccessOfficialDoorUnlockActor;
  deviceId: string;
  direct: () => Promise<void>;
  doorId: string;
  entryMethod?: AccessOfficialDoorEntryMethod;
  signal?: AbortSignal;
}

/**
 * One routed lock rule: the rule to put in force, the door it governs, the device that drives that door, and the direct-path expression when the rule has one.
 *
 * `direct` is optional because the rule vocabulary is wider than the direct path can express. The verbs the direct endpoint accepts supply a callback; the rest,
 * which only the official API carries, supply none, which is what makes "there is no direct fallback for this rule" a fact the type states rather than one the
 * service has to be told.
 *
 * @category Client
 */
export interface AccessRoutedLockRuleRequest {

  deviceId: string;
  direct?: () => Promise<void>;
  doorId: string;
  rule: AccessOfficialLockRuleSet;
  signal?: AbortSignal;
}

/**
 * One routed lock-rule read: the door whose rule is asked for, the device that drives that door, and the direct-path read when the door has one.
 *
 * `direct` is optional for the reason a lock rule's is: the direct resource is keyed by the device and answers for the door that device resolves for itself, so a
 * read of any other door supplies none. It answers in the official shape, mapped by the devices tier that owns the direct wire, so the caller reads one shape
 * whichever path answered.
 *
 * @category Client
 */
export interface AccessRoutedLockRuleReadRequest {

  deviceId: string;
  direct?: () => Promise<AccessOfficialLockRule>;
  doorId: string;
  signal?: AbortSignal;
}

/**
 * The official surface the routing decision reaches: the door commands it can route onto, the lock-rule read beside them, the device settings write and read an
 * access-method write takes, and nothing else.
 *
 * Declared structurally rather than as the facade itself, on the same reasoning as every other narrow dependency in this library. The service cannot reach an
 * official endpoint it was not given a name for, so the type is what bounds what routing can do rather than a convention a reviewer has to check. The real facade
 * satisfies it as it stands.
 *
 * @category Client
 */
export interface AccessOfficialRoutingSurface {

  readonly devices: {

    fetchSettings(deviceId: string, call?: AccessOfficialCallOptions): Promise<AccessOfficialDeviceSettings>;
    updateSettings(deviceId: string, opts: AccessOfficialDeviceSettingsUpdate, call?: AccessOfficialCallOptions): Promise<void>;
  };
  readonly spaces: {

    fetchLockRule(id: string, call?: AccessOfficialCallOptions): Promise<AccessOfficialLockRule>;
    setLockRule(id: string, rule: AccessOfficialLockRuleSet, call?: AccessOfficialCallOptions): Promise<void>;
    unlock(id: string, opts?: AccessOfficialDoorUnlockOptions, call?: AccessOfficialCallOptions): Promise<void>;
  };
}

/**
 * Construction options for {@link AccessRoutingService}: the connect-time map, the logger that reports the official path closing, the official surface when there
 * is one, and the state to read device firmware from.
 */
export interface AccessRoutingServiceOptions {

  capabilities: AccessCapabilities;
  log: AccessLogging;
  official: Nullable<AccessOfficialRoutingSurface>;
  store: StateReader;
}

/* Which command a routing decision carries, as the floor memo files it. The memo remembers a refusal against the command as well as the device, so this is the
 * name a recorded refusal is filed under.
 */
type RoutedCommandKind = "accessMethod" | "close" | "lockRule" | "lockRuleRead" | "open" | "stop" | "unlock";

/* The commands an official failure other than a verdict still sends on to their direct half, because issuing one a second time leaves the device as issuing it
 * once would. Switching an access method sets a state rather than performing an act, so a write the official path may or may not have applied is safe to make
 * again on the other path, and the lock-rule read performs no act at all, so asking again on the other path changes nothing. A door command performs an act - an
 * unlock that timed out may already have opened the door - so a door command falls back on the capability verdicts alone, and a failure that is not one propagates
 * as itself rather than becoming a second attempt.
 */
const REPEAT_SAFE_KINDS: ReadonlySet<RoutedCommandKind> = new Set<RoutedCommandKind>([ "accessMethod", "lockRuleRead" ]);

/* The commands that need the permission to act on a door, which a door command's refused permission closes the official path over. The lock-rule read addresses a
 * door as they do and needs only the permission to view one, so its refusal is a verdict on none of them and a closure of door commands leaves the read its official
 * path. The set is keyed by kind, as the floor memo and the repeat set are, because the door a command addresses is carried by the read as well and so cannot tell
 * the two apart.
 */
const DOOR_PERMISSION_KINDS: ReadonlySet<RoutedCommandKind> = new Set<RoutedCommandKind>([ "close", "lockRule", "open", "stop", "unlock" ]);

/* What an official half answers when its call settles without a throw: `carried` when the official path carried the command, or `omitted` when the device's
 * official surface establishes no reading of what the command addresses, which sends the command on to its direct half as a capability verdict does. The
 * access-method half answers `omitted` for a method the settings do not list and for one they list with a value outside the `"yes"` and `"no"` pair. A door
 * half carries whatever it settles with, so only the device arm ever answers `omitted`.
 */
type RoutedOfficialAnswer = "carried" | "omitted";

// One official half: the call that carries a command on the official path, composed here from the request's data, and the answer it settles with.
type RoutedOfficialHalf = (official: AccessOfficialRoutingSurface) => Promise<RoutedOfficialAnswer>;

// A door half's answer. The door command is the whole of what the half sends, so settling without a throw is the official path carrying it.
async function carried(command: Promise<void>): Promise<RoutedOfficialAnswer> {

  await command;

  return "carried";
}

// The official half of a gate control command: the published API's unlock carrying the command, and the caller's actor beside it when one is named, addressed by
// door, with the caller's signal as its call options.
function controlHalf(request: AccessRoutedDoorControlRequest, controlCmd: NonNullable<AccessOfficialDoorUnlockOptions["controlCmd"]>): RoutedOfficialHalf {

  return async (official: AccessOfficialRoutingSurface): Promise<RoutedOfficialAnswer> => carried(official.spaces.unlock(request.doorId,
    { ...((request.actor !== undefined) && { actor: request.actor }), controlCmd }, { ...((request.signal !== undefined) && { signal: request.signal }) }));
}

/* A command with no official half: it carries its direct expression and neither an official one nor a kind to file a refusal under. The door is the one a door
 * command addressed and is absent for a device command, which is how a refusal knows whether to name a door or the device.
 */
interface RoutedDirectOperation {

  deviceId: string;
  direct: () => Promise<void>;
  doorId?: string;
  kind?: undefined;
  official?: undefined;
  operation: string;
}

/* A door command with an official half: it carries that half and, required beside it, the kind a refusal is remembered against. Pairing the two in one shape is
 * what makes an official half supplied without its kind fail to compile rather than reach the memo as a blank key. The door is required on the same terms: a
 * refusal names the door the command was aimed at, so a door half supplied without its door fails to compile rather than refuse without naming a target.
 */
interface RoutedOfficialDoorOperation {

  deviceId: string;
  direct?: () => Promise<void>;
  doorId: string;
  kind: Exclude<RoutedCommandKind, "accessMethod">;
  official: RoutedOfficialHalf;
  operation: string;
}

/* A device command with an official half: the access-method write, which addresses the device rather than a door, so it carries no door and a refusal names the
 * device. Its direct half is required, because the direct endpoint expresses every method the vocabulary names.
 */
interface RoutedOfficialDeviceOperation {

  deviceId: string;
  direct: () => Promise<void>;
  doorId?: undefined;
  kind: "accessMethod";
  official: RoutedOfficialHalf;
  operation: string;
}

/* A command with an official half, aimed at a door or at the device. */
type RoutedOfficialOperation = RoutedOfficialDeviceOperation | RoutedOfficialDoorOperation;

/* One routing decision, in either shape a command can have: with an official half offered, or without. */
type RoutedOperation = RoutedDirectOperation | RoutedOfficialOperation;

/* Whether a command needs the permission to act on a door, read from its kind. A refused door permission closes the official path to each command this answers yes
 * for, so the fold that records that closure, the gate that reads it, and the refusal that names it ask it here. A command with no official half carries no kind,
 * and answers no.
 */
function needsDoorPermission(operation: { readonly kind?: RoutedCommandKind | undefined }): boolean {

  return (operation.kind !== undefined) && DOOR_PERMISSION_KINDS.has(operation.kind);
}

/**
 * The live routing decision, built once at the composition root.
 *
 * Two verdicts can only be learned by trying, and both live here because here is where the refusals that teach them are caught.
 *
 * **The per-command firmware floor.** Some official endpoints require firmware newer than a given device runs, and some are for hardware a given device is not -
 * a gate control command reaching an ordinary door hub - and the controller reports both the same way, by refusing the call. A refusal is therefore remembered
 * against the command, the device id, AND the firmware that device was running when it was refused, because a refusal proves exactly what was asked and nothing
 * more: a gate command one hub declines says nothing about that hub's unlocks. An upgraded device is a different key and its stale verdict is simply never
 * consulted again, so there is no subscription to firmware changes and no code that clears anything: the memo invalidates itself by construction, and it dies
 * with the client. A device the state holds no firmware for keys on the empty string, which never matches a real firmware string - so on a token client, whose
 * census carries no firmware, a refusal recorded before a device update delivers the device's firmware holds until one does, or until a fresh connect re-derives it.
 *
 * **The session revocation.** An Identity Enterprise controller has no official API at all, and reports that as a refusal on the first routed call that reaches it. A
 * controller can also refuse the token on a routed call after accepting it at connect, rejecting it outright or refusing it a permission, and on a client with a direct
 * path to fall back to, each refusal closes the official path as far as it speaks: a rejected token - and a token refused the door listing counts as one, because
 * every token must be allowed to read it - is one this library cannot use whatever it asks, so it closes the path to every command, and a door command's refused
 * permission is the one every door command needs, the permission to act on a door, so it closes the path to door commands and leaves the access-method write its
 * official write and read-back and the lock-rule read its official read. A permission refused to an access-method write or to the lock-rule read closes nothing,
 * because the write needs a permission no door command does and the read needs only the one to view a door, so the refusal speaks for that call alone: it takes
 * its direct half as a call safe to repeat, and a read of a door it has no direct half for throws the refusal as it arrived. A client with nowhere else to go
 * keeps the refusal as the error it arrived as, because the token is then the one thing to fix. Once seen, a revocation holds for this client's life - a later
 * refusal that speaks for more widens it, and nothing narrows or lifts it partway through - so it is latched rather than re-probed on every command, and a fresh
 * connect is what re-derives it.
 *
 * Both verdicts govern ROUTED commands only. A consumer calling the facade directly gets that channel's own typed errors, which is that channel's contract and not
 * something this should reach into.
 *
 * @category Client
 */
export class AccessRoutingService implements AccessRoutingView {

  readonly #capabilities: AccessCapabilities;
  // A command and device that were floor-refused, keyed as the command's kind and the device id together, mapped to the firmware that device was running at the
  // refusal. Filing it against the command as well is what keeps one command's refusal from speaking for another's, and a device whose current firmware differs
  // from its recorded one is not refused, so an upgrade re-opens the official path with no invalidation step of its own. The key ends at the device because that is
  // as far as the refusals themselves reach: a code such as `CODE_DEVICE_API_NOT_SUPPORTED` speaks about the device and names no door, so filing one by door would
  // claim a distinction the wire never drew. Every door of a hub driving several routes as that hub, so one door's refusal also governs its sibling doors' same
  // command. No capture of gate hardware proves such a hub refuses per device rather than per door, so this rests on the same field reports as its gate paths.
  readonly #floorRefusals = new Map<string, string>();
  readonly #log: AccessLogging;
  readonly #official: Nullable<AccessOfficialRoutingSurface>;
  // How far the official path is closed, or null while it is open. An Identity Enterprise refusal, or the token rejected where the direct path can carry the command
  // instead, closes it to every command, and the token refused the permission door commands need, on the same terms, closes it to door commands. A later refusal reaching
  // further widens it, and nothing narrows or clears it, because nothing within one client's life makes a closure false again.
  #reach: Nullable<OfficialPathReach> = null;
  readonly #store: StateReader;

  constructor(options: AccessRoutingServiceOptions) {

    this.#capabilities = options.capabilities;
    this.#log = options.log;
    this.#official = options.official;
    this.#store = options.store;
  }

  /**
   * Unlock a door on whichever path can carry it.
   *
   * An unlock carrying an actor is official-only, because the direct endpoint cannot say who acted. Every other unlock, one carrying an entry direction among them,
   * takes the official path when one is available and falls back to the direct path when it is not: the direct expression the devices tier supplies carries the
   * direction itself.
   *
   * @param request - The door, the device driving it, the optional actor and entry direction, and the direct-path expression.
   *
   * @throws {@link AccessCapabilityError} when no available path can carry the unlock.
   */
  async routedUnlock(request: AccessRoutedUnlockRequest): Promise<void> {

    /* The options the official call sends beside the door, enumerated exactly once. The abort signal never appears here at all: a cancellation is a per-call
     * concern, carried by the separate call options every official method takes last, so it cannot cost an unlock its direct fallback.
     */
    const officialExtras: AccessOfficialDoorUnlockOptions = { ...((request.actor !== undefined) && { actor: request.actor }),
      ...((request.entryMethod !== undefined) && { entryMethod: request.entryMethod }) };

    await this.#route({

      deviceId: request.deviceId,
      direct: (request.actor !== undefined) ? undefined : request.direct,
      doorId: request.doorId,
      kind: "unlock",
      official: async (official: AccessOfficialRoutingSurface): Promise<RoutedOfficialAnswer> => carried(official.spaces.unlock(request.doorId, officialExtras,
        { ...((request.signal !== undefined) && { signal: request.signal }) })),

      // Both options can travel on one unlock, and the attribution is the more particular fact about the command, so its arm speaks first.
      operation: (request.actor !== undefined) ? "an unlock attributed to an actor" :
        ((request.entryMethod !== undefined) ? "an unlock carrying an entry direction" : "an unlock")
    });
  }

  /**
   * Close a door on whichever path can carry it.
   *
   * The Access application's own close command is proven against the hardware, so it keeps serving every unattributed close on a client that holds a direct path,
   * byte for byte. The official half is the published API's gate control command - documented for UA Hub Gate hardware in three-button mode on UniFi Access 4.2.16
   * or later, with no capture confirming it on other door families - and it is what makes a close reachable at all on a client that holds no direct path. Composing
   * that half only where the direct one cannot carry the close is the same conditional-half idiom an attributed unlock and a direct-inexpressible lock rule use.
   *
   * A close carrying an actor is official-only, because the direct endpoint cannot say who acted, so it takes the official half alone whichever paths the client holds.
   *
   * @param request - The door, the device driving it, the optional actor, and the direct-path expression.
   *
   * @throws {@link AccessCapabilityError} when no available path can carry the close.
   */
  async routedClose(request: AccessRoutedDoorControlRequest): Promise<void> {

    if(this.#directServes && (request.actor === undefined)) {

      await this.#route({ deviceId: request.deviceId, direct: request.direct, doorId: request.doorId, operation: "a close" });

      return;
    }

    await this.#route({ deviceId: request.deviceId, doorId: request.doorId, kind: "close", official: controlHalf(request, "close"),
      operation: (request.actor !== undefined) ? "a close attributed to an actor" : "a close" });
  }

  /**
   * Open a gate on whichever path can carry it: the official path where one is available, and the direct path otherwise.
   *
   * Neither expression is proven on gate hardware: the official half is the published API's gate control command, which the reference documents for UA Hub Gate
   * hardware in three-button mode on UniFi Access 4.2.16 or later, and the direct half is the request the controller's own web interface sends. The documented half
   * is tried first, which is the routing default, and an open performs an act, so it reaches its direct half on the capability verdicts alone.
   *
   * An open carrying an actor is official-only, because the direct endpoint cannot say who acted.
   *
   * @param request - The door to open, the device driving it, the optional actor, and the direct-path expression.
   *
   * @throws {@link AccessCapabilityError} when no available path can carry the open.
   */
  async routedOpen(request: AccessRoutedDoorControlRequest): Promise<void> {

    await this.#route({ deviceId: request.deviceId, direct: (request.actor !== undefined) ? undefined : request.direct, doorId: request.doorId, kind: "open",
      official: controlHalf(request, "open"), operation: (request.actor !== undefined) ? "an open attributed to an actor" : "an open" });
  }

  /**
   * Halt a gate mid-transition on whichever path can carry it: the official path where one is available, and the direct path otherwise.
   *
   * The order is an open's, for an open's reason: the reference documents the official control command for UA Hub Gate hardware in three-button mode on UniFi Access
   * 4.2.16 or later, while the direct half is the request the controller's own web interface sends, and no capture confirms either on gate hardware.
   *
   * A stop carrying an actor is official-only, because the direct endpoint cannot say who acted.
   *
   * @param request - The door to halt, the device driving it, the optional actor, and the direct-path expression.
   *
   * @throws {@link AccessCapabilityError} when no available path can carry the stop.
   */
  async routedStop(request: AccessRoutedDoorControlRequest): Promise<void> {

    await this.#route({ deviceId: request.deviceId, direct: (request.actor !== undefined) ? undefined : request.direct, doorId: request.doorId, kind: "stop",
      official: controlHalf(request, "stop"), operation: (request.actor !== undefined) ? "a stop attributed to an actor" : "a stop" });
  }

  /**
   * Put a lock rule in force on whichever path can carry it.
   *
   * @param request - The rule, the door it governs, the device driving that door, and the direct-path expression when the rule has one.
   *
   * @throws {@link AccessCapabilityError} when no available path can carry the rule.
   */
  async routedSetLockRule(request: AccessRoutedLockRuleRequest): Promise<void> {

    await this.#route({

      deviceId: request.deviceId,
      ...((request.direct !== undefined) && { direct: request.direct }),
      doorId: request.doorId,
      kind: "lockRule",
      official: async (official: AccessOfficialRoutingSurface): Promise<RoutedOfficialAnswer> => carried(official.spaces.setLockRule(request.doorId, request.rule,
        { ...((request.signal !== undefined) && { signal: request.signal }) })),
      operation: "the " + request.rule.type + " lock rule"
    });
  }

  /**
   * Read the lock rule in force on a door on whichever path can carry the read.
   *
   * The read takes the official path where one is available, and the direct path otherwise, under a kind of its own. A firmware floor the read meets is remembered
   * against the read alone and never closes the official path to the write, and the read needs only the permission to view a door, so a refusal of that permission
   * closes nothing and a closure of door commands leaves the read its official path. A read performs no act, so an official failure that is no capability verdict,
   * a refused permission among them, is answered from the direct half where the read has one.
   *
   * @param request - The door, the device driving it, and the direct-path read when the door has one.
   *
   * @returns The rule in force, in the official shape whichever path answered.
   *
   * @throws {@link AccessCapabilityError} when no available path can carry the read, or the official failure as itself, a refused permission among them, when the
   *   read has no direct half to take instead.
   */
  async routedLockRule(request: AccessRoutedLockRuleReadRequest): Promise<AccessOfficialLockRule> {

    /* Where the rule is caught. The routing decision resolves with nothing whichever half it took, so the half that answers writes the rule onto this holder. It is a
     * holder rather than a bare binding because the routed call is what fills it: a property read is not narrowed across that call, which is exactly the truth of
     * the situation, where a binding the compiler could see assigned nowhere else would read as permanently empty.
     */
    const read: { rule?: AccessOfficialLockRule } = {};
    const direct = request.direct;

    await this.#route({

      deviceId: request.deviceId,
      ...((direct !== undefined) && { direct: async (): Promise<void> => {

        read.rule = await direct();
      } }),
      doorId: request.doorId,
      kind: "lockRuleRead",
      official: async (official: AccessOfficialRoutingSurface): Promise<RoutedOfficialAnswer> => {

        read.rule = await official.spaces.fetchLockRule(request.doorId, { ...((request.signal !== undefined) && { signal: request.signal }) });

        return "carried";
      },
      operation: "a lock rule read"
    });

    // The routed call resolves only after the half it took answered, so the rule is always here by the time this reads it. Reaching this throw would be a caller
    // that got past routing without either half running, the class of defect the reducer's exhaustiveness guard turns loud.
    if(read.rule === undefined) {

      throw new TypeError("A routed lock rule read resolved without the rule, which the routing decision excludes.");
    }

    return read.rule;
  }

  /**
   * Switch one of a device's access methods on whichever path can carry it.
   *
   * The official half writes the state to every official key the method spans and then reads the settings back, because the official settings write answers
   * success for a method the controller declines and only the read-back tells the two apart. The read-back is judged through `accessMethodStates`, the reading a
   * consumer's own read takes: the method in the state asked for completes the command, the method in the other state is the controller's decline, and a device
   * whose official settings do not list the method, or list it with a value outside the `"yes"` and `"no"` pair, sends the command on to its direct half, because
   * the reading gives that method no entry either way. Switching a method sets a state rather than performing an act, so an official failure that is no verdict
   * sends the command on to its direct half too, on a client that holds one.
   *
   * @param request - The device, the method by name and the state to give it, and the direct-path expression.
   *
   * @throws {@link AccessDeclinedError} when the controller accepts the official write and the read-back shows the method in the other state. The official failure
   *   as itself on a client with no direct path to take instead, {@link AccessCapabilityError} when no available path can carry the write, or whatever the direct
   *   path itself throws.
   */
  async routedAccessMethod(request: AccessRoutedAccessMethodRequest): Promise<void> {

    await this.#route({

      deviceId: request.deviceId,
      direct: request.direct,
      kind: "accessMethod",
      official: async (official: AccessOfficialRoutingSurface): Promise<RoutedOfficialAnswer> => this.#writeAccessMethod(official, request),
      operation: "the " + request.method + " access method write"
    });
  }

  /**
   * Issue a command the Access application's own endpoints alone can carry, on a client that has a path to them.
   *
   * This is the routing decision with no official half. The command reaches its direct expression on a client that holds credentials and is not held away from them,
   * and the capability error otherwise. The override means one channel here as it does everywhere else: a client told to speak only the official API does not quietly
   * speak the other one for the commands that channel cannot express.
   *
   * @param request - The device, the direct-path expression, and what to call the operation in a refusal.
   *
   * @throws {@link AccessCapabilityError} when the client is held to the official API, which cannot carry this command, or holds no credentials, and therefore has no
   *   path this command could take.
   */
  async routedDirect(request: AccessRoutedDirectRequest): Promise<void> {

    await this.#route({ deviceId: request.deviceId, direct: request.direct, operation: request.operation });
  }

  /* The one routing decision every routed command passes through.
   *
   * Official first where the map, the latch, the override, and the floor recorded for this command on this device all allow it; the direct path where the command has
   * one and the client is not held away from it; and the capability error where neither is left. The capability refusals are caught here and nowhere else, and so is
   * the token rejected, or refused the permission door commands need, on a client the direct path can serve, which keeps a raw result code from reaching a consumer
   * as the answer to a routed command, and a refused token from failing a command the credentials could have carried. A permission refused to a call that needs one
   * of its own, the access-method write or the lock-rule read, is no verdict on the path: the call is safe to repeat, so it takes its direct half below, and a read
   * of a door with no direct half throws the refusal as it arrived. An official half answering that the device's official surface establishes no reading of what
   * the command addresses sends the command on the same way a capability refusal does.
   *
   * Any other official failure is a genuine fault about this request and propagates as itself, with one exception: a command safe to repeat is issued on its
   * direct half instead, on a client whose direct path can take it, with the failure logged at debug so it is not lost. A decline and a cancellation - the caller's
   * abort, or a disposal that refused the request - are never that exception, because the controller has answered the one and the consumer asked for the other, and
   * a client with no direct path keeps the failure as itself, because the failure is then the one thing that says why the command did not happen.
   *
   * An operation reaching here with no official half is not a special case, merely one whose official half is absent for this client: it reaches the direct path
   * or the capability error by the same two steps everything else does.
   */
  async #route(operation: RoutedOperation): Promise<void> {

    const official = (operation.official === undefined) ? null : this.#officialFor(operation);
    let omitted = false;

    if((official !== null) && (operation.official !== undefined)) {

      try {

        if((await operation.official(official)) === "carried") {

          return;
        }

        omitted = true;
      } catch(error) {

        if(!this.#foldCapabilitySignal(error, operation)) {

          if(!this.#repeatsOnDirect(error, operation)) {

            throw error;
          }

          this.#log.debug("An official failure sends a command that is safe to repeat to the Access application's own endpoints.",
            { deviceId: operation.deviceId, error: formatErrorChain(error), operation: operation.operation });
        }
      }
    }

    /* Holding the client to one channel is what makes the fallback unavailable rather than merely unused: a client told to speak only the official API does not
     * quietly speak the other one. The mode gate beside it says something stronger: a client with no credentials holds no direct path, so a direct closure it was
     * handed expresses a path that does not exist, and declining to call it is what keeps the refusal's reason the routing decision's own rather than whatever the
     * transport would have said.
     */
    if((operation.direct !== undefined) && this.#directServes) {

      await operation.direct();

      return;
    }

    /* The message composes the operation, the target it addressed, the capability that was missing, and the mode, so every arm carries all of them. The target and
     * the mode are composed here rather than woven into each arm's wording, so every arm carries both and no arm can be written without them - which is also what
     * lets each operation name itself once, without restating the kind of thing it acts on. A device whose official settings report no enabled or disabled state for
     * the method, whether they do not list it or list it with a value outside the `"yes"` and `"no"` pair, is named ahead of every reason the client's own shape
     * gives, because it is what the controller said about this command on this device.
     */
    throw new AccessCapabilityError("This UniFi Access client cannot carry " + operation.operation + " for " + this.#targetOf(operation) + ", because " +
      (omitted ? "this device's official settings report no enabled or disabled state for that method" : this.#absenceReason(operation)) + " (connected in " +
      this.#capabilities.mode + " mode).");
  }

  /* The official half of an access-method write: the state written to every official key the method spans and nothing else, because a method's tuning members say
   * how it behaves rather than whether it is on, and then the settings read back and judged on the method's own state. The write completes before the read begins,
   * since a read racing the write could report the settings as they were.
   */
  async #writeAccessMethod(official: AccessOfficialRoutingSurface, request: AccessRoutedAccessMethodRequest): Promise<RoutedOfficialAnswer> {

    const call = { ...((request.signal !== undefined) && { signal: request.signal }) };
    const update: AccessOfficialAccessMethodsUpdate = {};

    for(const key of ACCESS_METHOD_KEYS[request.method].official) {

      update[key] = { enabled: accessMethodValue(request.enabled) };
    }

    await official.devices.updateSettings(request.deviceId, { "access_methods": update }, call);

    const held = accessMethodStates(await official.devices.fetchSettings(request.deviceId, call))[request.method];

    if(held === undefined) {

      return "omitted";
    }

    if(held !== request.enabled) {

      const change = request.enabled ? "enable" : "disable";

      throw new AccessDeclinedError("The UniFi Access controller declined to " + change + " the " + request.method + " access method for " + this.#targetOf(request) +
        ": the settings write answered success, and the method still reads " + (held ? "enabled" : "disabled") + ".", { method: request.method, reported: held });
    }

    return "carried";
  }

  /* Whether an official failure that is no capability verdict still sends a command on to its direct half: the command is safe to repeat, the failure is neither the
   * controller's decline nor a cancellation, and the client holds a direct path the command can take. The cancellation is read by its class rather than by the
   * caller's signal, because the class is the transport's own verdict that the request was cancelled rather than failed - by the caller's signal, or by a disposal
   * that refused it - and neither is a reason to repeat it.
   */
  #repeatsOnDirect(error: unknown, operation: RoutedOfficialOperation): boolean {

    return REPEAT_SAFE_KINDS.has(operation.kind) && !(error instanceof AccessDeclinedError) && !(error instanceof AccessAbortedError) &&
      (operation.direct !== undefined) && this.#directServes;
  }

  /* The facade to use for this command on this device, or null when the official path is not available to it. Every gate that can close the official path is read here,
   * in the order that costs least: the connect-time map and the override are constants, the latch is a field read against whether the command needs the door
   * permission, because a closure of door commands leaves every other command its official path, the lock-rule read among them, and only the floor memo needs a
   * state read.
   */
  #officialFor(operation: RoutedOfficialOperation): Nullable<AccessOfficialRoutingSurface> {

    if((this.#official === null) || !this.#capabilities.official || (this.#reach === "every") || ((this.#reach === "door") && needsDoorPermission(operation)) ||
      (this.#capabilities.override === "direct-only")) {

      return null;
    }

    return (this.#floorRefusals.get(operation.kind + ":" + operation.deviceId) === this.#firmwareOf(operation.deviceId)) ? null : this.#official;
  }

  // Whether the Access application's own endpoints can carry a command for this client, read through the one answer the connect seed reads too.
  get #directServes(): boolean {

    return directPathServes(this.#capabilities);
  }

  /* Fold an official refusal that is a capability verdict, reporting whether it was one. An Identity Enterprise refusal, or the token rejected on a client the direct
   * path can serve, closes the official path to every command for the client's life, and the token refused a permission on a door command, on the same client, closes it
   * to door commands; a floor refusal is recorded against the command that drew it, the device, and the firmware that device is running now, so the entry speaks for that
   * one command and stops matching the moment the device is upgraded.
   */
  #foldCapabilitySignal(error: unknown, operation: RoutedOfficialOperation): boolean {

    /* The readings run from the widest verdict to the narrowest. The Identity Enterprise verdict comes first and closes the official path on any client, because it
     * is a fact about the controller that every later official call would meet again.
     *
     * Either refusal of the token comes next, and is a verdict learned by trying on the official path: the controller rejecting the token outright, or authenticating it
     * and refusing it this operation, in whichever spelling it answered, a 401 the token session has already settled between the two by the door listing. A token is
     * granted its permissions when it is issued and keeps them for its life, so either refusal is a fact about this client rather than about the moment it asked. The
     * official surface is assembled over the token session at the composition root, so every refusal it answers is of the token and no identity check is needed. On a
     * client that holds another path, this command takes that path, and so does every routed command after it that the refusal speaks for. The latch records how far a
     * closure reaches rather than which endpoint a refusal spoke about, because one field is the single record of the path being closed, where a per-endpoint memo would
     * be another mechanism recording the same verdict. What a dual client gives up on a closure is what the official API alone can express for the commands it reaches -
     * an attributed unlock or gate command, a lock rule only that API carries, and on a closure of every command the access-method write's read-back - because the
     * direct path carries every routed command that has a direct expression. A client with nowhere else to go keeps the refusal as the error it arrived as, which
     * points at the token as the thing to fix, rather than a capability error on every call after it.
     *
     * A refused permission speaks for the permission the refused call needs, which is what keeps that reading to the door commands. Every door command needs the same
     * one, the permission to act on a door, so a door command's refusal is a verdict on every door command after it, and it closes the path to door commands alone,
     * leaving the access-method write its official write and the read-back only that path takes, and the lock-rule read its official read. An access-method write
     * needs one no door command does, and the lock-rule read only the permission to view a door, so the refusal of either says nothing about the door commands: it
     * closes nothing, and the call reaches its direct half as one safe to repeat, or, for a read of a door with no direct half, is thrown as it arrived. A rejected
     * token - and a token refused the door listing counts as one, because every token must be allowed to read it - is one this library cannot use whatever it asks,
     * so it closes the path to every command whichever command drew it, widening a closure of door commands already in force.
     *
     * The firmware floor comes last, and speaks for one command on one device rather than for the path.
     */
    if(isOfficialApiAbsent(error)) {

      this.#closeOfficialPath({ context: { code: error.code }, reach: "every",
        refusal: "The UniFi Access controller reports that the official API is not available on this controller." });

      return true;
    }

    if(this.#directServes && (isIdentityRefusal(error) || (isPrivilegeRefusal(error) && needsDoorPermission(operation)))) {

      this.#closeOfficialPath({ context: (error instanceof AccessApiError) ? { code: error.code } : { identity: error.identity, statusCode: error.statusCode },
        reach: isIdentityRefusal(error) ? "every" : "door", refusal: error.message });

      return true;
    }

    if((error instanceof AccessApiError) && (error.code === CODE_DEVICE_FLOOR)) {

      this.#floorRefusals.set(operation.kind + ":" + operation.deviceId, this.#firmwareOf(operation.deviceId));

      return true;
    }

    return false;
  }

  /* Close the official path as far as a refusal reaches, for the rest of this client's life, and say so at warn each time the closure widens, because a consumer whose
   * commands keep succeeding has no other way to learn they are taking the other channel. The closure only widens: a refusal reaching no further than the closure already
   * in force closes nothing new and says nothing. That is what reports a closure once when commands already in flight are refused together - each took the facade before
   * it closed, so each can reach this, and the first refusal to arrive at a reach is the one that speaks - and what keeps a door command's refusal arriving after a
   * rejected token from narrowing the closure back to door commands. The warning is the refusal as the caller words it, followed by what closing means for the commands
   * it reaches on this client as `#directServes` answers it, composed by the same function the connect seed reports a refused token through, so every cause states its
   * consequence in the same words wherever the closure is learned.
   */
  #closeOfficialPath({ context, reach, refusal }: { readonly context: Record<string, unknown>; readonly reach: OfficialPathReach; readonly refusal: string }): void {

    if((this.#reach === "every") || (this.#reach === reach)) {

      return;
    }

    this.#reach = reach;

    this.#log.warn(officialPathClosureSentence({ directServes: this.#directServes, reach, refusal }), context);
  }

  /* The firmware a device is running right now, read through the state rather than captured anywhere, which is what makes the memo key move when the device is
   * upgraded. A device the state does not hold reads as the empty string, which is a key like any other and simply never matches a real firmware string.
   */
  #firmwareOf(deviceId: string): string {

    return this.#store.snapshot().devices.get(deviceId)?.firmware ?? "";
  }

  /* What the refused command addressed, in the words the capability error reports: the door a door command was aimed at, or the device a device command was
   * aimed at. Each is named as the state names it - a door by its full name, a device by the display name its projection answers with - which is the name the
   * caller resolved it by, and by its identifier where the state holds no record, the one spelling the caller and the controller still agree on. Reading the
   * name here rather than taking it from each caller is what keeps every arm naming its target the same way, the decline of an access-method write among them.
   */
  #targetOf(target: { deviceId: string; doorId?: string }): string {

    const state = this.#store.snapshot();

    if(target.doorId !== undefined) {

      return "door \"" + (state.doors.get(target.doorId)?.full_name ?? target.doorId) + "\"";
    }

    const device = state.devices.get(target.deviceId);

    return "device \"" + ((device === undefined) ? target.deviceId : deviceDisplayName(device)) + "\"";
  }

  /* Why no path was left for a command, in the words the capability error reports. The overrides are named ahead of everything else because a client held to one
   * channel is refusing something it could otherwise do, which is a different thing for a consumer to read than a client that never had the channel at all.
   *
   * The official-only arm is worded to cover both ways that choice leaves nothing: an operation the official API models nowhere, and one it models perfectly well but
   * refused for the addressed device. Naming only the first would misdescribe the second, where the API can express the operation and simply would not.
   */
  #absenceReason(operation: RoutedOperation): string {

    switch(this.#capabilities.override) {

      case "direct-only":

        return "it is held to the direct API, which cannot carry that operation";

      case "official-only":

        return "it is held to the official API, which either cannot express that operation or refused it for this device";

      default:

        /* Ordered by what is most specific about this client. A revoked session is a verdict the controller handed down and is the most particular thing to say, whether
         * it closed the official path to every command or to door commands alone; a client with no credentials at all is the next; and the generic arm covers a client
         * that simply never had a working official path.
         *
         * The door arm speaks only for a command the closure reaches. A closure of door commands arises only where the direct path serves, and there every device
         * command and every command the direct path alone carries takes its direct half, so the door command that reaches this under it is one the direct path cannot
         * express: an attributed unlock or gate command, or a lock rule write only the official API carries. The lock-rule read keeps its official path under that
         * closure, so a read of a door it has no direct half for reaches this only on a refusal of its own, a firmware floor, which the arms after it describe.
         */
        if(this.#reach === "every") {

          return "the official API is no longer available to this session on this controller";
        }

        if((this.#reach === "door") && needsDoorPermission(operation)) {

          return "the official API refused this session's token the permission door commands need";
        }

        return (this.#capabilities.mode === "token") ? "it holds no credentials for the Access application's own endpoints, which that operation requires" :
          "that operation requires the official API, which this client has no working path to";
    }
  }
}
