const REPO = "--proofgate-repo";
const SKIP_HOSTED = "--skip-hosted";

export async function dispatchFixtureRecording(
  args,
  { makeOutput, recordHosted, recordCli, resolveRepo, onNoRepo },
) {
  if (args.includes(SKIP_HOSTED)) {
    const [first, second, third] = args;
    let repo;
    if (first === SKIP_HOSTED && second === REPO) repo = third;
    if (first === REPO && third === SKIP_HOSTED) repo = second;
    if (args.length !== 3 || !repo?.trim() || repo.startsWith("-")) {
      throw new Error("Usage: --skip-hosted requires exactly one --proofgate-repo <path> and no other arguments.");
    }
    const checkout = resolveRepo(repo);
    await makeOutput();
    await recordCli(checkout);
    return;
  }

  const repoFlag = args.indexOf(REPO);
  await makeOutput();
  await recordHosted();
  if (repoFlag >= 0) await recordCli(resolveRepo(args[repoFlag + 1]));
  else onNoRepo();
}
