import type { KbChangeWithRevisions, KbPage } from "@project-os/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  ArrowLeft,
  BookOpenText,
  Check,
  FileText,
  History,
  Inbox,
  Plus,
  Undo2,
  X,
} from "lucide-react";
import { useState } from "react";
import Markdown from "react-markdown";
import { api, ApiError, describeError } from "@/api";
import { MemoryList } from "@/components/memory-list";
import { Empty, QueryError } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
  CHANGE_STATUS,
  diffLines,
  kbActorLabel,
  relativeTime,
  toSlug,
  wikiLinksToMarkdown,
  wikiLinkTarget,
} from "@/model";
import { SLOW_MS } from "@/polling";
import { useNow } from "@/use-now";
import { useCan } from "@/viewer";

export const SECTIONS = ["memory", "pages", "review"] as const;
export type KnowledgeSection = (typeof SECTIONS)[number];

/** Pages that exist without anyone creating them: `index` is generated, the rest are written. */
const RESERVED = ["glossary", "decisions", "schema"] as const;

const NAV =
  "flex h-9 shrink-0 items-center justify-between gap-2 rounded-lg whitespace-nowrap px-2.5 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground";

// Pages

/** A page's markdown, with `[[slug]]` links that open the page in place. */
const Preview = ({ body, onOpen }: { body: string; onOpen: (slug: string) => void }) => (
  <div className="flex flex-col gap-3 text-sm leading-relaxed [&_a]:text-primary [&_a]:underline [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_h1]:text-xl [&_h1]:font-semibold [&_h2]:text-lg [&_h2]:font-semibold [&_li]:ml-5 [&_li]:list-disc [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-muted [&_pre]:p-3">
    <Markdown
      components={{
        a: ({ href, children }) => {
          const target = wikiLinkTarget(href);
          return target ? (
            <a
              href={href}
              onClick={(e) => {
                e.preventDefault();
                onOpen(target);
              }}
            >
              {children}
            </a>
          ) : (
            <a href={href} target="_blank" rel="noreferrer">
              {children}
            </a>
          );
        },
      }}
    >
      {wikiLinksToMarkdown(body)}
    </Markdown>
  </div>
);

const PageEditor = ({
  projectId,
  slug,
  page,
  backlinks,
  onOpen,
}: {
  projectId: string;
  slug: string;
  /** Null for a page that doesn't exist yet. */
  page: KbPage | null;
  backlinks: ReadonlyArray<string>;
  onOpen: (slug: string) => void;
}) => {
  const client = useQueryClient();
  // `base` is the version the fields were loaded from; a save is checked against it, so a page
  // that changed underneath reports a conflict instead of silently replacing the draft.
  const [base, setBase] = useState(page);
  const [title, setTitle] = useState(page?.title ?? slug);
  const [summary, setSummary] = useState(page?.summary ?? "");
  const [body, setBody] = useState(page?.body ?? "");
  const [error, setError] = useState<Error | null>(null);
  const dirty =
    base === null
      ? body !== "" || summary !== ""
      : title !== base.title || summary !== base.summary || body !== base.body;
  const load = (next: KbPage | null) => {
    setBase(next);
    setTitle(next?.title ?? slug);
    setSummary(next?.summary ?? "");
    setBody(next?.body ?? "");
  };
  const moved = (page?.version ?? 0) !== (base?.version ?? 0);
  // Nothing typed yet: follow the page. Something typed: keep it and say the page moved on.
  if (moved && !dirty) load(page);
  const save = useMutation({
    mutationFn: () =>
      api.saveKnowledgePage(projectId, slug, {
        title,
        summary,
        body,
        expectedVersion: base?.version ?? 0,
      }),
    onSuccess: async (saved) => {
      setError(null);
      load(saved.page);
      await client.invalidateQueries({ queryKey: ["knowledge", projectId] });
    },
    onError: (e) => setError(e),
  });

  return (
    <div className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border bg-card shadow-card">
      <div className="grid gap-2 border-b p-3 sm:grid-cols-[1fr_2fr]">
        <Input
          aria-label="Page title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Title"
        />
        <Input
          aria-label="One-line summary"
          value={summary}
          onChange={(e) => setSummary(e.target.value)}
          placeholder="One line for the index"
        />
      </div>
      <div className="grid min-h-[22rem] md:grid-cols-2 md:divide-x">
        <Textarea
          aria-label="Page markdown"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          className="min-h-[22rem] resize-none rounded-none border-0 font-mono text-[13px] leading-relaxed focus-visible:ring-0"
          placeholder="Markdown. Link to another page with [[slug]]."
        />
        <div className="flex flex-col gap-4 p-4">
          <Preview body={body} onOpen={onOpen} />
          {backlinks.length > 0 && (
            <p className="text-xs text-muted-foreground">
              Linked from:{" "}
              {backlinks.map((b, i) => (
                <span key={b}>
                  {i > 0 && ", "}
                  <button type="button" className="underline" onClick={() => onOpen(b)}>
                    {b}
                  </button>
                </span>
              ))}
            </p>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
        <span>
          {base ? `v${base.version} · last edit by ${kbActorLabel(base.updatedBy)}` : "New page"}
          {moved && (
            <span className="ml-2 text-destructive">
              Someone changed this page (now v{page?.version ?? 0}), so saving will conflict.{" "}
              <button type="button" className="underline" onClick={() => load(page)}>
                Load their version
              </button>{" "}
              (your text is discarded).
            </span>
          )}
          {error && (
            <span className="ml-2 text-destructive">
              {error instanceof ApiError ? describeError(error) : error.message}
            </span>
          )}
        </span>
        <Button
          size="sm"
          disabled={!dirty || title.trim() === "" || save.isPending}
          onClick={() => save.mutate()}
        >
          {save.isPending ? "Saving…" : "Save"}
        </Button>
      </div>
    </div>
  );
};

/** Loads the open page, then mounts the editor on it (a new slug resets its fields). */
const OpenPage = ({
  projectId,
  slug,
  onOpen,
}: {
  projectId: string;
  slug: string;
  onOpen: (slug: string) => void;
}) => {
  const read = useQuery({
    queryKey: ["knowledge", projectId, "page", slug],
    queryFn: () =>
      api.knowledgePage(projectId, slug).catch((e: unknown) => {
        if (e instanceof ApiError && e.status === 404) return null;
        throw e;
      }),
  });
  if (read.isPending) return <Skeleton className="h-80 flex-1" />;
  if (read.isError) return <QueryError error={read.error} />;
  return (
    <PageEditor
      key={slug}
      projectId={projectId}
      slug={slug}
      page={read.data?.page ?? null}
      backlinks={read.data?.backlinks ?? []}
      onOpen={onOpen}
    />
  );
};

const Pages = ({
  projectId,
  open,
  onOpen,
}: {
  projectId: string;
  open: string | undefined;
  onOpen: (slug: string | undefined) => void;
}) => {
  const [name, setName] = useState("");
  const pages = useQuery({
    queryKey: ["knowledge", projectId, "pages"],
    queryFn: () => api.knowledgePages(projectId),
    refetchInterval: SLOW_MS,
  });
  if (pages.isPending) return <Skeleton className="h-80" />;
  if (pages.isError) return <QueryError error={pages.error} />;
  const existing = new Set(pages.data.map((p) => p.slug));
  const reserved = RESERVED.filter((s) => !existing.has(s));
  const slug = toSlug(name);
  const item = (s: string, label = s) => (
    <button
      key={s}
      type="button"
      onClick={() => onOpen(s)}
      className={cn(NAV, "w-full text-left", open === s && "bg-muted font-medium text-foreground")}
    >
      <span className="truncate">{label}</span>
    </button>
  );
  return (
    <div className="flex flex-col gap-4 md:flex-row">
      <aside className="flex shrink-0 flex-col gap-1 md:w-56">
        <form
          className="flex gap-1.5 pb-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (slug) {
              onOpen(slug);
              setName("");
            }
          }}
        >
          <Input
            aria-label="New page name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="New page"
          />
          <Button
            type="submit"
            size="icon"
            variant="outline"
            disabled={!slug}
            aria-label="Add page"
          >
            <Plus />
          </Button>
        </form>
        {pages.data.map((p) => item(p.slug, p.title))}
        {reserved.length > 0 && (
          <>
            <h3 className="px-2.5 pt-3 text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase">
              Not written yet
            </h3>
            {reserved.map((s) => item(s))}
          </>
        )}
        {pages.data.length === 0 && (
          <p className="px-2.5 text-xs text-muted-foreground">
            No pages yet. Add one, or let workers propose them.
          </p>
        )}
      </aside>
      {open ? (
        <OpenPage projectId={projectId} slug={open} onOpen={onOpen} />
      ) : (
        <div className="flex-1">
          <Empty
            title="Pick a page"
            hint="Open one on the left, or add a page. `glossary` holds the project's own terms."
          />
        </div>
      )}
    </div>
  );
};

// Review

const Diff = ({ before, after }: { before: string | null; after: string }) => (
  <pre className="max-h-72 overflow-auto rounded-lg border font-mono text-xs leading-relaxed">
    {diffLines(before, after).map((line, i) => (
      <div
        key={i}
        className={cn(
          "px-3 whitespace-pre-wrap",
          line.kind === "add" && "bg-tone-success-bg text-tone-success-fg",
          line.kind === "del" && "bg-tone-danger-bg text-tone-danger-fg",
        )}
      >
        {line.kind === "add" ? "+ " : line.kind === "del" ? "- " : "  "}
        {line.text}
      </div>
    ))}
  </pre>
);

const ChangeRow = ({
  projectId,
  item,
  onOpen,
}: {
  projectId: string;
  item: KbChangeWithRevisions;
  onOpen: (slug: string) => void;
}) => {
  const now = useNow();
  const client = useQueryClient();
  const [showDiff, setShowDiff] = useState(item.change.status === "proposed");
  const [error, setError] = useState<Error | null>(null);
  const { change, revisions } = item;
  const meta = CHANGE_STATUS[change.status];
  const decide = useMutation({
    mutationFn: (decision: "accept" | "reject" | "revert") =>
      api.decideKnowledgeChange(projectId, change.id, decision),
    onSuccess: async () => {
      setError(null);
      await client.invalidateQueries({ queryKey: ["knowledge", projectId] });
    },
    onError: (e) => setError(e),
  });
  return (
    <li
      className={cn(
        "flex flex-col gap-2 border-l-4 px-4 py-4 sm:px-5",
        change.status === "proposed" ? "border-l-tone-warn-dot" : "border-l-transparent",
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="secondary" className="font-normal">
          {meta.label}
        </Badge>
        <span className="font-medium">{change.reason}</span>
        <span className="ml-auto text-xs text-muted-foreground">
          {kbActorLabel(change.actor)} · {relativeTime(change.createdAt, now)}
        </span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {revisions.map((r) => (
          <button
            key={r.id}
            type="button"
            onClick={() => onOpen(r.slug)}
            className="rounded-md bg-muted px-2 py-0.5 text-xs hover:bg-accent"
          >
            {r.slug}
          </button>
        ))}
      </div>
      {showDiff &&
        revisions.map((r) => (
          <div key={r.id} className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">{r.slug}</span>
            <Diff before={r.bodyBefore} after={r.bodyAfter} />
          </div>
        ))}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={() => setShowDiff((v) => !v)}>
          {showDiff ? "Hide diff" : "View diff"}
        </Button>
        {change.status === "proposed" && (
          <>
            <Button
              size="sm"
              variant="outline"
              disabled={decide.isPending}
              onClick={() => decide.mutate("reject")}
            >
              <X /> Reject
            </Button>
            <Button size="sm" disabled={decide.isPending} onClick={() => decide.mutate("accept")}>
              <Check /> Accept batch
            </Button>
          </>
        )}
        {(change.status === "applied" || change.status === "accepted") && (
          <Button
            size="sm"
            variant="outline"
            disabled={decide.isPending}
            onClick={() => decide.mutate("revert")}
          >
            <Undo2 /> Revert batch
          </Button>
        )}
        {error && (
          <span className="text-xs text-destructive">
            {error instanceof ApiError ? describeError(error) : error.message}
          </span>
        )}
      </div>
    </li>
  );
};

const Review = ({ projectId, onOpen }: { projectId: string; onOpen: (slug: string) => void }) => {
  const changes = useQuery({
    queryKey: ["knowledge", projectId, "changes"],
    queryFn: () => api.knowledgeChanges(projectId),
    refetchInterval: SLOW_MS,
  });
  if (changes.isPending) return <Skeleton className="h-60" />;
  if (changes.isError) return <QueryError error={changes.error} />;
  if (changes.data.length === 0)
    return (
      <Empty
        title="Nothing to review"
        hint="Changes the Coordinator or workers make to pages show up here."
      />
    );
  return (
    <ul className="flex flex-col divide-y overflow-hidden rounded-xl border bg-card shadow-card">
      {changes.data.map((item) => (
        <ChangeRow key={item.change.id} projectId={projectId} item={item} onOpen={onOpen} />
      ))}
    </ul>
  );
};

// Memory

const Memory = ({ projectId }: { projectId: string }) => {
  const memory = useQuery({
    queryKey: ["memory", projectId],
    queryFn: () => api.memory(projectId),
    refetchInterval: SLOW_MS,
  });
  if (memory.isPending) return <Skeleton className="h-40" />;
  if (memory.isError) return <QueryError error={memory.error} />;
  return <MemoryList entries={memory.data} />;
};

// Page

export const KnowledgeView = ({
  projectId,
  section,
  page,
  onChange,
}: {
  projectId: string;
  section: KnowledgeSection;
  page: string | undefined;
  onChange: (next: { section?: KnowledgeSection; page?: string | undefined }) => void;
}) => {
  const canRead = useCan("knowledge", "read");
  const project = useQuery({
    queryKey: ["project", projectId],
    queryFn: () => api.project(projectId),
    refetchInterval: SLOW_MS,
  });
  const pending = useQuery({
    queryKey: ["knowledge", projectId, "changes"],
    queryFn: () => api.knowledgeChanges(projectId),
    refetchInterval: SLOW_MS,
    enabled: canRead,
    select: (items) => items.filter((i) => i.change.status === "proposed").length,
  });

  if (!canRead)
    return <Empty title="Admins only" hint="The Knowledge base is for dashboard admins." />;

  const openPage = (slug: string | undefined) => onChange({ section: "pages", page: slug });
  const tab = (value: KnowledgeSection, label: string, Icon: typeof FileText, count?: number) => (
    <button
      key={value}
      type="button"
      onClick={() => onChange({ section: value })}
      className={cn(NAV, section === value && "bg-muted font-medium text-foreground")}
    >
      <span className="flex items-center gap-2">
        <Icon className="size-4" />
        {label}
      </span>
      {count ? <Badge className="h-5 rounded-full px-1.5 text-[11px]">{count}</Badge> : null}
    </button>
  );

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Link
          to="/projects/$projectId"
          params={{ projectId }}
          className={buttonVariants({ variant: "ghost", size: "sm" })}
        >
          <ArrowLeft /> {project.data?.project.name ?? "Project"}
        </Link>
        <h1 className="text-[28px] leading-tight font-semibold tracking-tight">Knowledge</h1>
      </header>
      <div className="grid gap-6 md:grid-cols-[11rem_1fr]">
        <nav className="flex gap-1 overflow-x-auto md:flex-col">
          {tab("memory", "Memory", Inbox)}
          {tab("pages", "Knowledge base", BookOpenText)}
          {tab("review", "Review", History, pending.data)}
        </nav>
        <div className="min-w-0">
          {section === "memory" && <Memory projectId={projectId} />}
          {section === "pages" && <Pages projectId={projectId} open={page} onOpen={openPage} />}
          {section === "review" && <Review projectId={projectId} onOpen={openPage} />}
        </div>
      </div>
    </div>
  );
};
