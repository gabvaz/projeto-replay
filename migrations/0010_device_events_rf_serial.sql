-- Novos tipos de telemetria do agente: serial ESP + RF learn/ignore.
-- SQLite: CHECK só muda recriando a tabela.

CREATE TABLE device_events_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT NOT NULL REFERENCES devices(id),
  type TEXT NOT NULL CHECK (
    type IN (
      'press',
      'clip_ok',
      'clip_fail',
      'ffmpeg_restart',
      'boot',
      'queue_drop',
      'serial_up',
      'serial_down',
      'rf_ignore',
      'rf_learn'
    )
  ),
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT INTO device_events_new (id, device_id, type, detail, created_at)
  SELECT id, device_id, type, detail, created_at FROM device_events;

DROP TABLE device_events;
ALTER TABLE device_events_new RENAME TO device_events;

CREATE INDEX device_events_device_created_idx ON device_events(device_id, created_at);
CREATE INDEX device_events_created_idx ON device_events(created_at);
