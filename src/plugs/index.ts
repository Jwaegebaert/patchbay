import { microsoftGraph } from "./microsoft-graph/index.js";
import type { Plug } from "./plug.js";

export type { Plug } from "./plug.js";

export const plugs: Record<string, Plug> = {
  "microsoft-graph": microsoftGraph,
};
