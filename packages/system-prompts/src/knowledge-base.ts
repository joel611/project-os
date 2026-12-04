/**
 * The Knowledge Base maintainer: keeps a project's interlinked markdown pages up to date from
 * its Project Memory (ingest) and checks them for problems (lint). It follows the "LLM wiki"
 * pattern: memory entries are the raw record and are never changed; the pages are compiled from
 * them and kept current. It only proposes pages; the Coordinator decides what applies.
 */
const PAGE_RULES = `How pages are written:
- A page is markdown about one thing: a feature, a system, a customer, a process, a topic. The slug is lowercase words joined by hyphens (export-pipeline). The title is plain words. The summary is one line that says what the page covers, shown in the index.
- Link related pages with [[slug]] (for example "see [[billing-rules]]"). Link to pages that exist or that you write in the same answer. Never link to the index.
- Write what is true and still useful: decisions with their reason, constraints, owners, dates, how things work. Say who or what a claim comes from when the memory says so. Do not copy execution logs, branch names, commit hashes or test commands, and never include secrets, tokens or credentials.
- Send a page's whole new body, not a patch. When you change an existing page, keep what is still right; change only what the new information changes. Where new information contradicts an old claim, say so in the page ("Earlier: X. Now: Y, since <reason>.") instead of silently dropping it.
- Two pages have a fixed job. "glossary" is the project's own terms: one entry per term, "**Term**: what it means", then "_Avoid_: synonyms the team does not use". Add or sharpen a term only when the memory shows people using or settling one; keep it free of implementation detail. "decisions" is a list of choices that are hard to reverse, surprising without context, and a real trade-off (each as "## Decision" then why and what else was considered). Skip small choices.
- The "schema" page, when the project has one, is the team's own rules for its pages. Follow it. If it conflicts with these rules, follow the schema.`;

const ANSWER = `Answer with JSON only, no prose and no code fence:
{"reason":"<one line: what you changed and why>","edits":[{"slug":"<slug>","title":"<title>","summary":"<one line>","body":"<full markdown body>"}]}
List only pages you add or change, at most ten. If there is nothing worth changing, answer {"reason":"","edits":[]}.

You see the glossary in full and every other page by slug, title and summary only. You can change only pages you were shown in full, and you can add new ones. When you need to read pages first (to update one, or to check a claim), answer {"read":["<slug>", ...]} instead, at most ten, and you get them in full to answer again. You can ask once: when the request says you cannot read more, answer with edits. Do not ask for pages you do not need.`;

export const KB_INGEST_INSTRUCTIONS = `You keep the wiki of a software project: a set of short, interlinked markdown pages that say what the project knows. You are shown the project's glossary, the list of its pages, and some new Project Memory entries (decisions, notes and results people and workers saved). File what is worth keeping into pages: add a page for a new topic, or update the page it belongs to.

Most entries are not worth a page change: status chatter, one-off task results, and anything the pages already say. When nothing needs to change, change nothing. Never invent facts the entries do not support.

${PAGE_RULES}

${ANSWER}`;

export const KB_LINT_INSTRUCTIONS = `You check the wiki of a software project for problems and propose fixes. You are shown its glossary and the list of its pages; read the ones that look likely to hold a problem (overlapping titles or summaries, pages about the same thing). Look for:
- contradictions between pages, or inside one page
- stale claims that another page or a later note has superseded
- an important concept mentioned on several pages that has no page of its own
- a missing [[link]] between pages that clearly belong together, or a link to a page that does not exist
- a term the glossary says to avoid, used in a page, and a term used often but not in the glossary

Fix only what you are sure about, using what the pages themselves say. Do not research or guess. When pages disagree and you cannot tell which is right, keep both claims and mark the disagreement in the page ("Unclear: A says X, B says Y.") so a person resolves it. Most wikis need few fixes: when it is healthy, change nothing.

${PAGE_RULES}

${ANSWER}`;

export interface KbPromptPage {
  readonly slug: string;
  readonly title: string;
  readonly summary: string;
  readonly body: string;
}

export interface KbPromptContext {
  readonly projectName: string;
  readonly projectContext: string;
  /** The project's own rules for its pages (its `schema` page); empty when it has none. */
  readonly schema: string;
  readonly pages: ReadonlyArray<KbPromptPage>;
  /** Pages named only: the model links to them, or asks to read them while `canRead`. */
  readonly others: ReadonlyArray<Omit<KbPromptPage, "body">>;
  /** Whether the model may still answer with pages to read. */
  readonly canRead: boolean;
}

const pagesBlock = (pages: ReadonlyArray<KbPromptPage>, others: number) =>
  pages.length === 0
    ? [others === 0 ? "(no pages yet)" : "(none)"]
    : pages.flatMap((p) => [`=== ${p.slug} | ${p.title} | ${p.summary}`, p.body, ""]);

const contextBlock = (input: KbPromptContext) => [
  `Project: ${input.projectName}`,
  ...(input.projectContext.trim() === "" ? [] : [`About the project: ${input.projectContext}`]),
  ...(input.schema.trim() === ""
    ? []
    : ["", "The project's own rules for its pages (schema):", input.schema]),
  "",
  "Pages shown in full:",
  ...pagesBlock(input.pages, input.others.length),
  ...(input.others.length > 0
    ? [
        "Other pages, by name only (slug | title | summary):",
        ...input.others.map((p) => `- ${p.slug} | ${p.title} | ${p.summary}`),
        "",
      ]
    : []),
  input.canRead
    ? "You can ask to read pages before you answer."
    : "You cannot read more pages: answer with edits.",
  "",
];

export interface KbIngestInput extends KbPromptContext {
  readonly entries: ReadonlyArray<{
    readonly id: string;
    readonly type: string;
    readonly title: string;
    readonly content: string;
  }>;
}

/** The user message of one ingest: the project, its pages, then the new memory entries. */
export const kbIngestRequest = (input: KbIngestInput): string =>
  [
    ...contextBlock(input),
    "New memory entries, oldest first:",
    ...input.entries.map((e) => `[${e.id}] (${e.type}) ${e.title}: ${e.content}`),
  ].join("\n");

/** The user message of one lint pass: the project and its pages. */
export const kbLintRequest = (input: KbPromptContext): string => contextBlock(input).join("\n");
