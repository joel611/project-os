import {
  KB_SLUG_PATTERN,
  type KbChange,
  type KbChangeStatus,
  type KbEdit,
  type KbIndexEntry,
  type KbLogEntry,
  type KbLogKind,
  type KbPage,
  type KbRevision,
} from "@project-os/contracts";
import { Data } from "effect";

export type {
  KbChange,
  KbChangeStatus,
  KbEdit,
  KbIndexEntry,
  KbLogEntry,
  KbLogKind,
  KbPage,
  KbRevision,
};

export class KbPageNotFound extends Data.TaggedError("KbPageNotFound")<{
  readonly projectId: string;
  readonly slug: string;
}> {}

export class KbChangeNotFound extends Data.TaggedError("KbChangeNotFound")<{
  readonly changeId: string;
}> {}

/** The change can't move from its current status (accepting an applied batch, reverting a rejected one). */
export class KbChangeNotPending extends Data.TaggedError("KbChangeNotPending")<{
  readonly changeId: string;
  readonly status: KbChangeStatus;
}> {}

/** Pages changed since the batch was built (or the editor loaded): nothing was written. */
export class KbConflict extends Data.TaggedError("KbConflict")<{
  readonly slugs: ReadonlyArray<string>;
}> {}

/** An edit names the same page twice, or a slug that is not a valid page name. */
export class KbEditInvalid extends Data.TaggedError("KbEditInvalid")<{
  readonly message: string;
}> {}

/**
 * The distinct page slugs a markdown body links to with `[[slug]]`, in order of first use.
 * Scans with `indexOf`, once through the text, so a body of repeated `[[` cannot make it slow.
 */
export const parseLinks = (body: string): ReadonlyArray<string> => {
  const slugs: string[] = [];
  let from = 0;
  for (;;) {
    const start = body.indexOf("[[", from);
    if (start === -1) return slugs;
    const end = body.indexOf("]]", start + 2);
    if (end === -1) return slugs;
    const slug = body.slice(start + 2, end).trim();
    if (KB_SLUG_PATTERN.test(slug) && !slugs.includes(slug)) slugs.push(slug);
    from = end + 2;
  }
};

/** The index is generated from the pages, so no page may take its name. */
export const KB_INDEX_SLUG = "index";

/** The page that holds the project's own rules for the maintainer. */
export const KB_SCHEMA_SLUG = "schema";

/**
 * A batch applies by itself only when it adds pages and rewrites none: nothing a person wrote
 * or an earlier ingest settled can change under them. Anything else waits for an admin, and so
 * does a first `schema` page, because it steers every later maintainer run.
 */
export const isLowRisk = (edits: ReadonlyArray<KbEdit>, existing: ReadonlySet<string>): boolean =>
  edits.every((edit) => !existing.has(edit.slug) && edit.slug !== KB_SCHEMA_SLUG);

/** Why a page name can't be used, or null when it can. */
export const invalidSlug = (slug: string): string | null =>
  !KB_SLUG_PATTERN.test(slug)
    ? `"${slug}" is not a page name: use lowercase words joined by hyphens.`
    : slug === KB_INDEX_SLUG
      ? `"${KB_INDEX_SLUG}" is the generated index, not a page.`
      : null;

export const toIndexEntry = (page: KbPage): KbIndexEntry => ({
  slug: page.slug,
  title: page.title,
  summary: page.summary,
  updatedAt: page.updatedAt,
});
