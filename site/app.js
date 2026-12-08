import { PROOFGATE } from "./js/capabilities.js";
import { McpBridge } from "./js/mcp-bridge.js";
import { ConsentGate } from "./js/trust.js";
import { Workbench } from "./js/workbench.js";

const TAB_KEY_ITEM = "nsweb-byok-tab-key";
const RUNTIME_KEY_ITEM = "nsweb-byok-key";
const RUNTIME_PROFILES_ITEM = "nsweb-byok-profiles-v1";

/**
 * The page's one workbench. The page's own buttons, the assistant's website_* tools and
 * the tests all call the methods of App.page, so they share one set of rules.
 */
export class App {
  static engine = null;

  static ui = null;

  static page = new Workbench({
    bridge: new McpBridge({ url: PROOFGATE.url }),
    consent: new ConsentGate({ ownOrigin: typeof location === "undefined" ? "" : location.origin }),
    secrets: App.secrets,
  });

  /**
   * The visitor's AI provider key(s), as this tab holds them, so a check can refuse to send them.
   */
  static secrets() {
    const found = [App.engine?.byokKey];
    try {
      found.push(sessionStorage.getItem(TAB_KEY_ITEM));
      found.push(sessionStorage.getItem(RUNTIME_KEY_ITEM));
      const rawProfiles = sessionStorage.getItem(RUNTIME_PROFILES_ITEM);
      if (rawProfiles) {
        const parsed = JSON.parse(rawProfiles);
        const list = Array.isArray(parsed)
          ? parsed
          : parsed && typeof parsed === "object"
            ? Object.values(parsed)
            : [];
        for (const item of list) {
          if (item && typeof item === "object" && typeof item.key === "string") {
            found.push(item.key);
          }
        }
      }
    } catch {
      // Storage can be blocked or malformed. The engine's copy still counts.
    }
    return [...new Set(found.filter((value) => typeof value === "string" && value && value !== "demo"))];
  }
}

if (typeof document !== "undefined") {
  const { mountPage } = await import("./js/ui.js");
  mountPage(App);
}
