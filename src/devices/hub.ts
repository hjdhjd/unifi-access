/* Copyright(C) 2019-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * hub.ts: The hub projection - the door commands a hub-capable device drives, the lock rule it reads, and the door state it reports.
 */
import type { AccessOfficialDoorEntryMethod, AccessOfficialDoorUnlockActor, AccessOfficialLockRule, AccessOfficialLockRuleSet } from "../official/spaces.ts";
import type { AccessTerminalInput, AccessTerminalInputFacts } from "../protocol/terminal-inputs.ts";
import { deviceLockEndpoint, locationUnlockEndpoint, lockRuleEndpoint } from "./endpoints.ts";
import { portBindings as readPortBindings, terminalInput as readTerminalInput, selectDoorStates } from "../state/selectors.ts";
import { AccessDevice } from "./device.ts";
import type { AccessDoorCommand } from "./endpoints.ts";
import type { AccessDoorStateEntry } from "../types/index.ts";
import type { AccessPortBinding } from "../protocol/port-bindings.ts";
import { AccessProtocolError } from "../errors.ts";
import type { AccessStateDoor } from "../protocol/reducer.ts";
import { hubDoorScopes } from "../protocol/port-bindings.ts";
import { isPlainObject } from "../protocol/plain-object.ts";
import { readResultEnvelope } from "../protocol/envelope.ts";

// The sentence a refused door command falls back to when the controller sent no message of its own. The door commands share it because they share the reading that
// raises it, so a refusal without the controller's own words reads the same whichever one drew it.
const DOOR_COMMAND_REFUSED = "The UniFi Access controller refused the door command.";

// The sentence a refused lock-rule read falls back to when the controller sent no message of its own, naming the read rather than a command.
const LOCK_RULE_READ_REFUSED = "The UniFi Access controller refused the lock rule read.";

// The lock rules the Access application's own endpoint can express. The rest of the vocabulary is reachable only through the official API, so a rule outside this
// set has no direct-path fallback to offer the routing decision.
const DIRECT_LOCK_RULES = new Set([ "custom", "keep_lock", "keep_unlock", "lock_now", "reset" ]);

/**
 * The rule that governs how a door's lock behaves until something changes it.
 *
 * There is one lock-rule vocabulary on this controller and both of the library's channels speak it, so this names the official surface's
 * own union rather than restating it - two hand-maintained spellings of one wire vocabulary would drift the first time the controller
 * gained a verb. Which verbs each path can carry differs even though the vocabulary does not: every verb but `lock_early` is expressible
 * on the direct path, and `lock_early` is reachable only through the official API.
 *
 * A `custom` rule's interval is in whole MINUTES, which is what both the wire and the reference speak - a value of 2 holds the door unlocked for two minutes. As a
 * union rather than one shape with a nullable duration, the combinations that have no meaning cannot be written at all: there is no way to ask for a `reset` with
 * an interval, and no way to reach the custom rule without supplying one.
 *
 * @category Devices
 */
export type AccessLockRule = AccessOfficialLockRuleSet;

/**
 * A hub-capable device driving one door, as a live projection carrying the commands that act on that door.
 *
 * The distinction from {@link AccessDevice} is what the commands address. A device command targets the hardware; a hub's door commands target the *door*, which
 * is a separate resource on the controller. That is what lets one multi-door hub drive several doors independently: each port is bound to its own door, and the
 * registry mints a handle per door whose door commands resolve to that door while its device-addressed writes go to the hub's own hardware, published as
 * {@link AccessHub.hubId}.
 *
 * Every command here is write-through, like every other command in the tier: the controller acts, and the projection reflects it once the realtime stream reports
 * the change.
 *
 * @category Devices
 */
export class AccessHub extends AccessDevice {

  /**
   * The hardware this handle's device-addressed writes go to: the hub's own `unique_id`. On a whole hub it is the handle's own {@link AccessDevice.id}; on one door
   * of a hub driving several it is the hub's, where the handle's own identity is the port extension's, so a consumer grouping the doors of one piece of hardware
   * groups them by this.
   *
   * Every write the handle makes to the hardware - a lock rule, a configuration write, an access-method switch, a restart, a doorbell reply - and every routing
   * decision it asks for addresses this, so a door's routing reads the hub's firmware and the hub's official settings. The door commands address the door itself.
   * Writes at a multi-door hub's own address act on the whole hub; the lock rule names its door beside the address, which is the form the controller's own web
   * interface sends, and the configuration, access-method and restart writes rest on the port extension's `device_id` naming the hub, with no capture of one sent
   * from such a hub's door.
   */
  get hubId(): string {

    return this.address;
  }

  /**
   * The door record this hub drives, as the census of the controller's doors carried it - its names above all, which is what a consumer naming this door in its own
   * output reads rather than reaching around the projection into the state snapshot for it. Reading it through the hub keeps a consumer from re-deriving which
   * door this hardware acts on, exactly as {@link AccessHub.doorState} does, and both getters resolve that door the same way - through {@link AccessHub.doorId}.
   *
   * It is `undefined` where the state holds no record for the door, which is what a census that never carried the door looks like from here.
   *
   * @throws {ReferenceError} If the device is no longer present in the controller state.
   */
  get door(): AccessStateDoor | undefined {

    return this.ctx.store.snapshot().doors.get(this.doorId);
  }

  /**
   * The door's live state: what it last reported, what the controller's dashboard read stated of it, the facts the official API's door listing gave, the lock rule
   * a token-only client's rule read established, or, before any of those said anything, what its serving hardware was read to establish.
   *
   * A door reached this way is `undefined` only when no source had anything to say about it. The members are individually optional for the same reason, so a
   * reading established from hardware flags states what those flags proved and stays silent on the rest. Reading it through the hub is what keeps a consumer from
   * having to re-derive which door this hardware drives, which is a resolution the hub already owns.
   *
   * @throws {ReferenceError} If the device is no longer present in the controller state.
   */
  get doorState(): AccessDoorStateEntry | undefined {

    return selectDoorStates(this.ctx.store.snapshot()).get(this.doorId);
  }

  /**
   * What this hub reports about one of the terminals on its back, read through the state tier's own `terminalInput` selector: whether the hardware has something in
   * service on that terminal, and what it currently reads. That selector's own documentation is the full statement of the contract.
   *
   * It is mirrored here rather than on {@link AccessDevice} because terminals are hub hardware and the hub is the projection a consumer holds for it, exactly as
   * the door reads are. The handle of one door of a multi-door hub answers for the terminals its own port binding selects and none of its siblings'.
   *
   * @param input - Which terminal to read.
   *
   * @returns What the hardware established about it.
   *
   * @throws {ReferenceError} If the device is no longer present in the controller state.
   */
  terminalInput(input: AccessTerminalInput): AccessTerminalInputFacts {

    return readTerminalInput(this.config, input);
  }

  /**
   * The doors this hub's ports are bound to, read through the state tier's own `portBindings` selector: one binding per port that names a door, in the order the
   * controller delivered them. That selector's own documentation is the full statement of the contract.
   *
   * It is mirrored here for the reason {@link AccessHub.terminalInput} is: the port bindings are hub hardware and the hub is the projection a consumer holds for
   * it. The handle of one door of a multi-door hub answers the one binding that names its door, and a UA Hub, which binds its door through no port, answers none.
   *
   * What each binding means is the consumer's to decide - which of a gate's doors is the main one is policy this library holds no opinion about - so this answers
   * the list the controller delivered and ranks nothing.
   *
   * @returns Every door this hub's ports are bound to, in delivered order.
   *
   * @throws {ReferenceError} If the device is no longer present in the controller state.
   */
  get portBindings(): readonly AccessPortBinding[] {

    return readPortBindings(this.config);
  }

  /**
   * Unlock the door this hub drives.
   *
   * **Which API carries this depends on the client and on what is asked.** A plain unlock takes the official path where one is available and the direct path otherwise,
   * which is the routing default; on a client holding both identities that means the controller attributes the unlock to the token's own identity rather than to the
   * credential account. Set `api` at connect to hold it to one channel.
   *
   * Supplying `actor` is what makes an automation legible in the controller's logs and webhook deliveries as the automation rather than as whatever it
   * authenticated with. Only the official API can express it, so an attributed unlock has no direct-path fallback and a client without a working official path
   * refuses it rather than quietly dropping what it cannot say.
   *
   * `entryMethod` is which of a double-driveway gate's two approaches the unlock is for, and both paths carry it: the official unlock's own option, and on the direct
   * path the `entry_method` parameter on the door's own resource with no body, which is the request the controller's own web interface sends for it. No capture or
   * gate hardware confirms either, so what a gate makes of it is what field reports will establish.
   *
   * On a token-only client this projection exists over the official inventory, and this unlock takes the official path - the only path such a client holds. So does its
   * `close`, which reaches that path as the gate control command.
   *
   * `doorId` names another door to unlock, and it defaults to the door this handle drives. Both paths address the door rather than the hardware, so the target
   * holds whichever one carries the unlock, and the id travels as given: the controller is the authority on what a door id names, and nothing here checks it
   * against the state first.
   *
   * @param opts - Who to attribute the unlock to, which door to unlock, which approach of a driveway gate it is for, and an optional abort signal.
   *
   * @throws {@link AccessCapabilityError} when no available path can carry the unlock as asked, {@link AccessApiError} when the controller accepts the request but
   *   reports the unlock unsuccessful, the classified `FatalError` on a non-2xx, or a transport-level `AccessError` on failure.
   */
  async unlock(opts: { actor?: AccessOfficialDoorUnlockActor; doorId?: string; entryMethod?: AccessOfficialDoorEntryMethod; signal?: AbortSignal } = {}): Promise<void> {

    /* Every door-addressed command here resolves its target once and both expressions of that command read the one local: the routed request's door field and the
     * direct path's own URL. The handle's own door is read unconditionally because that read is the liveness check - a departed record fails loudly through it -
     * and a caller-supplied target must not be able to skip it.
     */
    const ownDoor = this.doorId;
    const doorId = opts.doorId ?? ownDoor;

    await this.ctx.routing.routedUnlock({

      ...((opts.actor !== undefined) && { actor: opts.actor }),
      deviceId: this.hubId,
      direct: async (): Promise<void> => this.#directDoorCommand(doorId, (opts.entryMethod === undefined) ? undefined : { entryMethod: opts.entryMethod }, opts),
      doorId,
      ...((opts.entryMethod !== undefined) && { entryMethod: opts.entryMethod }),
      ...((opts.signal !== undefined) && { signal: opts.signal })
    });
  }

  /**
   * Close the door this hub drives, ending an unlock that is holding it open. This is the other half of the two-button surface a gate or a door with a held-open
   * unlock presents: `unlock` begins, this ends.
   *
   * The request carries the `control_cmd=close` query parameter and deliberately no body at all, where the unlock on the same resource carries an empty JSON body and
   * no parameter. That is the field-proven shape for this command, proven from hardware rather than from a capture, so no recorded specimen confirms it.
   *
   * **Which API carries this depends on the client and on what is asked.** An unattributed close on a client holding a direct path takes the hardware-proven command
   * above. A client with none - one holding only a token, or one held to the official API - reaches the published API's gate control command instead, which the
   * reference documents for UA Hub Gate hardware in three-button mode on UniFi Access 4.2.16 or later and no capture confirms on other door families.
   *
   * Supplying `actor` attributes the close as it does an unlock, and only the official API can express it, so an attributed close takes the gate control command
   * alone even on a client holding a direct path, and a client without a working official path refuses it rather than quietly dropping what it cannot say.
   *
   * **Close belongs to gate hardware.** A door hub refuses the command on both APIs - field-verified against live hardware - which fits the functional split:
   * a gate has a close motion to command, and a door's lock does not. Ending a held-open unlock on a door hub is {@link AccessHub.setLockRule} with the
   * `reset` rule, which restores the door's own schedule.
   *
   * The door closed is this handle's own unless `doorId` names another. Both paths take the target as given - the direct command's own door resource and the
   * official control command's door argument alike - because which doors exist is the controller's to say rather than this library's.
   *
   * @param opts - Who to attribute the close to, which door to close, and an optional abort signal.
   *
   * @throws {@link AccessCapabilityError} when no available path can carry the close as asked, {@link AccessApiError} when the controller accepts the
   *   request but reports the close unsuccessful, the classified `FatalError` on a non-2xx, or a transport-level `AccessError` on failure.
   */
  async close(opts: { actor?: AccessOfficialDoorUnlockActor; doorId?: string; signal?: AbortSignal } = {}): Promise<void> {

    const ownDoor = this.doorId;
    const doorId = opts.doorId ?? ownDoor;

    await this.ctx.routing.routedClose({

      ...((opts.actor !== undefined) && { actor: opts.actor }),
      deviceId: this.hubId,
      direct: async (): Promise<void> => this.#directDoorCommand(doorId, { controlCmd: "close" }, opts),
      doorId,
      ...((opts.signal !== undefined) && { signal: opts.signal })
    });
  }

  /**
   * Open this hub's gate: the motion a three-button gate's close reverses and its stop halts.
   *
   * **Which API carries this depends on the client and on what is asked.** The official path takes it where one is available: the published API's gate control
   * command, which the reference documents for UA Hub Gate hardware in three-button mode on UniFi Access 4.2.16 or later. The direct path takes it otherwise: the
   * `control_cmd=open` parameter on the door's own resource with no body, which is the request the controller's own web interface sends. No capture or gate hardware
   * confirms either, so what a gate, or any other hardware, makes of it is what field reports will establish.
   *
   * Supplying `actor` attributes the open as it does an unlock, and only the official API can express it, so an attributed open has no direct-path fallback and a
   * client without a working official path refuses it rather than quietly dropping what it cannot say.
   *
   * The door opened is this handle's own unless `doorId` names another, and both paths take the target as given, as {@link AccessHub.close} does.
   *
   * @param opts - Who to attribute the open to, which door to open, and an optional abort signal.
   *
   * @throws {@link AccessCapabilityError} when no available path can carry the open as asked, {@link AccessApiError} when the controller refuses it in its own
   *   vocabulary, the classified `FatalError` on a non-2xx, or a transport-level `AccessError` on failure.
   */
  async open(opts: { actor?: AccessOfficialDoorUnlockActor; doorId?: string; signal?: AbortSignal } = {}): Promise<void> {

    const ownDoor = this.doorId;
    const doorId = opts.doorId ?? ownDoor;

    await this.ctx.routing.routedOpen({

      ...((opts.actor !== undefined) && { actor: opts.actor }),
      deviceId: this.hubId,
      direct: async (): Promise<void> => this.#directDoorCommand(doorId, { controlCmd: "open" }, opts),
      doorId,
      ...((opts.signal !== undefined) && { signal: opts.signal })
    });
  }

  /**
   * Halt this hub's gate mid-transition, leaving it where it stands rather than completing the travel it is running.
   *
   * **Which API carries this depends on the client and on what is asked.** The official path takes it where one is available: the published API's gate control
   * command, which the reference documents for UA Hub Gate hardware in three-button mode on UniFi Access 4.2.16 or later. The direct path takes it otherwise: the
   * `control_cmd=stop` parameter on the door's own resource with no body, which is the request the controller's own web interface sends. No capture or gate hardware
   * confirms either, so what a gate, or any other hardware, makes of it is what field reports will establish.
   *
   * Supplying `actor` attributes the stop as it does an unlock, and only the official API can express it, so an attributed stop has no direct-path fallback and a
   * client without a working official path refuses it rather than quietly dropping what it cannot say.
   *
   * Which gate is halted is this handle's own door unless `doorId` names another.
   *
   * @param opts - Who to attribute the stop to, which door to halt, and an optional abort signal.
   *
   * @throws {@link AccessCapabilityError} when no available path can carry the stop as asked, {@link AccessApiError} when the controller refuses it in its own
   *   vocabulary, the classified `FatalError` on a non-2xx, or a transport-level `AccessError` on failure.
   */
  async stop(opts: { actor?: AccessOfficialDoorUnlockActor; doorId?: string; signal?: AbortSignal } = {}): Promise<void> {

    const ownDoor = this.doorId;
    const doorId = opts.doorId ?? ownDoor;

    await this.ctx.routing.routedStop({

      ...((opts.actor !== undefined) && { actor: opts.actor }),
      deviceId: this.hubId,
      direct: async (): Promise<void> => this.#directDoorCommand(doorId, { controlCmd: "stop" }, opts),
      doorId,
      ...((opts.signal !== undefined) && { signal: opts.signal })
    });
  }

  /**
   * Set the rule governing this hub's lock.
   *
   * **Which API carries this depends on the rule.** The official path serves every verb where one is available; the direct path serves every verb the Access
   * application's own endpoint can express, which is all of them but `lock_early`. That verb is official-only, so a client with no working official path refuses it
   * rather than approximating.
   *
   * **A rule can name the door it governs.** `doorId` defaults to this handle's own door, and a rule targeting any other door takes the official path alone: the Access
   * application's own rule resource is keyed by the hardware, at {@link AccessHub.hubId}, and while its request names the door the rule governs, it is proven only for
   * the door the handle drives. A client with no working official path refuses such a rule rather than sending it where it is unproven. A target that resolves to
   * this handle's own door is the same write the default is, and takes the direct path exactly as the default does.
   *
   * @param rule - The rule to establish. A `custom` rule's interval is a positive whole number of minutes.
   * @param opts - Which door the rule governs, and an optional abort signal.
   *
   * @throws {TypeError} If a custom rule's interval is not a positive whole number - caller misuse, raised before anything is sent.
   * @throws {@link AccessCapabilityError} when no available path can carry the rule, {@link AccessApiError} when the controller accepts the request but reports the
   *   rule unsuccessful, the classified `FatalError` on a non-2xx, or a transport-level `AccessError` on failure.
   */
  async setLockRule(rule: AccessLockRule, opts: { doorId?: string; signal?: AbortSignal } = {}): Promise<void> {

    /* A caller's own bad argument is a programming error rather than anything the controller said, so it raises the language's own error type. The library's
     * request error is not appropriate here: it carries the status code the controller answered with, and there is no controller in this story - nothing has been
     * sent yet.
     */
    if((rule.type === "custom") && (!Number.isInteger(rule.interval) || (rule.interval <= 0))) {

      throw new TypeError("A custom lock rule's interval must be a positive whole number of minutes.");
    }

    const ownDoor = this.doorId;
    const doorId = opts.doorId ?? ownDoor;

    /* Whether the rule has a direct-path expression at all is decided here, where the direct endpoint's vocabulary is known, and carried to the routing decision as
     * the presence or absence of a fallback rather than as a flag it would have to interpret. The door the rule governs is the other half of that decision: the
     * direct rule resource is keyed by the hardware and names its door in the request, and it is proven only for the door this handle drives. What is compared is
     * therefore the resolved doors rather than whether a target was supplied - a rule naming this handle's own door asks for exactly what the default asks for and
     * keeps its direct expression, while a rule naming a different door has no direct expression to offer.
     */
    const directExpressible = DIRECT_LOCK_RULES.has(rule.type) && (doorId === ownDoor);

    await this.ctx.routing.routedSetLockRule({

      deviceId: this.hubId,
      ...(directExpressible && { direct: async (): Promise<void> => {

        const response = await this.dispatch(lockRuleEndpoint(this.ctx.host, this.hubId, doorId),
          { body: rule, method: "PUT", ...((opts.signal !== undefined) && { signal: opts.signal }) });

        this.requireDomainSuccess(response, DOOR_COMMAND_REFUSED);
      } }),
      doorId,
      rule,
      ...((opts.signal !== undefined) && { signal: opts.signal })
    });
  }

  /**
   * Read the lock rule in force on the door this hub drives.
   *
   * **Which API carries this depends on the client.** The read takes the official path where one is available, and the Access application's own endpoint
   * otherwise, which is what answers a client holding credentials alone. A read performs no act, so an official failure that is no verdict on the client's
   * capabilities, a timeout or the token refused the permission to view a door among them, is answered from the direct path on a client that holds it, and a
   * refusal of that permission leaves every door command its official path. Both answer in the official shape, so a caller reads one shape whichever path answered.
   *
   * **A read can name the door it asks about.** `doorId` defaults to this handle's own door, and a read naming any other door takes the official path alone:
   * the direct resource is keyed by the hardware at {@link AccessHub.hubId} and names the door it asks about, so the door this handle drives, a whole hub's or one
   * door of a hub driving several, is read there exactly as the default is, while a door the handle does not drive is a read the direct path holds no claim to. A
   * client with no working official path refuses such a read rather than answering with another door's rule, and an official failure of such a read reaches the
   * caller as itself, the token's refused permission among them. That the direct resource answers for the door it names, one door of a hub driving several among
   * them, rests on the controller's own handler rather than on a capture, which covers a hub driving one door alone.
   *
   * @param opts - Which door's rule to read, and an optional abort signal.
   *
   * @returns The rule in force, in the official shape.
   *
   * @throws {@link AccessCapabilityError} when no available path can carry the read, {@link AccessApiError} when the controller refuses it in its own vocabulary,
   *   {@link AccessAuthorizationError} when the official API refuses the token the permission to read another door's rule, {@link AccessProtocolError} when the
   *   direct path answers with something that is not a lock rule, the classified `FatalError` on a non-2xx, or a transport-level `AccessError` on failure.
   */
  async lockRule(opts: { doorId?: string; signal?: AbortSignal } = {}): Promise<AccessOfficialLockRule> {

    const ownDoor = this.doorId;
    const doorId = opts.doorId ?? ownDoor;

    // The direct read names its door beside the hub's address, so it answers for the door this handle drives, whether that is a whole hub's or one of several.
    const directAnswers = doorId === ownDoor;

    return this.ctx.routing.routedLockRule({

      deviceId: this.hubId,
      ...(directAnswers && { direct: async (): Promise<AccessOfficialLockRule> => this.#directLockRule(doorId, opts) }),
      doorId,
      ...((opts.signal !== undefined) && { signal: opts.signal })
    });
  }

  /**
   * The door this handle acts on - the identity its commands address and its {@link AccessHub.doorState} reads - read through the protocol tier's one door rule,
   * `hubDoorScopes`: the door the record's port binding names where it binds one, and the device's own location where it binds none and that location is a door.
   *
   * Every handle drives exactly one door, which is what the registry mints them by. A single-door hub's record has one door scope, whether its port binding names its
   * door - a UA Hub Door Mini, a UA Ultra - or its location is its door - a UA Hub. A door of a multi-door hub is a record carrying the one port extension binding
   * that door, so it has that one scope by construction rather than by a special case. Publishing the resolution keeps it single-sourced: a consumer matching a
   * topology door to the handle that drives it reads this rather than restating the port-extension rule.
   *
   * @throws {ReferenceError} If the device is no longer present in the controller state, or no longer drives exactly one door.
   */
  get doorId(): string {

    const config = this.config;
    const [scope] = hubDoorScopes(config, this.ctx.store.snapshot().doors);

    /* The handle's selector answers only a record that drives exactly one door, and both reads above take the same snapshot in one synchronous step, so a record
     * read through it always has its scope. The guard narrows the destructured scope for the compiler, and it fails the way an absent record does.
     */
    if(scope === undefined) {

      throw new ReferenceError(this.absenceMessage());
    }

    return scope.doorId;
  }

  /* A door command as the Access application's own endpoint expresses it, handed to the routing decision as the direct half it may or may not take. It lives here
   * rather than inline so that each routed method above reads as the routing it is. The door arrives as an argument because each verb resolves its target once for
   * both paths, and this is where the direct path spends that resolution.
   *
   * A plain unlock sends the empty JSON body its field-proven request carries. A command carrying a parameter sends no body at all: that is the close's field-proven
   * request, and the request the controller's own web interface sends for an open, a stop and an entry direction alike.
   */
  async #directDoorCommand(doorId: string, command: AccessDoorCommand | undefined, opts: { signal?: AbortSignal }): Promise<void> {

    const response = await this.dispatch(locationUnlockEndpoint(this.ctx.host, doorId, command),
      { method: "PUT", ...((command !== undefined) && { body: null }), ...((opts.signal !== undefined) && { signal: opts.signal }) });

    this.requireDomainSuccess(response, DOOR_COMMAND_REFUSED);
  }

  /* The lock-rule read as the Access application's own endpoint answers it, for the door it names beside the hub's address, mapped into the official shape. The
   * direct record names the rule's end `end_time_interval`, and the controller's own backend tags that field `open:"ended_time"` - the name the official API
   * publishes the same value under - so the mapping is the controller's own projection rather than one this library invented. Only the members both shapes carry
   * are read, each through a guard, so a record that does not carry them as their types is a protocol error rather than a rule with a member invented.
   */
  async #directLockRule(doorId: string, opts: { signal?: AbortSignal }): Promise<AccessOfficialLockRule> {

    const response = await this.dispatch(deviceLockEndpoint(this.ctx.host, this.hubId, doorId),
      { method: "GET", ...((opts.signal !== undefined) && { signal: opts.signal }) });
    const rule = readResultEnvelope(response.json<unknown>(), LOCK_RULE_READ_REFUSED).data;

    if(!isPlainObject(rule) || (typeof rule["type"] !== "string") || (typeof rule["end_time_interval"] !== "number")) {

      throw new AccessProtocolError("The UniFi Access controller answered the lock rule read with a document that is not a lock rule.");
    }

    return { "ended_time": rule["end_time_interval"], "type": rule["type"] };
  }
}
