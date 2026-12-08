import type { ToolArgs, ToolName } from "../tools.js";

export interface Plug<S = unknown> {
  /** Validate a connection's plug-specific settings; throw (e.g. a ZodError) when invalid. */
  parseSettings(raw: unknown): S;
  /** Scope shown to Claude in connections_list. No secrets. */
  describe(settings: S): Record<string, unknown>;
  tools: { [N in ToolName]?: (settings: S, args: ToolArgs<N>) => Promise<unknown> };
}

export const definePlug = <S>(plug: Plug<S>): Plug => plug as unknown as Plug;
