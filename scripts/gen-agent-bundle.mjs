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
// Scripts de sistema atualizáveis pela nuvem (comando update_tools). O loop-guard também vai, mas o
// loop-ctl só troca UM lado por vez (guard OU vigia/helper), e cada lado desfaz o outro se der errado.
// loop_discover.py é o mesmo do wizard (descoberta de câmeras) — o painel usa pelo comando scan_cameras.
const toolPaths = { "loop-netwatch": "edge/pi", "loop-ctl": "edge/pi", "loop-guard": "edge/pi", "loop_discover.py": "setup/pi-tools", "loop_camcfg.py": "setup/pi-tools" };
const tools = Object.keys(toolPaths).map((name) => {
  const src = readFileSync(path.join(root, toolPaths[name], name), "utf8").replace(/\r/g, "");
  return { name, sha256: createHash("sha256").update(src).digest("hex"), source: src };
});
const toolsVersion = createHash("sha256").update(tools.map((t) => t.sha256).join("")).digest("hex").slice(0, 12);
// Firmware do botão (ESP32), compilado por `npm run build:firmware` (precisa de arduino-cli; o binário vai no git).
// A Pi grava pelo painel (comando esp_flash). Versão do binário tem de bater com o FW_VERSION do .ino.
const fwDir = path.join(root, "firmware/button");
const inoVersion = (readFileSync(path.join(fwDir, "button.ino"), "utf8").match(/#define FW_VERSION "([^"]+)"/) || [])[1] || null;
let firmware = { version: null, sha256: null, bytes: 0, offset: "0x10000", b64: "" };
try {
  const meta = JSON.parse(readFileSync(path.join(fwDir, "dist/firmware.json"), "utf8"));
  const bin = readFileSync(path.join(fwDir, "dist/button.bin"));
  const sha = createHash("sha256").update(bin).digest("hex");
  if (sha !== meta.sha256) throw new Error("dist/button.bin não confere com dist/firmware.json — rode npm run build:firmware");
  if (meta.version !== inoVersion) throw new Error(`firmware compilado é ${meta.version}, o .ino é ${inoVersion} — rode npm run build:firmware`);
  firmware = { version: meta.version, sha256: sha, bytes: bin.length, offset: meta.offset, b64: bin.toString("base64") };
} catch (err) {
  if (err.code !== "ENOENT") throw err;
}
const out = path.join(root, "src/generated/agent-bundle.ts");
mkdirSync(path.dirname(out), { recursive: true });
writeFileSync(
  out,
  `// GERADO por scripts/gen-agent-bundle.mjs — não editar.\n` +
    `export const AGENT_BUNDLE = {\n  version: ${JSON.stringify(version)},\n  sha256: ${JSON.stringify(sha256)},\n  source: ${JSON.stringify(source)},\n} as const;\n` +
    `export const TOOLS_BUNDLE = {\n  version: ${JSON.stringify(toolsVersion)},\n  files: ${JSON.stringify(tools)},\n} as const;\n` +
    `export const FIRMWARE_BUNDLE = ${JSON.stringify(firmware)} as { version: string | null; sha256: string | null; bytes: number; offset: string; b64: string };\n`,
);
console.log(`agent-bundle: ${version} ${sha256.slice(0, 12)} (${source.length} bytes) · tools ${toolsVersion} · firmware ${firmware.version ?? "—"}`);
