import { describe, expect, test } from "bun:test";
import { readSite, TEST_KEY } from "./helpers/harness.mjs";

const ITEM = "nsweb-byok-profiles-v1";
const COOKIE = "nsweb_byok_profiles_v1";

class FakeStorage {
  #items = new Map();

  getItem(key) {
    return this.#items.has(String(key)) ? this.#items.get(String(key)) : null;
  }

  setItem(key, value) {
    this.#items.set(String(key), String(value));
  }

  removeItem(key) {
    this.#items.delete(String(key));
  }

  keys() {
    return [...this.#items.keys()];
  }
}

class FakeDocument {
  jar = new Map();

  get cookie() {
    return [...this.jar].map(([name, value]) => `${name}=${value}`).join("; ");
  }

  set cookie(text) {
    const [pair, ...attributes] = String(text).split(";");
    const [name, ...value] = pair.trim().split("=");
    if (attributes.some((attribute) => attribute.trim() === "Max-Age=0")) this.jar.delete(name);
    else this.jar.set(name, value.join("="));
  }
}

// Run the page's vault script, then the runtime's own storage module, in one fake tab.
async function tab({ vault = true, localSeed = null, cookieSeed = null } = {}) {
  const local = new FakeStorage();
  const session = new FakeStorage();
  const document = new FakeDocument();
  if (localSeed) local.setItem(ITEM, localSeed);
  if (cookieSeed) document.jar.set(COOKIE, cookieSeed);
  const window = { localStorage: local, sessionStorage: session };
  const rawGet = FakeStorage.prototype.getItem;
  const rawSet = FakeStorage.prototype.setItem;
  const rawRemove = FakeStorage.prototype.removeItem;
  if (vault) new Function("window", "document", "Storage", "Document", await readSite("js/tab-vault.js"))(window, document, FakeStorage, FakeDocument);
  const saved = { localStorage: globalThis.localStorage, sessionStorage: globalThis.sessionStorage, document: globalThis.document, location: globalThis.location };
  Object.assign(globalThis, { localStorage: local, sessionStorage: session, document, location: new URL("http://127.0.0.1:8080/") });
  const restore = () => {
    Object.assign(FakeStorage.prototype, { getItem: rawGet, setItem: rawSet, removeItem: rawRemove });
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
  };
  const raw = { local: (key) => rawGet.call(local, key), session: (key) => rawGet.call(session, key) };
  return { local, session, document, window, raw, restore };
}

const byok = await import("../site/runtime/byok.js");
const profile = { name: "Test", key: TEST_KEY, router: "https://router.test/v1", model: "test/model" };

describe("tab vault", () => {
  test("without the vault, the runtime keeps the key in localStorage and a loopback cookie", async () => {
    const env = await tab({ vault: false });
    try {
      byok.upsertByokProfile(profile);
      expect(env.raw.local(ITEM)).toContain(TEST_KEY);
      expect(decodeURIComponent(env.document.cookie)).toContain(TEST_KEY);
    } finally {
      env.restore();
    }
  });

  test("with the vault, a saved profile lives in sessionStorage only", async () => {
    const env = await tab();
    try {
      byok.upsertByokProfile(profile);
      byok.saveTabByokSetup(profile);
      expect(env.local.keys()).toEqual([]);
      expect([...env.document.jar.keys()]).toEqual([]);
      expect(env.raw.session(ITEM)).toContain(TEST_KEY);
      expect(byok.getSelectedByokProfile().key).toBe(TEST_KEY);
      expect(byok.loadTabByokSetup().key).toBe(TEST_KEY);
      expect(env.window.VeriWebTabVault.heldInTab()).toBe(true);
      expect(env.window.VeriWebTabVault.persistentCopyExists()).toBe(false);
    } finally {
      env.restore();
    }
  });

  test("forgetting the key empties the tab", async () => {
    const env = await tab();
    try {
      byok.upsertByokProfile(profile);
      byok.saveTabByokSetup(profile);
      env.window.VeriWebTabVault.forget();
      expect(env.session.keys()).toEqual([]);
      expect(env.window.VeriWebTabVault.heldInTab()).toBe(false);
      expect(byok.getSelectedByokProfile()).toBeFalsy();
    } finally {
      env.restore();
    }
  });

  test("a profile another page saved on the origin is neither read nor deleted", async () => {
    const other = JSON.stringify({ version: 1, selectedId: "p1", updatedAt: "2026-12-01T00:00:00.000Z", profiles: [{ id: "p1", name: "Other", key: "another-pages-saved-key", router: "https://router.test/v1", model: "m" }] });
    const env = await tab({ localSeed: other, cookieSeed: encodeURIComponent(other) });
    try {
      expect(byok.getSelectedByokProfile()).toBeFalsy();
      expect(env.document.cookie).toBe("");
      expect(env.window.VeriWebTabVault.persistentCopyExists()).toBe(true);
      expect(env.raw.local(ITEM)).toBe(other);
      expect(env.document.jar.has(COOKIE)).toBe(true);
    } finally {
      env.restore();
    }
  });

  test("other storage keys and other cookies are left alone", async () => {
    const env = await tab();
    try {
      globalThis.localStorage.setItem("nsweb-dev", "1");
      globalThis.document.cookie = "theme=paper; Path=/";
      expect(env.raw.local("nsweb-dev")).toBe("1");
      expect(globalThis.localStorage.getItem("nsweb-dev")).toBe("1");
      expect(globalThis.document.cookie).toBe("theme=paper");
      globalThis.localStorage.removeItem("nsweb-dev");
      expect(env.local.keys()).toEqual([]);
    } finally {
      env.restore();
    }
  });
});
