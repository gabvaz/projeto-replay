/**
 * Corte de um trecho do replay SEM recodificar (o Worker não tem ffmpeg nem CPU pra isso).
 *
 * O MP4 que a Pi gera é "faststart": o índice (moov) vem antes do vídeo (mdat). Pra cortar basta ler o
 * índice, escolher os quadros do trecho, escrever um índice novo e mandar atrás dele o pedaço contínuo do
 * arquivo original que tem esses quadros — a qualidade é a mesma e só o trecho trafega.
 *
 * O vídeo só pode começar num quadro-chave (a cada ~0,6 s nos clipes do chip da Pi; até ~12 s nos do
 * libx264). O corte leva o quadro-chave anterior ao início pedido e uma "edit list" manda o aparelho
 * começar a exibir no instante exato. Áudio e vídeo saem do mesmo ponto, então quem ignorar a edit list
 * mostra um tico a mais antes, mas sem perder a sincronia.
 *
 * O chip de vídeo da Pi marca como quadro-chave alguns quadros que não são (os que eram na câmera). Começar
 * num deles perde até meio segundo de imagem: por isso quem chama confere os bytes do quadro escolhido
 * (isKeyFrame) e pede de novo o plano sem ele. No replay inteiro, buscar um ponto logo depois de uma marca
 * dessas mostra a imagem do próximo quadro-chave: cleanIndex tira as marcas antes de entregar o arquivo.
 *
 * Câmera lenta: os mesmos quadros, com cada um durando `slow` vezes mais no índice. Sai sem som.
 */

export class TrimError extends Error {}

export type TrimPlan = {
  /** ftyp + moov novos + cabeçalho do mdat: vai antes dos bytes [from, to) do arquivo original. */
  head: Uint8Array;
  from: number;
  to: number;
  start: number;
  end: number;
  /** Onde está, no arquivo original, o quadro em que o vídeo começa. */
  key: number;
};

type Box = { type: string; start: number; body: number; end: number };

type Track = {
  kind: string;
  trak: Box;
  timescale: number;
  /** Instante da mídia que aparece no segundo 0 do vídeo (atraso de B-frames / preparo do AAC). */
  mediaTime: number;
  /** Segundos de vazio antes da faixa começar. */
  delay: number;
  dts: number[];
  dur: number[];
  cto: number[];
  size: number[];
  offset: number[];
  chunk: number[];
  sync: boolean[];
};

type Cut = { track: Track; first: number; last: number; mediaTime: number };

/** Câmera lenta do site: metade da velocidade (o player mostra igual: web/src/player/SlowButton.tsx). */
export const SLOW = 2;

const MIN_TRIM_SEC = 0.5;
const MAX_SAMPLES = 200_000;

const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

function* boxes(b: Uint8Array, start: number, end: number): Generator<Box> {
  const v = view(b);
  let p = start;
  while (p + 8 <= end) {
    let size = v.getUint32(p);
    let body = p + 8;
    const type = String.fromCharCode(b[p + 4], b[p + 5], b[p + 6], b[p + 7]);
    if (size === 1) {
      if (p + 16 > end) return;
      size = Number(v.getBigUint64(p + 8));
      body = p + 16;
    } else if (size === 0) size = end - p;
    if (size < body - p) throw new TrimError(`caixa ${type} inválida`);
    yield { type, start: p, body, end: p + size };
    p += size;
  }
}

function child(b: Uint8Array, parent: Box, path: string): Box | undefined {
  let cur: Box | undefined = parent;
  for (const type of path.split("/")) {
    let next: Box | undefined;
    for (const x of boxes(b, cur.body, cur.end)) {
      if (x.type === type) {
        next = x;
        break;
      }
    }
    if (!next) return undefined;
    if (next.end > cur.end) throw new TrimError(`caixa ${type} passa do fim`);
    cur = next;
  }
  return cur;
}

function need(b: Uint8Array, parent: Box, path: string): Box {
  const x = child(b, parent, path);
  if (!x) throw new TrimError(`sem ${path}`);
  return x;
}

/** Quantos bytes do começo do arquivo contêm o índice inteiro. null = índice não está no começo. */
export function indexBytes(head: Uint8Array): number | null {
  for (const x of boxes(head, 0, head.length)) {
    if (x.type === "moov") return x.end;
    if (x.type === "mdat") return null;
  }
  return null;
}

function timescaleOf(v: DataView, box: Box): number {
  const ts = v.getUint32(box.body + (v.getUint8(box.body) === 1 ? 20 : 12));
  if (!ts) throw new TrimError("escala de tempo zero");
  return ts;
}

function readTrack(b: Uint8Array, trak: Box, movieTs: number): Track {
  const v = view(b);
  const h = need(b, trak, "mdia/hdlr");
  const kind = String.fromCharCode(...b.subarray(h.body + 8, h.body + 12));
  const timescale = timescaleOf(v, need(b, trak, "mdia/mdhd"));

  let mediaTime = 0;
  let delay = 0;
  const elst = child(b, trak, "edts/elst");
  if (elst) {
    const v1 = v.getUint8(elst.body) === 1;
    const n = v.getUint32(elst.body + 4);
    let real = 0;
    for (let i = 0, p = elst.body + 8; i < n; i++, p += v1 ? 20 : 12) {
      const dur = v1 ? Number(v.getBigUint64(p)) : v.getUint32(p);
      const mt = v1 ? Number(v.getBigInt64(p + 8)) : v.getInt32(p + 4);
      if (mt < 0) delay += dur / movieTs;
      else {
        mediaTime = mt;
        real++;
      }
    }
    if (real > 1) throw new TrimError("mais de uma edição na faixa");
  }

  const stbl = need(b, trak, "mdia/minf/stbl");
  const stsz = need(b, stbl, "stsz");
  const fixed = v.getUint32(stsz.body + 4);
  const count = v.getUint32(stsz.body + 8);
  if (!count || count > MAX_SAMPLES) throw new TrimError("quantidade de quadros fora do esperado");
  const size: number[] = [];
  for (let i = 0; i < count; i++) size.push(fixed || v.getUint32(stsz.body + 12 + i * 4));

  const dts: number[] = [];
  const dur: number[] = [];
  const stts = need(b, stbl, "stts");
  for (let i = 0, t = 0, n = v.getUint32(stts.body + 4); i < n; i++) {
    const reps = v.getUint32(stts.body + 8 + i * 8);
    const delta = v.getUint32(stts.body + 12 + i * 8);
    for (let k = 0; k < reps && dts.length < count; k++) {
      dts.push(t);
      dur.push(delta);
      t += delta;
    }
  }
  if (dts.length !== count) throw new TrimError("stts não bate com stsz");

  const cto = new Array<number>(count).fill(0);
  const ctts = child(b, stbl, "ctts");
  if (ctts) {
    for (let i = 0, s = 0, n = v.getUint32(ctts.body + 4); i < n; i++) {
      const reps = v.getUint32(ctts.body + 8 + i * 8);
      const off = v.getInt32(ctts.body + 12 + i * 8);
      for (let k = 0; k < reps && s < count; k++) cto[s++] = off;
    }
  }

  // sem stss = todo quadro é quadro-chave (o caso do áudio)
  const stss = child(b, stbl, "stss");
  const sync = new Array<boolean>(count).fill(!stss);
  if (stss) {
    for (let i = 0, n = v.getUint32(stss.body + 4); i < n; i++) {
      const s = v.getUint32(stss.body + 8 + i * 4);
      if (s >= 1 && s <= count) sync[s - 1] = true;
    }
  }

  const stco = child(b, stbl, "stco");
  const co = stco ?? need(b, stbl, "co64");
  const chunks = v.getUint32(co.body + 4);
  const chunkAt = (i: number) => (stco ? v.getUint32(co.body + 8 + i * 4) : Number(v.getBigUint64(co.body + 8 + i * 8)));
  const stsc = need(b, stbl, "stsc");
  const runs = v.getUint32(stsc.body + 4);
  const offset: number[] = [];
  const chunk: number[] = [];
  for (let r = 0; r < runs; r++) {
    const p = stsc.body + 8 + r * 12;
    const firstChunk = v.getUint32(p) - 1;
    const per = v.getUint32(p + 4);
    const until = r + 1 < runs ? v.getUint32(p + 12) - 1 : chunks;
    for (let c = firstChunk; c < until && c < chunks; c++) {
      let at = chunkAt(c);
      for (let k = 0; k < per && offset.length < count; k++) {
        offset.push(at);
        chunk.push(c);
        at += size[offset.length - 1];
      }
    }
  }
  if (offset.length !== count) throw new TrimError("stsc/stco não batem com stsz");

  return { kind, trak, timescale, mediaTime, delay, dts, dur, cto, size, offset, chunk, sync };
}

/* ------------------------------------------------------------ escrita */

const u32 = (...n: number[]) => {
  const out = new Uint8Array(n.length * 4);
  const v = view(out);
  n.forEach((x, i) => v.setUint32(i * 4, x >>> 0));
  return out;
};

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function box(type: string, ...parts: Uint8Array[]): Uint8Array {
  const body = concat(parts);
  const out = new Uint8Array(8 + body.length);
  view(out).setUint32(0, out.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(body, 8);
  return out;
}

const copy = (b: Uint8Array, x: Box) => b.slice(x.start, x.end);

/** Copia mvhd/mdhd/tkhd trocando só a duração. */
function withDuration(b: Uint8Array, x: Box, duration: number): Uint8Array {
  const out = copy(b, x);
  const v = view(out);
  const h = x.body - x.start;
  const v1 = out[h] === 1;
  const at = h + (x.type === "tkhd" ? (v1 ? 28 : 20) : v1 ? 24 : 16);
  if (v1) v.setBigUint64(at, BigInt(duration));
  else v.setUint32(at, duration);
  return out;
}

/** Junta valores iguais seguidos: [a,a,b] → [[2,a],[1,b]]. */
function runsOf(values: number[]): number[] {
  const out: number[] = [];
  for (const x of values) {
    if (out.length && out[out.length - 1] === x) out[out.length - 2]++;
    else out.push(1, x);
  }
  return out;
}

function writeTrack(b: Uint8Array, cut: Cut, movieDur: number, shift: number, slow: number): Uint8Array {
  const { track: t, first, last } = cut;
  const pick = <T>(a: T[]) => a.slice(first, last + 1);
  const dur = pick(t.dur).map((x) => x * slow);
  const cto = pick(t.cto).map((x) => x * slow);
  const stbl = need(b, t.trak, "mdia/minf/stbl");

  // cada bloco do original vira um bloco (o primeiro e o último podem ficar menores)
  const chunkOffsets: number[] = [];
  const perChunk: number[] = [];
  for (let i = first; i <= last; i++) {
    if (i === first || t.chunk[i] !== t.chunk[i - 1]) {
      chunkOffsets.push(t.offset[i] + shift);
      perChunk.push(1);
    } else perChunk[perChunk.length - 1]++;
  }
  const stsc: number[] = [];
  perChunk.forEach((n, i) => {
    if (i === 0 || n !== perChunk[i - 1]) stsc.push(i + 1, n, 1);
  });

  const stts = runsOf(dur);
  const tables = [copy(b, need(b, stbl, "stsd")), box("stts", u32(0, stts.length / 2, ...stts))];
  if (cto.some((x) => x !== 0)) {
    const r = runsOf(cto);
    const version = cto.some((x) => x < 0) ? 0x01000000 : 0;
    tables.push(box("ctts", u32(version, r.length / 2, ...r)));
  }
  if (child(b, stbl, "stss")) {
    const keys = pick(t.sync).flatMap((s, i) => (s ? [i + 1] : []));
    tables.push(box("stss", u32(0, keys.length, ...keys)));
  }
  tables.push(
    box("stsc", u32(0, stsc.length / 3, ...stsc)),
    box("stsz", u32(0, 0, last - first + 1, ...pick(t.size))),
    box("stco", u32(0, chunkOffsets.length, ...chunkOffsets)),
  );

  const minf = need(b, t.trak, "mdia/minf");
  const minfHead = [...boxes(b, minf.body, minf.end)].filter((x) => x.type !== "stbl").map((x) => copy(b, x));
  return box(
    "trak",
    withDuration(b, need(b, t.trak, "tkhd"), movieDur),
    box("edts", box("elst", u32(0, 1, movieDur, cut.mediaTime * slow, 0x00010000))),
    box(
      "mdia",
      withDuration(b, need(b, t.trak, "mdia/mdhd"), dur.reduce((a, x) => a + x, 0)),
      copy(b, need(b, t.trak, "mdia/hdlr")),
      box("minf", ...minfHead, box("stbl", ...tables)),
    ),
  );
}

/** Duração (s) do arquivo pelo índice. */
export function durationOf(head: Uint8Array): number {
  const moov = [...boxes(head, 0, head.length)].find((x) => x.type === "moov");
  if (!moov) throw new TrimError("sem moov");
  const mvhd = need(head, moov, "mvhd");
  const v = view(head);
  const v1 = v.getUint8(mvhd.body) === 1;
  const d = v1 ? Number(v.getBigUint64(mvhd.body + 24)) : v.getUint32(mvhd.body + 16);
  return d / timescaleOf(v, mvhd);
}

/**
 * O começo do arquivo (até o fim da caixa `free` vazia que vem depois do índice) sem as marcas falsas de
 * quadro-chave, com o MESMO tamanho: o que sai do índice vira espaço livre, e o resto do arquivo não se mexe.
 * null = nada a fazer (ou arquivo de outro tipo): entregar como está.
 *
 * O chip da Pi solta um quadro-chave a cada N quadros exatos (12), sempre; o que está marcado fora desse
 * passo é falso. Só vale com o passo completo no vídeo todo. Tirar uma marca verdadeira não estragaria a
 * imagem: o aparelho só começaria a decodificar de um pouco antes.
 */
export function cleanIndex(head: Uint8Array): Uint8Array<ArrayBuffer> | null {
  try {
    const top = [...boxes(head, 0, head.length)];
    const moov = top.find((x) => x.type === "moov");
    const free = moov && top.find((x) => x.start === moov.end);
    if (!moov || free?.type !== "free" || free.body > head.length || free.body !== free.start + 8) return null;
    const isVideo = (t: Box) => {
      const h = need(head, t, "mdia/hdlr").body + 8;
      return String.fromCharCode(...head.subarray(h, h + 4)) === "vide";
    };
    const trak = [...boxes(head, moov.body, moov.end)].find((x) => x.type === "trak" && isVideo(x));
    if (!trak) return null;
    const path = ["mdia", "minf", "stbl", "stss"].map((_, i, all) => need(head, trak, all.slice(0, i + 1).join("/")));
    const stss = path[3];
    const v = view(head);
    const frames = v.getUint32(need(head, trak, "mdia/minf/stbl/stsz").body + 8);
    const marks = Array.from({ length: v.getUint32(stss.body + 4) }, (_, i) => v.getUint32(stss.body + 8 + i * 4) - 1);
    if (stss.body + 8 + marks.length * 4 !== stss.end || marks[0] !== 0) return null;

    const gaps = new Map<number, number>();
    for (let i = 1; i < marks.length; i++) gaps.set(marks[i] - marks[i - 1], (gaps.get(marks[i] - marks[i - 1]) ?? 0) + 1);
    const step = [...gaps].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]?.[0];
    const real = step ? marks.filter((k) => k % step === 0) : marks;
    if (!step || real.length === marks.length || real.length !== Math.ceil(frames / step)) return null;

    const less = (marks.length - real.length) * 4;
    const out = head.slice(0, free.body);
    const w = view(out);
    for (const x of [moov, trak, ...path]) w.setUint32(x.start, x.end - x.start - less);
    w.setUint32(stss.body + 4, real.length);
    real.forEach((k, i) => w.setUint32(stss.body + 8 + i * 4, k + 1));
    out.copyWithin(stss.end - less, stss.end, moov.end);
    w.setUint32(moov.end - less, free.end - free.start + less);
    out.set([0x66, 0x72, 0x65, 0x65], moov.end - less + 4); // "free"
    out.fill(0, moov.end - less + 8);
    return out;
  } catch (err) {
    if (err instanceof TrimError || err instanceof RangeError) return null;
    throw err;
  }
}

/** Bytes do começo de um quadro que bastam pro isKeyFrame. */
export const FRAME_PROBE = 4096;

/** O quadro H.264 é mesmo um quadro-chave? `b` = começo dele. Se não der pra saber, vale a marca do índice. */
export function isKeyFrame(b: Uint8Array): boolean {
  const v = view(b);
  for (let p = 0; p + 5 <= b.length; p += 4 + v.getUint32(p)) {
    const type = b[p + 4] & 0x1f;
    if (type >= 1 && type <= 5) return type === 5;
  }
  return true;
}

/**
 * Plano do corte [start, end) em segundos. `head` = começo do arquivo com o índice inteiro (indexBytes).
 * `slow` (inteiro): quantas vezes mais devagar. `fake`: posições (`key`) já conferidas que não são quadro-chave. Lança TrimError se o trecho não existir ou o arquivo não for
 * do tipo que a Pi gera.
 */
export function planTrim(head: Uint8Array, start: number, end: number, slow = 1, fake: ReadonlySet<number> = new Set()): TrimPlan {
  const top = [...boxes(head, 0, head.length)];
  const moov = top.find((x) => x.type === "moov");
  if (!moov || moov.end > head.length) throw new TrimError("índice do vídeo fora do começo do arquivo");
  const mvhd = need(head, moov, "mvhd");
  const movieTs = timescaleOf(view(head), mvhd);
  const total = durationOf(head);
  start = Math.max(0, start);
  end = Math.min(total, end);
  if (!(end - start >= MIN_TRIM_SEC)) throw new TrimError("trecho curto demais");

  const tracks = [...boxes(head, moov.body, moov.end)].filter((x) => x.type === "trak").map((x) => readTrack(head, x, movieTs));
  const video = tracks.find((t) => t.kind === "vide");
  if (!video) throw new TrimError("sem faixa de vídeo");
  // sai também do índice novo: há player que começa pela última marca antes do início
  video.offset.forEach((at, i) => fake.has(at) && (video.sync[i] = false));

  /** Instante da linha do tempo → relógio da faixa. */
  const toMedia = (t: Track, sec: number) => Math.round((sec - t.delay) * t.timescale) + t.mediaTime;
  const pts = (t: Track, i: number) => t.dts[i] + t.cto[i];

  const from = Math.max(toMedia(video, start), 0);
  const until = toMedia(video, end);
  let key = -1;
  let last = -1;
  for (let i = 0; i < video.dts.length; i++) {
    if (video.sync[i] && (key < 0 || pts(video, i) <= from)) key = i;
    if (pts(video, i) < until) last = i;
  }
  if (key < 0 || last < key) throw new TrimError("sem quadros no trecho");
  const keySec = (pts(video, key) - video.mediaTime) / video.timescale + video.delay;

  const cuts: Cut[] = [{ track: video, first: key, last, mediaTime: Math.max(0, from - video.dts[key]) }];
  for (const t of tracks) {
    if (t.kind !== "soun" || slow !== 1) continue;
    const a = toMedia(t, keySec);
    const z = toMedia(t, end);
    const first = t.dts.findIndex((d, i) => d + t.dur[i] > a);
    let stop = -1;
    for (let i = Math.max(first, 0); i < t.dts.length && t.dts[i] < z; i++) stop = i;
    if (first < 0 || stop < first) continue; // som acabou antes do trecho
    cuts.push({ track: t, first, last: stop, mediaTime: Math.max(0, toMedia(t, start) - t.dts[first]) });
  }

  let lo = Infinity;
  let hi = 0;
  for (const { track: t, first, last: z } of cuts) {
    for (let i = first; i <= z; i++) {
      lo = Math.min(lo, t.offset[i]);
      hi = Math.max(hi, t.offset[i] + t.size[i]);
    }
  }

  const movieDur = Math.round((end - start) * movieTs * slow);
  const ftyp = top.find((x) => x.type === "ftyp");
  const build = (shift: number) =>
    concat([
      ftyp ? copy(head, ftyp) : box("ftyp", new TextEncoder().encode("isom"), u32(0x200), new TextEncoder().encode("isomavc1mp41")),
      box("moov", withDuration(head, mvhd, movieDur), ...cuts.map((c) => writeTrack(head, c, movieDur, shift, slow))),
      u32(8 + hi - lo),
      new TextEncoder().encode("mdat"),
    ]);
  // o tamanho do índice não depende dos valores: a 1ª passada mede, a 2ª escreve as posições certas
  const size = build(0).length;
  return { head: build(size - lo), from: lo, to: hi, start, end, key: video.offset[key] };
}
