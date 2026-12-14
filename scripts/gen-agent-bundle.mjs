// Embute edge/agent.mjs no Worker (src/generated/agent-bundle.ts) pra Pi se atualizar
// pela nuvem (comando update_agent). Rodado por dev/typecheck/deploy — não editar o gerado.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(path.join(root, "edge/agent.mjs"), "utf8").replace(/\r/g, "");
const version = (source.match(/const AGENT_VERSION = "([^"]+)"/) || [])[1] || "0.0.0";
const sha256 = createHash("sha256").update(source).digest("hex");
const out = path.join(root, "src/generated/agent-bundle.ts");
mkdirSync(path.dirname(out), { recursive: true });
writeFileSync(
  out,
  `// GERADO por scripts/gen-agent-bundle.mjs — não editar.\n` +
    `export const AGENT_BUNDLE = {\n  version: ${JSON.stringify(version)},\n  sha256: ${JSON.stringify(sha256)},\n  source: ${JSON.stringify(source)},\n} as const;\n`,
);
console.log(`agent-bundle: ${version} ${sha256.slice(0, 12)} (${source.length} bytes)`);
