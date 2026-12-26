// Registers this page's operations with the agent runtime. agent-manifest.json loads it
// through "actions.module", and the names in "actions.agentTools" become website_* tools.
import { App } from "./app.js";
import { ActionShapes } from "./js/action-shapes.js";

class SiteActions {
  static registerActions(actions) {
    actions.register({
      ...ActionShapes.state(),
      description: `${ActionShapes.STATE_DESCRIPTION} It also lists the receipts now on the page, with their IDs. Call it again in each turn that needs it: the visitor can also use the page.`,
      execute: () => App.page.getState(),
    });
    actions.register({
      ...ActionShapes.claimGrounding(true),
      effect: "write",
      description: `${ActionShapes.CLAIM_DESCRIPTION} The browser first asks the visitor whether to send the texts to the verification service; if they decline, nothing is sent. The receipt is added to the page.`,
      execute: (args) => App.page.verifyClaimGrounding(args),
    });
    actions.register({
      ...ActionShapes.emailAuth(true),
      effect: "write",
      description: `${ActionShapes.EMAIL_DESCRIPTION} The browser first asks the visitor whether to send the records to the verification service; if they decline, nothing is sent. The receipt is added to the page.`,
      execute: (args) => App.page.verifyEmailAuthSnapshot(args),
    });
    actions.register({
      name: "show_sample_receipt",
      effect: "write",
      description: "Call it only when the visitor asks to see an example. Adds one recorded sample receipt to the page and returns its findings. A sample is not a check of the visitor's own material: say so. Take sample_id from website_get_workbench_state.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["sample_id"],
        properties: {
          sample_id: { type: "string", enum: ActionShapes.SAMPLE_IDS, description: "A sample_id from website_get_workbench_state." },
        },
      },
      execute: (args) => App.page.showSample(args.sample_id),
    });
    actions.register({
      name: "get_receipt",
      effect: "read",
      description: "Read one receipt that is on this page: its status, findings with remediation, baseline diff, every item that was not tested, and whether its SHA-256 hash was verified in this browser. Changes nothing. Take selection_ref only from this page's website_get_workbench_state or from a check that ran in this same page context. A pasted or bridge ID is unconfirmed and cannot select a page receipt.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["selection_ref"],
        properties: {
          selection_ref: { type: "string", minLength: 4, maxLength: 128, description: "A page-minted selection_ref from website_get_workbench_state, such as realm-…:page-1:r3." },
        },
      },
      execute: (args) => App.page.getReceipt(args.selection_ref),
    });
  }
}

export const registerActions = SiteActions.registerActions;
