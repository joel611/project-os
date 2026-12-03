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

const LINK = /\[\[([^\]\n]+)\]\]/g;

/** The distinct page slugs a markdown body links to with `[[slug]]`, in order of first use. */
export const parseLinks = (body: string): ReadonlyArray<string> => {
  const slugs: string[] = [];
  for (const match of body.matchAll(LINK)) {
    const slug = match[1]!.trim();
    if (KB_SLUG_PATTERN.test(slug) && !slugs.includes(slug)) slugs.push(slug);
  }
  return slugs;
};

/**
 * A batch applies by itself only when it adds pages and rewrites none: nothing a person wrote
 * or an earlier ingest settled can change under them. Anything else waits for an admin.
 */
export const isLowRisk = (edits: ReadonlyArray<KbEdit>, existing: ReadonlySet<string>): boolean =>
  edits.every((edit) => !existing.has(edit.slug));

export const toIndexEntry = (page: KbPage): KbIndexEntry => ({
  slug: page.slug,
  title: page.title,
  summary: page.summary,
  updatedAt: page.updatedAt,
});
