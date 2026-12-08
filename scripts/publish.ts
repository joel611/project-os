// Manual npm publish (`bun run publish:npm [--dry-run]`).
//
// Run it on your own computer from a checkout of a GitHub release tag
// (`git checkout @project-os/watcher@0.1.0`). It publishes each public workspace
// package whose release tag points at HEAD and whose version is not on npm yet.
//
// `changeset publish` shells out to `npm publish`, which ships `workspace:*`
// ranges verbatim. `bun publish` rewrites them to real versions, so we use bun.
import { $, Glob } from "bun";

type Manifest = { name: string; version: string; private?: boolean };

const dryRun = process.argv.includes("--dry-run");
const fail = (message: string): never => {
  console.error(`error: ${message}`);
  process.exit(1);
};

if ((await $`git status --porcelain`.text()).trim() !== "") {
  fail("working tree is not clean; check out the release tag and discard local changes");
}
const tagsAtHead = (await $`git tag --points-at HEAD`.text()).split("\n").filter(Boolean);
if (tagsAtHead.length === 0) {
  fail("HEAD has no release tag; run `git checkout <name>@<version>` first");
}

if (!dryRun) {
  const who = await $`npm whoami`.quiet().nothrow();
  if (who.exitCode !== 0) fail("not logged in to npm; run `npm login`");
  console.log(`npm user: ${who.stdout.toString().trim()}`);
}

const root = (await Bun.file("package.json").json()) as { workspaces: string[] };
const dirs: string[] = [];
for (const pattern of root.workspaces) {
  for await (const path of new Glob(`${pattern}/package.json`).scan(".")) {
    dirs.push(path.slice(0, -"/package.json".length));
  }
}

let published = 0;
for (const dir of dirs.sort()) {
  const pkg = (await Bun.file(`${dir}/package.json`).json()) as Manifest;
  if (pkg.private) continue;
  const spec = `${pkg.name}@${pkg.version}`;
  if (!tagsAtHead.includes(spec)) {
    console.log(`skip ${spec} (no tag at HEAD)`);
    continue;
  }
  const onNpm = await $`npm view ${spec} version`.quiet().nothrow();
  if (onNpm.exitCode === 0 && onNpm.stdout.toString().trim() === pkg.version) {
    console.log(`skip ${spec} (already on npm)`);
    continue;
  }
  console.log(`${dryRun ? "dry-run " : ""}publish ${spec}`);
  await (dryRun
    ? $`bun publish --access public --dry-run`.cwd(dir)
    : $`bun publish --access public`.cwd(dir));
  published++;
}
console.log(`done: ${published} package(s) ${dryRun ? "would be " : ""}published`);
