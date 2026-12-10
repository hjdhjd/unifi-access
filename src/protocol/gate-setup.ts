/* Copyright(C) 2019-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * gate-setup.ts: A gate's button setup - the operating mode a gate's port configuration names, and how many buttons drive a gate its users operate by hand.
 */

/**
 * The single home of what a gate's port configuration says about how the gate is driven: the operating mode the controller files it under, and, for a gate its users
 * operate by hand, how many buttons drive it.
 *
 * A UA Gate hub keeps a gate's setup as rows of the port extension binding the gate, beside the relay and door-position keys the port bindings read. The controller's
 * own device definition maps those rows to a mode, and its web interface reads the same rows on the gate's port to decide which controls to offer, so the table from
 * rows to a mode is stated once here and a consumer reads the mode rather than the rows. It reads the port's configuration rather than a door-state entry's own mode,
 * because the topology and an original-dialect device update carry the port configuration, where an entry seeded at connect carries no mode at all.
 *
 * This is protocol-tier material beside the port bindings for the reason the terminal catalog is: it says what the wire's values mean, it performs no I/O, and it
 * selects port extensions and reads their rows through the port-binding module, so every port read selects the same extensions and reads a row the same way.
 *
 * @module AccessGateSetup
 */
import { portExtensionsOf, rawRowValueOf } from "./port-bindings.ts";
import type { AccessPortBindingSource } from "./port-bindings.ts";

/**
 * A gate's setup, as {@link gateSetup} reads it from the gate's port configuration: the mode the controller files the gate under, and, for a gate its users operate
 * by hand, how many buttons drive it.
 *
 * `mode` is the controller's own name for the setup, the one its device definition files the port's rows under, and the arms are told apart by it:
 *
 * - `not_setup` - an empty close action, a gate the controller holds as not yet set up.
 * - `1_1` - the close action `by_operator` on any driveway but a double one.
 * - `1_2` - the close action `by_operator` on a double driveway, whose approaches an unlock tells apart by its entry method.
 * - `2_1` - the close action `by_gate`.
 * - `2_2` - the close action `by_user`, a gate its users operate by hand, carrying `buttons`: how many buttons drive it. The controller's web interface offers open
 *   and close for two, and open, stop and close for three.
 *
 * @category Protocol
 */
export type AccessGateSetup = { readonly mode: "1_1" | "1_2" | "2_1" | "not_setup" } | { readonly buttons: 1 | 2 | 3; readonly mode: "2_2" };

// The rows a gate's port configuration names its setup under: what closes the gate, whether its driveway is single or double, and how many buttons drive it.
const CLOSE_ACTION_ROW = "gate_close_action";
const DRIVEWAY_ROW = "driveway";
const BUTTONS_ROW = "manually_action_button_number";

/**
 * A gate's setup, read from the configuration of the port that binds the gate.
 *
 * The reader is declared from the controller's own sources rather than from a capture, because no capture in hand carries a gate's rows: the UA Gate's device
 * definition, which maps a gate port's close action and driveway to a mode, and the web interface, whose settings form and gate controls read the same rows on the
 * gate's port, the button count as a number.
 *
 * Where the sources differ, the definition is followed: an empty close action is `not_setup`, as the definition files it, and a record whose ports carry no close
 * action row answers `undefined`, since such a port cannot be told from one that serves no gate, where the web interface's gate controls read each as `by_operator`.
 * Where the definition is silent, the web interface is followed: a `by_user` close action on any driveway but a single one, a pairing no definition row names, is
 * `2_2`, as the web interface's gate controls read every `by_user` gate, and a button count other than the number two or three reads as one, the count the web
 * interface defaults to.
 *
 * The setup is read from the first port extension carrying a close action row, whatever the row carries. A whole UA Gate record therefore answers with the setup
 * its gate's port, `port1`, carries, and so does that record narrowed to the gate's own door, while the pedestrian door's record, narrowed to `port2`, names no
 * close action and answers `undefined`, as does a record a token-only census produced, which carries no extensions at all.
 *
 * @param device - Any device record (only its port extensions are read).
 *
 * @returns The gate's setup, or `undefined` where no port extension carries a close action row or the first to carry one names a close action outside the definition's.
 *
 * @category Protocol
 */
export function gateSetup(device: AccessPortBindingSource): AccessGateSetup | undefined {

  for(const extension of portExtensionsOf(device)) {

    const closeAction = rawRowValueOf(extension, CLOSE_ACTION_ROW);

    if(closeAction === undefined) {

      continue;
    }

    switch(closeAction) {

      case "":

        return { mode: "not_setup" };

      case "by_operator":

        return { mode: (rawRowValueOf(extension, DRIVEWAY_ROW) === "double") ? "1_2" : "1_1" };

      case "by_gate":

        return { mode: "2_1" };

      case "by_user": {

        const buttons = rawRowValueOf(extension, BUTTONS_ROW);

        return { buttons: ((buttons === 2) || (buttons === 3)) ? buttons : 1, mode: "2_2" };
      }

      default:

        return undefined;
    }
  }

  return undefined;
}
