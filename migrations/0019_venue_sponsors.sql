-- Patrocinadores da arena: uma imagem cada, sobreposta ao replay pela Pi (e mostrada no site).
-- Posição em frações do quadro 9:16 (540x960): x/y = canto superior esquerdo, w = largura
-- (a altura sai da proporção da imagem). Imagem no R2 (image_key), PNG ou JPEG.
CREATE TABLE venue_sponsors (
  id         TEXT PRIMARY KEY,
  venue_id   TEXT NOT NULL REFERENCES venues(id),
  name       TEXT NOT NULL,
  image_key  TEXT,
  image_w    INTEGER,
  image_h    INTEGER,
  x          REAL NOT NULL DEFAULT 0.03,
  y          REAL NOT NULL DEFAULT 0.88,
  w          REAL NOT NULL DEFAULT 0.28,
  active     INTEGER NOT NULL DEFAULT 1,
  sort       INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX venue_sponsors_venue_idx ON venue_sponsors(venue_id, sort);
