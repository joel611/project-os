import { createFileRoute } from "@tanstack/react-router";
import { KnowledgeView, type KnowledgeSection, SECTIONS } from "@/components/knowledge-view";

interface KnowledgeSearch {
  readonly section?: KnowledgeSection | undefined;
  readonly page?: string | undefined;
}

// `$projectId_` opts out of nesting under the project view: the editor needs the whole width.
export const Route = createFileRoute("/projects/$projectId_/knowledge")({
  validateSearch: (search: Record<string, unknown>): KnowledgeSearch => ({
    ...(SECTIONS.includes(search.section as KnowledgeSection) && {
      section: search.section as KnowledgeSection,
    }),
    ...(typeof search.page === "string" && search.page !== "" && { page: search.page }),
  }),
  component: () => {
    const { projectId } = Route.useParams();
    const { section, page } = Route.useSearch();
    const navigate = Route.useNavigate();
    return (
      <KnowledgeView
        key={projectId}
        projectId={projectId}
        section={section ?? "pages"}
        page={page}
        onChange={(next) => navigate({ search: (prev) => ({ ...prev, ...next }) })}
      />
    );
  },
});
