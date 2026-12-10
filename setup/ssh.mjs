import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function run(cmd, args, { input, timeoutMs = 120_000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve({ ok: false, code: -1, stdout, stderr: stderr + "\n(timeout)" });
    }, timeoutMs);
    child.stdout.on("data", (d) => {
      stdout += d.toString("utf8");
    });
    child.stderr.on("data", (d) => {
      stderr += d.toString("utf8");
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ ok: false, code: -1, stdout, stderr: err.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, code: code ?? 1, stdout, stderr });
    });
    if (input != null) {
      child.stdin.write(input);
      child.stdin.end();
    } else {
      child.stdin.end();
    }
  });
}

export function sshArgs(host, user) {
  // Setup LAN: Pi re-imageada troca host key. accept-new não atualiza chave antiga.
  // UserKnownHostsFile=/dev/null + StrictHostKeyChecking=no evita o travão do wizard.
  return [
    "-o",
    "BatchMode=yes",
    "-o",
    "StrictHostKeyChecking=no",
    "-o",
    "UserKnownHostsFile=/dev/null",
    "-o",
    "LogLevel=ERROR",
    "-o",
    "ConnectTimeout=12",
    `${user}@${host}`,
  ];
}

/**
 * Windows OpenSSH often fails to forward local stdin to remote `sudo -S`.
 * Password + script vão em base64 no remoto (evita stdin quebrado e \n literal no bash -lc).
 * Não usar ~ sob sudo (vira /root) — paths absolutos.
 */
export async function sshExec(host, user, remoteCommand, opts = {}) {
  const { sudoPassword, timeoutMs } = opts;
  let cmd = remoteCommand;
  if (sudoPassword != null && sudoPassword !== "") {
    const passB64 = Buffer.from(String(sudoPassword), "utf8").toString("base64");
    const scriptB64 = Buffer.from(String(remoteCommand), "utf8").toString("base64");
    cmd = `echo ${passB64} | base64 -d | sudo -S -p '' -k bash -c 'echo ${scriptB64} | base64 -d | bash'`;
  }
  return run("ssh", [...sshArgs(host, user), cmd], { timeoutMs });
}

/** Home do usuário SSH (sem sudo). Ex.: /home/pi */
export async function remoteHome(host, user) {
  const r = await sshExec(host, user, 'printf %s "$HOME"');
  const home = (r.stdout || "").trim();
  if (!r.ok || !home.startsWith("/")) {
    return { ok: false, home: "", detail: r.stderr || r.stdout || "home_failed" };
  }
  return { ok: true, home };
}

export async function scpTo(host, user, localPath, remotePath, opts = {}) {
  const args = [
    "-o",
    "BatchMode=yes",
    "-o",
    "StrictHostKeyChecking=no",
    "-o",
    "UserKnownHostsFile=/dev/null",
    "-o",
    "LogLevel=ERROR",
    "-o",
    "ConnectTimeout=12",
    "-r",
    localPath,
    `${user}@${host}:${remotePath}`,
  ];
  return run("scp", args, { timeoutMs: opts.timeoutMs ?? 180_000 });
}

export function repoEdgeDir() {
  return path.resolve(__dirname, "..", "edge");
}
