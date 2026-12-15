-- Comandos remotos: + tailscale_subnet (Pi vira ponte do Tailscale pra rede das câmeras, 4via6) e
-- devices.ts_site: número da Pi no endereço 4via6 (192-168-10-10-via-<ts_site>), único entre as Pis.
CREATE TABLE device_commands_v20 (
  id          TEXT PRIMARY KEY,
  device_id   TEXT NOT NULL REFERENCES devices(id),
  type        TEXT NOT NULL CHECK (type IN (
                'diag', 'snapshot', 'restart_agent', 'reboot', 'update_agent',
                'net_reset_eth', 'net_restart', 'get_cameras', 'set_cameras',
                'wifi_save', 'update_tools', 'scan_cameras', 'test_camera', 'bench_clip',
                'rf_learn', 'trigger_clip', 'camera_config', 'wifi_list', 'wifi_edit', 'tailscale_subnet'
              )),
  args        TEXT,
  status      TEXT NOT NULL DEFAULT 'pending'
              CHECK (status IN ('pending', 'sent', 'done', 'failed', 'expired')),
  created_by  TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  sent_at     TEXT,
  done_at     TEXT,
  output      TEXT,
  files       TEXT
);

INSERT INTO device_commands_v20 SELECT * FROM device_commands;
DROP TABLE device_commands;
ALTER TABLE device_commands_v20 RENAME TO device_commands;

CREATE INDEX idx_device_commands_device ON device_commands (device_id, created_at DESC);
CREATE INDEX idx_device_commands_pending ON device_commands (device_id, status);

ALTER TABLE devices ADD COLUMN ts_site INTEGER;
CREATE UNIQUE INDEX devices_ts_site_idx ON devices(ts_site) WHERE ts_site IS NOT NULL;
