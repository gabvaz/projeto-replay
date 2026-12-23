// Horário do jogo no link do grupo (src/game.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { hoursLabel, hoursParam, inHours, parseHours, pickHour } from "../src/game.ts";

test("lê o horário do link e recusa o que não faz sentido", () => {
  assert.deepEqual(parseHours("19-21"), { from: 19, to: 21 });
  assert.deepEqual(parseHours("0-1"), { from: 0, to: 1 });
  assert.deepEqual(parseHours("23-24"), { from: 23, to: 24 });
  for (const bad of [null, undefined, "", "19", "21-19", "19-19", "19-25", "19-21x", "-1-3", "19h-21h", "1e1-12"]) assert.equal(parseHours(bad), null, String(bad));
  assert.equal(hoursParam(parseHours("7-9")), "7-9");
});

test("a hora do fim não entra", () => {
  const h = { from: 19, to: 21 };
  assert.deepEqual([18, 19, 20, 21].map((x) => inHours(x, h)), [false, true, true, false]);
});

test("texto do horário", () => {
  assert.equal(hoursLabel({ from: 19, to: 21 }), "19h às 21h");
  assert.equal(hoursLabel({ from: 22, to: 24 }), "22h à meia-noite");
});

test("tocar nas horas: fora estica, dentro fica só ela", () => {
  const one = { from: 19, to: 20 };
  assert.deepEqual(pickHour(one, 20), { from: 19, to: 21 });
  assert.deepEqual(pickHour(one, 17), { from: 17, to: 20 });
  assert.deepEqual(pickHour({ from: 17, to: 21 }, 18), { from: 18, to: 19 });
  assert.deepEqual(pickHour(one, 19), one);
});
