import type { Ticket } from "@project-os/contracts";
import type { ReactNode } from "react";
import { StatusBadge, statusBorder } from "@/components/tone";
import { cn } from "@/lib/utils";
import { relativeTime } from "@/model";
import { useNow } from "@/use-now";

/** One labelled field under a ticket title, e.g. the project or the worker it ran on. */
export interface TicketMeta {
  readonly label: string;
  readonly value: string;
  readonly title?: string | undefined;
}

/** The link that carries the row's title. Each page links to its own ticket route. */
export type TicketLinkRender = (props: { className: string; children: ReactNode }) => ReactNode;

export const TicketRow = ({
  ticket: t,
  link,
  meta,
}: {
  ticket: Ticket;
  link: TicketLinkRender;
  meta: ReadonlyArray<TicketMeta>;
}) => {
  const now = useNow();
  return (
    // The title link stretches over the whole row, so the row is clickable and keyboard-reachable.
    <li
      className={cn(
        "relative flex flex-col gap-1 border-l-[3px] px-4 py-3 focus-within:bg-muted/50 hover:bg-muted/40 sm:px-5",
        statusBorder(t.status),
      )}
    >
      <div className="flex items-start justify-between gap-3">
        {link({
          className:
            "min-w-0 font-medium outline-none after:absolute after:inset-0 focus-visible:underline",
          children: <span className="line-clamp-2 break-words">{t.title}</span>,
        })}
        <span className="shrink-0 pt-0.5 text-[13px] text-muted-foreground tabular-nums">
          {relativeTime(t.lastActivityAt, now)}
        </span>
      </div>
      {t.inputSummary !== t.title && (
        <p className="truncate text-[13px] text-muted-foreground">{t.inputSummary}</p>
      )}
      <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-muted-foreground">
        <StatusBadge status={t.status} />
        {meta.map((m) => (
          <span key={m.label} title={m.title} className="min-w-0 truncate">
            <span className="text-muted-foreground/70">{m.label}</span> {m.value}
          </span>
        ))}
      </div>
    </li>
  );
};

/** A titled group of ticket rows inside one bordered card. Empty groups render nothing. */
export const TicketGroups = ({
  groups,
}: {
  groups: ReadonlyArray<{ readonly label: string; readonly rows: ReadonlyArray<ReactNode> }>;
}) => (
  <div className="overflow-hidden rounded-xl border bg-card shadow-card">
    {groups
      .filter((g) => g.rows.length > 0)
      .map((g) => (
        <section key={g.label}>
          <h3 className="border-b bg-muted/60 px-4 py-2 text-xs font-medium tracking-wide text-muted-foreground sm:px-5">
            {g.label} · {g.rows.length}
          </h3>
          <ul className="divide-y border-b last:border-b-0">{g.rows}</ul>
        </section>
      ))}
  </div>
);
