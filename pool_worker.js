/* Used by audit_c2.js: one slice of the pool through the page's own search. Reports crashes, broken sentences and any difference between the slim manifest and the full records. */
"use strict";
const { parentPort, workerData } = require("worker_threads"), path = require("path"), ROOT = path.join(__dirname, "..");
const M = require(path.join(ROOT, "codex_match.js")), K = require(path.join(ROOT, "build_codex_signals.js")), slim = M.unpack(require(path.join(ROOT, "data", "codex_manifest.js"))), full = K.build(), now = () => Number(process.hrtime.bigint()) / 1e6;
const out = { cards: 0, crashes: [], odd: [], compared: 0, different: [], rows: 0, ms: 0, slowest: 0, slowestCard: "", tested: 0, wrong: [] };
// Eight rules that read only the printed text, never the signals: who pays (P) | which sentences of the shelf the rule is about (S) | what the other card must be (T)
const oracle = r => r.oracle + (r.back ? "\n" + (r.back.oracle || "") : ""), quick = r => /Instant/.test(r.typeLine + (r.back ? r.back.typeLine || "" : "")) || /\bflash\b/i.test(oracle(r)), away = /adventure|plot|warp|discover|foretell|airbend|exile/i;
const PRINTED = [
  { P: /whenever you cast a spell during an opponent's turn/i, S: /count|cast it on their turn/, T: quick },
  { P: /whenever you cast a legendary spell/i, S: /counts/, T: r => /Legendary/.test(r.typeLine) },
  { P: /whenever you cast a (blue|black) spell/i, S: /counts every/, T: (r, m) => r.colors.indexOf(m[1].toLowerCase() === "blue" ? "U" : "B") >= 0 },
  { P: /whenever you cast a multicolored spell/i, S: /counts/, T: r => r.colors.length > 1 },
  { P: /whenever you cast a spell from exile/i, S: /counts spells/, T: r => away.test(oracle(r) + (r.back ? r.back.typeLine : "")) },
  { P: /whenever a player casts [^.]*(they lose|damage to (that player|them))/i, S: /trigger for|is a cheap|counts/, T: () => false },
  { P: /whenever (a|another) creature an opponent controls dies/i, S: /sacrifice/, T: () => false },
  { P: /\bStation\b/, S: /stations for/, T: r => !/ enters tapped/i.test(r.oracle.replace(/\([^)]*\)/g, "")) }
];
const rowsOf = P => [].concat.apply([], Object.keys(P.channels).map(c => { const ch = P.channels[c]; return [].concat.apply([], (ch.views ? Object.keys(ch.views).map(v => ch.views[v]) : [ch]).map(v => v.partners.concat(v.spotlight || []))); }));
slim.forEach((r, i) => {
  if (i % workerData.parts !== workerData.part) return; out.cards++;
  const rec = full.byKey.get(r.key), card = rec.partners ? rec : r;   // hand-picked partners live in the full record, which the page loads with the card
  let P; const t = now(); try { P = M.findCardPartners(card, slim, { views: true, giantKillerRarity: true }); } catch (e) { out.crashes.push(r.name + ": " + e.message); return; }
  const d = now() - t; out.ms += d; if (d > out.slowest) { out.slowest = d; out.slowestCard = r.name; }
  rowsOf(P).forEach(p => { out.rows++; const z = p.reason.split(p.name).join("X").split(p.name.split(" // ")[0]).join("X").split(r.name.split(" // ")[0]).join("X"); if (/undefined|NaN|\bnull\b|\[object|  |\.\.| ,|\{\}/.test(z) || !/[.!?)"”]$/.test(z)) out.odd.push(r.name + " > " + p.name + ": " + p.reason); });
  const mine = oracle(rec); PRINTED.forEach(x => { const m = x.P.exec(mine); if (!m) return; P.channels.fuel_timing.views.feeds_me.partners.forEach(p => { if (!x.S.test(p.reason)) return; out.tested++; if (!x.T(full.byKey.get(p.key), m)) out.wrong.push(r.name + " > " + p.name + ": " + p.reason); }); });
  if (i % 12 === 0 || rec.curated) [{ views: true, giantKillerRarity: true }, { views: true, colors: (r.identity || r.colors || "C") }].forEach(o => { out.compared++; if (JSON.stringify(M.findCardPartners(card, slim, o)) !== JSON.stringify(K.findCardPartners(rec, full.records, o))) out.different.push(r.name); });
});
parentPort.postMessage(out);
