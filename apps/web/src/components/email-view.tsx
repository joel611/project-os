import type { EmailPage, MyEmail } from "@project-os/contracts";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { useState } from "react";
import { api, describeError } from "@/api";
import { Empty, QueryError } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { relativeTime } from "@/model";
import { useNow } from "@/use-now";
import { useViewer } from "@/viewer";

type Summary = EmailPage["messages"][number];

const QUERY_KEY = ["my-email"];
const MESSAGES_KEY = ["my-email-messages"];

/** An email opened, Gmail style: subject, sender, its text read from Gmail now, and filing. */
const Reader = ({
  email,
  projects,
  onBack,
}: {
  email: Summary;
  projects: MyEmail["projects"];
  onBack: () => void;
}) => {
  const qc = useQueryClient();
  const now = useNow();
  const message = useQuery({
    queryKey: ["my-email-message", email.messageId],
    queryFn: () => api.myEmailMessage(email.messageId),
  });
  const assign = useMutation({
    mutationFn: (projectId: string) => api.assignEmail(email.messageId, projectId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: MESSAGES_KEY });
      void qc.invalidateQueries({ queryKey: ["my-email-message", email.messageId] });
    },
  });
  const filedUnder = projects.find((p) => p.id === (message.data?.projectId ?? email.projectId));
  return (
    <article className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-col gap-3 border-b px-4 py-4 sm:px-6">
        <Button variant="ghost" size="sm" className="-ml-2 w-fit md:hidden" onClick={onBack}>
          <ArrowLeft /> Back to inbox
        </Button>
        <h2 className="text-xl leading-snug font-medium">{email.subject || "(no subject)"}</h2>
        <div className="flex items-center gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary/10 text-sm font-medium text-primary">
            {initial(email)}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm">
              <span className="font-medium">{email.fromName ?? email.fromAddress}</span>
              {email.fromName && (
                <span className="text-muted-foreground"> &lt;{email.fromAddress}&gt;</span>
              )}
            </p>
            <p className="text-[13px] text-muted-foreground">
              {relativeTime(email.receivedAt, now)}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {filedUnder ? (
            <Badge variant="secondary">Filed under {filedUnder.name}</Badge>
          ) : (
            <Select
              items={projects.map((p) => ({ value: p.id, label: p.name }))}
              value={null}
              disabled={assign.isPending}
              onValueChange={(projectId) => projectId && assign.mutate(projectId)}
            >
              <SelectTrigger
                aria-label={`Assign "${email.subject}" to a project`}
                className="h-[34px] min-w-44 border-border bg-card text-xs font-medium shadow-card"
              >
                <SelectValue placeholder="Assign to project…" />
              </SelectTrigger>
              <SelectContent align="start" alignItemWithTrigger={false}>
                {projects.map((p) => (
                  <SelectItem key={p.id} value={p.id} className="text-xs">
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {assign.isError && (
            <span className="text-[13px] text-destructive">{describeError(assign.error)}</span>
          )}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-4 py-4 sm:px-6">
        {message.isPending ? (
          <Skeleton className="h-24" />
        ) : message.isError ? (
          <QueryError error={message.error} />
        ) : (
          <pre className="font-sans text-sm leading-relaxed whitespace-pre-wrap">
            {message.data.body || "(no text)"}
          </pre>
        )}
      </div>
    </article>
  );
};

const initial = (e: Pick<Summary, "fromName" | "fromAddress">) =>
  (e.fromName ?? e.fromAddress).trim().charAt(0).toUpperCase() || "?";

/** One line of the inbox: sender, subject and the start of the text, like Gmail's list. */
const Row = ({
  email,
  projects,
  selected,
  onSelect,
}: {
  email: Summary;
  projects: MyEmail["projects"];
  selected: boolean;
  onSelect: () => void;
}) => {
  const now = useNow();
  const filedUnder = projects.find((p) => p.id === email.projectId);
  return (
    <li>
      <button
        type="button"
        aria-current={selected}
        onClick={onSelect}
        className={`flex w-full flex-col gap-0.5 border-l-2 px-4 py-3 text-left hover:bg-muted/60 ${
          selected ? "border-primary bg-muted/60" : "border-transparent"
        }`}
      >
        <div className="flex items-baseline justify-between gap-3">
          <p className="truncate text-sm font-semibold">{email.fromName ?? email.fromAddress}</p>
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            {relativeTime(email.receivedAt, now)}
          </span>
        </div>
        <p className="truncate text-sm">{email.subject || "(no subject)"}</p>
        <p className="truncate text-[13px] text-muted-foreground">
          {filedUnder && <span className="font-medium text-primary">{filedUnder.name} · </span>}
          {email.snippet}
        </p>
      </button>
    </li>
  );
};

/**
 * The person's own Gmail, read live, laid out like Gmail: a list on the left and the open email
 * on the right (one at a time on a phone). Nothing is kept until they file an email.
 */
const Inbox = ({ projects }: { projects: MyEmail["projects"] }) => {
  const [openId, setOpenId] = useState<string | null>(null);
  const pages = useInfiniteQuery({
    queryKey: MESSAGES_KEY,
    queryFn: ({ pageParam }) => api.myEmailMessages(pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
    retry: false,
  });
  if (pages.isPending) return <Skeleton className="h-40" />;
  if (pages.isError) {
    return (
      <div className="flex flex-col gap-2">
        <QueryError error={pages.error} />
        <p className="px-2 text-[13px] text-muted-foreground">
          If Gmail refused access, run <code className="text-xs">/connect google</code> in Discord
          to link it again.
        </p>
      </div>
    );
  }
  const messages = pages.data.pages.flatMap((p) => p.messages);
  if (messages.length === 0) {
    return <Empty title="No mail" hint="Nothing in this part of your Gmail." />;
  }
  const open = messages.find((m) => m.messageId === openId);
  return (
    <div className="flex h-[36rem] overflow-hidden rounded-xl border bg-card shadow-card">
      <div
        className={`min-h-0 w-full flex-col overflow-auto md:flex md:w-[22rem] md:shrink-0 md:border-r ${
          open ? "hidden" : "flex"
        }`}
      >
        <ul className="divide-y">
          {messages.map((m) => (
            <Row
              key={m.messageId}
              email={m}
              projects={projects}
              selected={m.messageId === openId}
              onSelect={() => setOpenId(m.messageId)}
            />
          ))}
        </ul>
        {pages.hasNextPage && (
          <Button
            variant="ghost"
            className="m-2"
            disabled={pages.isFetchingNextPage}
            onClick={() => void pages.fetchNextPage()}
          >
            Load older mail
          </Button>
        )}
      </div>
      <div className={`min-w-0 flex-1 flex-col md:flex ${open ? "flex" : "hidden"}`}>
        {open ? (
          <Reader
            key={open.messageId}
            email={open}
            projects={projects}
            onBack={() => setOpenId(null)}
          />
        ) : (
          <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
            Select an email to read it
          </div>
        )}
      </div>
    </div>
  );
};

const ALL_MAIL = "all";

const Mailbox = () => {
  const qc = useQueryClient();
  const mail = useQuery({ queryKey: QUERY_KEY, queryFn: api.myEmail, refetchInterval: 60_000 });
  const available = mail.data?.available === true;
  const labels = useQuery({
    queryKey: ["my-email-labels"],
    queryFn: api.myEmailLabels,
    enabled: available,
    retry: false,
  });
  // What the person picked in the list, not yet saved; until then, what is saved.
  const [picked, setPicked] = useState<string | null>(null);
  const toggle = useMutation({
    mutationFn: (input: { enabled: boolean; label?: string; createTasks?: boolean }) =>
      api.setEmailEnabled(input.enabled, input.label, input.createTasks),
    onSuccess: (data) => {
      setPicked(null);
      qc.setQueryData(QUERY_KEY, data);
    },
  });
  if (mail.isPending) return <Skeleton className="h-40" />;
  if (mail.isError) return <QueryError error={mail.error} />;
  const { enabled, needsReconnect, projects, lastSyncAt } = mail.data;
  if (!available) {
    return (
      <Empty
        title="Email is not turned on"
        hint="An admin turns it on with EMAIL_DIGEST, then you can let the Coordinator read your Gmail."
      />
    );
  }
  const options = [
    { value: ALL_MAIL, label: "All mail (inbox)" },
    ...(labels.data ?? []).map((l) => ({ value: l.id, label: l.name })),
  ];
  const label = picked ?? mail.data.label;
  // Switched on before labels existed: on, but nothing is read until a label is chosen.
  const needsLabel = enabled && mail.data.label === null;
  const labelName = options.find((o) => o.value === mail.data.label)?.label;
  const changed = picked !== null && picked !== mail.data.label;
  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-2">
        <h2 className="px-2 text-xs font-medium tracking-wide text-muted-foreground">Your mail</h2>
        <Inbox projects={projects} />
      </section>
      <div className="flex flex-col gap-4 rounded-xl border bg-card px-4 py-3.5 shadow-card sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-col gap-0.5">
            <p className="text-sm font-medium">
              {enabled && !needsLabel
                ? `Reading ${labelName ?? "your chosen label"}`
                : "Not reading your mail"}
            </p>
            <p className="text-[13px] text-muted-foreground">
              {enabled && !needsLabel
                ? lastSyncAt
                  ? "Read-only. New mail only, from the moment you turned this on."
                  : "Waiting for the first check, within a minute."
                : "Choose what to read, then turn it on. Read-only: it never sends or changes mail."}
            </p>
          </div>
          {enabled && !needsLabel && (
            <Button
              variant="outline"
              disabled={toggle.isPending}
              onClick={() => toggle.mutate({ enabled: false })}
            >
              Turn off
            </Button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select
            items={options}
            value={label}
            disabled={toggle.isPending}
            onValueChange={(value) => setPicked(value)}
          >
            <SelectTrigger
              aria-label="Gmail label to read"
              className="h-[34px] min-w-56 border-border bg-card text-xs font-medium shadow-card"
            >
              <SelectValue placeholder="Choose a label…" />
            </SelectTrigger>
            <SelectContent align="start" alignItemWithTrigger={false}>
              {options.map((o) => (
                <SelectItem key={o.value} value={o.value} className="text-xs">
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {(!enabled || needsLabel || changed) && (
            <Button
              disabled={toggle.isPending || label === null}
              onClick={() => label && toggle.mutate({ enabled: true, label })}
            >
              {enabled && !needsLabel ? "Change label" : "Turn on"}
            </Button>
          )}
          {labels.isError && (
            <span className="text-[13px] text-destructive">
              Couldn't load your Gmail labels. {describeError(labels.error)}
            </span>
          )}
        </div>
        {enabled && !needsLabel && (
          <label className="flex items-start gap-2 border-t pt-3 text-sm">
            <input
              type="checkbox"
              className="mt-0.5 size-4 accent-primary"
              checked={mail.data.createTasks}
              disabled={toggle.isPending}
              onChange={(e) => toggle.mutate({ enabled: true, createTasks: e.target.checked })}
            />
            <span>
              Create tasks from my emails
              <span className="block text-muted-foreground">
                When an email filed to a project asks for work, a task starts with your access. The
                project's Discord channel pings you with the subject and sender name, and the task
                gets its own thread, where results are posted for everyone there to see. Anyone can
                email you, so check results before acting on them.
              </span>
            </span>
          </label>
        )}
      </div>
      {toggle.isError && <QueryError error={toggle.error} />}
      {enabled && needsReconnect && (
        <p className="px-2 text-sm text-destructive">
          Your Google link can't read mail. Run <code className="text-xs">/connect google</code> in
          Discord, then turn it off and on again to check.
        </p>
      )}
    </div>
  );
};

/** The signed-in person's own Gmail, and the digest that reads it into Project Memory. */
export const EmailView = () => {
  const viewer = useViewer();
  const person = viewer.data?.person;
  return (
    <div className="flex flex-col gap-8">
      <header className="flex flex-col gap-2">
        <h1 className="text-[28px] leading-tight font-semibold tracking-tight">Email</h1>
        <p className="max-w-2xl text-sm leading-relaxed text-muted-foreground">
          Your own Gmail, read when you open this page. Nothing is stored until you file an email
          under a project, and then only a redacted copy. The digest can also read new mail for you:
          emails the Coordinator is at least 90% sure about are filed under their project, and
          filing one by hand teaches it for next time.
        </p>
      </header>
      {viewer.isPending ? (
        <Skeleton className="h-40" />
      ) : viewer.isError ? (
        <QueryError error={viewer.error} />
      ) : person ? (
        <Mailbox />
      ) : (
        <Empty
          title="No Discord account linked"
          hint={
            <>
              Run <code className="text-xs">/dashboard</code> in Discord to link this Google
              account, then sign in again with Google.
            </>
          }
        />
      )}
    </div>
  );
};
