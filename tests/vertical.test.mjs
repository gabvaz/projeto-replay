// Vídeo em pé (web/src/player/vertical.ts): que pedaço do vídeo deitado aparece e quais logos vão por cima.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cropFrom, logosFor, TALL_SHARE } from "../web/src/player/vertical.ts";

const logo = (x16, w16) => ({ image_url: `/${x16}`, ratio: 1, x: 0.7, y: 0.03, w: 0.2, x16, y16: 0.03, w16 });

test("o pedaço em pé vai de uma ponta à outra do vídeo deitado", () => {
  assert.ok(Math.abs(TALL_SHARE - 0.3164) < 0.0001, "405 de 1280");
  assert.equal(cropFrom(0), 0);
  assert.ok(Math.abs(cropFrom(1) + TALL_SHARE - 1) < 1e-9);
});

test("logo gravada que já aparece inteira não é repetida; a cortada ou de fora vai por cima", () => {
  const right = logo(0.86, 0.1);
  assert.deepEqual(logosFor(0.5, [right]), [right], "no meio da quadra, a do canto fica de fora");
  assert.deepEqual(logosFor(1, [right]), [], "na ponta direita ela já aparece");
  const middle = logo(0.3, 0.1);
  assert.deepEqual(logosFor(0.5, [middle]), [middle], "cortada na beirada");
});
