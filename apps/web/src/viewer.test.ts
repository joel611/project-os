// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { api } from "./api.ts";
import { memberMayVisit, useCan, useViewer } from "./viewer.ts";

describe("memberMayVisit", () => {
  it("keeps a member to My tickets and its ticket pages", () => {
    expect(memberMayVisit("/mine")).toBe(true);
    expect(memberMayVisit("/mine/tickets/t1")).toBe(true);
    expect(memberMayVisit("/email")).toBe(true);
    expect(memberMayVisit("/chat")).toBe(true);
    expect(memberMayVisit("/chat/t1")).toBe(true);
    expect(memberMayVisit("/chatty")).toBe(false);
    expect(memberMayVisit("/")).toBe(false);
    expect(memberMayVisit("/projects/p1")).toBe(false);
    expect(memberMayVisit("/minefield")).toBe(false);
  });

  it("lets a member who may read Projects open them, their settings and the New project form", () => {
    const grants = { ticket: ["read-own"], project: ["read", "create"], source: ["create"] };
    expect(memberMayVisit("/projects/p1", grants)).toBe(true);
    expect(memberMayVisit("/projects/p1/settings", grants)).toBe(true);
    expect(memberMayVisit("/projects/new", grants)).toBe(true);
    expect(memberMayVisit("/mine", grants)).toBe(true);
    expect(memberMayVisit("/projects/p1/knowledge", grants)).toBe(false);
    expect(memberMayVisit("/projects/p1/tickets/t1", grants)).toBe(false);
    expect(memberMayVisit("/", grants)).toBe(false);
    expect(memberMayVisit("/members", grants)).toBe(false);
    expect(memberMayVisit("/projects/new", { ticket: ["read-own"] })).toBe(false);
  });
});

describe("useViewer", () => {
  it("asks the Coordinator who is signed in", async () => {
    const viewer = {
      role: "member",
      permissions: { ticket: ["read-own"] },
      name: "Ada",
      person: null,
    } as const;
    vi.spyOn(api, "me").mockResolvedValue(viewer);
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client }, children);
    const { result } = renderHook(() => useViewer(), { wrapper });
    await waitFor(() => expect(result.current.data).toEqual(viewer));
    client.clear();
  });
});

describe("useCan", () => {
  const wrapperFor =
    (client: QueryClient) =>
    ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client }, children);

  it("follows the signed-in role's permissions, and is false until they are known", async () => {
    vi.spyOn(api, "me").mockResolvedValue({
      role: "member",
      permissions: { ticket: ["read-own"] },
      name: "Ada",
      person: null,
    });
    const client = new QueryClient();
    const { result } = renderHook(
      () => ({ update: useCan("ticket", "update"), own: useCan("ticket", "read-own") }),
      { wrapper: wrapperFor(client) },
    );
    expect(result.current).toEqual({ update: false, own: false });
    await waitFor(() => expect(result.current.own).toBe(true));
    expect(result.current.update).toBe(false);
    client.clear();
  });
});
