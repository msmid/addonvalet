import { type Source, SourceError } from "./source.ts";

/**
 * Pick the source for what the user typed. Sources are asked in order, so put
 * those with an explicit prefix (`tukui:`) before GitHub, which also claims
 * bare `owner/repo`.
 */
export function routeInput(input: string, sources: readonly Source[]): Source {
  const source = sources.find((s) => s.claims(input));
  if (!source) {
    throw new SourceError(
      `don't know where to find "${input}"; use owner/repo or a github.com URL for GitHub, or tukui:<name> for Tukui`,
    );
  }
  return source;
}
