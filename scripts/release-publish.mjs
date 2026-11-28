// Publishing always uses the tag-triggered, checked GitHub Actions pipeline.
import { pkg, source, run, capture, repo } from "./release-common.mjs";
const version = pkg().version,
  tag = "v" + version,
  commit = source();
if (capture("git", ["branch", "--show-current"]) !== "main")
  throw Error("Publish from the reviewed main branch.");
const remote = capture("git", ["remote", "get-url", "origin"]);
if (
  ![
    "https://github.com/" + repo + ".git",
    "git@github.com:" + repo + ".git",
  ].includes(remote)
)
  throw Error("Unexpected origin repository.");
const ghRepo = JSON.parse(
  capture("gh", ["repo", "view", repo, "--json", "nameWithOwner"]),
);
if (ghRepo.nameWithOwner !== repo) throw Error("Unexpected GitHub repository.");
const exists = capture("git", [
  "ls-remote",
  "--tags",
  "origin",
  "refs/tags/" + tag,
]);
const resume = process.argv.includes("--resume");
if (exists && !resume)
  throw Error(
    "This tag already exists. Use --resume to watch the existing release; published assets are never replaced.",
  );
if (exists)
  run("git", ["fetch", "origin", "refs/tags/" + tag + ":refs/tags/" + tag]);
else run("git", ["push", "origin", "HEAD:main"]);
try {
  const local = capture("git", ["rev-list", "-n", "1", tag]);
  if (local !== commit)
    throw Error("The local tag points to different source.");
} catch (error) {
  if (!String(error.message).includes("git failed")) throw error;
  run("git", ["tag", "-a", tag, "-m", "TermSanity " + version]);
}
if (!exists) run("git", ["push", "origin", "refs/tags/" + tag]);
let id;
for (let attempt = 0; attempt < 60 && !id; attempt++) {
  const runs = JSON.parse(
    capture("gh", [
      "run",
      "list",
      "--repo",
      repo,
      "--workflow",
      "release.yml",
      "--commit",
      commit,
      "--json",
      "databaseId,headBranch,event,conclusion",
      "--limit",
      "8",
    ]),
  );
  const found = runs.find((r) => r.event === "push" && r.headBranch === tag);
  id = found?.databaseId;
  if (
    id &&
    resume &&
    ["failure", "cancelled", "timed_out"].includes(found.conclusion)
  )
    run("gh", ["run", "rerun", String(id), "--repo", repo, "--failed"]);
  if (!id) await new Promise((r) => setTimeout(r, 2000));
}
if (!id)
  throw Error(
    "The release workflow did not start. The tag was retained for diagnosis.",
  );
run("gh", [
  "run",
  "watch",
  String(id),
  "--repo",
  repo,
  "--exit-status",
  "--interval",
  "10",
]);
console.log(
  capture("gh", [
    "release",
    "view",
    tag,
    "--repo",
    repo,
    "--json",
    "url",
    "--jq",
    ".url",
  ]),
);
