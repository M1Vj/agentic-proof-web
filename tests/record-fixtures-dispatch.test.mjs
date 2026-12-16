import assert from "node:assert/strict";
import { test } from "node:test";
import { dispatchFixtureRecording } from "../scripts/record-fixtures-dispatch.mjs";

function fixture() {
  const calls = [];
  return {
    calls,
    io: {
      makeOutput: async () => { await 0; calls.push("mkdir"); },
      recordHosted: async () => { await 0; calls.push("hosted"); },
      recordCli: async (repo) => { await 0; calls.push(`cli:${repo}`); },
      resolveRepo: (repo) => { calls.push(`resolve:${repo}`); return `resolved:${repo}`; },
      onNoRepo: () => calls.push("no-repo"),
    },
  };
}

const SKIP = "--skip-hosted";
const REPO = "--proofgate-repo";

for (const [name, args, expected] of [
  ["default", [], ["mkdir", "hosted", "no-repo"]],
  ["existing checkout", [REPO, "repo"], ["mkdir", "hosted", "resolve:repo", "cli:resolved:repo"]],
  ["skip first", [SKIP, REPO, "repo"], ["resolve:repo", "mkdir", "cli:resolved:repo"]],
  ["skip last", [REPO, "./-repo", SKIP], ["resolve:./-repo", "mkdir", "cli:resolved:./-repo"]],
]) {
  test(`fixture recorder: ${name}`, async () => {
    const { calls, io } = fixture();
    await dispatchFixtureRecording(args, io);
    assert.deepEqual(calls, expected);
  });
}

for (const args of [
  [SKIP], [SKIP, REPO], [REPO, SKIP], [SKIP, REPO, ""], [SKIP, REPO, "   "],
  [SKIP, REPO, "--not-a-path"], [SKIP, REPO, "repo", SKIP],
  [SKIP, REPO, "repo", REPO, "other"], [SKIP, REPO, "repo", "--extra"],
  [REPO, SKIP, "repo"],
]) {
  test(`fixture recorder rejects ${JSON.stringify(args)} without effects`, async () => {
    const { calls, io } = fixture();
    await assert.rejects(dispatchFixtureRecording(args, io), /--skip-hosted requires exactly one --proofgate-repo/);
    assert.deepEqual(calls, []);
  });
}

test("fixture recorder: bad checkout resolution has no recording effects", async () => {
  const { calls, io } = fixture();
  io.resolveRepo = () => { throw new Error("fixture bad checkout"); };
  await assert.rejects(dispatchFixtureRecording([SKIP, REPO, "repo"], io), /fixture bad checkout/);
  assert.deepEqual(calls, []);
});
