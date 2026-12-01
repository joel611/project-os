import type { Ticket } from "@project-os/contracts";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { api } from "@/api";
import { Skeleton } from "@/components/ui/skeleton";
import { Empty, QueryError } from "@/components/states";
import { TicketGroups, TicketRow } from "@/components/ticket-list";
import { splitTickets } from "@/model";
import { ticketListInterval } from "@/polling";
import { useViewer } from "@/viewer";

const List = () => {
  const mine = useQuery({
    queryKey: ["my-tickets"],
    queryFn: api.myTickets,
    refetchInterval: (query) => ticketListInterval(query.state.data?.tickets),
  });
  if (mine.isPending) return <Skeleton className="h-40" />;
  if (mine.isError) return <QueryError error={mine.error} />;
  if (mine.data.tickets.length === 0)
    return (
      <Empty
        title="No tickets yet"
        hint="Tickets you start on Discord, or write in, show up here."
      />
    );
  const projectNames = new Map(mine.data.projects.map((p) => [p.id, p.name]));
  const { active, done } = splitTickets(mine.data.tickets);
  const rows = (list: ReadonlyArray<Ticket>) =>
    list.map((t) => (
      <TicketRow
        key={t.id}
        ticket={t}
        link={({ className, children }) => (
          <Link to="/mine/tickets/$ticketId" params={{ ticketId: t.id }} className={className}>
            {children}
          </Link>
        )}
        meta={[{ label: "Project", value: projectNames.get(t.projectId) ?? "—" }]}
      />
    ));
  return (
    <TicketGroups
      groups={[
        { label: "Active", rows: rows(active) },
        { label: "Done", rows: rows(done) },
      ]}
    />
  );
};

/** The tickets the signed-in person started or wrote in, across every project. */
export const MyTicketsView = () => {
  const viewer = useViewer();
  const person = viewer.data?.person;
  return (
    <div className="flex flex-col gap-8">
      <header className="flex flex-col gap-2">
        <h1 className="text-[28px] leading-tight font-semibold tracking-tight">My tickets</h1>
        <p className="max-w-2xl text-sm leading-relaxed text-muted-foreground">
          {person
            ? `Everything you started or wrote in on ${person.channelType === "discord" ? "Discord" : person.channelType}, as ${person.name ?? person.id}.`
            : "Tickets you started or wrote in, across every project."}
        </p>
      </header>
      {viewer.isPending ? (
        <Skeleton className="h-40" />
      ) : viewer.isError ? (
        <QueryError error={viewer.error} />
      ) : person ? (
        <List />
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
