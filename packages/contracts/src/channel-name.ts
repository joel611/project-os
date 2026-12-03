/** Discord's limit for a channel name. */
const CHANNEL_NAME_MAX = 100;

/**
 * A channel name the way Discord spells text channels: lowercase letters, digits, hyphens and
 * underscores; anything else becomes a hyphen, runs collapse and the ends are trimmed.
 * Empty when nothing usable is left.
 */
export const channelNameFrom = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, CHANNEL_NAME_MAX)
    .replace(/-+$/g, "");

/** A project slug from its name: the channel spelling, capped at 64 characters. */
export const slugFrom = (name: string): string =>
  channelNameFrom(name).slice(0, 64).replace(/-+$/g, "");
