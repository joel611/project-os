import { Renderer } from "@openuidev/react-lang";
import type { ChatMessage, ChatView as ChatViewData } from "@project-os/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { SendHorizonal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "@/api";
import { chatLibrary, isOpenUi } from "@/chat/library";
import { readSse } from "@/chat/sse";
import { Empty, QueryError } from "@/components/states";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { STATUS } from "@/model";
import { SLOW_MS } from "@/polling";

const Composer = ({
  placeholder,
  busy,
  onSend,
}: {
  placeholder: string;
  busy: boolean;
  onSend: (content: string) => void;
}) => {
  const [text, setText] = useState("");
  const submit = () => {
    const content = text.trim();
    if (!content || busy) return;
    onSend(content);
    setText("");
  };
  return (
    <form
      className="flex items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <Textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            submit();
          }
        }}
        placeholder={placeholder}
        rows={2}
        aria-label="Message"
      />
      <Button type="submit" disabled={busy || !text.trim()} aria-label="Send">
        <SendHorizonal className="size-4" />
      </Button>
    </form>
  );
};

/** Start a chat: pick the project it is about, say what you need. Lists the chats you have. */
export const ChatHome = () => {
  const navigate = useNavigate();
  const projects = useQuery({ queryKey: ["chat-projects"], queryFn: api.chatProjects });
  const chats = useQuery({
    queryKey: ["my-chats"],
    queryFn: api.myChats,
    refetchInterval: SLOW_MS,
  });
  const [projectId, setProjectId] = useState<string | null>(null);
  const start = useMutation({
    mutationFn: (content: string) => api.startChat(projectId!, content),
    onSuccess: (chat) => navigate({ to: "/chat/$ticketId", params: { ticketId: chat.ticket.id } }),
  });
  const choices = projects.data?.projects ?? [];
  return (
    <div className="flex flex-col gap-8">
      <header className="flex flex-col gap-2">
        <h1 className="text-[28px] leading-tight font-semibold tracking-tight">Chat</h1>
        <p className="max-w-2xl text-sm leading-relaxed text-muted-foreground">
          Talk to the Coordinator in private. Nothing is posted to the project's Discord channel,
          and only you can read the chat.
        </p>
      </header>
      <section className="flex max-w-2xl flex-col gap-3">
        <Select
          items={choices.map((p) => ({ value: p.id, label: p.name }))}
          value={projectId}
          onValueChange={setProjectId}
        >
          <SelectTrigger aria-label="Project" className="w-56">
            <SelectValue placeholder="Choose a project" />
          </SelectTrigger>
          <SelectContent align="start" alignItemWithTrigger={false}>
            {choices.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Composer
          placeholder={projectId ? "What do you need?" : "Choose a project first"}
          busy={start.isPending || projectId === null}
          onSend={(content) => start.mutate(content)}
        />
        {start.isError && <QueryError error={start.error} />}
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-medium">Your chats</h2>
        {chats.isPending ? (
          <Skeleton className="h-24" />
        ) : chats.isError ? (
          <QueryError error={chats.error} />
        ) : chats.data.chats.length === 0 ? (
          <Empty title="No chats yet" hint="Pick a project and write your first message." />
        ) : (
          <ul className="flex flex-col gap-1">
            {chats.data.chats.map((t) => (
              <li key={t.id}>
                <Link
                  to="/chat/$ticketId"
                  params={{ ticketId: t.id }}
                  className="flex items-center justify-between rounded-lg border bg-card px-3 py-2 text-sm hover:bg-accent"
                >
                  <span className="truncate">{t.title}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {STATUS[t.status].label}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
};

const Bubble = ({
  message,
  onChoose,
}: {
  message: ChatMessage;
  onChoose: (text: string) => void;
}) => {
  const mine = message.role === "member";
  return (
    <div className={cn("flex", mine ? "justify-end" : "justify-start")}>
      <div
        className={cn(
          "max-w-[85%] rounded-2xl px-3.5 py-2.5",
          mine ? "bg-primary text-primary-foreground" : "border bg-card",
        )}
      >
        {!mine && isOpenUi(message.content) ? (
          <Renderer
            response={message.content}
            library={chatLibrary}
            onAction={(event) => {
              // A button in a reply answers it, as if the member had typed the option.
              if (event.type === "continue_conversation") onChoose(event.humanFriendlyMessage);
            }}
          />
        ) : (
          <p className="text-sm leading-relaxed whitespace-pre-wrap">{message.content}</p>
        )}
      </div>
    </div>
  );
};

/** One chat: its messages, live over server-sent events, and a box to write the next one. */
export const ChatThread = ({ ticketId }: { ticketId: string }) => {
  const queryClient = useQueryClient();
  const key = ["chat", ticketId];
  const chat = useQuery({ queryKey: key, queryFn: () => api.myChat(ticketId) });
  const send = useMutation({
    mutationFn: (content: string) => api.sendChatMessage(ticketId, content),
    onSuccess: (view) => queryClient.setQueryData(key, view),
  });
  const bottom = useRef<HTMLDivElement>(null);

  // The stream sends the chat as it is, then each new message and status change.
  useEffect(() => {
    const controller = new AbortController();
    void api
      .openChatStream(ticketId, controller.signal)
      .then((response) =>
        readSse(response, (frame) => {
          queryClient.setQueryData<ChatViewData>(key, (old) => {
            if (frame.event === "snapshot") return frame.data as ChatViewData;
            if (!old) return old;
            if (frame.event === "status") {
              return { ...old, ticket: frame.data as ChatViewData["ticket"] };
            }
            const message = frame.data as ChatMessage;
            return old.messages.some((m) => m.id === message.id)
              ? old
              : { ...old, messages: [...old.messages, message] };
          });
        }),
      )
      .catch(() => {
        // Offline or left the page: the next load fetches the chat again.
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ticketId]);

  const count = chat.data?.messages.length;
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [count]);

  if (chat.isPending) return <Skeleton className="h-64" />;
  if (chat.isError) return <QueryError error={chat.error} />;
  const { ticket, messages } = chat.data;
  return (
    <div className="flex h-[calc(100dvh-8rem)] flex-col gap-4">
      <header className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <Link to="/chat" className="text-xs text-muted-foreground hover:underline">
            ← Chats
          </Link>
          <h1 className="truncate text-xl font-semibold tracking-tight">{ticket.title}</h1>
        </div>
        <span className="shrink-0 text-xs text-muted-foreground">
          {STATUS[ticket.status].label}
        </span>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
        {messages.map((m) => (
          <Bubble key={m.id} message={m} onChoose={(text) => send.mutate(text)} />
        ))}
        <div ref={bottom} />
      </div>
      {send.isError && <QueryError error={send.error} />}
      <Composer
        placeholder="Write a message"
        busy={send.isPending}
        onSend={(c) => send.mutate(c)}
      />
    </div>
  );
};
