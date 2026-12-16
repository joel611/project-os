import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { Empty } from "@/components/states";
import { routeTree } from "./routeTree.gen";

export const getRouter = () => {
  // A query polls only when it sets `refetchInterval` itself (see ./polling), and never while
  // the tab is hidden. Data that has a stream, like a private chat, does not poll at all.
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        refetchIntervalInBackground: false,
        // Remounts and focus within this window reuse the cache instead of refetching.
        staleTime: 5_000,
        retry: 1,
      },
    },
  });
  return createRouter({
    routeTree,
    defaultNotFoundComponent: () => (
      <Empty title="Page not found" hint="Pick a project on the left." />
    ),
    Wrap: ({ children }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });
};
