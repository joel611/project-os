import {
  isChannelDigestSource,
  isEmailDigestSource,
  type MemoryEntry,
} from "@project-os/contracts";
import { Link } from "@tanstack/react-router";
import { FileText } from "lucide-react";
import { Empty } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { relativeTime } from "@/model";
import { useNow } from "@/use-now";

export const MemoryList = ({ entries }: { entries: ReadonlyArray<MemoryEntry> }) => {
  const now = useNow();
  if (entries.length === 0)
    return (
      <Empty
        title="No memory yet"
        hint="Workers write durable project knowledge here as they work tickets."
      />
    );
  return (
    <ul className="flex flex-col divide-y overflow-hidden rounded-xl border bg-card shadow-card">
      {entries.map((m) => (
        <li key={m.id} className="flex flex-col gap-1.5 px-4 py-5 sm:px-6">
          <div className="flex flex-wrap items-center gap-2">
            <FileText className="size-4 text-muted-foreground" />
            <span className="font-medium">{m.title}</span>
            <Badge variant="secondary" className="font-normal">
              {m.type.replace("_", " ")}
            </Badge>
            <span className="ml-auto text-xs text-muted-foreground">
              {m.createdBy && `${m.createdBy} · `}
              {relativeTime(m.createdAt, now)}
            </span>
          </div>
          <p className="text-sm whitespace-pre-wrap text-muted-foreground">{m.content}</p>
          {isChannelDigestSource(m.sourceMetadata) && (
            <ul className="flex flex-col gap-1 border-l-2 pl-3 text-xs text-muted-foreground">
              {m.sourceMetadata.messages.map((s) => (
                <li key={s.id}>
                  <span className="font-medium text-foreground">{s.sender}</span>
                  {" · "}
                  {s.url ? (
                    <a
                      href={s.url}
                      target="_blank"
                      rel="noreferrer"
                      className="underline-offset-2 hover:underline"
                    >
                      {relativeTime(s.sentAt, now)}
                    </a>
                  ) : (
                    relativeTime(s.sentAt, now)
                  )}
                  {s.threadId && " · in a ticket thread"}
                  <span className="block whitespace-pre-wrap">“{s.quote}”</span>
                </li>
              ))}
            </ul>
          )}
          {isEmailDigestSource(m.sourceMetadata) && (
            <div className="border-l-2 pl-3 text-xs text-muted-foreground">
              <span className="font-medium text-foreground">{m.sourceMetadata.from}</span>
              {" · "}
              {m.sourceMetadata.subject}
              {" · "}
              {relativeTime(m.sourceMetadata.receivedAt, now)}
              {m.sourceMetadata.url && (
                <>
                  {" · "}
                  <a
                    href={m.sourceMetadata.url}
                    target="_blank"
                    rel="noreferrer"
                    className="underline underline-offset-2 hover:text-foreground"
                  >
                    Open in Gmail
                  </a>
                </>
              )}
              <span className="block whitespace-pre-wrap">“{m.sourceMetadata.quote}”</span>
            </div>
          )}
          {m.ticketId && (
            <Link
              className="text-xs text-muted-foreground underline-offset-2 hover:underline"
              to="/projects/$projectId/tickets/$ticketId"
              params={{ projectId: m.projectId, ticketId: m.ticketId }}
            >
              from ticket
            </Link>
          )}
        </li>
      ))}
    </ul>
  );
};
