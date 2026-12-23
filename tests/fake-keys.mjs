// Imita o chip de vídeo da Pi: o mesmo MP4 com marcas de quadro-chave em quadros que não são (`fake`, a partir de 0).
const KIDS = (b, s, e) => {
  const out = [];
  for (let p = s; p + 8 <= e; p += b.readUInt32BE(p)) out.push({ type: b.toString("latin1", p + 4, p + 8), start: p, body: p + 8, end: p + b.readUInt32BE(p) });
  return out;
};

export function videoIndex(b) {
  const moov = KIDS(b, 0, b.length).find((x) => x.type === "moov");
  const at = (box, ...types) => types.reduce((x, t) => x && KIDS(b, x.body, x.end).find((y) => y.type === t), box);
  const traks = KIDS(b, moov.body, moov.end).filter((x) => x.type === "trak");
  const trak = traks.find((t) => at(t, "mdia", "minf", "vmhd"));
  const stss = at(trak, "mdia", "minf", "stbl", "stss");
  const keys = Array.from({ length: b.readUInt32BE(stss.body + 4) }, (_, i) => b.readUInt32BE(stss.body + 8 + i * 4) - 1);
  const chain = [moov, trak, at(trak, "mdia"), at(trak, "mdia", "minf"), at(trak, "mdia", "minf", "stbl"), stss];
  const frames = b.readUInt32BE(at(trak, "mdia", "minf", "stbl", "stsz").body + 8);
  return { moov, stss, keys, frames, chain, chunks: traks.map((t) => at(t, "mdia", "minf", "stbl", "stco")) };
}

export function withFakeKeys(mp4, fake) {
  const b = Buffer.from(mp4);
  const { stss, keys, chain, chunks } = videoIndex(b);
  const all = [...new Set([...keys, ...fake])].sort((x, y) => x - y);
  const more = (all.length - keys.length) * 4;
  for (const x of chain) b.writeUInt32BE(x.end - x.start + more, x.start);
  for (const c of chunks) for (let i = 0; i < b.readUInt32BE(c.body + 4); i++) b.writeUInt32BE(b.readUInt32BE(c.body + 8 + i * 4) + more, c.body + 8 + i * 4);
  const table = Buffer.alloc(4 + all.length * 4);
  table.writeUInt32BE(all.length, 0);
  all.forEach((k, i) => table.writeUInt32BE(k + 1, 4 + i * 4));
  return Buffer.concat([b.subarray(0, stss.body + 4), table, b.subarray(stss.end)]);
}
