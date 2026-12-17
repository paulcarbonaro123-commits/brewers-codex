#!/usr/bin/env node
/* Brewer's Codex, the curator's tool. Node 18 or newer, no packages.
 *
 *   node curate_codex.js scan TRK 091-136             which cards of a set deserve a hand-written sheet. One card: scan TRK Scotty
 *   node curate_codex.js merge patch.json --dry-run   check a patch and show what it would change
 *   node curate_codex.js merge patch.json             check it, add it to data/curated/<SET>_overrides.json, build again
 *   node curate_codex.js status                       how far every set is.  status TRK  adds a map by collector number
 *
 * A patch has the shape of the files in data/curated: { "cards": { "TRK-068": { "name": ..., "oracleHash": ..., ... } } }. A bare { "TRK-068": { ... } } works too.
 * Nothing is written unless every line of the patch is valid. A patch adds and changes; it never drops a note that it does not name.
 */
"use strict";
const fs = require("fs"), path = require("path"), K = require("./build_codex_signals.js"), M = require("./codex_match.js");
const at = p => path.join(__dirname, p), read = f => { const b = fs.readFileSync(f); return (b[0] === 0xFF && b[1] === 0xFE ? b.toString("utf16le") : b.toString("utf8")).replace(/^﻿/, ""); };   // Windows editors add a mark at the start
const lines = [], say = s => { lines.push(s); process.stdout.write((s === undefined ? "" : s) + "\n"); }, n3 = n => ("00" + n).slice(-3), many = (n, w, p) => n + " " + (n === 1 ? w : p || w + "s"), front = n => n.split(" // ")[0];
const wrap = (text, indent, width) => { const out = []; let l = ""; String(text).split(" ").forEach(w => { if (l && (l + " " + w).length > (width || 118) - indent.length) { out.push(l); l = w; } else l = l ? l + " " + w : w; }); out.push(l); return out.join("\n" + indent); };
process.stdout.on("error", e => { if (e.code === "EPIPE") process.exit(0); throw e; });   // "... | head" closes the pipe early, and that is fine
const clone = x => JSON.parse(JSON.stringify(x)), same = (a, b) => JSON.stringify(a) === JSON.stringify(b), isObj = x => !!x && typeof x === "object" && !Array.isArray(x);

/* ================================================================== */
/* 1. CHECKING A PATCH                                                 */
/* ================================================================== */
// --- codex_schema.json, read by a small validator. A keyword it does not know stops the program, so no rule of the schema is ever skipped in silence.
const KNOWN = ["$defs", "$id", "$ref", "$schema", "additionalProperties", "anyOf", "const", "description", "enum", "items", "maximum", "minLength", "minimum", "oneOf", "pattern", "properties", "required", "title", "type"];
const typeOf = x => x === null ? "null" : Array.isArray(x) ? "array" : typeof x === "number" ? (Number.isInteger(x) ? "integer" : "number") : typeof x, fits = (x, t) => { const k = typeOf(x); return k === t || t === "number" && k === "integer"; };
const show = x => { const s = JSON.stringify(x); return s === undefined ? "nothing" : s.length > 60 ? s.slice(0, 57) + "..." : s; }, BY_BUILD = { curated: 1, source: 1, compiledStatus: 1, flaws: 1, popOffMana: 1, curatedFields: 1, engine: 1 };
function validate(schema, root, x, where, out) {
  const bad = t => out.push({ at: where, text: t });
  Object.keys(schema).forEach(k => { if (KNOWN.indexOf(k) < 0) throw new Error("codex_schema.json uses \"" + k + "\", and curate_codex.js does not know that word."); });
  if (schema.$ref) { validate(schema.$ref.split("/").slice(1).reduce((o, k) => o[k], root), root, x, where, out); return; }
  if (schema.const !== undefined && !same(schema.const, x)) bad("must be " + show(schema.const) + ", found " + show(x));
  if (schema.enum && !schema.enum.some(v => same(v, x))) { const near = typeof x === "string" && closest(x, schema.enum.filter(v => typeof v === "string"))[0]; bad(show(x) + " is not allowed here. " + (near ? "Did you mean " + show(near) + "? " : "") + "It can be " + schema.enum.map(String).join(", ")); return; }
  if (schema.type && ![].concat(schema.type).some(t => fits(x, t))) { bad("must be " + [].concat(schema.type).join(" or ") + ", found " + show(x)); return; }
  if (typeof x === "string") {
    if (schema.minLength && x.trim().length < schema.minLength) bad("is empty");
    if (schema.pattern && !new RegExp(schema.pattern).test(x)) bad(show(x) + (/^\^\[1-9\]\[0-9\]\[0-9\]/.test(schema.pattern) ? " is not a rule number. Write it like 702.184a, with nothing around it" : /\{8\}/.test(schema.pattern) ? " is not a fingerprint. It has 8 characters, 0 to 9 and a to f; node curate_codex.js scan prints it" : " has the wrong form. Expected " + schema.pattern));
  }
  if (typeof x === "number") { if (schema.minimum !== undefined && x < schema.minimum) bad("must be at least " + schema.minimum + ", found " + x); if (schema.maximum !== undefined && x > schema.maximum) bad("must be at most " + schema.maximum + ", found " + x); }
  if (Array.isArray(x) && schema.items) x.forEach((v, i) => validate(schema.items, root, v, where + "[" + i + "]", out));
  if (isObj(x)) {
    const P = schema.properties || {};
    Object.keys(x).forEach(k => {
      const p = where + (where && k.indexOf(".") < 0 ? "." : "") + k;
      if (P[k]) validate(P[k], root, x[k], p, out); else if (isObj(schema.additionalProperties)) validate(schema.additionalProperties, root, x[k], p, out);
      else if (schema.additionalProperties === false) out.push({ at: p, text: BY_BUILD[k] ? "is set by the build. Leave it out" : "is no known field. " + (closest(k, Object.keys(P))[0] ? "Did you mean \"" + closest(k, Object.keys(P))[0] + "\"? " : "") + "Known here: " + Object.keys(P).join(", ") });
    });
    (schema.required || []).forEach(k => { if (x[k] === undefined) out.push({ at: where, text: "\"" + k + "\" is missing" }); });
  }
  if (schema.anyOf) {
    const tries = schema.anyOf.map(s => { const o = []; validate(s, root, x, where, o); return o; }); if (tries.some(o => !o.length)) return;
    const bare = schema.anyOf.every(s => Object.keys(s).length === 1 && s.required), typed = schema.anyOf.findIndex(s => s.type && fits(x, s.type));
    if (bare) bad("needs " + schema.anyOf.map(s => s.required.map(k => "\"" + k + "\"").join(" and ")).join(", or ")); else if (typed >= 0) tries[typed].forEach(e => out.push(e)); else tries[0].forEach(e => out.push(e));
  }
}
// --- names that are nearly right
function distance(a, b) { let p = Array.from({ length: b.length + 1 }, (x, i) => i); for (let i = 1; i <= a.length; i++) { const q = [i]; for (let j = 1; j <= b.length; j++) q[j] = Math.min(p[j] + 1, q[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); p = q; } return p[b.length]; }
function closest(x, list) {
  const bare = s => s.toLowerCase().normalize("NFD").replace(/[^a-z0-9]+/g, ""), w = bare(x); if (!w) return [];
  return list.map(n => { const b = bare(n), halves = n.split(" // ").map(bare); return [n, b === w || halves.indexOf(w) >= 0 ? 0 : b.indexOf(w) === 0 ? 1 : w.length > 4 && b.indexOf(w) > 0 ? 2 : Math.abs(b.length - w.length) > 6 ? 99 : 3 + distance(w, b)]; }).filter(y => y[1] <= 3 + Math.max(2, w.length * 0.3)).sort((a, b) => a[1] - b[1] || a[0].length - b[0].length || (a[0] < b[0] ? -1 : 1)).slice(0, 2).map(y => y[0]);
}
// --- rule numbers: they must exist in the rulebook, not only look like one
const ORDER = "abcdefghijkmnpqrstuvwxyz", place = l => l === "aa" ? 24 : ORDER.indexOf(l);
function ruleProblem(r, index) {
  const m = /^(\d{3})\.(\d+)([a-z]*)$/.exec(r); if (!m) return null;   // the schema has said so already
  const of = "the rulebook of " + index.effective, chapter = index.rules[m[1]]; if (!chapter) return "does not exist: " + of + " has no section " + m[1]; if (chapter === "*") return null;
  const list = chapter.split(" "), t = list[+m[2] - 1]; if (!t) return "does not exist: section " + m[1] + " ends at " + m[1] + "." + list.length + " in " + of; if (!m[3]) return null;
  const last = t.replace(/\d/g, ""); return !last ? "does not exist: " + m[1] + "." + m[2] + " has no lettered parts in " + of : place(m[3]) > place(last) ? "does not exist: " + m[1] + "." + m[2] + " goes from a to " + last + " in " + of : null;
}
const VIEWS = { fuel_timing: ["feeds_me", "i_feed_it"], bottleneck_rescue: ["fixes_me", "i_fix_it"], loophole_key: ["key_to_me", "i_am_the_key"], shared_fuel_squad: ["co_pilot"] };
const LISTS = [["clauses"], ["techAndTraps"], ["telemetry", "archetypeLanes"], ["telemetry", "turnPlan"], ["telemetry", "modes"], ["bottlenecks", "survivalRisks"], ["bottlenecks", "combatBlockers"], ["bottlenecks", "tempoLag"], ["bottlenecks", "resourceTaxes"], ["bottlenecks", "extraHazards"], ["signals", "offers"], ["signals", "wants"], ["signals", "squad", "engines"], ["partners", "pin"], ["partners", "avoid"]];
const dig = (o, p) => p.reduce((x, k) => x ? x[k] : undefined, o), idOf = (list, x) => K.LIST_ID[list](x), hit = (list, have, x) => have.findIndex(y => idOf(list, y) === idOf(list, x) || list === "techAndTraps" && x.title && y.title === x.title);

function readPatch(file) {
  const text = read(file); let d; try { d = JSON.parse(text); } catch (e) { const p = /position (\d+)/.exec(e.message), l = p ? text.slice(0, +p[1]).split("\n") : null; return { problems: [{ at: "", text: "is not valid JSON" + (l ? ", line " + l.length + ", column " + (l[l.length - 1].length + 1) : "") + ". " + e.message.replace(/ in JSON at position.*/, "").replace(/ \(line.*/, "") + ". Often a comma is missing, or one is left over before a closing bracket" }] }; }
  if (!isObj(d)) return { problems: [{ at: "", text: "must be an object with card keys" }] };
  const keys = Object.keys(d); if (d.cards === undefined && keys.length && keys.every(k => /^[A-Za-z0-9]+-\S/.test(k) && isObj(d[k]))) d = { cards: d };
  if (d.spec === undefined) d.spec = K.SPEC; if (d.layer === undefined) d.layer = "curated";
  const problems = []; if (!isObj(d.cards) || !Object.keys(d.cards).length) problems.push({ at: "cards", text: "there is no card in this patch" });
  else Object.keys(d.cards).forEach(k => { if (text.split(new RegExp(JSON.stringify(k).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*:")).length > 2) problems.push({ at: k, text: "is in the patch twice. The first entry would be lost" }); });
  return { data: d, problems: problems };
}
// Everything the schema can't know: do the card, the names, the lines and the rule numbers exist, and does the note belong to this card?
function checkPatch(d, codex, schema, index) {
  const out = [], cards = {}; validate(schema.$defs.overrideFile, schema, d, "", out); out.forEach(e => { e.at = e.at.replace(/^cards\./, "").replace(/^([A-Za-z0-9]+-[^.\s]+)\./, "$1 "); });
  const names = {}, list = []; codex.records.forEach(r => { names[r.name] = r; list.push(r.name); }); const lanes = {}; Object.keys(K.LANE_TITLES).concat(Object.keys(K.laneTitles(codex))).forEach(l => { lanes[l] = 1; });
  const hint = n => { const c = closest(n, list); return c.length ? ". Did you mean " + c.map(x => "\"" + x + "\" (" + names[x].key + ")").join(" or ") + "?" : ""; };
  Object.keys(isObj(d.cards) ? d.cards : {}).forEach(k => {
    const e = d.cards[k], bad = (p, t) => out.push({ at: k + (p ? " " + p : ""), text: t }); if (!isObj(e)) return;
    const rec = M.findKey(codex.records, k), named = typeof e.name === "string" ? names[e.name] : null;
    if (!rec) { bad("", "is no card of the pool" + (named ? ". " + e.name + " is " + named.key : typeof e.name === "string" ? hint(e.name) : "")); return; }
    if (typeof e.name === "string" && e.name !== rec.name) { bad("name", "\"" + e.name + "\" is not the name of " + rec.key + ". That card is " + rec.name + (named ? ", and " + e.name + " is " + named.key : "")); return; }
    if (typeof d.set === "string" && d.set !== rec.set) bad("", "belongs to " + rec.set + ", and the patch says it is for " + d.set);
    if (cards[rec.key]) bad("", "is the same card as another entry of this patch, " + rec.key); cards[rec.key] = e;
    const now = K.hash(rec.oracle); if (/^[0-9a-f]{8}$/.test(e.oracleHash) && e.oracleHash !== now) bad("oracleHash", "\"" + e.oracleHash + "\" is not the fingerprint of the printed text, which is \"" + now + "\". The note was written for another text. Read the card again with: node curate_codex.js scan " + rec.set + " " + (numberedSet(codex.records.filter(r => r.set === rec.set)) ? n3(rec.number) : "\"" + front(rec.name) + "\""));
    const auto = codex.generated.get(rec.key) || rec, texts = [], cites = [];
    (function walk(x, p) { if (typeof x === "string") { if (/(^|\.)rules\[\d+\]$/.test(p)) cites.push([p, x]); else if (p !== "oracleHash") texts.push([p, x]); } else if (Array.isArray(x)) x.forEach((v, i) => walk(v, p + "[" + i + "]")); else if (isObj(x)) Object.keys(x).forEach(q => walk(x[q], p ? p + "." + q : q)); })(e, "");
    cites.forEach(c => { const t = ruleProblem(c[1], index); if (t) bad(c[0], "rule " + c[1] + " " + t); });
    texts.forEach(t => { if (/\b(?:TODO|TBD|FIXME|XXX)\b/.test(t[1])) bad(t[0], "is not finished: " + show(t[1])); (t[1].match(/\{[^{}]*\}/g) || []).forEach(s => { if (!/^\{(?:\d+|[WUBRGCXTQSE]|[WUBRGC2]\/[WUBRGP])\}$/.test(s)) bad(t[0], s + " is no mana symbol"); }); });
    const marked = (p, x) => codex.inputs.overrides.some(o => Object.keys(o.data.cards).some(q => M.findKey(codex.records, q) === rec && (dig(o.data.cards[q], p) || []).some(y => y.remove && idOf(p[p.length - 1], y) === idOf(p[p.length - 1], x))));   // taken out by an earlier merge
    LISTS.forEach(p => { const L = p[p.length - 1], items = dig(e, p), seen = {}; if (!Array.isArray(items)) return; const where = p.join("."), have = dig(rec, p) || [];
      items.forEach((x, i) => { if (!isObj(x)) return; const id = idOf(L, x), w = where + "[" + i + "]"; if (seen[id]) bad(w, "is in the list twice: " + id.replace("|", " ").trim()); seen[id] = true; if (x.remove && hit(L, have, x) < 0 && !marked(p, x)) bad(w, "asks to remove something the card does not have: " + id.replace("|", " ").trim()); }); });
    const lineOf = (n, face) => auto.clauses.some(c => c.abIndex === n && (!face || (c.face || "front") === face)), range = many(auto.clauses.length, "line") + (auto.clauses.length ? ", #" + auto.clauses.map(c => c.abIndex).filter((n, i, a) => a.indexOf(n) === i).join(", #") : "");
    (Array.isArray(e.clauses) ? e.clauses : []).forEach((c, i) => { if (isObj(c) && Number.isInteger(c.abIndex) && !lineOf(c.abIndex, c.face)) bad("clauses[" + i + "].abIndex", "there is no line #" + c.abIndex + (c.face ? " on the " + c.face : "") + ". The card has " + range); });
    ["offers", "wants"].forEach(s => (dig(e, ["signals", s]) || []).forEach((x, i) => { if (isObj(x) && Number.isInteger(x.src) && !lineOf(x.src, x.face)) bad("signals." + s + "[" + i + "].src", "there is no line #" + x.src + ". The card has " + range); }));
    const ids = (auto.techAndTraps || []).map(x => x.id).filter(Boolean); (Array.isArray(e.techAndTraps) ? e.techAndTraps : []).forEach((x, i) => { if (isObj(x) && typeof x.replaces === "string" && ids.indexOf(x.replaces) < 0) bad("techAndTraps[" + i + "].replaces", "there is no automatic note called \"" + x.replaces + "\". " + (ids.length ? "The card has " + ids.join(", ") : "The card has none")); });
    const tier = dig(e, ["telemetry", "ceilingTier"]) !== undefined ? e.telemetry.ceilingTier : rec.telemetry.ceilingTier;
    (dig(e, ["telemetry", "archetypeLanes"]) || []).forEach((l, i) => { if (!isObj(l) || typeof l.laneId !== "string") return; const w = "telemetry.archetypeLanes[" + i + "]", tribe = /^tribal:(.+)$/.exec(l.laneId);
      if (!lanes[l.laneId] && !(tribe && codex.records.some(r => (r.sub || []).indexOf(tribe[1]) >= 0))) bad(w + ".laneId", "\"" + l.laneId + "\" is no lane." + (closest(l.laneId, Object.keys(lanes))[0] ? " Did you mean \"" + closest(l.laneId, Object.keys(lanes))[0] + "\"?" : "") + " Lanes are " + Object.keys(lanes).filter(x => x.indexOf("tribal:") < 0).sort().join(", ") + ", and tribal:<creature type>");
      if (l.seat === "hero" && tier <= 1) bad(w + ".seat", "a card of ceiling tier " + tier + " can't be a hero. Raise telemetry.ceilingTier with a ceilingReason, or choose another seat"); });
    const pins = Array.isArray(dig(e, ["partners", "pin"])) ? e.partners.pin : [], avoid = Array.isArray(dig(e, ["partners", "avoid"])) ? e.partners.avoid : [], flags = {}; [].concat.apply([], Object.keys(rec.bottlenecks).map(b => rec.bottlenecks[b])).concat([].concat.apply([], Object.keys(isObj(e.bottlenecks) ? e.bottlenecks : {}).map(b => e.bottlenecks[b]))).forEach(x => { if (isObj(x) && !x.remove) flags[x.flag] = 1; });
    [["pin", pins], ["avoid", avoid]].forEach(g => g[1].forEach((p, i) => { if (!isObj(p) || typeof p.name !== "string") return; const w = "partners." + g[0] + "[" + i + "]";
      if (p.name === rec.name || names[p.name] === rec) bad(w + ".name", "a card can't be its own " + (g[0] === "pin" ? "partner" : "trap")); else if (!names[p.name]) bad(w + ".name", "\"" + p.name + "\" is no card of the pool" + hint(p.name)); }));
    pins.forEach((p, i) => { if (!isObj(p) || p.remove) return; const w = "partners.pin[" + i + "]", v = VIEWS[p.channel]; if (v && p.direction && v.indexOf(p.direction) < 0) bad(w + ".direction", "\"" + p.direction + "\" does not belong to " + p.channel + ", which has " + v.join(" and "));
      if (v && v.length > 1 && !p.direction) bad(w + ".direction", "is missing. " + p.channel + " has two sides: " + v.join(" and ")); if (p.flaw && !flags[p.flaw]) bad(w + ".flaw", "the card has no bottleneck \"" + p.flaw + "\". It has " + Object.keys(flags).join(", "));
      const others = (dig(rec, ["partners", "avoid"]) || []).concat(avoid.filter(isObj)).filter(a => a.name === p.name && !avoid.some(x => isObj(x) && x.name === p.name && x.remove)); if (others.length) bad(w + ".name", "\"" + p.name + "\" is listed as a trap of the same card"); });
  });
  return { problems: out, cards: cards };
}

/* ================================================================== */
/* 2. MERGING                                                          */
/* ================================================================== */
// the fields of every object in the order of the schema, partners by channel and score, cards by collector number: the same notes always give the same file
function tidy(x, s, root) {
  if (s && s.$ref) return tidy(x, s.$ref.split("/").slice(1).reduce((o, k) => o[k], root), root);
  if (Array.isArray(x)) return x.map(v => tidy(v, s && s.items, root)); if (!isObj(x)) return x;
  const open = s && s.anyOf && !s.properties ? s.anyOf.find(a => a.properties) || s : s || {}, P = open.properties || {}, o = {};
  Object.keys(P).filter(k => x[k] !== undefined).concat(Object.keys(x).filter(k => !P[k])).forEach(k => { o[k] = tidy(x[k], P[k] || (isObj(open.additionalProperties) ? open.additionalProperties : null), root); }); return o;
}
const CH = Object.keys(VIEWS), byKey = codex => (a, b) => { const x = codex.byKey.get(a), y = codex.byKey.get(b); return ((x && x.number) || 9999) - ((y && y.number) || 9999) || (a < b ? -1 : a > b ? 1 : 0); };
function fileText(data, codex, schema) {
  const d = tidy(Object.assign({}, data, { cards: {} }), schema.$defs.overrideFile, schema); Object.keys(data.cards).sort(byKey(codex)).forEach(k => { const c = d.cards[k] = tidy(data.cards[k], schema.$defs.curatedCard, schema); if (c.partners && c.partners.pin) c.partners.pin = c.partners.pin.map((p, i) => [p, i]).sort((a, b) => CH.indexOf(a[0].channel) - CH.indexOf(b[0].channel) || (b[0].score || 95) - (a[0].score || 95) || (a[0].name < b[0].name ? -1 : a[0].name > b[0].name ? 1 : a[1] - b[1])).map(y => y[0]); });
  return JSON.stringify(d, null, 2) + "\n";
}
// Adds a patch to the entry that is there. Lists are matched item by item, as the build does it. below: the card without this file, to know whether "remove" must stay as a mark
function combine(old, patch, below) {
  const out = clone(old || {});
  (function walk(o, p, under) {
    Object.keys(p).forEach(k => {
      const v = p[k];
      if (Array.isArray(v) && K.LIST_ID[k] && v.every(isObj)) {
        const L = o[k] = Array.isArray(o[k]) ? o[k] : [];
        v.forEach(x => { const i = hit(k, L, x), there = under && Array.isArray(under[k]) && hit(k, under[k], x) >= 0;
          if (x.remove) { if (i >= 0) L.splice(i, 1); if (there) L.push(clone(x)); return; }
          if (i < 0) L.push(clone(x)); else { const m = Object.assign({}, L[i], clone(x)); if (!x.remove) delete m.remove; L[i] = m; } });
        if (!L.length) delete o[k];
      } else if (isObj(v)) { if (!isObj(o[k])) o[k] = {}; walk(o[k], v, under ? under[k] : null); if (!Object.keys(o[k]).length) delete o[k]; } else o[k] = clone(v);
    });
  })(out, patch, below); return out;
}
// what changed, in words
const WHAT = { clauses: ["note on a line", "notes on single lines"], techAndTraps: ["rules note", "rules notes"], archetypeLanes: ["seat", "seats"], turnPlan: ["turn step", "turn steps"], modes: ["mode", "modes"], bottlenecks: ["bottleneck note", "bottleneck notes"], offers: ["signal", "signals"], wants: ["signal", "signals"], engines: ["engine", "engines"], pin: ["partner", "partners"], avoid: ["near-miss trap", "near-miss traps"] };
const label = (L, x) => L === "clauses" ? "line #" + x.abIndex : L === "pin" ? "partner " + x.name + " (" + x.channel + (x.score ? ", " + x.score : "") + ")" : L === "avoid" ? "near-miss trap " + x.name : L === "techAndTraps" ? ({ loophole: "loophole", hidden_mode: "hidden mode", nonbo_trap: "trap" }[x.kind] || "note") + " \"" + (x.title || x.replaces) + "\"" : L === "turnPlan" ? "turn step \"" + x.step + "\"" : L === "archetypeLanes" ? "seat in " + x.laneId + (x.seat ? ": " + x.seat : "") : (x.flag || x.kind || x.id || x.label || "item") + (x.severity ? " (" + x.severity + ")" : "");
function differences(a, b) {
  const D = { added: [], changed: [], removed: [] }; LISTS.forEach(p => { const L = p[p.length - 1], x = dig(a, p) || [], y = dig(b, p) || [];
    y.forEach(v => { const i = hit(L, x, v); if (v.remove) { if (i < 0 || !x[i].remove) D.removed.push(label(L, v)); } else if (i < 0) D.added.push(label(L, v)); else if (!same(tidy(x[i]), tidy(v)) && !same(sorted(x[i]), sorted(v))) D.changed.push(label(L, v) + ": " + Object.keys(Object.assign({}, x[i], v)).filter(k => !same(x[i][k], v[k])).map(k => k + " was " + show(x[i][k])).join(", ")); }); x.forEach(v => { if (hit(L, y, v) < 0) D.removed.push(label(L, v)); }); });
  (function plain(x, y, p) { Object.keys(Object.assign({}, x, y)).forEach(k => { const u = (x || {})[k], v = (y || {})[k], w = p ? p + "." + k : k; if (K.LIST_ID[k] || same(u, v) || u === undefined && (w === "name" || w === "oracleHash")) return; if (isObj(u) || isObj(v)) plain(u, v, w); else if (u === undefined) D.added.push(w + ": " + show(v)); else if (v === undefined) D.removed.push(w); else D.changed.push(w + " was " + show(u)); }); })(a, b, ""); return D;
}
const sorted = o => Object.keys(o).sort().reduce((r, k) => { r[k] = o[k]; return r; }, {});
const tally = e => { const n = {}; LISTS.forEach(p => { const c = (dig(e, p) || []).length, L = p[0] === "bottlenecks" ? "bottlenecks" : p[p.length - 1], w = WHAT[L]; if (c) n[w[1]] = { n: (n[w[1]] ? n[w[1]].n : 0) + c, w: w }; }); return Object.keys(n).map(k => many(n[k].n, n[k].w[0], n[k].w[1])).join(", "); };
// whole file or nothing: written next to it first, then swapped in
function swap(file, text) { const t = file + ".new"; fs.writeFileSync(t, text); fs.renameSync(t, file); }

function merge(file, dry) {
  if (!file || !fs.existsSync(file)) { say(file ? "There is no file " + file + "." : "Which patch? Example: node curate_codex.js merge patch.json --dry-run"); return 2; }
  const schema = JSON.parse(read(at("codex_schema.json"))), index = JSON.parse(read(at("data/rules_index.json"))), P = readPatch(file), codex = P.data ? K.build() : null, C = P.data ? checkPatch(P.data, codex, schema, index) : { problems: [], cards: {} }, problems = P.problems.concat(C.problems);
  const refuse = list => { say("REFUSED   " + path.basename(file) + " has " + many(list.length, "problem") + ". Nothing was written."); say(); list.forEach(e => say("  " + wrap((e.at || path.basename(file)) + ": " + e.text + ".", "      ").replace(/([.?!])\.$/, "$1"))); return 1; };
  if (problems.length) return refuse(problems);
  // one file for each set; the seed file and the files of other sets are only read
  const inputs = codex.inputs, files = {}; Object.keys(C.cards).forEach(k => { const s = codex.byKey.get(k).set; (files[s] = files[s] || []).push(k); });
  const next = inputs.overrides.map(o => ({ file: o.file, data: o.data })), writes = [], report = []; let news = 0, touched = 0;
  Object.keys(files).sort().forEach(s => {
    const name = s + "_overrides.json", f = at("data/curated/" + name), i = next.findIndex(o => o.file === name), was = i >= 0 ? next[i].data : null, data = was ? clone(was) : { spec: K.SPEC, layer: "curated", set: s, about: "Hand-written notes for " + s + ". Entries here win over seed_overrides.json and over the automatic layer. Add to them with: node curate_codex.js merge patch.json", cards: {} };
    if (Object.keys(files).length === 1) ["about", "author", "authoredOn"].forEach(h => { if (P.data[h]) data[h] = P.data[h]; });
    files[s].sort(byKey(codex)).forEach(k => {
      const below = clone(codex.generated.get(k) || codex.byKey.get(k)); inputs.overrides.forEach(o => { if (o.file !== name && o.data.cards[k]) K.mergeCurated(below, o.data.cards[k]); });
      const spell = was ? Object.keys(was.cards).find(q => M.findKey(codex.records, q) === codex.byKey.get(k)) : null, old = spell ? was.cards[spell] : null; if (spell && spell !== k) delete data.cards[spell];   // an entry under another spelling of the key moves to the real one
      const e = data.cards[k] = combine(old, C.cards[k], below), D = differences(old || {}, e), earlier = inputs.overrides.some(o => o.file !== name && o.data.cards[k]), fresh = !old && !earlier; if (fresh) news++; if (D.added.length + D.changed.length + D.removed.length) touched++; report.push({ key: k, e: e, D: D, fresh: fresh, old: old });
    });
    const text = fileText(data, codex, schema), before = fs.existsSync(f) ? read(f) : null; if (before !== text) writes.push({ file: f, text: text, before: before }); const entry = { file: name, data: JSON.parse(text) }; if (i >= 0) next[i] = entry; else next.push(entry);
  });
  next.sort((a, b) => (a.file === "seed_overrides.json" ? -1 : b.file === "seed_overrides.json" ? 1 : a.file < b.file ? -1 : 1));
  // the finished cards, built in memory: if the result is not sound, the patch is refused as well
  const after = K.build({ overrides: next }), late = after.problems.filter(p => p.level === "error").map(p => ({ at: p.key, text: p.text.replace(/\.$/, "") })), known = codex.problems.map(p => p.key + p.text), fresh2 = late.filter(p => known.indexOf(p.at + p.text + ".") < 0);
  Object.keys(C.cards).forEach(k => { const o = []; validate(schema.$defs.card, schema, after.byKey.get(k), "", o); o.forEach(e => fresh2.push({ at: k + " " + e.at, text: e.text + " (in the finished card)" })); }); if (fresh2.length) return refuse(fresh2);
  say((dry ? "DRY RUN   " : "MERGE   ") + path.basename(file) + ": " + many(report.length, "card") + ", " + many(news, "new sheet") + ", " + touched + " changed in all."); say();
  report.forEach(r => {
    const c = after.byKey.get(r.key), b = codex.byKey.get(r.key), D = r.D, quiet = !D.added.length && !D.changed.length && !D.removed.length; say("  " + r.key + "  " + c.name + "  " + (r.fresh ? "NEW SHEET" : quiet ? "no change" : r.old ? "changed" : "added to a sheet from another file") + "  tier " + c.telemetry.ceilingTier + (c.telemetry.ceilingTier !== b.telemetry.ceilingTier ? " (was " + b.telemetry.ceilingTier + ")" : ""));
    if (r.fresh) { say("      " + tally(r.e)); const p = dig(r.e, ["partners", "pin"]) || []; if (p.length) say("      " + wrap("partners: " + p.map(x => front(x.name)).join("; "), "      ")); }
    else [["+", D.added], ["~", D.changed], ["-", D.removed]].forEach(g => g[1].forEach(t => say("      " + g[0] + " " + wrap(t, "        "))));
    const loose = (C.cards[r.key].techAndTraps || []).filter(x => x.title && !x.remove && !(x.rules || []).length).map(x => "\"" + x.title + "\""); if (loose.length) say("      " + wrap("worth a look, no rule number given: " + loose.join("; "), "      "));
  }); say();
  if (dry) { say("Everything is valid. Nothing was written. Run it again without --dry-run to add it."); return 0; }
  if (!writes.length) { say("All of this is in the files already. Nothing to write."); return 0; }
  let made; try { writes.forEach(w => swap(w.file, w.text)); made = K.writeFiles(after); }
  catch (e) {   // a full disk or a locked file: put the notes back as they were, then the generated files
    writes.forEach(w => { try { if (w.before === null) { if (fs.existsSync(w.file)) fs.unlinkSync(w.file); } else if (read(w.file) !== w.before) swap(w.file, w.before); if (fs.existsSync(w.file + ".new")) fs.unlinkSync(w.file + ".new"); } catch (e2) { say("Could not restore " + w.file + ": " + e2.message); } }); try { K.writeFiles(codex); } catch (e2) { /* the next build repairs the generated files */ }
    say("FAILED   A file could not be written: " + e.message); say("Your notes are as they were before. Fix the cause, then run: node build_codex_signals.js"); return 1;
  }
  const rel = f => path.relative(__dirname, f).split(path.sep).join("/"); say("Curated cards: " + codex.merge.cards.length + " before, " + after.merge.cards.length + " now. Files that changed, and that go to GitHub:"); writes.map(w => w.file).concat(made.changed).forEach(f => say("  " + rel(f))); return 0;
}

/* ================================================================== */
/* 3. SCAN                                                             */
/* ================================================================== */
// Wording that tends to hide a trick or a trap. Reminder text does not count. The number is where to start reading in the rulebook.
const TWISTS = [
  [/\b(?:enters?|enter) as a copy\b|becomes? a copy\b|\bcopy of\b/, "copies", "707.2"], [/\bif you would\b|\bif [^.]{0,60} would\b(?! be put into your graveyard)/, "replaces an event", "614.1"], [/hasn't been chosen/, "modes run out", "700.2"], [/\b(?:lose|win)s? the game\b/, "ends the game", "104.3e"], [/extra turn/, "extra turn", "500.7"], [/additional combat|extra combat/, "extra combat", "500.8"],
  [/gains? control of|exchange control/, "control changes hands", "110.2"], [/counter target (?:activated|triggered)/, "counters an ability", "113.7a"], [/cards? in your graveyard (?:has|have)|cast (?:that|this|the|a|an|target|cards?|spells?|it|them|one|up)[^.]{0,60}from (?:your|a|their) graveyard/, "casts from the graveyard", "601.3"], [/(?:cast|play) (?:that|the|those|them|it|cards?|one|a|an|spells?|lands?)[^.]{0,80}(?:from (?:exile|the top)|as long as (?:it|they) remains? exiled|exiled)/, "plays from exile or the library", "601.3"],
  [/without paying/, "casts for free", "118.9"], [/exile (?:target|up to|another|it|that)[^.]{0,80}\. (?:then )?return (?:that|it|those|the exiled)/, "leaves and comes back as a new object", "400.7"], [/until [^.]{0,30} leaves the battlefield/, "exile with a string attached", "610.3"], [/base power and toughness|loses all (?:other )?abilities/, "layers", "613.1"], [/remove (?:\w+ )+counters? from/, "spends counters", "122.1"], [/as though/, "bends a timing or combat rule", "101.2"],
  [/triggers an additional time|twice that many|double the/, "doubles", "616.1"], [/as long as (?:this|~|it|equipped)[^.]{0,40} isn't a creature/, "changes what it is", "722.2b"], [/can't be countered|split second/, "can't be answered on the stack", "101.2"], [/whenever [^.]{0,40} becomes? tapped/, "cares about tapping", "603.2e"], [/look at the top[^.]{0,40} exile (?:it|them) face down|exiles? it face down/, "hidden cards in exile", "406.3"], [/skips? (?:your|their|that|the next)/, "skips a step", "614.10"], [/persist|undying/, "comes back once", "702.79a"]
];
function twistsOf(r) { const t = ((r.oracle || "") + "\n" + ((r.back || {}).oracle || "")).toLowerCase().replace(/\([^()]*\)/g, "").split(front(r.name).toLowerCase()).join("this"); return TWISTS.filter(w => w[0].test(t)).map(w => w[1] + " (" + w[2] + ")"); }
const numberedSet = list => list.length > 0 && list.filter(r => r.number).length > list.length / 2;
function part(codex, set, range) {
  const all = codex.records.filter(r => r.set === set), numbered = numberedSet(all); all.sort((a, b) => numbered && (a.number || 9999) - (b.number || 9999) || (a.key < b.key ? -1 : 1));
  if (!range) return { list: all, numbered: numbered, all: all }; const runs = range.split(",").map(x => /^\s*#?(\d+)(?:\s*(?:-|–|\s)\s*#?(\d+))?\s*$/.exec(x));   // "2-24,195-210": each color of Reality Fracture stands in two places
  if (!runs.every(Boolean)) { const list = all.filter(r => r.name.toLowerCase().indexOf(range.toLowerCase()) >= 0); return list.length ? { list: list, numbered: numbered, all: all } : { error: "\"" + range + "\" is no range and no part of a card name of " + set + ". Write a range like 046-090, one number, or a name" }; }
  const spans = runs.map(m => [+m[1], +(m[2] || m[1])]); return { list: all.filter((r, i) => spans.some(([a, b]) => { const n = numbered ? r.number : i + 1; return n >= a && n <= b; })), numbered: numbered, all: all };
}
function scan(set, range) {
  const codex = K.build(), sets = {}; codex.records.forEach(r => { sets[r.set] = (sets[r.set] || 0) + 1; }); set = String(set || "").toUpperCase();
  if (!sets[set]) { say((set ? "There is no set " + set + ". " : "Which set? Example: node curate_codex.js scan TRK 046-090. ") + "Sets: " + Object.keys(sets).sort().join(" ")); return 2; }
  const S = part(codex, set, range); if (S.error) { say(S.error + "."); return 2; } if (!S.list.length) { say(set + (S.numbered ? " has the numbers " + n3(S.all[0].number) + " to " + n3(S.all[S.all.length - 1].number) : " has " + S.all.length + " cards") + ". Nothing is in " + range + "."); return 2; }
  const auto = r => codex.generated.get(r.key) || r, tier = r => auto(r).telemetry.ceilingTier, tag = (r, i) => S.numbered && r.number ? "#" + n3(r.number) : "#" + n3(S.all.indexOf(r) + 1);
  const engines = S.list.filter(r => tier(r) >= 2), odd = S.list.filter(r => tier(r) < 2 && twistsOf(r).length), plain = S.list.filter(r => tier(r) < 2 && !twistsOf(r).length);
  const partners = r => { const F = M.findCardPartners(r, codex.records, { giantKillerRarity: true, limit: 3 }); return K.CHANNELS.map(c => { const p = F.channels[c].partners, s = F.channels[c].spotlight || []; return { c: { fuel_timing: "fuel", bottleneck_rescue: "rescue", loophole_key: "loophole", shared_fuel_squad: "squad" }[c], n: F.channels[c].matched, t: p.slice(0, 2).map(x => front(x.name) + " " + x.score + (x.curated ? "*" : "")).concat(s.slice(0, 1).map(x => front(x.name) + " " + x.score + (x.curated ? "*" : "") + " (" + x.rarity + ")")) }; }).filter(x => x.t.length); };
  const head = r => tag(r) + "  " + r.name + (r.cost ? "  " + r.cost : "") + "  " + r.rarity + "  " + r.typeLine + (r.back && r.back.typeLine ? " // " + r.back.typeLine : "") + (r.pt ? "  " + r.pt.join("/") : ""), text = r => (r.oracle || "(no rules text)") + (r.back && r.back.oracle ? "\n// " + r.back.name + (r.back.cost ? " " + r.back.cost : "") + "\n" + r.back.oracle : "");
  const seats = r => auto(r).telemetry.archetypeLanes.map(l => l.seat + " in " + l.laneId).join(", ") || "none", mark = r => r.curated ? "CURATED: " + (tally(written(codex, r.key)) || "hand-written") : "not curated";
  const start = r => say("      patch:    " + JSON.stringify(r.key) + ": { \"name\": " + JSON.stringify(r.name) + ", \"oracleHash\": \"" + K.hash(r.oracle) + "\" }");   // the first line of an entry, ready to copy
  const full = r => { const A = auto(r), tw = twistsOf(r), ids = A.techAndTraps.map(x => x.id).filter(Boolean); say(); say(head(r)); say("      tier " + tier(r) + (r.telemetry.ceilingTier !== tier(r) ? ", " + r.telemetry.ceilingTier + " by hand" : "") + ", " + mark(r) + ". " + wrap(A.telemetry.ceilingReason, "      ")); text(r).split("\n").forEach(l => say("      | " + wrap(l, "      |   ")));
    if (tw.length) say("      look at:  " + wrap(tw.join(", "), "                ")); say("      lines:    " + wrap(A.clauses.map(c => "#" + c.abIndex + (c.face ? " back" : "") + " " + c.kind).join(", ") || "none", "                ")); say("      seats:    " + wrap(seats(r), "                ")); partners(r).forEach(p => say("      " + (p.c + ":").padEnd(10) + wrap(p.t.join(", ") + "  of " + p.n, "                ")));
    if (ids.length) say("      automatic notes: " + ids.join(", ")); start(r); };
  say("SCAN   " + set + (range ? " " + range : "") + ": " + many(S.list.length, "card") + ". " + engines.length + " of tier 2 or 3, " + odd.length + " of tier 0 or 1 with unusual rules wording, " + plain.length + " that stand as they are. " + S.list.filter(r => r.curated).length + " curated."); if (!S.numbered) say(wrap("data/collector_numbers.json does not cover " + set + ", so the cards are counted in the order of their names.", ""));
  say("Tiers and seats are the automatic ones. Partners are commons and uncommons first, then the best rare or mythic; * marks a hand-picked one.");
  const titled = (t, list, f) => { if (!list.length) return; say(); say("=".repeat(100)); say(t); say("=".repeat(100)); list.forEach(f); };
  titled("BUILD-AROUNDS   ceiling tier 2 or 3. These merit a hand-written sheet when they have more to say than the automatic one.", engines, full);
  titled("RULES TWISTS   ceiling tier 0 or 1, with wording that can hide a loophole or a trap.", odd, full);
  titled("STANDING   ceiling tier 0 or 1, one effect or a plain body. The automatic sheet is enough.", plain, S.list.length < 4 ? full : r => { say(); say(head(r)); say("      tier " + tier(r) + ", " + mark(r) + ". Seats: " + seats(r) + "."); say("      | " + wrap(text(r).replace(/\n/g, " / "), "      |   ")); say("      partners: " + wrap(partners(r).map(p => p.c + " " + p.t[0]).join(", ") || "none", "                ")); start(r); });
  return 0;
}
// the hand-written values of a card, from all files together
function written(codex, key) { let e = null; codex.inputs.overrides.forEach(o => { const c = o.data.cards || {}; Object.keys(c).forEach(k => { const r = codex.byKey.get(k); if (r && r.key === key) e = e ? combine(e, c[k], null) : clone(c[k]); }); }); return e || {}; }

/* ================================================================== */
/* 4. STATUS                                                           */
/* ================================================================== */
function status(set) {
  const codex = K.build(), by = {}; codex.records.forEach(r => { (by[r.set] = by[r.set] || []).push(r); }); const tier = r => (codex.generated.get(r.key) || r).telemetry.ceilingTier, top = r => Math.max(tier(r), r.telemetry.ceilingTier) >= 2, row = (s, L) => { const E = L.filter(top), C = L.filter(r => r.curated), done = E.filter(r => r.curated).length; return "  " + s.padEnd(6) + String(L.length).padStart(6) + String(E.length).padStart(10) + String(C.length).padStart(10) + String(E.length ? Math.round(100 * done / E.length) + "%" : "-").padStart(12); };
  if (set) { set = set.toUpperCase(); if (!by[set]) { say("There is no set " + set + ". Sets: " + Object.keys(by).sort().join(" ")); return 2; } }
  const list = set ? [set] : Object.keys(by).sort((a, b) => by[b].filter(r => r.curated).length - by[a].filter(r => r.curated).length || by[b].length - by[a].length || (a < b ? -1 : 1));
  say("STATUS   " + (set ? set : many(list.length, "set")) + ", spec " + M.SPEC); say(); say("  set    cards  tier 2-3   curated  2-3 curated"); list.forEach(s => say(row(s, by[s]))); if (!set) say(row("all", codex.records));
  const shown = set || (by.TRK ? "TRK" : null), L = shown ? by[shown].slice().sort((a, b) => (a.number || 9999) - (b.number || 9999)) : []; if (!shown || !numberedSet(L)) { if (set) { const open = L.filter(r => top(r) && !r.curated); say(); say("  " + wrap("Tier 2 and 3 without a hand-written sheet: " + (open.map(r => front(r.name)).join("; ") || "none"), "  ")); } return 0; }
  // the map, fifty numbers to a line, then the open build-arounds section by section
  const at2 = {}; L.forEach(r => { at2[r.number] = r; }); const last = L[L.length - 1].number; say(); say("  " + shown + " by collector number.  C curated   ! tier 2 or 3, automatic sheet   . tier 0 or 1, automatic sheet"); say();
  for (let a = 1; a <= last; a += 50) { let t = ""; for (let n = a; n < a + 50 && n <= last; n++) { const r = at2[n]; t += (n > a && (n - a) % 10 === 0 ? " " : "") + (!r ? " " : r.curated ? "C" : top(r) ? "!" : "."); } say("  #" + n3(a) + "  " + t); } say();
  const group = r => /Land/.test(r.typeLine) && !/Creature|Spacecraft/.test(r.typeLine) ? "Land" : (r.colors || "").length > 1 ? "Multicolor" : { W: "White", U: "Blue", B: "Black", R: "Red", G: "Green" }[r.colors] || "Colorless", runs = []; L.forEach(r => { const g = group(r), z = runs[runs.length - 1]; if (z && z.g === g) z.list.push(r); else runs.push({ g: g, list: [r] }); });
  runs.forEach(z => { const a = z.list[0].number, b = z.list[z.list.length - 1].number, E = z.list.filter(top), open = E.filter(r => !r.curated), c = z.list.filter(r => r.curated).length; say("  " + wrap("#" + n3(a) + (b !== a ? "-" + n3(b) : "") + "  " + z.g + ": " + many(z.list.length, "card") + ", " + c + " curated, " + E.length + " of tier 2 or 3" + (open.length ? ", automatic so far: " + open.map(r => r.number).join(", ") : ""), "            ")); }); return 0;
}

/* ================================================================== */
/* 5. COMMAND LINE                                                     */
/* ================================================================== */
const HELP = ["node curate_codex.js scan <SET> [START-END]         which cards deserve a hand-written sheet, for example: scan TRK 091-136, or one card: scan TRK Scotty", "node curate_codex.js merge <patch.json> [--dry-run]  check a patch, add it to data/curated and build again", "node curate_codex.js status [SET]                    how far the curation is"];
function main(argv) {
  if (argv.some(a => /^(?:--?h(?:elp)?|help|\/\?)$/i.test(a))) argv = []; const flags = argv.filter(a => /^--/.test(a)), rest = argv.filter(a => !/^--/.test(a)), cmd = rest.shift(), odd = flags.filter(f => !(cmd === "merge" && f === "--dry-run"));
  if (odd.length) { say("Unknown option " + odd.join(", ") + "."); HELP.forEach(h => say("  " + h)); return 2; }
  if (cmd === "scan") return scan(rest[0], rest.slice(1).join(" ").trim() || undefined); if (cmd === "merge") return merge(rest[0], flags.indexOf("--dry-run") >= 0); if (cmd === "status") return status(rest[0]);
  say(cmd ? "Unknown command \"" + cmd + "\"." : "Brewer's Codex, the curator's tool"); HELP.forEach(h => say("  " + h)); return cmd ? 2 : 0;
}
module.exports = { main: main, validate: validate, checkPatch: checkPatch, readPatch: readPatch, combine: combine, fileText: fileText, ruleProblem: ruleProblem, closest: closest, twistsOf: twistsOf };
if (require.main === module) process.exitCode = main(process.argv.slice(2));
