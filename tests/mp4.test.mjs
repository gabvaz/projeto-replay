// Corte do replay sem recodificar (src/mp4.ts). A amostra tem o que os clipes da Pi podem ter: vídeo com
// B-frames, quadro-chave a cada 1 s e som AAC. (Quadro a quadro contra o original: conferido com ffmpeg em 22/12.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { cleanIndex, durationOf, indexBytes, isKeyFrame, planTrim, SLOW, TrimError } from "../src/mp4.ts";
import { videoIndex, withFakeKeys } from "./fake-keys.mjs";

const file = new Uint8Array(readFileSync(path.join(import.meta.dirname, "fixtures", "replay.mp4")));
const head = file.slice(0, indexBytes(file));
const cut = (s, e, slow) => {
  const p = planTrim(head, s, e, slow);
  return { p, out: new Uint8Array(Buffer.concat([p.head, file.slice(p.from, p.to)])) };
};

/** Caixas de um nível: [{type, body, end}]. */
function boxes(b, start = 0, end = b.length) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const out = [];
  for (let p = start; p + 8 <= end; p += v.getUint32(p)) out.push({ type: Buffer.from(b.slice(p + 4, p + 8)).toString(), body: p + 8, end: p + v.getUint32(p) });
  return out;
}
const find = (b, box, ...types) => types.reduce((x, t) => boxes(b, x.body, x.end).find((y) => y.type === t), box);

test("índice no começo do arquivo e duração", () => {
  assert.ok(head.length < file.length);
  assert.ok(Math.abs(durationOf(head) - 6) < 0.1);
  assert.equal(indexBytes(file.slice(head.length)), null, "sem índice no começo");
});

test("o trecho sai com a duração pedida, menor que o original e com as caixas fechando no tamanho", () => {
  const { p, out } = cut(2.35, 4.5);
  assert.ok(Math.abs(durationOf(out.slice(0, indexBytes(out))) - 2.15) < 0.01);
  assert.ok(out.length < file.length * 0.6, `${out.length} de ${file.length}`);
  const top = boxes(out);
  assert.deepEqual(top.map((x) => x.type), ["ftyp", "moov", "mdat"]);
  assert.equal(top.at(-1).end, out.length);
  assert.equal(p.start, 2.35);
});

test("começa num quadro-chave e cada quadro aponta pros mesmos bytes do original", () => {
  const { p, out } = cut(2.35, 4.5);
  const moov = boxes(out).find((x) => x.type === "moov");
  const mdat = boxes(out).find((x) => x.type === "mdat");
  const traks = boxes(out, moov.body, moov.end).filter((x) => x.type === "trak");
  assert.equal(traks.length, 2, "vídeo e som");
  const v = new DataView(out.buffer, out.byteOffset);
  for (const t of traks) {
    const stbl = find(out, t, "mdia", "minf", "stbl");
    const stss = find(out, stbl, "stss");
    if (stss) assert.equal(v.getUint32(stss.body + 8), 1, "1º quadro é quadro-chave");
    const stco = find(out, stbl, "stco");
    for (let i = 0; i < v.getUint32(stco.body + 4); i++) {
      const at = v.getUint32(stco.body + 8 + i * 4);
      assert.ok(at >= mdat.body && at < mdat.end, "bloco dentro do mdat");
      const orig = at - mdat.body + p.from;
      assert.deepEqual(out.slice(at, at + 16), file.slice(orig, orig + 16));
    }
  }
});

test("marca falsa de quadro-chave: o corte volta pro quadro-chave de verdade, com a mesma duração", () => {
  const { p } = cut(2.35, 4.5);
  assert.equal(isKeyFrame(file.slice(p.key, p.key + 4096)), true);
  const again = planTrim(head, 2.35, 4.5, 1, new Set([p.key]));
  assert.ok(again.key < p.key, "um quadro-chave antes");
  assert.equal(isKeyFrame(file.slice(again.key, again.key + 4096)), true);
  assert.ok(Math.abs(durationOf(again.head) - 2.15) < 0.01);
  const keys = (h) => {
    const moov = boxes(h, 0, h.length - 8).find((x) => x.type === "moov");
    const stss = find(h, moov, "trak", "mdia", "minf", "stbl", "stss");
    return new DataView(h.buffer, h.byteOffset).getUint32(stss.body + 4);
  };
  assert.equal(keys(again.head), keys(p.head), "um a mais na frente, a marca falsa a menos");
  // tamanho (4 bytes) + tipo: 1 = quadro comum, 5 = quadro-chave, 6/9 = avisos que vêm antes
  const nal = (type, size = 2) => [0, 0, 0, size, type, ...Array(size - 1).fill(0)];
  assert.equal(isKeyFrame(new Uint8Array(nal(0x41, 30))), false, "o quadro que o chip da Pi marca sem ser");
  assert.equal(isKeyFrame(new Uint8Array([...nal(9), ...nal(6, 9), ...nal(0x65, 30)])), true);
  assert.equal(isKeyFrame(new Uint8Array(nal(6, 9))), true, "não deu pra saber: vale o índice");
});

test("câmera lenta: os mesmos quadros no dobro do tempo, sem som", () => {
  const normal = cut(2.35, 4.5);
  const { p, out } = cut(2.35, 4.5, SLOW);
  assert.ok(Math.abs(durationOf(out.slice(0, indexBytes(out))) - 2.15 * SLOW) < 0.01);
  const video = (b) => {
    const moov = boxes(b).find((x) => x.type === "moov");
    const traks = boxes(b, moov.body, moov.end).filter((x) => x.type === "trak");
    const v = new DataView(b.buffer, b.byteOffset);
    const stbl = find(b, traks[0], "mdia", "minf", "stbl");
    const table = (type) => {
      const t = find(b, stbl, type);
      return Array.from({ length: v.getUint32(t.body + 4) }, (_, i) => [v.getUint32(t.body + 8 + i * 8), v.getUint32(t.body + 12 + i * 8)]);
    };
    const elst = find(b, traks[0], "edts", "elst");
    return { traks: traks.length, stts: table("stts"), ctts: table("ctts"), from: v.getUint32(elst.body + 12), frames: v.getUint32(find(b, stbl, "stsz").body + 8) };
  };
  const a = video(normal.out);
  const b = video(out);
  const twice = (t) => t.map(([n, d]) => [n, d * SLOW]);
  assert.deepEqual(b, { traks: 1, stts: twice(a.stts), ctts: twice(a.ctts), from: a.from * SLOW, frames: a.frames });
  assert.equal(p.start, 2.35);
});

test("índice limpo: saem só as marcas falsas, no mesmo tamanho e sem mexer no resto do arquivo", () => {
  const good = videoIndex(Buffer.from(file));
  const step = good.keys[1];
  assert.equal(good.keys.length, Math.ceil(good.frames / step), "a amostra tem o passo fixo do chip");
  for (const fake of [[step + 3], [2, step + 1, step * 2 + 7, step * 3 - 1]]) {
    const marked = withFakeKeys(file, fake);
    assert.equal(videoIndex(marked).keys.length, good.keys.length + fake.length);
    const patch = cleanIndex(new Uint8Array(marked.subarray(0, 65536)));
    const out = Buffer.concat([patch, marked.subarray(patch.length)]);
    assert.equal(out.length, marked.length);
    const top = boxes(new Uint8Array(out));
    assert.deepEqual(top.map((x) => x.type), boxes(new Uint8Array(marked)).map((x) => x.type));
    assert.equal(top.at(-1).end, out.length, "as caixas fecham no tamanho");
    const v = videoIndex(out);
    assert.deepEqual(v.keys, good.keys);
    // fora as marcas, o índice é o de antes; os quadros continuam no mesmo lugar do arquivo
    assert.deepEqual(out.subarray(v.stss.end, v.moov.end), marked.subarray(videoIndex(marked).stss.end, videoIndex(marked).moov.end));
    assert.ok(Math.abs(durationOf(patch) - durationOf(head)) < 0.001);
  }
});

test("índice limpo: arquivo bom, de outro tipo ou cortado no meio fica como está", () => {
  assert.equal(cleanIndex(file), null, "sem marca falsa");
  const { keys, frames } = videoIndex(Buffer.from(file));
  assert.equal(cleanIndex(new Uint8Array(withFakeKeys(file, Array.from({ length: frames }, (_, i) => i)))), null, "todo quadro é chave");
  const marked = new Uint8Array(withFakeKeys(file, [keys[1] + 3]));
  assert.equal(cleanIndex(marked.slice(0, indexBytes(marked) - 50)), null, "índice incompleto");
  assert.equal(cleanIndex(new Uint8Array(100)), null);
  assert.equal(cleanIndex(new Uint8Array(0)), null);
});

test("pedido fora do vídeo é aparado; trecho vazio e arquivo estranho são recusados", () => {
  assert.ok(Math.abs(cut(4, 99).p.end - durationOf(head)) < 0.001);
  assert.throws(() => planTrim(head, 5, 5.1), TrimError);
  assert.throws(() => planTrim(head, 50, 60), TrimError);
  assert.throws(() => planTrim(new Uint8Array(64), 0, 5), TrimError);
  assert.throws(() => planTrim(head.slice(0, head.length - 200), 0, 5), TrimError);
});
