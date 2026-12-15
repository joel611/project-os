import { type ChannelType } from "@project-os/contracts";
import {
  AssetStore,
  KeyValueStore,
  Scheduler,
  SkillSource,
  WorkerLauncher,
} from "@project-os/core";
import { ChannelGateway, withChatChannel } from "@project-os/core";
import { Layer } from "effect";
import { DrizzleBun, openLocalDb, SqliteLive } from "./database.ts";
import { makeMemoryKeyValueStore } from "./kv.ts";
import { makeTimerScheduler } from "./scheduler.ts";
import { makeGithubSkillSource } from "./skills-github.ts";
import { makeDiskBackend } from "./assets-disk.ts";
import {
  AgentRuntimePending,
  AssetStoreUnavailable,
  IdGeneratorUuid,
  makeAssetStore,
  makeHttpChannelGateway,
  noopLauncher,
  SidekickPending,
  SystemClockLive,
  UserConnectionsUnavailable,
  EmailUnavailable,
} from "./shared.ts";

export { DrizzleBun, SystemClockLive, UserConnectionsUnavailable, openLocalDb };
export { DEFAULT_ORG, ensureOrg } from "./org.ts";
export { makeGithubSkillSource };

export interface LocalConfig {
  /** SQLite file path; created and migrated on start. */
  readonly dbPath: string;
  /** Base URL per Channel Adapter (its `/reply` endpoint host). */
  readonly adapterUrls: Partial<Record<ChannelType, string>>;
  /** Starts workers for assigned tickets. Default: none (the host Watcher pulls local work). */
  readonly workerLauncher?: typeof WorkerLauncher.Service;
  /** Where skills are read from. Default: GitHub, anonymously. */
  readonly skillSource?: typeof SkillSource.Service;
  /**
   * Where files people attach are kept, and how Workers are told to download them: signed links
   * to `<publicUrl>/assets/...`. Omitted: attachments stay on their Discord links.
   */
  readonly assets?: {
    readonly dir: string;
    readonly publicUrl: string;
    readonly secret: string;
    /** Test hook: where files are downloaded from. Default: global `fetch`. */
    readonly fetch?: (url: string) => Promise<Response>;
  };
}

const KeyValueStoreMemory = Layer.sync(KeyValueStore, () => makeMemoryKeyValueStore(Date.now));

const SchedulerTimer = Layer.succeed(Scheduler, makeTimerScheduler());

/** Every core port for the local target (Bun + bun:sqlite), except IntentClassifier. */
export const LocalLive = (config: LocalConfig) => {
  const sqlite = SqliteLive(config.dbPath);
  return Layer.mergeAll(
    SystemClockLive,
    IdGeneratorUuid,
    sqlite,
    KeyValueStoreMemory,
    SchedulerTimer,
    // Replies for a member's private chat go to the chat, not an adapter.
    Layer.effect(
      ChannelGateway,
      withChatChannel(makeHttpChannelGateway({ adapterUrls: config.adapterUrls, fetch })),
    ).pipe(Layer.provide(Layer.mergeAll(sqlite, SystemClockLive, IdGeneratorUuid))),
    AgentRuntimePending,
    SidekickPending,
    Layer.succeed(WorkerLauncher, config.workerLauncher ?? noopLauncher),
    UserConnectionsUnavailable,
    EmailUnavailable,
    Layer.succeed(SkillSource, config.skillSource ?? makeGithubSkillSource()),
    config.assets
      ? Layer.succeed(
          AssetStore,
          makeAssetStore({
            backend: makeDiskBackend(config.assets.dir),
            links: {
              // Read per link: the Coordinator's URL may only be known after it listens.
              get publicUrl() {
                return config.assets!.publicUrl;
              },
              secret: config.assets.secret,
            },
            ...(config.assets.fetch && { fetch: config.assets.fetch }),
          }),
        )
      : AssetStoreUnavailable,
  );
};
