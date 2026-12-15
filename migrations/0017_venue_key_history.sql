-- Endereços antigos da arena (/arenas/:arena). Ao trocar o public_key da arena, o anterior fica aqui
-- e continua levando à arena (o site redireciona pro endereço novo). A quadra já resolve sozinha:
-- courts.public_key é global e a página da quadra corrige a arena errada na URL.
CREATE TABLE venue_key_history (
  key        TEXT PRIMARY KEY,
  venue_id   TEXT NOT NULL REFERENCES venues(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX venue_key_history_venue_idx ON venue_key_history(venue_id);
