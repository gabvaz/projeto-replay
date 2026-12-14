-- Comandos remotos pra Pi (ela só faz conexões de SAÍDA: recebe na resposta do heartbeat).
-- Tipos fechados: o agent só executa o que conhece, via /opt/replay/bin/loop-ctl (sudoers restrito).
CREATE TABLE device_commands (
  id          TEXT PRIMARY KEY,
  device_id   TEXT NOT NULL REFERENCES devices(id),
  type        TEXT NOT NULL CHECK (type IN (
                'diag', 'snapshot', 'restart_agent', 'reboot', 'update_agent',
                'net_reset_eth', 'net_restart', 'get_cameras', 'set_cameras'
              )),
  args        TEXT,                       -- JSON
  status      TEXT NOT NULL DEFAULT 'pending'
              CHECK (status IN ('pending', 'sent', 'done', 'failed', 'expired')),
  created_by  TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  sent_at     TEXT,
  done_at     TEXT,
  output      TEXT,                       -- texto curto (até 16 KB)
  files       TEXT                        -- JSON [{name, key, type, size}] no R2 (diag/…)
);

CREATE INDEX idx_device_commands_device ON device_commands (device_id, created_at DESC);
CREATE INDEX idx_device_commands_pending ON device_commands (device_id, status);
