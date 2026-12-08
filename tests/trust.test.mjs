import { describe, expect, test } from "bun:test";
import { CallBudget, ConsentGate, findSecret } from "../site/js/trust.js";
import { TEST_KEY } from "./helpers/harness.mjs";

const request = { url: "https://service.test/mcp", purpose: "Run a check", preview: "{}" };

describe("consent gate", () => {
  test("with no way to ask, the answer is decline", async () => {
    const gate = new ConsentGate({ ownOrigin: "https://veriweb.test" });
    expect(await gate.request(request)).toBe("decline");
    expect(gate.log.at(-1).reason).toBe("no consent interface");
  });

  test("the visitor's answer decides, and anything unexpected is a decline", async () => {
    const answers = ["allow", "decline", "yes", undefined, null, 1];
    const expected = ["allow", "decline", "decline", "decline", "decline", "decline"];
    for (const [index, answer] of answers.entries()) {
      const gate = new ConsentGate({ prompt: async () => answer });
      expect(await gate.request(request)).toBe(expected[index]);
    }
    const throwing = new ConsentGate({ prompt: async () => { throw new Error("dialog broke"); } });
    expect(await throwing.request(request)).toBe("decline");
  });

  test("the prompt shows the destination origin, purpose and exact payload", async () => {
    const shown = [];
    const gate = new ConsentGate({ prompt: async (info) => { shown.push(info); return "allow"; } });
    await gate.request({ url: "https://service.test/mcp", purpose: "Run a check", preview: '{"a":1}' });
    expect(shown).toEqual([{ origin: "https://service.test", purpose: "Run a check", preview: '{"a":1}' }]);
  });

  test("always is remembered per origin for the session, and can be forgotten", async () => {
    let asked = 0;
    const gate = new ConsentGate({ prompt: async () => { asked += 1; return "always"; } });
    expect(await gate.request(request)).toBe("allow");
    expect(await gate.request(request)).toBe("allow");
    expect(asked).toBe(1);
    expect(await gate.request({ ...request, url: "https://other.test/mcp" })).toBe("allow");
    expect(asked).toBe(2);
    gate.forget("https://service.test");
    await gate.request(request);
    expect(asked).toBe(3);
  });

  test("allow once is not remembered", async () => {
    let asked = 0;
    const gate = new ConsentGate({ prompt: async () => { asked += 1; return "allow"; } });
    await gate.request(request);
    await gate.request(request);
    expect(asked).toBe(2);
  });

  test("an unanswered prompt times out as a decline", async () => {
    const gate = new ConsentGate({ prompt: () => new Promise(() => {}), promptTimeoutMs: 15 });
    expect(await gate.request(request)).toBe("decline");
    expect(gate.log.at(-1).reason).toBe("no answer");
  });

  test("the page's own origin needs no prompt, and a bad URL is declined", async () => {
    let asked = 0;
    const gate = new ConsentGate({ ownOrigin: "https://veriweb.test", prompt: async () => { asked += 1; return "allow"; } });
    expect(await gate.request({ ...request, url: "https://veriweb.test/fixtures/a.json" })).toBe("allow");
    expect(await gate.request({ ...request, url: "not a url" })).toBe("decline");
    expect(asked).toBe(0);
  });

  test("concurrent requests are asked one at a time, and every decision is logged", async () => {
    let open = 0;
    let mostOpen = 0;
    const decisions = [];
    const gate = new ConsentGate({
      onDecision: (entry) => decisions.push(entry.decision),
      prompt: async () => {
        open += 1;
        mostOpen = Math.max(mostOpen, open);
        await new Promise((resolve) => setTimeout(resolve, 5));
        open -= 1;
        return "allow";
      },
    });
    await Promise.all([gate.request(request), gate.request(request), gate.request(request)]);
    expect(mostOpen).toBe(1);
    expect(decisions).toEqual(["allow", "allow", "allow"]);
    expect(gate.log).toHaveLength(3);
  });
});

describe("secret guard", () => {
  test("finds the key anywhere in a payload, including inside longer text and in keys", () => {
    expect(findSecret({ sources: [{ id: "s", text: `prefix ${TEST_KEY} suffix` }] }, [TEST_KEY])).toBe("request.sources[0].text");
    expect(findSecret({ deep: { list: [1, [null, { v: TEST_KEY }]] } }, [TEST_KEY])).toBe("request.deep.list[1][1].v");
    expect(findSecret({ [TEST_KEY]: "x" }, [TEST_KEY])).toBe(`request.${TEST_KEY}`);
  });

  test("a clean payload passes, and short or missing secrets are ignored", () => {
    const payload = { sources: [{ id: "s", text: "Rate limits stay at 600 requests per minute." }], n: 3, ok: true, none: null };
    expect(findSecret(payload, [TEST_KEY])).toBe("");
    expect(findSecret(payload, [])).toBe("");
    expect(findSecret({ text: "a demo" }, ["demo", "", null, undefined])).toBe("");
  });
});

describe("call budget", () => {
  test("allows a fixed number of calls per window, then recovers", () => {
    let now = 1_000;
    const budget = new CallBudget({ maxCalls: 3, windowMs: 1_000, now: () => now });
    expect([budget.take(), budget.take(), budget.take(), budget.take()]).toEqual([true, true, true, false]);
    now += 1_001;
    expect(budget.take()).toBe(true);
  });
});
