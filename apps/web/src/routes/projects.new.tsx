import { createFileRoute } from "@tanstack/react-router";
import { NewProjectPage } from "@/components/settings-page";

export const Route = createFileRoute("/projects/new")({ component: NewProjectPage });
