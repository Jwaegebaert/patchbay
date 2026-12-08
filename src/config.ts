import { existsSync, readFileSync } from "node:fs";
import { parse } from "yaml";
import { z } from "zod";
import { plugs, type Plug } from "./plugs/index.js";
import type { ToolName } from "./tools.js";

export interface Connection {
  alias: string;
  plugName: string;
  plug: Plug;
  tools: ToolName[];
  settings: unknown;
}
export interface Config {
  connections: Map<string, Connection>;
}

const fileSchema = z.strictObject({
  connections: z
    .record(
      z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "Aliases are lowercase letters, digits and dashes."),
      z.looseObject({ plug: z.string(), tools: z.array(z.string()).default([]) }),
    )
    .default({}),
});

const issues = (err: z.ZodError) => err.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");

/** Throws on anything invalid, so a bad config stops the server from starting. */
export function parseConfig(yamlText: string, registry: Record<string, Plug> = plugs): Config {
  const parsed = fileSchema.safeParse(parse(yamlText) ?? {});
  if (!parsed.success) throw new Error(`Invalid config: ${issues(parsed.error)}`);

  const connections = new Map<string, Connection>();
  for (const [alias, { plug: plugName, tools, ...raw }] of Object.entries(parsed.data.connections)) {
    const where = `Invalid config: connections.${alias}`;
    const plug = registry[plugName];
    if (!plug) throw new Error(`${where}.plug: unknown plug "${plugName}"`);
    for (const tool of tools) {
      if (!(tool in plug.tools)) throw new Error(`${where}.tools: "${tool}" is not supported by ${plugName}`);
    }
    let settings: unknown;
    try {
      settings = plug.parseSettings(raw);
    } catch (err) {
      throw new Error(`${where}: ${err instanceof z.ZodError ? issues(err) : String(err)}`, { cause: err });
    }
    connections.set(alias, { alias, plugName, plug, tools: tools as ToolName[], settings });
  }
  return { connections };
}

/** PATCHBAY_CONFIG_B64 (cloud), else the file at PATCHBAY_CONFIG, else ./patchbay.yaml if present. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  if (env.PATCHBAY_CONFIG_B64) return parseConfig(Buffer.from(env.PATCHBAY_CONFIG_B64, "base64").toString("utf8"));
  const path = env.PATCHBAY_CONFIG ?? "patchbay.yaml";
  if (!env.PATCHBAY_CONFIG && !existsSync(path)) {
    console.warn("No patchbay.yaml found; starting with no connections.");
    return { connections: new Map() };
  }
  return parseConfig(readFileSync(path, "utf8"));
}
