// Compila o firmware do botão (ESP32) e guarda só o app em firmware/button/dist/ (vai no deploy e a Pi grava
// pelo painel: comando esp_flash → esptool write_flash 0x10000). Precisa de arduino-cli + core esp32 + rc-switch.
//   npm run build:firmware
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const sketch = path.join(root, "firmware", "button");
const dist = path.join(sketch, "dist");
const version = readFileSync(path.join(sketch, "button.ino"), "utf8").match(/#define FW_VERSION "([^"]+)"/)?.[1];
if (!version) throw new Error("FW_VERSION não encontrado em button.ino");

const out = mkdtempSync(path.join(tmpdir(), "loop-fw-"));
try {
  execFileSync("arduino-cli", ["compile", "--fqbn", "esp32:esp32:esp32", "--output-dir", out, sketch], { stdio: "inherit" });
  mkdirSync(dist, { recursive: true });
  copyFileSync(path.join(out, "button.ino.bin"), path.join(dist, "button.bin"));
} finally {
  rmSync(out, { recursive: true, force: true });
}
const bin = readFileSync(path.join(dist, "button.bin"));
const meta = { version, sha256: createHash("sha256").update(bin).digest("hex"), bytes: bin.length, offset: "0x10000", fqbn: "esp32:esp32:esp32" };
writeFileSync(path.join(dist, "firmware.json"), `${JSON.stringify(meta, null, 2)}\n`);
console.log(`firmware ${version}: ${bin.length} bytes, sha256 ${meta.sha256.slice(0, 12)}`);
