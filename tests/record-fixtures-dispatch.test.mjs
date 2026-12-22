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
const USAGE = /Usage: bun run record/;

for (const [name, args, expected] of [
  ["default", [], ["mkdir", "hosted", "no-repo"]],
  ["existing checkout", [REPO, "repo"], ["resolve:repo", "mkdir", "hosted", "cli:resolved:repo"]],
  ["hosted with dash-prefixed checkout", [REPO, "./-repo"], ["resolve:./-repo", "mkdir", "hosted", "cli:resolved:./-repo"]],
  ["skip first", [SKIP, REPO, "repo"], ["resolve:repo", "mkdir", "cli:resolved:repo"]],
  ["skip last", [REPO, "./-repo", SKIP], ["resolve:./-repo", "mkdir", "cli:resolved:./-repo"]],
]) {
  test(`fixture recorder: ${name}`, async () => {
    const { calls, io } = fixture();
    await dispatchFixtureRecording(args, io);
    assert.deepEqual(calls, expected);
  });
}

const rejectedArgs = [
  // malformed skip-hosted forms
  [SKIP],
  [SKIP, REPO],
  [REPO, SKIP],
  [SKIP, REPO, ""],
  [SKIP, REPO, "   "],
  [SKIP, REPO, "--not-a-path"],
  [SKIP, REPO, "repo", SKIP],
  [SKIP, REPO, "repo", REPO, "other"],
  [SKIP, REPO, "repo", "--extra"],
  [REPO, SKIP, "repo"],
  [SKIP, "repo", REPO],
  [SKIP, SKIP, REPO, "repo"],
  [SKIP, REPO, REPO],
  [SKIP, REPO, "repo", REPO],
  // malformed hosted-first forms (must be rejected before hosted runs)
  ["repo"],
  [REPO],
  [REPO, ""],
  [REPO, "   "],
  [REPO, "--not-a-path"],
  [REPO, "  --not-a-path"],
  [REPO, "./-repo", "extra"],
  [REPO, "./-repo", "--extra"],
  [REPO, "./-repo", SKIP, "extra"],
  [REPO, "./-repo", SKIP, SKIP],
  [REPO, "repo", REPO, "other"],
  [REPO, "repo", REPO],
  [REPO, REPO],
  // unknown or misspelled flags
  ["--help"],
  ["--extra"],
  ["--skip-host"],
  [REPO, "repo", "--skip-host"],
  ["--skip-host", REPO, "repo"],
  ["--skip-hosted", "--proofgate-rep", "repo"],
  ["--proofgate-rep", "repo"],
  ["--skip-hosted=1", REPO, "repo"],
  ["--proofgate-repo=repo"],
  [REPO, "repo", SKIP, "--extra"],
];

for (const args of rejectedArgs) {
  test(`fixture recorder rejects ${JSON.stringify(args)} without effects`, async () => {
    const { calls, io } = fixture();
    await assert.rejects(dispatchFixtureRecording(args, io), USAGE);
    assert.deepEqual(calls, []);
  });
}

for (const [name, args] of [
  ["hosted checkout", [REPO, "repo"]],
  ["skip first", [SKIP, REPO, "repo"]],
  ["skip last", [REPO, "repo", SKIP]],
]) {
  test(`fixture recorder: ${name} resolution failure has no recording effects`, async () => {
    const { calls, io } = fixture();
    io.resolveRepo = () => { throw new Error("fixture bad checkout"); };
    await assert.rejects(dispatchFixtureRecording(args, io), /fixture bad checkout/);
    assert.deepEqual(calls, []);
  });
}
