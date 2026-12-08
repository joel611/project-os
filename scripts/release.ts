// Release step for the Release workflow (`bun run release`).
//
// CI does not publish to npm. It only creates the git tags for the versions that
// the merged "chore: version packages" PR bumped; the changesets action then pushes
// them and opens the GitHub releases. Publishing is manual: check out a release
// tag on your own computer and run `bun run publish:npm` (scripts/publish.ts).
import { $ } from "bun";

await $`bunx changeset tag`;
