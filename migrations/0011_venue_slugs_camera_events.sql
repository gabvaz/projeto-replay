-- 1) URLs /arenas/:arena — toda arena precisa de slug público.
--    Arenas criadas depois da 0008 ficaram com public_key NULL (o admin não gerava).
--    Slug = nome em minúsculas, espaço/_ → "-"; homônimas ganham sufixo do id.
UPDATE venues
SET public_key = lower(replace(replace(trim(name), ' ', '-'), '_', '-'))
  || CASE
       WHEN EXISTS (
         SELECT 1 FROM venues v2
         WHERE v2.id < venues.id AND lower(trim(v2.name)) = lower(trim(venues.name))
       )
         OR EXISTS (
           SELECT 1 FROM venues v3
           WHERE v3.public_key = lower(replace(replace(trim(venues.name), ' ', '-'), '_', '-'))
         )
       THEN '-' || substr(replace(id, 'v_', ''), 1, 4)
       ELSE ''
     END
WHERE public_key IS NULL;

-- 2) Eventos do agent 0.6.0 (câmera reencontrada pelo MAC / MAC aprendido).
--    SQLite: CHECK só muda recriando a tabela.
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
      'rf_learn',
      'camera_relocated',
      'camera_mac_learned'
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
