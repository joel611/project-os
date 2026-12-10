import { createFileRoute } from "@tanstack/react-router";
import { McpView } from "@/components/mcp-view";

export const Route = createFileRoute("/mcp")({ component: McpView });
