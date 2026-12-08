// Keeps the visitor's AI provider key in this tab only.
//
// The agent runtime saves key profiles to localStorage, and on loopback hosts also to a
// cookie. Both outlive the tab and are shared with every other page on the origin. This
// script loads before the runtime and sends that one item to sessionStorage instead, and
// hides and blocks that one cookie. It deletes nothing another page saved.
(() => {
  const ITEM = "nsweb-byok-profiles-v1";
  const COOKIE = "nsweb_byok_profiles_v1";
  let local;
  let session;
  try {
    local = window.localStorage;
    session = window.sessionStorage;
  } catch {
    return;
  }
  const proto = Storage.prototype;
  const { getItem, setItem, removeItem } = proto;
  const redirected = (store, key) => store === local && String(key) === ITEM;
  proto.getItem = function (key) {
    return getItem.call(redirected(this, key) ? session : this, key);
  };
  proto.setItem = function (key, value) {
    return setItem.call(redirected(this, key) ? session : this, key, value);
  };
  proto.removeItem = function (key) {
    return removeItem.call(redirected(this, key) ? session : this, key);
  };

  const cookie = Object.getOwnPropertyDescriptor(Document.prototype, "cookie");
  const isVaultCookie = (pair) => pair.trimStart().startsWith(`${COOKIE}=`);
  const rawCookies = () => (cookie?.get ? cookie.get.call(document) : "");
  if (cookie?.get && cookie?.set) {
    Object.defineProperty(document, "cookie", {
      configurable: true,
      get() {
        return rawCookies().split("; ").filter((pair) => !isVaultCookie(pair)).join("; ");
      },
      set(value) {
        if (!isVaultCookie(String(value))) cookie.set.call(document, value);
      },
    });
  }

  window.VeriWebTabVault = Object.freeze({
    item: ITEM,
    // True when a profile saved outside this tab exists on the origin. This page never reads it.
    persistentCopyExists() {
      let stored = false;
      try {
        stored = getItem.call(local, ITEM) !== null;
      } catch {
        stored = false;
      }
      return stored || rawCookies().split("; ").some(isVaultCookie);
    },
    heldInTab() {
      try {
        return getItem.call(session, ITEM) !== null || getItem.call(session, "nsweb-byok-tab-key") !== null;
      } catch {
        return false;
      }
    },
    forget() {
      for (const name of [ITEM, "nsweb-byok-tab-key", "nsweb-byok-key", "nsweb-byok-router", "nsweb-byok-model"]) {
        try {
          removeItem.call(session, name);
        } catch {
          // Storage is blocked, so nothing is held either.
        }
      }
    },
  });
})();
