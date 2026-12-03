import { classifierReturning } from "@project-os/testing";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { type Stack, startStack } from "./stack.ts";

// Dashboard rename -> POST /projects/:id/rename -> HTTP ChannelGateway -> Discord adapter
// /channels/rename, with the audit row and the source's display name kept in step.

let stack: Stack;
beforeEach(async () => {
  stack = await startStack({ classifier: classifierReturning("new_request") });
});
afterEach(() => stack.stop());

const makeProject = async () => {
  await stack.admin.createProject({ name: "Acme Site" });
  const [project] = await stack.json("GET", "/projects");
  await stack.json("PATCH", `/projects/${project.id}`, { slug: "acme-site" });
  return project.id as string;
};

describe("renaming a project", () => {
  it("renames the project, its slug and its Discord channel", async () => {
    const id = await makeProject();
    const result = await stack.json("POST", `/projects/${id}/rename`, {
      name: "Beta Launch!",
      renameChannel: true,
    });
    expect(result).toMatchObject({
      project: { name: "Beta Launch!", slug: "beta-launch" },
      channelRenamed: true,
      channelName: "beta-launch",
      channelError: null,
    });
    expect(stack.renamedChannels).toEqual([{ channelId: "discord-new-1", name: "beta-launch" }]);
    const { sources } = await stack.json("GET", `/projects/${id}`);
    expect(sources[0].name).toBe("#beta-launch");
    const audit = (await stack.json("GET", `/projects/${id}/audit?kind=project`)).entries;
    expect(audit[0]).toMatchObject({ kind: "project", action: "renamed" });
  });

  it("leaves the channel alone when not asked", async () => {
    const id = await makeProject();
    const result = await stack.json("POST", `/projects/${id}/rename`, {
      name: "Beta",
      renameChannel: false,
    });
    expect(result.project.name).toBe("Beta");
    expect(stack.renamedChannels).toEqual([]);
  });

  it("keeps the new project name and reports why when Discord refuses", async () => {
    const id = await makeProject();
    stack.failRenames("Missing Permissions");
    const result = await stack.json("POST", `/projects/${id}/rename`, {
      name: "Beta",
      renameChannel: true,
    });
    expect(result).toMatchObject({
      project: { name: "Beta" },
      channelRenamed: false,
      channelError: expect.stringContaining("Missing Permissions"),
    });
    const { sources } = await stack.json("GET", `/projects/${id}`);
    expect(sources[0].name).toBe("#acme-site");
  });
});
