/** Discord's limit for a channel name. */
const CHANNEL_NAME_MAX = 100;

/** Drops leading and trailing hyphens (a scan, not a regex, so long runs stay linear). */
const trimHyphens = (text: string): string => {
  let start = 0;
  let end = text.length;
  while (start < end && text[start] === "-") start++;
  while (end > start && text[end - 1] === "-") end--;
  return text.slice(start, end);
};

/**
 * A channel name the way Discord spells text channels: lowercase letters, digits, hyphens and
 * underscores; anything else becomes a hyphen, runs collapse and the ends are trimmed.
 * Empty when nothing usable is left.
 */
export const channelNameFrom = (name: string): string =>
  trimHyphens(
    trimHyphens(name.toLowerCase().replace(/[^\p{L}\p{N}_]+/gu, "-")).slice(0, CHANNEL_NAME_MAX),
  );

/** A project slug from its name: the channel spelling, capped at 64 characters. */
export const slugFrom = (name: string): string => trimHyphens(channelNameFrom(name).slice(0, 64));
