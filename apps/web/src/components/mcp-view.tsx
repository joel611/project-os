import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, ApiError } from "@/api";
import { QueryError } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

/** The `mcp.json` a person's coding agent reads: their own OAuth client for this Coordinator. */
const config = (url: string, clientId: string) =>
  JSON.stringify(
    { servers: { "project-os": { type: "http", url, oauth: { clientId } } } },
    null,
    2,
  );

const CopyBlock = ({ title, where, text }: { title: string; where: string; text: string }) => {
  const [copied, setCopied] = useState(false);
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">{title}</h2>
          <p className="text-sm text-muted-foreground">{where}</p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            void navigator.clipboard.writeText(text).then(() => setCopied(true));
          }}
        >
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
      <pre className="overflow-x-auto rounded-xl border bg-muted/40 p-4 font-mono text-xs leading-relaxed">
        {text}
      </pre>
    </section>
  );
};

export const McpView = () => {
  const mcp = useQuery({ queryKey: ["my-mcp"], queryFn: api.myMcp, retry: false });
  const off = mcp.error instanceof ApiError && mcp.error.status === 404;
  return (
    <div className="flex flex-col gap-8">
      <header className="flex flex-col gap-2">
        <h1 className="text-[28px] leading-tight font-semibold tracking-tight">Connect an agent</h1>
        <p className="max-w-2xl text-sm leading-relaxed text-muted-foreground">
          Connect your own coding agent to read and update Project knowledge, with no Ticket. Add
          this to its <code>mcp.json</code>. The first time it connects, your browser opens: sign in
          with Google and approve it. The client id below is yours alone.
        </p>
      </header>
      {off ? (
        <p className="text-sm text-muted-foreground">
          This Coordinator has MCP sign-in off. An admin turns it on with <code>MCP_OAUTH</code>.
        </p>
      ) : mcp.error ? (
        <QueryError error={mcp.error} />
      ) : mcp.isPending ? (
        <Skeleton className="h-40 w-full rounded-xl" />
      ) : (
        <>
          <CopyBlock
            title="Project"
            where="Save it as .vscode/mcp.json in a project. Keep it out of git: the client id is yours."
            text={config(mcp.data.url, mcp.data.clientId)}
          />
          <CopyBlock
            title="User"
            where="Or add it to your editor's user-level mcp.json, to connect from every project."
            text={config(mcp.data.url, mcp.data.clientId)}
          />
          <p className="max-w-2xl text-sm leading-relaxed text-muted-foreground">
            Your agent finds the Project for a repo with <code>project_for_repo</code>, given{" "}
            <code>git remote get-url origin</code>.
          </p>
        </>
      )}
    </div>
  );
};
