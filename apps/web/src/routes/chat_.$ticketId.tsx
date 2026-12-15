import { createFileRoute } from "@tanstack/react-router";
import { ChatThread } from "@/components/chat-view";

const Page = () => <ChatThread ticketId={Route.useParams().ticketId} />;

export const Route = createFileRoute("/chat_/$ticketId")({ component: Page });
