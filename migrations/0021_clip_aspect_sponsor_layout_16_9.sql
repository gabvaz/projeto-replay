-- Formato do replay por câmera (cameras.json › format): 9:16 (540x960, o de sempre) ou 16:9 (1280x720).
-- O clip guarda o formato pra galeria e player se ajustarem; os antigos são 9:16.
ALTER TABLE clips ADD COLUMN aspect TEXT NOT NULL DEFAULT '9:16' CHECK (aspect IN ('9:16', '16:9'));

-- Layout dos patrocinadores no quadro 16:9 (1280x720), separado do 9:16: mesmas regras
-- (frações do quadro; x/y = canto superior esquerdo, w = largura). Padrão: faixa embaixo à esquerda.
ALTER TABLE venue_sponsors ADD COLUMN x16 REAL NOT NULL DEFAULT 0.02;
ALTER TABLE venue_sponsors ADD COLUMN y16 REAL NOT NULL DEFAULT 0.84;
ALTER TABLE venue_sponsors ADD COLUMN w16 REAL NOT NULL DEFAULT 0.14;
