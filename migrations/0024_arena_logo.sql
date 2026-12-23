-- Logo da arena gravada no replay (portal › Vídeo › Logo). Usa a mesma tabela dos patrocinadores porque a Pi
-- sobrepõe a lista inteira (/edge/sponsors) sem saber a diferença: nada muda no agent. No máximo uma por arena.
ALTER TABLE venue_sponsors ADD COLUMN kind TEXT NOT NULL DEFAULT 'sponsor' CHECK (kind IN ('sponsor', 'logo'));
CREATE UNIQUE INDEX venue_sponsors_logo_idx ON venue_sponsors(venue_id) WHERE kind = 'logo';

-- Imagem original e ajuste (recorte, zoom, fundo), pra arena reajustar a logo sem enviar o arquivo de novo.
ALTER TABLE venues ADD COLUMN logo_src_key TEXT;
ALTER TABLE venues ADD COLUMN logo_edit TEXT;
