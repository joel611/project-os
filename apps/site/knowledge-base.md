# Knowledge base

Every project has its own **knowledge base**: a set of short, interlinked markdown pages about what the project knows. Project Memory keeps the raw record. The knowledge base is what you get when that record is read, organised and kept current, so a worker or a person can open one page instead of searching many notes.

It follows the "LLM wiki" pattern: the sources stay as they were, a model compiles them into pages, and the pages are linted from time to time. Nothing leaks between projects.

## What is in it

| Layer | What it is | Who changes it |
| --- | --- | --- |
| **Memory entries** | Decisions and facts from channel chat, email and workers, each with its source | Added only. Never edited by the knowledge base |
| **Pages** | Markdown about one thing: a feature, a customer, a process. Pages link to each other with `[[slug]]` | Admins in the editor, the maintainer, and workers through MCP |
| **Index** | A catalog of every page with a one-line summary | Generated. It is never stored or edited |
| **Log** | What was added, edited, accepted, rejected and reverted, and by whom | Written automatically |

Three pages have a fixed job:

- `glossary` is the project's own terms: one entry per term, with the words the team avoids.
- `decisions` is the choices that are hard to reverse, surprising without context, and a real trade-off.
- `schema` is the team's own rules for how its pages are written. The maintainer follows it.

## Editing it by hand

Admins open **Knowledge** from a project's header. The page has three sections: Memory, Knowledge base and Review. The Knowledge base section is a markdown editor with a live preview, backlinks, and `[[slug]]` links that open the page in place. Saving checks the version the editor loaded, so two people editing the same page get a conflict instead of one overwriting the other. If the page changes while you type, the editor keeps your text and tells you.

Members cannot open it.

## Review

Every change arrives as a **change batch**: all the pages one edit touches, saved together with each page's text before and after.

- A batch that only adds pages is applied at once, except a first `schema` page, which waits for an admin.
- A batch that rewrites an existing page waits as _proposed_. An admin sees the diff and accepts or rejects it.
- An applied batch can be reverted as a whole. A revert is refused if a page in it was saved again since, so it never undoes someone's later work.
- An admin's own save in the editor is a one-page batch that applies at once.

## Keeping it up to date

Workers read it with `kb_index`, `kb_read` and `kb_search`, and add pages with `kb_propose`, under the same rule as memory: only for a project where they hold an unfinished ticket.

A project can also turn on the **maintainer** in Settings. It is off by default. Each minute the Coordinator:

1. Takes the memory entries it has not read yet, 20 at a time, oldest first, and asks the model to file what is worth keeping into pages.
2. When there is nothing new to read, checks the pages once a week for contradictions, stale claims, missing pages and terms the glossary says to avoid.

The model loads pages progressively. It starts with the glossary, the `schema` page and the list of every other page by title and summary, then asks to read the pages it needs: up to ten, about 60,000 characters. It can rewrite only pages it read, and it can always add new ones.

Turning it on also reads the memory the project already has, so there is no separate backfill. If the model fails, the entries stay unread and the Coordinator tries again after 15 minutes. The maintainer uses `KB_MAINTAIN_MODEL`, else `DEFAULT_MODEL`.

::: tip Cost
One or two model calls per 20 memory entries (two when the model reads pages first), plus one or two a week per project with at least two pages for the lint.
:::
