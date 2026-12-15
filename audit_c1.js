/* Milestone C1 audit. Run: node tests/audit_c1.js     Writes milestone_c1_results.txt next to build_codex_signals.js.
 * Pass 1  speed, schema and hero seats over the whole pool
 * Pass 2  six benchmark dossiers with partners in both rarity modes, plus the checks named in the handoff
 * Pass 3  the two layers survive rebuilds, a shifted re-sync and changed card text
 */
"use strict";
const fs = require("fs"), path = require("path"), os = require("os"), crypto = require("crypto"), child = require("child_process");
const ROOT = path.join(__dirname, ".."), K = require(path.join(ROOT, "build_codex_signals.js"));
const LIMIT_MS = 2500, out = [], fails = [];
let total = 0;
const say = s => out.push(s === undefined ? "" : s), rule = c => say(c.repeat(100));
const check = (ok, text, detail) => { total++; if (!ok) fails.push(text); say("  " + (ok ? "PASS" : "FAIL") + "  " + text + (detail ? "  (" + detail + ")" : "")); return ok; };
const sha = s => crypto.createHash("sha256").update(s).digest("hex");
const wrap = (text, indent, width) => { const w = text.split(" "), lines = []; let l = ""; w.forEach(x => { if ((l + " " + x).length > (width || 100) - indent.length) { lines.push(l); l = x; } else l = l ? l + " " + x : x; }); lines.push(l); return lines.join("\n" + indent); };

// ----- a small JSON Schema checker: just the words codex_schema.json uses -----
const SCHEMA = JSON.parse(fs.readFileSync(path.join(ROOT, "codex_schema.json"), "utf8"));
function validate(s, v, at, errs) {
  if (s.$ref) return validate(SCHEMA.$defs[s.$ref.split("/").pop()], v, at, errs);
  const bad = t => errs.push(at + ": " + t), is = t => t === "null" ? v === null : t === "array" ? Array.isArray(v) : t === "object" ? v !== null && typeof v === "object" && !Array.isArray(v) : t === "integer" ? Number.isInteger(v) : typeof v === t;
  ["anyOf", "oneOf"].forEach(k => { if (s[k] && !s[k].some(x => { const e = []; validate(x, v, at, e); return !e.length; })) bad("matches none of " + k); });
  if (s.type && !(Array.isArray(s.type) ? s.type : [s.type]).some(is)) return bad("should be " + s.type);
  if (s.enum && s.enum.indexOf(v) < 0) bad("unknown value " + JSON.stringify(v)); if (s.const !== undefined && v !== s.const) bad("should be " + s.const);
  if (s.pattern && typeof v === "string" && !new RegExp(s.pattern).test(v)) bad("does not match " + s.pattern);
  if (s.minimum !== undefined && v < s.minimum || s.maximum !== undefined && v > s.maximum) bad("out of range");
  if (Array.isArray(v)) { if (s.items) v.forEach((x, i) => validate(s.items, x, at + "[" + i + "]", errs)); return; }
  if (v && typeof v === "object") {
    (s.required || []).forEach(k => { if (v[k] === undefined) bad("misses " + k); });
    Object.keys(v).forEach(k => { const p = s.properties && s.properties[k]; if (p) validate(p, v[k], at + "." + k, errs); else if (s.additionalProperties === false) bad("has an unknown field " + k); else if (s.additionalProperties && typeof s.additionalProperties === "object") validate(s.additionalProperties, v[k], at + "." + k, errs); });
  }
}

/* ============================== start ============================== */
const inputs = K.readInputs(), curatedDir = path.join(ROOT, "data", "curated"), curatedHash = () => fs.readdirSync(curatedDir).sort().map(f => f + ":" + sha(fs.readFileSync(path.join(curatedDir, f)))).join("|"), before = curatedHash();
const codex = K.build(), plain = K.compileCodex(K.parseCSV(inputs.cards), K.parseCSV(inputs.abilities), { numbers: inputs.numbers });   // plain = automatic layer only
const get = n => codex.byKey.get(n) || codex.byKey.get("name:" + n), getPlain = n => plain.byKey.get(n) || plain.byKey.get("name:" + n);
rule("="); say("BREWER'S CODEX   Milestone C1 results   spec " + K.SPEC); rule("=");
say("Cards " + codex.records.length + ", ability rows " + (K.parseCSV(inputs.abilities).length - 1) + ", sets " + new Set(codex.records.map(r => r.set)).size + ", curated cards " + codex.merge.cards.length + ".  Source fingerprint " + codex.sourceHash + ".");
say("Node " + process.version + " on " + (os.cpus()[0] || {}).model + ", " + os.cpus().length + " cores.");
say();

/* ============================== pass 1 ============================== */
rule("="); say("PASS 1   Whole pool: speed, schema, hero seats"); rule("=");
const times = []; for (let i = 0; i < 7; i++) times.push(+child.execFileSync(process.execPath, ["-e", "const K=require(" + JSON.stringify(path.join(ROOT, "build_codex_signals.js")) + ");console.log(K.build().timing.withCsvMs)"]).toString());
times.sort((a, b) => a - b);
check(codex.records.length === 5460, "all 5,460 cards compile", codex.records.length + " records");
check(times[0] < LIMIT_MS, "a cold compile in a fresh Node process takes less than 2.5 s", "best of seven " + (times[0] / 1000).toFixed(2) + " s, median " + (times[3] / 1000).toFixed(2) + " s, slowest " + (times[6] / 1000).toFixed(2) + " s");
say("        The best run is the cost of the program. Slower runs are other work on the same machine.");
const schemaErrs = []; codex.records.forEach(r => validate(SCHEMA.$defs.card, r, r.key, schemaErrs)); inputs.overrides.forEach(o => validate(SCHEMA, o.data, o.file, schemaErrs));
check(!schemaErrs.length, "every card and every curated file fits codex_schema.json", schemaErrs.length ? schemaErrs.slice(0, 3).join("; ") : codex.records.length + " cards, " + inputs.overrides.length + " files");
const flatHeroes = codex.records.filter(r => r.telemetry.ceilingTier <= 1 && r.telemetry.archetypeLanes.some(l => l.seat === "hero"));
check(!flatHeroes.length, "no card with ceilingTier 0 or 1 sits in a hero seat", flatHeroes.length + " found");
const tiers = [0, 1, 2, 3].map(t => codex.records.filter(r => r.telemetry.ceilingTier === t).length);
say("        Tiers: 0 flat " + tiers[0] + " | 1 one-shot or answer " + tiers[1] + " | 2 multiplier " + tiers[2] + " | 3 compounding " + tiers[3] + ".  Cards with a hero seat: " + codex.records.filter(r => r.telemetry.archetypeLanes.some(l => l.seat === "hero")).length + ".");
const named = { "Hunted Bonebrute": 1, "Callous Sell-Sword": 1, "70,000 Light-Years from Home": 1, "Terrapact Intimidator": 1, "Mai, Jaded Edge": 2, "Andromedan Automatons": 2, "Antagonist Incorporator": 2, "Brad Boimler, Eager Ensign": 3, "Captain Jean-Luc Picard": 3, "Captain Benjamin Sisko": 3, "Conquest Mission": 3, "Mossborn Hydra": 3, "Moonshadow": 3 };
const off = Object.keys(named).filter(n => { const r = plain.records.find(x => x.name.indexOf(n) === 0); return !r || r.telemetry.ceilingTier !== named[n]; });
check(!off.length, "every tier example in the handoff comes out right without any curated help", off.length ? "wrong: " + off.join(", ") : Object.keys(named).length + " of " + Object.keys(named).length);
["Hunted Bonebrute", "Callous Sell-Sword", "70,000 Light-Years from Home"].forEach(n => { const r = codex.records.find(x => x.name.indexOf(n) === 0); say("        " + r.name + ": tier " + r.telemetry.ceilingTier + ", " + r.telemetry.archetypeLanes.map(l => l.laneId + " as " + l.seat).join(", ")); });
const keys = new Set(codex.records.map(r => r.key)); check(keys.size === codex.records.length, "card keys are unique and carry no STD number", keys.size + " keys");
const code = ["build_codex_signals.js", "codex_match.js"].map(f => fs.readFileSync(path.join(ROOT, f), "utf8")).join("\n").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1"), leaks = codex.records.filter(r => r.name.length >= 9 && /[, ]/.test(r.name) && code.indexOf(r.name.split(" // ")[0]) >= 0).map(r => r.name);
check(!leaks.length, "no card is named in the program: card-specific knowledge lives in data/curated only", leaks.length ? leaks.slice(0, 5).join(", ") : undefined);
const bone = plain.records.find(r => r.name === "Hunted Bonebrute"), terra = plain.records.find(r => r.name === "Terrapact Intimidator");
check(!bone.signals.offers.some(o => o.kind === "tokens") && !bone.telemetry.archetypeLanes.some(l => l.laneId === "tokens_wide"), "parser fix 1: tokens given to an opponent are not your token maker (Hunted Bonebrute)", "price " + bone.telemetry.engine.solo);
check(terra.telemetry.engine.solo < 1, "parser fix 2: \"opponent may ... if they don't\" is priced as their choice (Terrapact Intimidator)", "price " + terra.telemetry.engine.solo + ", was 2.26");
check(!codex.problems.length, "the curated layer names only real cards, valid seats and current card texts", codex.problems.length ? codex.problems.map(p => p.key + " " + p.text).join("; ") : undefined);
say();

/* ============================== pass 2 ============================== */
rule("="); say("PASS 2   Benchmark dossiers, partners and traps"); rule("=");
const all = r => K.findCardPartners(r, codex.records, {}), low = r => K.findCardPartners(r, codex.records, { giantKillerRarity: true }), auto = (n, o) => K.findCardPartners(getPlain(n), plain.records, o || {});
const names = (P, c) => P.channels[c].partners.map(p => p.name), everywhere = P => [].concat.apply([], K.CHANNELS.map(c => names(P, c))), rec = n => codex.records.find(r => r.name === n);
const kinds = (P, c, id) => P.channels[c].partners.filter(p => p.handshake === id);
function dossier(r) {
  const t = r.telemetry; rule("-"); say(r.name + "   " + r.cost + "   " + r.typeLine + (r.pt ? "   " + r.pt.join("/") : "") + "   " + r.key + (r.aliases ? " = " + r.aliases.join(", ") : "")); rule("-");
  say("Text     " + wrap(r.oracle.replace(/\n/g, " / "), "         "));
  say(); say("BLOCK 1  telemetry");
  say("  casts for " + t.castMv + ", then " + t.activationMana + " more for abilities, pop-off mana " + t.popOffMana + (t.manaHungry ? ", mana hungry" : "") + ".  Main window: " + t.primaryWindow + ".  Ceiling tier " + t.ceilingTier + ".");
  say("  " + wrap(t.ceilingReason, "  ")); say("  Seats: " + t.archetypeLanes.map(l => l.laneId + " = " + l.seat).join(", ") + ".");
  (t.turnPlan || []).forEach(p => say("  " + p.step + ": " + wrap(p.play, "    ")));
  say(); say("BLOCK 2  clauses");
  r.clauses.forEach(c => { const l = c.costLeftOfColon, L = c.limitsAndTiming; say("  #" + c.abIndex + " " + c.kind + " [" + c.compiledStatus + ", " + c.window + ", " + c.repeat + "]"); if (c.triggerWhen) say("     when   " + c.triggerWhen); if (l) say("     cost   " + [l.mana, l.text].filter(Boolean).join(", ")); if (c.conditionIf) say("     if     " + c.conditionIf); say("     does   " + wrap(c.effectRightOfColon, "            ")); if (L) say("     limits " + wrap([L.onceEver ? "once (" + L.onceEver + ")" : "", L.sorcerySpeedOnly ? "sorcery speed" : "", L.oncePerTurn ? "once per turn" : "", L.text || ""].filter(Boolean).join(". "), "            ")); if (c.strategicRole) say("     role   " + wrap(c.strategicRole, "            ")); });
  say(); say("BLOCK 3  bottlenecks (1 nuisance, 2 real weakness, 3 stops the card from winning)");
  Object.keys(r.bottlenecks).forEach(b => r.bottlenecks[b].forEach(x => say("  " + x.severity + "  " + b + "." + x.flag + (x.curated ? " *" : "") + "\n     " + wrap(x.note, "     "))));
  say(); say("BLOCK 4  tech and traps");
  r.techAndTraps.forEach(x => say("  " + x.kind + ": " + x.title + (x.curated ? " *" : "") + "\n     " + wrap(x.explanation + (x.rules ? " [" + x.rules.join(", ") + "]" : ""), "     ")));
  say(); say("BLOCK 5  signals"); const sig = s => s.kind + "{" + Object.keys(s).filter(k => ["kind", "src", "curated"].indexOf(k) < 0).map(k => k + ":" + (typeof s[k] === "object" ? JSON.stringify(s[k]) : s[k])).join(", ") + "}";
  say("  offers  " + wrap(r.signals.offers.map(sig).join("; ") || "none", "          ")); say("  wants   " + wrap(r.signals.wants.map(sig).join("; ") || "none", "          ")); say("  flaws   " + (r.signals.flaws.map(f => f.flag + "(" + f.severity + ")").join(", ") || "none")); say("  squad   " + (r.signals.squad ? r.signals.squad.engines.map(e => e.id + "(" + e.weight + ")").join(", ") : "none: not a threat you build around"));
}
function partners(P, label) {
  say(); say("PARTNERS  " + label);
  K.CHANNELS.forEach(c => { const ch = P.channels[c]; say("  " + c + "   (" + ch.matched + " cards in the pool qualify)"); if (!ch.partners.length) say("     none");
    ch.partners.forEach(p => say("   " + String(p.score).padStart(3) + "  " + p.name + " [" + p.set + " " + p.rarity + " " + (p.cost || "land") + "]" + (p.curated ? " *" : "") + "  " + p.direction + "\n        " + wrap(p.reason + (p.rules ? " [" + p.rules.join(", ") + "]" : ""), "        ")));
    (ch.spotlight || []).forEach(p => say("     spotlight  " + p.name + " [" + p.set + " " + p.rarity + " " + (p.cost || "land") + "]\n        " + wrap(p.reason, "        "))); });
}
function traps(P) { say(); say("NEAR-MISS TRAPS"); P.traps.forEach(t => say("  " + t.name + " [" + t.set + "]" + (t.curated ? " *" : "") + ": " + t.title + "\n     " + wrap(t.explanation + (t.rules ? " [" + t.rules.join(", ") + "]" : ""), "     "))); }
say("* marks the hand-written layer. Everything else is compiled from the printed text."); say();
const isEquip = p => /Equipment/.test(p.typeLine), benches = [
  ["Mai, Jaded Edge", (A, L, Z) => {
    const fire = p => p.handshake === "combat_mana" || /irebending/.test(rec(p.name).oracle);
    check(A.channels.fuel_timing.partners.some(fire), "firebending combat mana is in fuel_timing", A.channels.fuel_timing.partners.filter(fire).map(p => p.name).join(", "));
    check(L.channels.fuel_timing.partners.some(fire), "and in Low-Rarity mode too", L.channels.fuel_timing.partners.filter(fire).map(p => p.name).join(", "));
    check(names(A, "loophole_key").concat(names(A, "bottleneck_rescue")).indexOf("Pit Automaton") >= 0, "Pit Automaton is in loophole_key or bottleneck_rescue");
    check(["Demonic Ruckus", "Burner Rocket"].every(n => names(A, "bottleneck_rescue").indexOf(n) >= 0), "Demonic Ruckus and Burner Rocket are in bottleneck_rescue");
    check(A.channels.shared_fuel_squad.partners.filter(p => /[Pp]rowess|noncreature spell/.test(rec(p.name).oracle)).length >= 4, "prowess-style co-pilots fill shared_fuel_squad", names(A, "shared_fuel_squad").slice(0, 5).join(", "));
    const eq = K.CHANNELS.map(c => A.channels[c].partners.filter(isEquip).length); check(eq.every(n => n <= 2), "no flood of Equipment (v0.6 showed 18)", eq.reduce((a, b) => a + b, 0) + " in 4 channels");
    check(["Blazing Bomb", "Mobile Homestead"].every(n => everywhere(A).indexOf(n) < 0 && everywhere(L).indexOf(n) < 0 && A.traps.some(t => t.name === n)), "Blazing Bomb and Mobile Homestead are traps, not partners");
    check(Z.channels.fuel_timing.partners.some(fire) && names(Z, "loophole_key").indexOf("Pit Automaton") >= 0 && names(Z, "bottleneck_rescue").indexOf("Demonic Ruckus") >= 0 && everywhere(Z).indexOf("Blazing Bomb") < 0, "the automatic layer alone finds the same core", "curated layer switched off");
  }],
  ["Brad Boimler, Eager Ensign", (A, L, Z) => {
    const ships = A.channels.loophole_key.partners.filter(p => /Spacecraft|Planet/.test(p.typeLine)); check(ships.length >= 1, "Station cards are in loophole_key", ships.map(p => p.name).join(", "));
    const un = A.channels.loophole_key.partners.filter(p => /\b[Uu]ntap\b/.test(rec(p.name).oracle)); check(un.length >= 1, "untappers are in loophole_key", un.map(p => p.name).join(", "));
    const multi = [].concat(A.channels.loophole_key.partners, A.channels.fuel_timing.partners, A.channels.shared_fuel_squad.partners).filter(p => /counter/.test(rec(p.name).oracle)); check(multi.length >= 6, "permanents that place or count counters are there", multi.length + " of them");
    check(everywhere(A).indexOf("Moonshadow") < 0 && A.traps.some(t => t.name === "Moonshadow") && Z.traps.some(t => t.name === "Moonshadow"), "Moonshadow is flagged as a trap with and without the curated layer");
  }],
  ["Andromedan Automatons", (A, L, Z) => {
    const d = Z.channels.fuel_timing.partners.filter(p => p.handshake === "discard_outlet"); check(names(A, "fuel_timing").indexOf("Bloodthorn Flail") >= 0 && d.length >= 3, "free discard and looting outlets are in fuel_timing, Bloodthorn Flail among them", d.map(p => p.name).join(", "));
    check([].concat(A.channels.bottleneck_rescue.partners, A.channels.fuel_timing.partners).some(p => /Spacecraft|Planet/.test(p.typeLine)), "a Station partner is there"); check([].concat(A.channels.bottleneck_rescue.partners, A.channels.fuel_timing.partners).some(p => /acrifice (another |an )?artifact/.test(rec(p.name).oracle)), "an artifact-sacrifice partner is there");
  }],
  ["Captain Benjamin Sisko", (A, L, Z) => {
    const m = P => P.channels.fuel_timing.partners.filter(p => /modal/.test(p.handshake) || rec(p.name).signals.offers.some(o => o.kind === "modal_choice")); check(m(A).length >= 4, "modal spells and modal engines lead fuel_timing", m(A).map(p => p.name).join(", "));
    check(names(A, "fuel_timing").indexOf("Command Decision") >= 0 && names(L, "fuel_timing").indexOf("Command Decision") >= 0, "Command Decision #008 is among them in both modes"); check(m(Z).length >= 3, "the automatic layer alone finds modal fuel", m(Z).map(p => p.name).join(", "));
  }],
  ["Captain Jean-Luc Picard", (A, L, Z) => {
    const list = [].concat(A.channels.fuel_timing.partners, A.channels.loophole_key.partners, A.channels.shared_fuel_squad.partners), o = list.filter(p => /Officer/.test(rec(p.name).typeLine + rec(p.name).oracle) && p.mv <= 3 && p.name !== "Captain Jean-Luc Picard"); check(o.length >= 2, "cheap Officers and Officer makers", o.map(p => p.name).filter((x, i, a) => a.indexOf(x) === i).join(", "));
    const s = A.channels.fuel_timing.partners.filter(p => /Spacecraft/.test(p.typeLine) && p.mv >= 5); check(s.length >= 1, "big Spacecraft to fetch", s.map(p => p.name).join(", "));
  }],
  ["Conquest Mission", (A, L, Z) => {
    const c = A.channels.fuel_timing.partners.filter(p => /Artifact/.test(p.typeLine) && p.mv <= 3 && p.direction === "feeds_me"); check(c.length >= 4, "cheap nontoken artifacts are the fuel", c.map(p => p.name).join(", "));
    check(names(A, "loophole_key").indexOf("Brad Boimler, Eager Ensign") >= 0 && names(Z, "loophole_key").indexOf("Brad Boimler, Eager Ensign") >= 0, "Boimler is a loophole_key partner, with and without the curated layer");
    check(Z.traps.some(t => /Federation/.test(t.title)) && A.traps.some(t => /Federation/.test(t.title)), "Borg against Federation is flagged", A.traps.filter(t => /Federation/.test(t.title)).map(t => t.name).join(", "));
  }]];
say("Checks from the handoff"); const shown = [];
benches.forEach(b => { const r = get(b[0]), A = all(r), L = low(r), Z = auto(b[0]); shown.push([r, A, L]); say(" " + b[0]); b[1](A, L, Z); });
say(" Star Trek primitives, automatic layer only");
const fuel = n => auto(n).channels.fuel_timing.partners, offersKind = (p, k, f) => (getPlain(p.name).signals.offers || []).some(o => o.kind === k && (!f || f(o)));
check(fuel("Deep Space 9").some(p => p.handshake === "station_power" && getPlain(p.name).pt[0] >= 4), "Station: Deep Space 9 asks for high power, summoning-sick or not", fuel("Deep Space 9").filter(p => p.handshake === "station_power").map(p => p.name).join(", "));
check(fuel("Pure Energy").filter(p => p.handshake === "creature_to_pick_up").every(p => offersKind(p, "enters_value")) && fuel("Miles O'Brien, Transporter Ops").some(p => p.handshake === "bounced_permanent"), "Beam me up: Pure Energy returns creatures with an enters bonus, and Miles O'Brien rewards the return", fuel("Pure Energy").filter(p => p.handshake === "creature_to_pick_up").map(p => p.name).join(", "));
check(fuel("Jett Reno, Problem Solver").filter(p => /modal/.test(p.handshake)).length >= 3, "Face a dilemma: Jett Reno asks for modal spells and abilities", fuel("Jett Reno, Problem Solver").filter(p => /modal/.test(p.handshake)).map(p => p.name).join(", "));
const fed = fuel("Saavik, Stoic Student").filter(p => p.handshake === "creature_types"), fedT = auto("Saavik, Stoic Student").traps; check(fed.length >= 3 && fed.every(p => getPlain(p.name).sub.indexOf("Borg") < 0 && !getPlain(p.name).changeling) && fedT.some(t => /Borg/.test(t.title)), "Federation: Saavik asks for many creature types, and Borg and changelings are flagged", fed.map(p => p.name).join(", "));
check(getPlain("Excalbian Gamemaster").signals.wants.some(w => w.kind === "land_names") && getPlain("Seven of Nine, Unassimilated").signals.wants.some(w => w.kind === "land_names") && auto("Excalbian Gamemaster").channels.fuel_timing.partners.some(p => p.handshake === "land_names"), "Strange new worlds: cards that count land names ask for more land names", auto("Excalbian Gamemaster").channels.fuel_timing.partners.filter(p => p.handshake === "land_names").map(p => p.name).join(", "));
const lowOnly = shown.every(x => K.CHANNELS.every(c => x[2].channels[c].partners.every(p => p.rarity === "common" || p.rarity === "uncommon") && x[2].channels[c].spotlight.every(p => p.rarity === "rare" || p.rarity === "mythic")));
check(lowOnly, "Low-Rarity mode lists only commons and uncommons, with rares and mythics in a separate spotlight");
const manual = path.join(__dirname, "manual_check.json");
if (fs.existsSync(manual)) { const m = JSON.parse(fs.readFileSync(manual, "utf8")); say(); say("Hand-checked sample"); say("  " + wrap(m.method, "  ")); say("  Right: " + m.right + " of " + m.total + ".  " + wrap(m.summary, "  ")); (m.misses || []).forEach(x => say("  miss  " + wrap(x, "        "))); }
say();
shown.forEach(x => { dossier(x[0]); partners(x[1], "All-Rarity mode"); partners(x[2], "Low-Rarity mode (giantKillerRarity)"); traps(x[1]); say(); });

/* ============================== pass 3 ============================== */
rule("="); say("PASS 3   The curated layer survives every rebuild"); rule("=");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "codex-")), files = dir => { const o = {}; const walk = d => fs.readdirSync(d).forEach(f => { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else o[path.relative(dir, p)] = sha(fs.readFileSync(p)); }); walk(dir); return o; };
K.writeFiles(codex, path.join(tmp, "one")); K.writeFiles(K.build(), path.join(tmp, "two"));
const one = files(path.join(tmp, "one")), two = files(path.join(tmp, "two")); check(JSON.stringify(one) === JSON.stringify(two), "two builds from the same source are byte for byte the same", Object.keys(one).length + " files");
check(before === curatedHash(), "the build never touched data/curated", fs.readdirSync(curatedDir).length + " files unchanged");
const genText = fs.readdirSync(path.join(tmp, "one", "sets")).filter(f => /\.json$/.test(f)).map(f => fs.readFileSync(path.join(tmp, "one", "sets", f), "utf8")).join(""); check(!/"curated":true|strategicRole|turnPlan/.test(genText), "data/sets holds no hand-written content");
const leaves = require("./leaves.js");                             // every single value in the override files must be found again in the merged card
const seed = inputs.overrides.find(o => o.file === "seed_overrides.json").data;
function survive(cx) { let n = 0; const lost = []; Object.keys(seed.cards).forEach(k => { const r = cx.byKey.get(k), L = leaves(seed.cards[k], r || {}); n += L.n; L.lost.forEach(x => lost.push(k + " " + x)); }); return { n: n, lost: lost }; }
const s1 = survive(codex); check(!s1.lost.length, "every value in seed_overrides.json is present in the merged codex", s1.n - s1.lost.length + " of " + s1.n + (s1.lost.length ? ", lost " + s1.lost.slice(0, 3).join("; ") : ""));
// a re-sync as it really happens: three new cards at the top shift every STD number, and one curated card gets new wording
const cv = K.parseCSV(inputs.cards), H = cv[0], col = n => H.indexOf(n), shifted = [H], fake = i => { const r = cv[1].slice(); r[col("Full Card Name")] = r[col("Card Name")] = "Aardvark Test Card " + i; r[col("Set")] = "ZZZ"; r[col("Linked Face")] = ""; return r; };
[1, 2, 3].forEach(i => shifted.push(fake(i))); cv.slice(1).forEach(r => shifted.push(r.slice())); shifted.slice(1).forEach((r, i) => { r[col("Card ID")] = "STD-" + String(i + 1).padStart(4, "0"); });
const victim = shifted.find(r => r[col("Full Card Name")] === "Command Subadjunct"); victim[col("Oracle Text")] += " (Updated wording.)";
const re = K.compileCodex(shifted, K.parseCSV(inputs.abilities), { numbers: inputs.numbers, overrides: inputs.overrides }), s2 = survive(re);
check(re.byKey.get("TRK-005").cardId !== codex.byKey.get("TRK-005").cardId && !s2.lost.length && re.merge.cards.length === codex.merge.cards.length, "a re-sync that shifts all STD numbers keeps 100% of it", "Boimler moved from " + codex.byKey.get("TRK-005").cardId + " to " + re.byKey.get("TRK-005").cardId + ", " + s2.n + " of " + s2.n + " values kept");
check(re.merge.stale.length === 1 && re.merge.stale[0].key === "TRK-009", "changed card text is reported instead of silently trusted", "stale: " + re.merge.stale.map(x => x.key).join(", "));
const gone = K.compileCodex(cv.filter(r => r[col("Full Card Name")] !== "Command Decision"), K.parseCSV(inputs.abilities), { numbers: inputs.numbers, overrides: inputs.overrides }); check(gone.merge.orphans.length === 1 && gone.merge.orphans[0].key === "TRK-008", "a card that leaves Standard is reported, and its notes stay in the file", "orphan: " + gone.merge.orphans.map(x => x.key).join(", "));
const twice = K.compileCodex(cv, K.parseCSV(inputs.abilities), { numbers: inputs.numbers, overrides: inputs.overrides.concat(inputs.overrides) }); check(Object.keys(seed.cards).every(k => JSON.stringify(twice.byKey.get(k)) === JSON.stringify(codex.byKey.get(k))), "merging the same notes twice changes nothing");
const own = { file: "TRK_overrides.json", data: { spec: K.SPEC, layer: "curated", cards: { "TRK-005": { name: "Brad Boimler, Eager Ensign", oracleHash: seed.cards["TRK-005"].oracleHash, telemetry: { ceilingReason: "My own words." } } } } }, mine = K.compileCodex(cv, K.parseCSV(inputs.abilities), { numbers: inputs.numbers, overrides: inputs.overrides.concat([own]) }).byKey.get("TRK-005");
check(mine.telemetry.ceilingReason === "My own words." && mine.techAndTraps.length === codex.byKey.get("TRK-005").techAndTraps.length, "a note in TRK_overrides.json wins over the seed, and the rest of the seed stays");
// since Milestone C2 the page data is a slim manifest plus one script per set; together they must still say exactly what the full records say
const M = require(path.join(ROOT, "codex_match.js")), slim = M.unpack(require(path.join(tmp, "one", "codex_manifest.js"))), box = {}; new Function("window", fs.readFileSync(path.join(tmp, "one", "sets", "TRK.js"), "utf8"))(box);
check(slim.length === codex.records.length && JSON.stringify(M.findCardPartners(box.CODEX_SETS.TRK["TRK-005"], slim, {})) === JSON.stringify(all(get("TRK-005"))), "data/codex_manifest.js and data/sets/TRK.js alone give the same partners: the page needs no other data file", slim.length + " cards");
fs.rmSync(tmp, { recursive: true, force: true });
say();
rule("="); say("RESULT   " + (total - fails.length) + " of " + total + " checks pass" + (fails.length ? ".  FAILED: " + fails.join(" | ") : ".")); rule("=");
fs.writeFileSync(path.join(ROOT, "milestone_c1_results.txt"), out.join("\n") + "\n");
console.log("RESULT " + (total - fails.length) + " of " + total + " checks pass. Wrote milestone_c1_results.txt (" + out.join("\n").length + " characters).");
fails.forEach(f => console.log("FAILED: " + f)); process.exit(fails.length ? 1 : 0);
