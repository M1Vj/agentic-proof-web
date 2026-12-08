const DECISIONS = new Set(["allow", "always", "decline"]);
const MIN_SECRET_LENGTH = 8;

export class ConsentGate {
  constructor({ ownOrigin = "", prompt = null, promptTimeoutMs = 120_000, onDecision = null } = {}) {
    this.ownOrigin = ownOrigin;
    this.prompt = prompt;
    this.promptTimeoutMs = promptTimeoutMs;
    this.onDecision = onDecision;
    this.remembered = new Set();
    this.log = [];
    this.tail = Promise.resolve();
  }

  forget(origin) {
    if (origin) this.remembered.delete(origin);
    else this.remembered.clear();
  }

  record(entry) {
    const logged = { at: new Date().toISOString(), ...entry };
    this.log.push(logged);
    if (this.log.length > 200) this.log.shift();
    this.onDecision?.(logged);
    return entry.decision;
  }

  // Resolves to "allow" or "decline". Anything it cannot decide safely is a decline.
  request({ url, purpose, preview = "" }) {
    let origin;
    try {
      origin = new URL(url).origin;
    } catch {
      return Promise.resolve(this.record({ origin: String(url), purpose, decision: "decline", reason: "invalid destination" }));
    }
    if (origin === this.ownOrigin) return Promise.resolve("allow");
    const decide = async () => {
      if (this.remembered.has(origin)) return this.record({ origin, purpose, decision: "allow", reason: "allowed earlier in this session" });
      if (typeof this.prompt !== "function") return this.record({ origin, purpose, decision: "decline", reason: "no consent interface" });
      let timer;
      const timeout = new Promise((resolve) => {
        timer = setTimeout(() => resolve("timeout"), this.promptTimeoutMs);
      });
      let answer;
      try {
        answer = await Promise.race([this.prompt({ origin, purpose, preview }), timeout]);
      } catch {
        answer = "decline";
      } finally {
        clearTimeout(timer);
      }
      if (answer === "timeout") return this.record({ origin, purpose, decision: "decline", reason: "no answer" });
      if (!DECISIONS.has(answer) || answer === "decline") return this.record({ origin, purpose, decision: "decline", reason: "visitor declined" });
      if (answer === "always") this.remembered.add(origin);
      return this.record({ origin, purpose, decision: "allow", reason: answer === "always" ? "visitor allowed for this session" : "visitor allowed once" });
    };
    const pending = this.tail.then(decide, decide);
    this.tail = pending.then(() => undefined, () => undefined);
    return pending;
  }
}

// Returns the path of the first string that holds one of the secrets, or "".
export function findSecret(value, secrets, path = "request") {
  const needles = (secrets || []).filter((secret) => typeof secret === "string" && secret.length >= MIN_SECRET_LENGTH);
  if (!needles.length) return "";
  const walk = (node, where) => {
    if (typeof node === "string") return needles.some((needle) => node.includes(needle)) ? where : "";
    if (Array.isArray(node)) {
      for (let index = 0; index < node.length; index += 1) {
        const hit = walk(node[index], `${where}[${index}]`);
        if (hit) return hit;
      }
      return "";
    }
    if (node && typeof node === "object") {
      for (const [key, child] of Object.entries(node)) {
        const hit = walk(key, `${where}.${key}`) || walk(child, `${where}.${key}`);
        if (hit) return hit;
      }
    }
    return "";
  };
  return walk(value, path);
}

export class CallBudget {
  constructor({ maxCalls = 12, windowMs = 60_000, now = () => Date.now() } = {}) {
    this.maxCalls = maxCalls;
    this.windowMs = windowMs;
    this.now = now;
    this.stamps = [];
  }

  take() {
    const cutoff = this.now() - this.windowMs;
    this.stamps = this.stamps.filter((stamp) => stamp > cutoff);
    if (this.stamps.length >= this.maxCalls) return false;
    this.stamps.push(this.now());
    return true;
  }
}
