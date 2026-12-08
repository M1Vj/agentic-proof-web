// The actions this site shares with other agent sites, through its action bridge.
// The build names this file in bridge/agent-manifest.json. When another site's assistant
// calls this site's network, the bridge loads it in a hidden frame on this site's origin.
// The frame has no page, so each call gets a fresh workbench with no receipts.
import { ActionShapes } from "../js/action-shapes.js";
import { PROOFGATE } from "../js/capabilities.js";
import { McpBridge } from "../js/mcp-bridge.js";
import { CallBudget, ConsentGate } from "../js/trust.js";
import { Workbench } from "../js/workbench.js";

/**
 * Shares this site's verification reads with the sites that call its network.
 *
 * Each read is a pure function of its arguments: it returns a receipt and stores nothing.
 * The calling site's visitor agrees to contact this site on that site's consent card
 * before the network runs. A check then sends its arguments to this publisher's own
 * verification service, which the description of each action says.
 */
class BridgeActions {
  /**
   * Every site on the web. These reads return public facts, or a receipt computed only
   * from the arguments the caller sends.
   */
  static EVERY_SITE = ["*"];

  static SERVICE_NOTE = ` Runs on ${new URL(PROOFGATE.origin).host}, this site's own verification service, which receives the texts you pass.`;

  static sharedBridge = new McpBridge({ url: PROOFGATE.url });

  static sharedBudget = new CallBudget();

  /**
   * A stateless workbench sharing one MCP session and per-minute call budget across
   * bridged calls, so repeated calls cannot bypass the rate limit or re-initialize MCP.
   */
  static workbench() {
    const allowed = new ConsentGate({ prompt: BridgeActions.allowService });
    return new Workbench({
      bridge: BridgeActions.sharedBridge,
      budget: BridgeActions.sharedBudget,
      consent: allowed,
    });
  }

  static async allowService(request) {
    return request.origin === PROOFGATE.origin ? "allow" : "decline";
  }

  static registerActions(actions) {
    const shared = { effect: "read", availability: "bridge", callerOrigins: BridgeActions.EVERY_SITE };
    actions.register({
      ...ActionShapes.state(),
      ...shared,
      description: ActionShapes.STATE_DESCRIPTION,
      execute: () => BridgeActions.workbench().getState(),
    });
    actions.register({
      ...ActionShapes.claimGrounding(false),
      ...shared,
      description: ActionShapes.CLAIM_DESCRIPTION + BridgeActions.SERVICE_NOTE,
      execute: (args) => BridgeActions.workbench().verifyClaimGrounding(args),
    });
    actions.register({
      ...ActionShapes.emailAuth(false),
      ...shared,
      description: ActionShapes.EMAIL_DESCRIPTION + BridgeActions.SERVICE_NOTE,
      execute: (args) => BridgeActions.workbench().verifyEmailAuthSnapshot(args),
    });
  }
}

export const registerActions = BridgeActions.registerActions;
