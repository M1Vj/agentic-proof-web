const REPO = "--proofgate-repo";
const SKIP_HOSTED = "--skip-hosted";
const USAGE = "Usage: bun run record [--proofgate-repo <path> [--skip-hosted]]";

function parseDispatchArgs(args) {
  if (args.length === 0) return { repo: null, skipHosted: false };

  const skipFirst = args[0] === SKIP_HOSTED;
  const skipHosted = skipFirst || args.at(-1) === SKIP_HOSTED;
  const [flag, repo] = skipFirst ? args.slice(1) : args;
  if (
    args.length !== (skipHosted ? 3 : 2) || flag !== REPO ||
    typeof repo !== "string" || !repo.trim() || repo.trim().startsWith("-")
  ) {
    throw new Error(USAGE);
  }

  return { repo, skipHosted };
}

export async function dispatchFixtureRecording(
  args,
  { makeOutput, recordHosted, recordCli, resolveRepo, onNoRepo },
) {
  const { repo, skipHosted } = parseDispatchArgs(args);
  const checkout = repo === null ? null : resolveRepo(repo);

  await makeOutput();
  if (!skipHosted) await recordHosted();
  if (repo === null) onNoRepo();
  else await recordCli(checkout);
}
