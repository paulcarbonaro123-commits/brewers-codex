/* =====================================================================
 * BREWER'S CODEX  -  build_codex_signals.js      spec v2.2-codex-bridge-cli
 * Phase 2, Milestones C1 to C3. Plain JavaScript, no dependencies.
 *
 * Turns the Standard_Cards and Card_Abilities tabs into one dossier per card
 * (five blocks, after the Mai_Jaded_Edge reference sheet), merges the hand
 * written layer in data/curated over it, and answers "which cards reach out
 * to this one?" through four qualified handshake channels.
 *
 *   Layer 1  data/sets/<SET>.json            generated, safe to delete
 *   Layer 2  data/curated/*_overrides.json   hand written, only ever read
 *   Page     data/codex_manifest.js          every card in one slim list, read once when codex.html opens
 *            data/sets/<SET>.js              both layers merged, read when a card of that set is opened
 *            data/engine_pool.js             the compiled pool, read when the Sketchpad completes a deck
 *
 * Node:     node build_codex_signals.js                      rebuild from data/source
 *           node build_codex_signals.js --cards x.csv --abilities y.csv     take over freshly downloaded tabs, then rebuild
 *           node build_codex_signals.js --partners "Mai, Jaded Edge" [--low-rarity] [--colors RG]
 * Browser / Apps Script: load event_ledger_v06_2.js and codex_match.js first, then this file,
 *           and call CodexSignals.compileCodex(cardValues, abilityValues, { overrides: [{ file, data }], numbers }).
 *
 * The frozen v0.6.2 engine is used as it is: it compiles the pool, prices the
 * cards and unifies events. Nothing here names a card. Anything that is true
 * of one card only belongs in data/curated.
 *
 *    1  engine access             7  block 5: signals (offers, wants, flaws, squad)
 *    2  tables                    8  lanes and seats
 *    3  block 2: clauses          9  record assembly and the curated merge
 *    4  effects of a clause      10  (moved to codex_match.js)
 *    5  block 1: ceilingTier     11  files and command line
 *    6  blocks 3 and 4           (partners and traps: codex_match.js)
 * ===================================================================== */
(function (root) {
"use strict";

const SPEC = "v2.0-codex-signals";                               // the record format. C2 changes how the records are delivered, not what is in them
const IS_NODE = typeof module !== "undefined" && !!module.exports;
const MATCH = IS_NODE ? require("./codex_match.js") : root.CodexMatch;
if (!MATCH) throw new Error("Load codex_match.js before build_codex_signals.js");
const CHANNELS = MATCH.CHANNELS, findCardPartners = MATCH.findCardPartners, COLORS = MATCH.util.COLORS, KEYWORD_COUNTERS = MATCH.util.KEYWORD_COUNTERS, pipOptions = MATCH.util.pipOptions, slug = MATCH.util.slug, cap = MATCH.util.cap, uniq = MATCH.util.uniq, NO_CREATURE_TYPE = MATCH.util.NO_CREATURE_TYPE;

/* ================================================================== */
/* 1. ENGINE ACCESS                                                    */
/* ================================================================== */
// In a page or in Apps Script the engine's functions are already global. In
// Node the engine file is read as it is and evaluated in its own scope, so it
// stays untouched and nothing leaks into the global object.
const ENGINE_FILE = "event_ledger_v06_2.js";
const ENGINE_NAMES = ["compilePool", "preparePool", "scoreCard", "prepCard", "archTags", "handshakeList", "feeds", "ARCHETYPES",
  "isPermanentCard", "isSpellCard", "cardFeatureParts", "fit", "fitDemand"];
let ENGINE = null;
function engine() {
  if (ENGINE) return ENGINE;
  if (typeof root.compilePool === "function") { ENGINE = {}; ENGINE_NAMES.forEach(n => { ENGINE[n] = root[n]; }); return ENGINE; }
  if (!IS_NODE) throw new Error("Load " + ENGINE_FILE + " before build_codex_signals.js");
  const fs = require("fs"), path = require("path");
  const src = fs.readFileSync(path.join(__dirname, ENGINE_FILE), "utf8");
  ENGINE = new Function("module", "exports", "require", src + "\n;return {" + ENGINE_NAMES.map(n => n + ":" + n).join(",") + "};")();
  return ENGINE;
}

/* ================================================================== */
/* 2. TABLES                                                           */
/* ================================================================== */
// A cell cut out of a file that holds a dash or a bullet somewhere is stored with two bytes per letter, and every text pattern has to be built a second time for such texts.
// In Node each text without such a sign gets its own narrow copy. The content is the same
const WIDE = /[^\x00-\xff]/, lean = typeof Buffer === "undefined" ? s => s : s => s.length < 13 || WIDE.test(s) ? s : Buffer.from(s, "latin1").latin1Slice();
function parseCSV(text) {
  const rows = [], n = text.length; let row = [], i = text.charCodeAt(0) === 0xFEFF ? 1 : 0;
  while (i <= n) {
    let cell;
    if (text[i] === '"') {                                           // quoted cell: jump from quote to quote
      let j = i + 1, part = "";
      for (;;) { const q = text.indexOf('"', j); if (q < 0) { part += text.slice(j); j = n; break; } if (text[q + 1] === '"') { part += text.slice(j, q + 1); j = q + 2; } else { part += text.slice(j, q); j = q + 1; break; } }
      cell = part; i = j;
    } else { let j = i, ch; while (j < n && (ch = text.charCodeAt(j)) !== 44 && ch !== 10 && ch !== 13) j++; cell = text.slice(i, j); i = j; }
    row.push(lean(cell));
    if (i >= n) { if (row.length > 1 || row[0] !== "") rows.push(row); break; }
    if (text[i] === ",") { i++; continue; }
    if (text[i] === "\r" && text[i + 1] === "\n") i++;
    rows.push(row); row = []; i++;
  }
  return rows;
}
// Sheets, CSV downloads and spreadsheet libraries write the same number as 2, "2" or "2.0".
function cleanValues(values) {
  return values.map(r => {
    let o = r;
    for (let j = 0; j < r.length; j++) {
      const v = r[j]; let s = typeof v === "string" ? v : v === null || v === undefined ? "" : String(v);
      const n = s.length; if (n > 2 && n < 12 && s.charCodeAt(n - 1) === 48 && s.charCodeAt(n - 2) === 46 && /^-?\d+\.0$/.test(s)) s = s.slice(0, -2);
      if (s !== v) { if (o === r) o = r.slice(); o[j] = s; }
    }
    return o;
  });
}
function rowsOf(values) {
  const H = values[0], out = new Array(values.length - 1);
  for (let i = 1; i < values.length; i++) { const o = {}, r = values[i]; for (let j = 0; j < H.length; j++) o[H[j]] = r[j] || ""; out[i - 1] = o; }
  return out;
}

const EVERGREEN = ["flying", "trample", "lifelink", "haste", "vigilance", "deathtouch", "first strike", "double strike", "flash", "reach",
  "menace", "ward", "hexproof", "defender", "prowess", "indestructible"];
const NUM = { a: 1, an: 1, another: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, twenty: 20, twice: 2, thrice: 3 };
const N = "(a|an|another|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|x|that many|\\d+)";
function num(s) { if (s === undefined || s === null) return null; s = String(s).trim(); return /^\d+$/.test(s) ? +s : NUM[s] !== undefined ? NUM[s] : s === "x" || s === "that many" ? "X" : null; }
function amount(n, whenX) { return typeof n === "number" ? n : n === "X" ? (whenX === undefined ? 3 : whenX) : 1; }
function manaOf(cost) {                                            // "{2}{W}" -> 3.  X counts as 0.
  let mv = 0, m; const re = /\{([^}]+)\}/g;
  while ((m = re.exec(cost || ""))) { if (/^\d+$/.test(m[1])) mv += +m[1]; else if (!/^[XYZ]$/.test(m[1])) mv += 1; }
  return mv;
}
function titleCase(s) { return s.split(/(\s|-)/).map(cap).join(""); }
function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(16).padStart(8, "0"); }
function round(x, d) { const p = Math.pow(10, d === undefined ? 2 : d); return Math.round(x * p) / p; }

/* ================================================================== */
/* 3. BLOCK 2: CLAUSES                                                 */
/* ================================================================== */
// One clause per Card_Abilities row (row #0, "the card itself", is skipped).
// Rule 602.1a: everything left of the colon is the cost. Rule 602.1b: an
// instruction such as "activate only as a sorcery" is not part of the effect.

const KIND = { Triggered: "triggered", Activated: "activated", Static: "static", Keyword: "keyword", Spell: "spell", Mode: "mode",
  Chapter: "chapter", Loyalty: "loyalty", "Alt cast": "alt_cast", "Extra cost": "extra_cost" };
const TITLES = ["captain", "commander", "ensign", "lieutenant", "doctor", "the", "and", "lord", "lady", "king", "queen", "prince", "princess", "sir", "general",
  "subcommander", "agent", "professor", "master", "uncle", "aunt", "grand", "old", "young", "fire", "avatar", "admiral", "chief", "constable", "mister", "time", "day", "year", "spider", "black", "white", "red", "green", "blue", "iron", "war", "death", "life"];

// Every way a legendary card names itself: full name, name before the comma, title + surname ("Captain Kirk"), surname, first name.
function selfNameRegex(face, legendary) {
  const names = [face.toLowerCase()], short = face.split(",")[0].toLowerCase();
  if (short !== names[0]) names.push(short);
  if (legendary) {
    const w = short.split(/\s+/);
    if (w.length >= 3) names.push(w[0] + " " + w[w.length - 1], w[0] + " " + w.slice(-2).join(" "));
    [w[0], w[w.length - 1]].forEach(x => { if (w.length > 1 && x.length >= 3 && TITLES.indexOf(x) < 0 && !/[.'’]$/.test(x) && !KINDS[x] && TOKEN_ART.indexOf(x) < 0) names.push(x); });   // in "The Great Goblin" and "Rat King" the words Goblin and Rat still mean the creature type, and Mutagen Man makes Mutagen tokens
  }
  return uniq(names).sort((a, b) => b.length - a.length);           // longest first, so "captain kirk" wins over "kirk"
}
// replaces whole words only; a hand-written loop because a fresh pattern for each of 5,460 cards costs more than the work itself
function wordChar(t, i) { const c = t.charCodeAt(i); return (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 45; }
function nameToTilde(t, names) {
  for (let k = 0; k < names.length; k++) {
    const n = names[k]; let i = t.indexOf(n); if (i < 0) continue;
    let out = "", from = 0;
    while (i >= 0) { const e = i + n.length; if (!wordChar(t, i - 1) && !wordChar(t, e)) { out += t.slice(from, i) + "~"; from = e; i = t.indexOf(n, e); } else i = t.indexOf(n, i + 1); }
    if (from) t = out + t.slice(from);
  }
  return t;
}
const THIS_X = /\bthis (?:creature|artifact|enchantment|land|vehicle|spacecraft|planet|equipment|aura|saga|permanent|class|case|room|card|mount|planeswalker|token|door)\b/g;
function normalize(text, nameRe) {                                  // called about 50,000 times: every costly step is guarded by a cheap look first
  if (!text) return "";
  let t = String(text).toLowerCase();
  if (t.indexOf("’") >= 0) t = t.replace(/’/g, "'");
  if (t.indexOf("−") >= 0) t = t.replace(/−/g, "-");
  if (nameRe) t = nameToTilde(t, nameRe);
  if (t.indexOf(",000") >= 0) t = t.replace(/(\d),000\b/g, "$1000");
  if (t.indexOf("this ") >= 0) t = t.replace(THIS_X, "~");
  if (t.indexOf("(") >= 0) t = t.replace(/\([^)]*\)/g, "");
  if (t.indexOf("\n") >= 0 || t.indexOf("  ") >= 0) t = t.replace(/\s+/g, " ");
  return t.trim();
}

// ----- triggers -----
// fams: which kinds of event set it off.  self: the card's own event ("this creature attacks").
let seen = null;                                                  // what readFilter and readTrigger made of a text. They depend on nothing but that text, and the same texts come up again and again
function readTrigger(w) { let t = seen.trigger.get(w); if (t === undefined) seen.trigger.set(w, t = triggerOf(w)); const c = Object.assign({}, t); c.fams = t.fams.slice(); return c; }
function triggerOf(w) {
  const t = { fams: [], self: false, w: w };
  const generic = /^(a|an|another|one or more|each|you|the|any|an opponent|equipped|enchanted|opponents|creatures|two or more|three or more)\b/.test(w);
  t.self = /^~/.test(w) || (!generic && !/^chapter/.test(w));
  const add = f => { if (t.fams.indexOf(f) < 0) t.fams.push(f); };
  if (/^chapter/.test(w)) add("chapter");
  if (/beginning of (your|each|the) end step|beginning of each end step|beginning of each player's end step/.test(w)) add("end_step");
  if (/upkeep/.test(w)) add("upkeep");
  if (/draw step/.test(w)) add("upkeep");
  if (/beginning of combat/.test(w)) add("combat_begin");
  if (/main phase/.test(w)) add("main");
  if (/face a dilemma|faced a dilemma/.test(w)) add("dilemma");
  if (/\benters?\b/.test(w)) {
    if (t.self) { add("enters_self"); if (/^~ (?:or another|and\/or one or more other)\b/.test(w)) add("enters"); }
    else add(/\blands?\b(?! creature)/.test(w) && !/nonland/.test(w) ? "landfall" : "enters");
  }
  if (/\battacks?\b|\bmobilize/.test(w)) add(t.self || /^(equipped|enchanted)/.test(w) ? "attacks_self" : "attacks");
  if (/\bblocks?\b|becomes blocked/.test(w)) add("blocks");
  if (/\bdies?\b/.test(w)) add(t.self && !/or another/.test(w) ? "dies_self" : "dies");
  if (/put into (a|your) graveyard from the battlefield/.test(w)) add(t.self ? "dies_self" : "dies");
  if (/leaves? the battlefield/.test(w)) add(t.self ? "leaves_self" : "leaves");
  if (/put into your graveyard from (anywhere|your library)|put into a graveyard from anywhere/.test(w)) add("to_graveyard");
  if (/leaves? your graveyard/.test(w)) add("leaves_graveyard");
  if (/becomes? tapped|\btapped for mana|you tap an?\b/.test(w)) add(/becomes? tapped/.test(w) ? (t.self || /^(equipped|enchanted)/.test(w) ? "tapped_self" : "tapped") : "tap_other");
  if (/becomes? untapped|you untap/.test(w)) add("untapped");
  if (/deals? (combat )?damage/.test(w) && !/is dealt|deals noncombat/.test(w)) add(/to (a player|an opponent|one of your opponents|a player or|that player)/.test(w) ? "damage_player" : "deals_damage");
  if (/deals? noncombat damage|noncombat damage/.test(w)) add("noncombat_damage");
  if (/is dealt|are dealt/.test(w)) add("dealt_damage");
  if (/\bcasts?\b/.test(w)) add(/opponent casts|a player casts/.test(w) ? (/a player casts/.test(w) ? "cast" : "opp_cast") : /^you cast ~|cast this spell/.test(w) ? "cast_self" : "cast");
  if (/you gain life|gain(s|ed)? life/.test(w)) add("life_gain");
  if (/los(e|es|t) life/.test(w)) add("life_loss");
  if (/counters? (are|is) put|put one or more|counter is put/.test(w)) add("counter");
  if (/\bsacrifices?\b/.test(w)) add("sacrifice");
  if (/\bdiscards?\b/.test(w)) add(/opponent/.test(w) ? "opp_discard" : "discard");
  if (/\bdraws?\b(?! steps?\b)/.test(w)) add(/opponent/.test(w) ? "opp_draw" : "draw");
  if (/\bcycle\b/.test(w)) add("cycle");
  if (/returned to (your|its owner's) hand|return .* to (your|its owner's) hand/.test(w)) add("bounced");
  if (/becomes? the target|becomes targeted/.test(w)) { add("target"); if (/\bopponents? controls?\b/.test(w)) t.theirCall = true; }   // "... of a spell or ability an opponent controls": they decide when it happens, if ever
  if (/unlock/.test(w)) add("door");
  if (/turned face up/.test(w)) add("turned_up");
  if (/saddled|crewed|crews|saddles/.test(w) && !t.fams.length) add("crewed");
  if (/expend/.test(w)) add("cast");
  if (/commit a crime/.test(w)) add("crime");
  if (/scry|surveil/.test(w)) add("scry");
  if (/exhaust ability/.test(w)) add("exhaust");
  if (/explores?/.test(w)) add("explore");
  if (/becomes level/.test(w)) add("level");
  if (/becomes plotted/.test(w)) add("plotted");
  if (/^you next (cast|activate)/.test(w)) add("next_spell");
  if (!t.fams.length) add("other");
  t.oneShot = t.fams.every(f => f === "enters_self" || f === "dies_self" || f === "leaves_self" || f === "chapter" || f === "cast_self" || (f === "turned_up" && !/\b(?:another|an?|you)\b/.test(w)) || f === "level" || f === "plotted" || f === "next_spell" || (f === "cast" && t.fams.indexOf("next_spell") >= 0) || (f === "discard" && /^you discard ~/.test(w)) || /^you sacrifice ~$/.test(w) || (f === "door" && /~|this door/.test(w)) || (f === "cycle"));
  return t;
}
// filter named in a trigger or a noun phrase: "a nontoken artifact you control" -> { types:["artifact"], nontoken:true }
const TYPE_WORDS = ["creature", "artifact", "enchantment", "land", "planeswalker", "instant", "sorcery", "permanent", "token"];
const NOT_SUBTYPES = new Set(("a an the one two three four five six seven eight nine ten or more another other each all any number of you your control controls controlled with power toughness mana value less greater nontoken token tokens noncreature nonland nonartifact "
  + "creature creatures artifact artifacts enchantment enchantments land lands planeswalker planeswalkers instant instants sorcery sorceries permanent permanents spell spells card cards legendary basic snow enters enter attacks attack attacking blocking tapped untapped dies die "
  + "deals deal combat damage to player players an opponent opponents that this it its and / up target exactly historic colorless white blue black red green multicolored modified equipped enchanted face-down face down from your library graveyard hand "
  + "non-borg cast while unless if when whenever becomes first time turn time during then put into onto battlefield under owner's name named same different x ~ is are has have on counter counters in play chosen type types").split(/\s+/));
const PLURALS = { elves: "Elf", dwarves: "Dwarf", wolves: "Wolf", allies: "Ally", mercenaries: "Mercenary", faeries: "Faerie", zombies: "Zombie", pixies: "Pixie", heroes: "Hero", phoenixes: "Phoenix", ninjas: "Ninja", merfolk: "Merfolk", kithkin: "Kithkin", spacecraft: "Spacecraft", food: "Food", clues: "Clue", treasures: "Treasure", equipment: "Equipment", vehicles: "Vehicle", auras: "Aura", plains: "Plains", sphinxes: "Sphinx", foxes: "Fox", mice: "Mouse", werewolves: "Werewolf", detectives: "Detective", borg: "Borg", oxen: "Ox", slivers: "Sliver" };
const OUTLAWS = ["Assassin", "Mercenary", "Pirate", "Rogue", "Warlock"];   // "outlaw" is a group of five creature types
let KINDS = {};                                                    // the creature types among them, except those that are also a planeswalker's name
let SUBTYPES = null;                                                // every subtype printed in this pool, filled by compileCodex
function subtypeOf(word) {
  const w = word.replace(/[^a-z'-]/g, ""); if (!w || NOT_SUBTYPES.has(w)) return null;
  if (PLURALS[w]) return PLURALS[w];
  if (!SUBTYPES) return null;
  return SUBTYPES[w] || (w.length > 3 && w.slice(-1) === "s" ? SUBTYPES[w.slice(0, -1)] : null) || null;
}
const TYPE_RE = TYPE_WORDS.filter(x => x !== "permanent" && x !== "token").map(x => [x, new RegExp("[^a-z](?<!non)" + x + "s?[^a-z]")]);
const ARTIFACTS_AND_CREATURES = /\b(?:artifacts|enchantments|planeswalkers|lands) and (?:other )?creatures\b|\bcreatures and (?:other )?(?:artifacts|enchantments|planeswalkers|lands)\b/;
const TYPE_AND_KIND = /\b(?:creature|artifact|enchantment|planeswalker|land)s? and (?:other )?([a-z'-]+)|\b([a-z'-]+) and (?:other )?(?:creature|artifact|enchantment|planeswalker|land)s?\b/;   // "each other Vehicle and creature": one of the two is enough
function readFilter(phrase) { let f = seen.filter.get(phrase); if (f === undefined) seen.filter.set(phrase, f = filterOf(phrase)); const c = {}; for (const k in f) { const v = f[k]; c[k] = Array.isArray(v) ? v.slice() : v; } return c; }   // the caller may change its copy
function filterOf(phrase) {
  const f = {}, either = /\bpower or toughness (\d+) or (less|greater)\b/.exec(phrase), p = " " + (either ? phrase.replace(either[0], " ") : phrase) + " "; if (either) f[either[2] === "less" ? "ptMax" : "ptMin"] = +either[1];
  const ty = TYPE_RE.filter(x => x[1].test(p) || (x[0] === "sorcery" && p.indexOf("sorceries") >= 0)).map(x => x[0]);
  if (ty.length) f.types = ty;
  if (/nontoken/.test(p)) f.nontoken = true; else if (/\btokens?\b/.test(p)) f.token = true;
  if (/noncreature/.test(p)) f.notTypes = (f.notTypes || []).concat("creature");
  if (/nonland/.test(p)) f.notTypes = (f.notTypes || []).concat("land");
  if (/nonartifact/.test(p)) f.notTypes = (f.notTypes || []).concat("artifact");
  if (/(?:^|[^a-z])legendary/.test(p) && !/(?:isn't|not) legendary/.test(p)) f.legendary = true;
  if (/\b(another|other)\b/.test(p)) f.other = true;
  let m = /power (\d+) or (less|greater)/.exec(p); if (m) f[m[2] === "less" ? "powerMax" : "powerMin"] = +m[1];
  m = /toughness (\d+) or (less|greater)/.exec(p); if (m) f[m[2] === "less" ? "toughnessMax" : "toughnessMin"] = +m[1];
  m = /mana value (\d+) or (less|greater)/.exec(p); if (m) f[m[2] === "less" ? "mvMax" : "mvMin"] = +m[1];
  m = /with (flying|deathtouch|trample|lifelink|haste|vigilance|first strike|double strike|reach|menace|defender|hexproof)\b/.exec(p); if (m) f.kw = m[1];
  if (/with (a|one or more)? ?([+-]\d\/[+-]\d )?counters? on (it|them)/.test(p)) f.withCounter = true;
  if (p.indexOf(" chosen ") >= 0 && /\bof the chosen (?:creature )?type\b/.test(p)) f.chosen = true;   // "creatures you control of the chosen type": the type you name as the card enters (rule 607.2d)
  const subs = uniq([].concat.apply([], phrase.split(/[\s,]+/).map(w => /^outlaws?$/.test(w) ? OUTLAWS : [subtypeOf(w)])).filter(Boolean)); if (subs.length) { f.sub = subs; const and = ty.length === 1 && TYPE_AND_KIND.exec(p); if (ty.length && /\bor\b/.test(p) || and && subtypeOf(and[1] || and[2])) f.either = true; }   // "creature or Vehicle": one of the two is enough
  if (f.token && !ty.length && /\b(?:attacking|blocking)\b/.test(p)) f.types = ["creature"];           // only creatures attack: a Jace or a Treasure token is not meant
  // who is meant when types, subtypes and tokens stand side by side
  const asOne = ty.length === 2 && /\b(?:artifact|enchantment) creatures?\b/.test(p);
  if (asOne && subs.length && /\b(?:and|or)\b/.test(p)) { f.either = true; f.both = true; }          // "artifact creatures and Heroes": a Hero, or a card that is artifact and creature at once
  else if (!asOne && ty.length === 2 && !subs.length && ARTIFACTS_AND_CREATURES.test(p)) f.any = true;  // "artifacts and creatures": each of the two
  if (subs.length && f.token && /\bcreatures? you control that(?:'s| is|'re| are) /.test(p)) { delete f.types; f.either = true; }   // "each creature you control that's a token or a Rabbit"
  return f;
}

// ----- gates -----
// A trigger, a cost or a condition can ask for a kind of card that not every deck holds: "whenever another Shrine you control enters", "sacrifice a Food",
// "if you control a Dragon". Creatures, lands, instants, sorceries and noncreature spells come with any deck, and so do your own steps and attacks: no gate there.
const USUAL = { creature: 1, land: 1, instant: 1, sorcery: 1 }, BASIC = { Plains: 1, Island: 1, Swamp: 1, Mountain: 1, Forest: 1 };
// "power 4 or greater", "power 2 or less", "mana value 4 or greater", "with flying": not every creature and not every spell is that big, that small or in the air
const SIZE = /\b(?:power|toughness|mana value)(?: or (?:power|toughness))? \d+ or (?:less|greater)\b/g;
function sized(f, rare) {
  const o = {}; if (f.powerMin >= 4) o.powerMin = f.powerMin; if (f.powerMax <= 2) o.powerMax = f.powerMax; if (f.toughnessMin >= 4) o.toughnessMin = f.toughnessMin; if (f.ptMax <= 2) o.ptMax = f.ptMax; if (f.ptMin >= 4) o.ptMin = f.ptMin; if (f.mvMin >= (rare ? 3 : 4)) o.mvMin = f.mvMin; if (f.kw) o.kw = f.kw;
  return Object.keys(o).length ? o : null;
}
// "another legendary Elf you control" -> { sub: ["Elf"], legendary: true, other: true }.  null: nothing special is asked for
function askedFor(phrase) {
  let p = " " + phrase.replace(/[a-z0-9+\/-]+ counters?\b/g, "counter").replace(/\b[a-z]+ or more\b/g, "some") + " "; const or = /\bor\b/.test(p.replace(SIZE, "")), g = {};
  if (or) p = p.replace(/\b(artifact|enchantment) creature\b/g, "$1");                          // "an artifact creature or a Plan": both are special
  const f = readFilter(p);
  const all = f.sub || [], subs = all.filter(s => !BASIC[s]), types = f.types || [], usual = types.some(t => USUAL[t]), rare = types.filter(t => !USUAL[t]);
  if (all.length > subs.length && (or || !subs.length)) return null;                            // Plains and Islands are simply your lands
  if (/noncreature/.test(p) && (!/nonland/.test(p) || subs.length)) return null;
  if (/noncreature/.test(p)) g.types = ["artifact", "enchantment", "planeswalker"];              // "noncreature, nonland permanents"
  else if (subs.length) { if (or && usual) return null; g.sub = subs; if (or && rare.length) { g.types = rare; g.either = true; } }
  else if (/\b(?:artifact|enchantment) creatures?\b/.test(p) && !or) { g.types = types; g.all = true; }   // both at once
  else if (rare.length) { if (usual || /\bpermanents?\b/.test(p) && or) return null; g.types = rare; }
  else if (/\b(?:an?|some|each|another) equipped creatures?\b/.test(p)) g.sub = ["Equipment"];
  else if (/\b(?:an?|some|each|another) enchanted creatures?\b/.test(p)) g.sub = ["Aura"];
  else if (/face-down/.test(p)) g.faceDown = true;
  else if (/\bloyalty abilit/.test(p)) g.types = ["planeswalker"];
  else if (!f.token && !f.legendary && !sized(f, rare.length) || or && usual) return null;      // "another creature or token": a creature will do
  const size = sized(f, rare.length); if (size) { Object.assign(g, size); if (!g.sub && !g.types && types.length) g.types = types; }
  if (f.token) g.token = true; if (f.legendary) g.legendary = true; if (f.nontoken) g.nontoken = true; if (f.other) g.other = true;
  const many = /\b(two|three|four|five|six|seven|eight|nine|ten|twelve) or more (?![a-z0-9+\/-]+ counters?\b|counters?\b)/.exec(phrase); if (many) g.n = num(many[1]);
  if ((g.token || g.legendary) && !g.sub && !g.types && types.indexOf("creature") >= 0) g.types = ["creature"];
  return g;
}
// the words of a trigger as the reader sees them: subtypes with a capital, the card's own name as "it"
function plainWords(w) {
  return w.replace(/^~ or another/, "it or another").replace(/^~/, "it").replace(/~/g, "it").replace(/ and (?:whenever|when) /g, " or ").replace(/ and at the beginning of/g, " or at the beginning of").replace(/^the beginning of/, "you reach")
    .replace(/[a-z'-]+/g, x => { const s = x.length > 2 && subtypeOf(x); return s && !/^(time|role|class|case|plan|power|sand|wall|star|doctor)s?$/.test(x) ? cap(x) : x === "x" ? "X" : x; });
}
// ----- deeds -----
// Other abilities wait for something that has to happen: "whenever you commit a crime", "whenever you expend 4", "if you descended this turn". act names it, and n is
// how much of it. signals.acts says which of these a card does itself, and codex_match.js compares the two.
const SO_MANY = "(two|three|four|five|six|seven|eight|nine|ten|twelve|fourteen|twenty|\\d+) or more ";
const DEEDS = [
  ["five_colors", /\bfive colors among permanents you control\b/],
  ["creature_died", /\b(?:an?(?:other)?|a non-[a-z]+|(two|three|four|five) or more) creatures? died (?:under your control )?this turn\b/], ["no_spell", /\byou (?:didn't cast a spell|haven't cast a spell(?: from your hand)?) this turn\b/],
  ["colorless_spell", /\bcasts? (?:a|another) colorless (?:[a-z]+ )*spell\b/], ["multicolored_spell", /\bcasts? (?:a|another) multicolored (?:[a-z]+ )*spell\b/], ["x_spell", /\bcasts? (?:a|another) (?:[a-z]+ )*spell with \{x\} in its mana cost\b/],   // what the spell has to be, where nothing has to happen
  ["exhaust", /\bexhaust abilit/], ["explore", /\bexplores?\b/], ["crime", /\bcommit(?:ted)? a crime\b/], ["expend", /\bexpend (\d+)/], ["warp", /\bspell was warped\b/], ["saddle", /\b(?:while|becomes) saddled\b/],
  ["station", /\bcharge counters are put on ~/], ["face_down", /\bface[- ]down\b|\bturned face up\b|\bturn (?:a|an|another) [a-z]+ face up\b|\bmanifest dread\b/], ["evidence", /\bcollect(?:ed)? evidence\b/], ["forage", /\bforaged?\b/], ["gift", /\bgive a gift\b/], ["bend", /\b(?:water|earth|fire|air)bend\b/], ["dilemma", /\bdilemma\b/],
  ["leaves_graveyard", /\bcards? (?:leaves?|left) your graveyard\b/], ["graveyard", new RegExp("\\b" + SO_MANY + "[^.]*\\bin your graveyard\\b")], ["descend", /\byou descended\b/],
  ["second_spell", /(?<!\bfirst or )\b(?:second|third) spell\b|\bcast (?:two|three|four) or more (?:[a-z ]+ )?spells\b|\bcast another spell\b|\bother than your first spell\b|\bcast both a creature spell and a noncreature spell\b/], ["second_draw", /(?<!\bfirst or )\b(?:second|third) card\b|\bdrawn (?:two|three) or more cards\b/],
  ["life_change", /\bgain(?:ed)? (?:or|and) los[et] life\b/], ["life_gain", /\byou(?:'ve)? gain(?:ed)? (?:\d+ or more )?life\b|\byou have (?:at least )?\d+ (?:or more )?(?:more )?life\b|\blife (?:more than your starting life total|total is greater than)/], ["life_loss", /\byou(?:'ve)? los[et] life\b/],
  ["scry", /\byou (?:scry|surveil)|\byou've (?:scried|surveilled)\b/], ["anyone_discards", /\b(?:a player|players) discards? /], ["discard", /\byou discard (?!~|this\b)/], ["sacrifice", /\byou(?:'ve)? sacrificed? (?!~|it\b)(?!.* this way\b)/],
  ["tap_theirs", /\byou tap (?:an|one or more) untapped creatures? (?:an opponent|your opponents) controls?\b/], ["burn", /\bnoncombat damage\b/], ["own_target", /\bbecomes? the target of a spell or ability you control\b|\btargets (?:only )?(?:a single |an? |one or more )?(?:creatures? you control|~)/], ["aimed_spell", /\bspells? (?:you control )?that targets? (?:only )?(?:a single |an? |one or more )?creatures?\b/],
  ["elsewhere", /\byou(?:'ve)? (?:cast|play(?:ed)?)\b.*\bfrom (?:exile|anywhere other than your hand)\b|\benter(?:s|ed)? from exile\b/], ["their_turn", /\bcast a spell during (?:an|each) opponent's turn\b/], ["pick_up", /\breturned to (?:your|its owner's) hand\b/], ["own_leaves", /\bpermanent left the battlefield under your control this turn\b|\banother permanent (?:you control )?leaves the battlefield\b/], ["two_enter", /\btwo or more (?:nonland permanents|creatures) entered the (?:battlefield|~field) under your control this turn\b/],
  ["counters", new RegExp("(?:^|[ ,])(?:it|~|he|she) (?:has|had) " + SO_MANY + "\\+1/\\+1 counters on (?:it|~|him|her)(?![a-z])")], ["built_up", new RegExp("(?:^|[ ,])(?:it|~|he|she) (?:has|had) " + SO_MANY + "(?:[a-z0-9+/-]+ )?counters on (?:it|~|him|her)(?![a-z])|\\bthere are " + SO_MANY + "(?:[a-z0-9+/-]+ )?counters on (?:it|~|him|her)(?![a-z])|\\ban odd number of counters on it\\b")],
  ["counters", /(?:^|\b(?:a|one or more) )(?:\+1\/\+1 )?counters? (?:are|is) put on\b|\bfirst time counters have been put on\b|\bput (?:a|one or more) (?:\+1\/\+1 )?counters? on\b|\bwith (?:(?:a|one or more) )?(?:\+1\/\+1 )?counters? on (?:it|them)\b|\b(?:creature|it) had (?:an? |one or more )?(?:\+1\/\+1 )?counters? on it\b/], ["modified", /\bmodified\b/], ["grown", /(?:^|[ ,])(?:his|her|its|~'s) power is (\d+) or greater\b/], ["storied", /\byou have an enduring story\b/], ["no_life", /\blife total is 0 or less\b/]
];
const ANY_DEED = new RegExp(DEEDS.map(d => "(?:" + d[1].source + ")").join("|"));              // one cheap look before the list is gone through
const TOTAL = /\btotal (power|toughness) (\d+) or (?:greater|more)\b/, SPENT = /\b(?:at least )?(four|five|six|seven|eight)(?: or more)? mana was spent to cast\b/;
function deedOf(w) {
  let m = TOTAL.exec(w); if (m) return m[1] === "power" ? { on: "control", totalPower: +m[2] } : { on: "control", totalToughness: +m[2] };
  m = SPENT.exec(w) || /\bcast a spell with mana value (\d+) or greater this turn\b/.exec(w); if (m) return { on: "cast", mvMin: num(m[1]) };
  if (!ANY_DEED.test(w)) return null;
  for (let i = 0; i < DEEDS.length; i++) { m = DEEDS[i][1].exec(w); if (m) { const g = { on: "event", act: DEEDS[i][0] }, n = num(m[1] || m[2]); if (typeof n === "number" && n > 1) g.n = n; if (g.act === "counters" && m[0].indexOf("+1/+1") < 0) g.act = "any_counter"; if (/_spell$/.test(g.act) && /\binstant or sorcery spell\b/.test(m[0])) g.types = ["instant", "sorcery"]; return g; } }
  return null;
}
const GATE_EVENT = [["sacrifice", "sacrifice"], ["dies", "dies"], ["leaves", "leaves"], ["cast", "cast"], ["enters", "enters"], ["attacks", "attacks"], ["damage_player", "connects"], ["deals_damage", "connects"], ["tapped", "tapped"], ["counter", "counter"], ["turned_up", "turned_up"]];
const THEIRS = /^(?:an opponent (sacrifices) (.*)|((?:an?|one or more) .*?) (?:an opponent controls|your opponents control) (.*))$/;
// The same words stand on many cards ("it attacks", "you commit a crime"), so each wording is read once per build. Nobody changes these objects afterwards.
let readGates = null;
function forgetGates() { readGates = { trigger: new Map(), condition: new Map(), cost: new Map(), whole: new Map(), unpaid: new Map() }; seen = { filter: new Map(), trigger: new Map() }; }
forgetGates();
function triggerGate(w) { if (!w) return null; let g = readGates.trigger.get(w); if (g === undefined) readGates.trigger.set(w, g = gateOfTrigger(w)); return g; }
function conditionGate(c) { if (!c) return null; let g = readGates.condition.get(c); if (g === undefined) readGates.condition.set(c, g = gateOfCondition(c)); return g; }
function gateOfTrigger(w) {
  const his = w && THEIRS.exec(w); if (his) { const size = his[4] && /^with [^,]*?(?= (?:dies|blocks|attacks|enters|becomes|is|deals)\b)/.exec(his[4]), a = askedFor((his[2] || his[3]) + (size ? " " + size[0] : "")), tr = a && readTrigger(w), e = a && GATE_EVENT.find(x => tr.fams.indexOf(x[0]) >= 0); return a && Object.assign({ on: his[1] ? "sacrifice" : /graveyard/.test(his[4]) ? "dies" : e ? e[1] : "event" }, a, { theirs: true, when: plainWords(w) }); }   // "an artifact an opponent controls dies": no deck of yours can count on that
  const about = w && /^(?:an|one or more|each|your) opponents?\b|opponents? controls?\b|opponents control\b|you don't control|^(?:a|one or more|each) players?\b/.test(w), theirs = about && deedOf(w);   // "you tap an untapped creature an opponent controls", "an opponent is dealt noncombat damage", "a player casts their second spell": your own cards see to that
  if (theirs && (/^(?:tap_theirs|burn)$/.test(theirs.act) || theirs.act && /^(?:a|one or more|each) players?\b/.test(w))) return Object.assign(theirs, { when: plainWords(w) });
  if (!w || about) return null;
  const held = /\bwhile you control ([^,]*)$/.exec(w); if (held) { const a = askedFor(held[1]); if (a) return Object.assign({ on: "control" }, a, { when: plainWords(w) }); }
  const state = /\bwhile ((?:creatures you control have|there are) [^,]*)$/.exec(w), during = state && conditionGate(state[1]); if (during) return Object.assign({}, during, { when: plainWords(w) });   // "you attack while creatures you control have total power 8 or greater"
  let self = false, open = false; const found = [], on = [];
  w.split(/ and (?=(?:whenever|when|at) )/).forEach(part => {
    const q = part.replace(/^(?:whenever|when|at) /, ""), tr = readTrigger(q), m = /^~ or (another .*)$/.exec(q), deed = deedOf(q);
    if (deed && /^~/.test(q) && tr.oneShot && !m) { self = true; return; }
    if (tr.self && !m && !deed && !/\b(?:saddles|crews)\b/.test(q)) { if (tr.oneShot) self = true; else open = true; return; }
    const special = !deed || /^(?:sacrifice|counters|any_counter|elsewhere|face_down)$/.test(deed.act), drives = /\b(?:saddles|crews)\b/.test(q);   // "you sacrifice a Food", "a Detective you control is turned face up": the kind of card says more than the deed
    const a = special && (!tr.self || m || drives) && askedFor((m ? m[1] : q).replace(/ while ~ .*$/, "").replace(/\b(?:from|by|using) .*$/, "")) || deed; if (!a) { open = true; return; }
    if (m) self = true; found.push(a); const e = GATE_EVENT.find(x => tr.fams.indexOf(x[0]) >= 0); on.push(e ? e[1] : "event");
  });
  if (open || !found.length) return null;
  const g = Object.assign({ on: on[0] }, found[0]); found.slice(1).forEach(a => { if (a.act || g.act) return; if (a.sub) g.sub = uniq((g.sub || []).concat(a.sub)); if (a.types) g.types = uniq((g.types || []).concat(a.types)); if (g.sub && g.types) g.either = true; if (!a.other) delete g.other; });
  if (self) g.self = true; g.when = plainWords(w); return g;
}
// what a cost eats or taps: "sacrifice a Food", "tap three untapped Elves you control"
function costGate(k, says) {
  if (!k || !k.text) return null; const text = says || normalizeCost(k.text), known = readGates.cost.get(text); if (known !== undefined) return known; let g = null;
  text.replace(/\bthis [a-z]+/g, "~").split(/, /).forEach(part => {
    if (g || /~/.test(part) && !/attached to ~/.test(part) || !/^(?:sacrifice|tap|exile|return|remove|discard|reveal|behold|collect|forage)\b/.test(part)) return;
    const a = askedFor(part.replace(/ or (?:pay|discard) .*$/, " or creature")); if (!a) { if (/^(?:collect evidence|forage)\b|^exile [^~]* from your graveyard/.test(part)) g = { on: "graveyard", act: "graveyard", when: "you " + plainWords(part) }; return; }
    const verb = /^[a-z]+/.exec(part)[0], n = /^(?:sacrifice|tap)$/.test(verb) && new RegExp("^[a-z]+ " + N + "\\b").exec(part); g = Object.assign({ on: /graveyard/.test(part) ? "graveyard" : verb === "sacrifice" || verb === "tap" ? verb : verb === "discard" || verb === "reveal" || verb === "behold" ? "hand" : "control" }, a, { when: "you " + plainWords(part) });
    const many = n ? num(n[1]) : 1; if (many > 1) g.n = many;
  });
  readGates.cost.set(text, g); return g;
}
// "if you control a Villain", "if there are three or more Lesson cards in your graveyard", "if it's a Spider"
const COND_AT = [[/(?:^|\band |\bthem and )you control(?:led)? (.*)$/, "control"], [/\bit targets (.*)$/, "is"], [/\bthere(?: is| are|'s) (.*?) cards? in your graveyard/, "graveyard"], [/\byou've (?:sacrificed|cast) (.*?) this turn/, "event"], [/\byou behold (.*)$/, "hand"], [/^(an? [a-z ]*?) (?:was|were) sacrificed this way$/, "sacrifice"], [/^(an? [a-z ]*?) (?:was|were) (?:beheld|returned this way)$/, "hand"],
  [/^you put (an? .*?) onto the battlefield this way$/, "enters"], [/^you put (an? .*?) into your hand this way$/, "hand"], [/^you sacrificed (an? .*?) this way$/, "sacrifice"], [/^the sacrificed [a-z]+ was (an? .*)$/, "sacrifice"], [/^(an? [a-z ]*?) is milled this way$/, "hand"],
  [/^(.*) entered the battlefield under your control this turn$/, "enters"], [/^you attacked with (.*?) this turn/, "attacks"], [/^(.*) attacked this (?:turn|combat)$/, "attacks"], [/^mana from (a treasure) was spent/, "sacrifice"], [/^(.*among unlocked doors of rooms) you control$/, "control"], [/^you've (activated a loyalty ability) this turn$/, "event"]];
// "if none of them were cast or no mana was spent to cast them": what counts is put into play by something else
const UNCAST = /^none of them were cast or no mana was spent to cast them$/;
const THEY_BLED = /\b(?:an|each) opponent (?:who )?lost life this turn\b/;
function gateOfCondition(c) {
  if (c === MAX_SPEED) return { on: "have", act: "max_speed", when: MAX_SPEED };
  if (c && THEY_BLED.test(c)) return { on: "event", act: "opp_life_loss", when: "an opponent lost life this turn" };
  if (c && /\bnoncombat damage (?:this|last) turn\b/.test(c)) return { on: "event", act: "burn", when: plainWords(c) };
  if (c && c.indexOf(" cast a spell") > 0 && /\byou (?:didn't|haven't) cast a spell\b/.test(c)) { const d = deedOf(c); if (d) return Object.assign(d, { when: plainWords(c.split(/ and (?=(?:this|~|it) )/)[0]) }); }
  const loyal = c && c.indexOf("loyalty counters among") > 0 && /^there are ([a-z-]+|\d+) or more loyalty counters among [a-z]+ you control$/.exec(c); if (loyal) return { on: "event", act: "built_up", n: num(loyal[1]) || ({ "twenty-five": 25, thirty: 30, fifteen: 15 })[loyal[1]] || 20, when: plainWords(c) };
  if (c && UNCAST.test(c)) return { on: "event", act: "uncast", when: "a nontoken creature you control enters without being cast" };
  if (!c || /\b(?:don't|didn't|haven't|hasn't|doesn't|isn't|not|no|opponents?)\b|triggered ability/.test(c)) return null;
  if (c && c.indexOf(MAX_SPEED + " and ") === 0) { const rest = conditionGate(c.slice(MAX_SPEED.length + 5)), g = conditionGate(MAX_SPEED); return rest ? Object.assign({}, g, { also: [rest] }) : g; }
  const halves = / and (?=(?:you|it|there|a|at least|creatures|~) )/.test(c) && !/, |\bboth\b/.test(c) && ANY_DEED.test(c) ? c.split(/ and (?=(?:you|it|there|a|at least|creatures|~) )/) : []; if (halves.length > 1) { const l = halves.map(conditionGate).filter(Boolean); return l.length > 1 ? Object.assign({}, l[0], { also: l.slice(1) }) : l[0] || null; }   // "you descended this turn and there are three or more bore counters on it"
  const either = /^you do or if (you control .*)$/.exec(c), held = either && conditionGate(either[1]); if (held) return Object.assign({}, held, { when: held.when.replace("you control", "you reveal or control") });   // "you may reveal a Dinosaur card. If you do or if you control another Dinosaur"
  const list = /^((?:[^,]+, )+(?:and\/or|and|or) [^,]+)/.exec(c); c = list ? list[1] : c.split(", ")[0];     // the ability table sometimes leaves half of the effect in the condition
  if (/^(?:he's|she's|it's|~ is) equipped$/.test(c)) return { on: "control", sub: ["Equipment"], when: plainWords(c) };
  const two = /^(an? [a-z]+) and (an? [a-z]+) attacked this combat$/.exec(c); if (two) { const a = askedFor(two[1]), b = askedFor(two[2]); if (a && b) return Object.assign({ on: "attacks" }, a, { when: plainWords(c), also: [Object.assign({ on: "attacks" }, b, { when: plainWords(c) })] }); }
  let on = "is", m = /^(?:it's|that (?:creature|permanent|card|spell|land) (?:is|was)|it was|the token is) (an? .*|another .*|legendary.*)$/.exec(c);
  for (let i = 0; !m && i < COND_AT.length; i++) { m = COND_AT[i][0].exec(c); on = COND_AT[i][1]; }
  const a = m && askedFor(m[1]); if (!a) { const d = deedOf(c); return d ? Object.assign(d, { when: plainWords(c) }) : null; }
  if (on === "is" && /\bcards?$/.test(c)) { on = "hand"; a.other = true; }                      // "if it's a Hero card": a card from your library or graveyard
  if (on === "sacrifice" || on === "enters" || on === "hand" && / this way$/.test(c)) a.other = true;                                    // what has just entered or died was another card
  return Object.assign({ on: on }, a, { when: plainWords(c) });
}
// Part of an effect can have a limit of its own: "you gain 1 life. If it's a Spider, put a +1/+1 counter on it", "create a 1/1 Monk for each Shrine you control".
// The sentence with the limit is read once more on its own, and what it does gets the limit: `within` for a condition, `per` for an amount that counts special cards.
// "You may sacrifice a Food. If you do, draw a card": the condition stands in the sentence before
function earlier(s, before, t) {
  const pay = /^(?:if|when) you do, /.test(s) && /\byou may ((?:sacrifice|tap|exile|return|remove|discard|reveal|behold) [^.]*)\.$/.exec(before); if (pay) return costGate({ text: pay[1] });
  const from = /^if you cast an? (?:[a-z]+ )?spell this way\b/.test(s) && /\bcast (?:an? )?([^.]*?) spells? (from [^.]*)/.exec(t), what = from && askedFor(from[1]); if (what) return Object.assign({ on: "cast" }, what, { when: "you cast " + an2(plainWords(from[1])) + " spell " + plainWords(from[2].replace(/ by paying .*| (?:this|each) turn.*/, "")) });   // "You may cast Ninja or Turtle spells from the top of your library. If you cast a spell this way"
  const own = /^if (?:you controlled that (?:permanent|artifact|enchantment)|a permanent you controlled (?:or a token )?was destroyed this way)\b/.test(s) && /\btarget ([a-z, ]+?)(?: an opponent.*| you .*)?\.$/.exec(before), mine = own && askedFor(own[1]); return mine ? Object.assign({ on: "sacrifice" }, mine, { when: "you destroy " + an2(plainWords(own[1])) + " of your own" }) : null;
}
function an2(w) { return (/^[AEIOU]/i.test(w) ? "an " : "a ") + w; }
const LIMIT_HINT = /\b(?:if|when you do|as long as|while|for each|number of)\b/, SPECIAL_HINT = /\b(?:artifact|enchantment|planeswalker|token|legendary|equipped|loyalty|crime|exhaust|explore|expend|warped|saddled|in your graveyard|descended|mana was spent|power \d|power is \d|another spell|more spells|more cards this|gained|dilemma|evidence|died this turn|died under your control this turn|opponent who lost life|didn't cast a spell|haven't cast a spell)/;
function markLimits(cl, fx, from) {
  const t = cl._t; if (!LIMIT_HINT.test(t) || from >= fx.length || !(SPECIAL_HINT.test(t) || t.split(/[^a-z'-]+/).some(w => w.length > 2 && subtypeOf(w)))) return;
  const own = t.replace(/"[^"]*"?/g, q => /\."$/.test(q) ? "\u00a7." : "\u00a7");   // a quoted ability belongs to the token or creature that gets it
  const parts = own.split(/(?<=[.;]) +/), coin = parts.findIndex(x => /^(?:if|when) you do, flip a coin/.test(x));
  parts.forEach((s, i) => {
    const c = /(?:^|[ ,])(?:if|as long as|while) ([^.;]*?)(?=, |\.|;|$)/.exec(s), list = c && /(?:^|[ ,])(?:if|as long as|while) ((?:[^.,;]+, )+(?:and\/or|and|or) [^.,;]+)(?=, |\.|;|$)/.exec(s), paid = /for each (mana from an? [a-z]+) spent to cast/.exec(s), source = paid && askedFor(paid[1]), g = c && conditionGate((list || c)[1]) || source && Object.assign({ on: "event" }, source, { when: plainWords(paid[1]) + " was spent on it" }) || (s.indexOf("lost life this turn") > 0 && /\bfor each opponent who lost life this turn\b/.test(s) ? conditionGate("an opponent lost life this turn") : null) || earlier(s, parts[i - 1] || "", own) || coin > 0 && i > coin && /^when you (?:win|lose) the flip, /.test(s) && earlier(parts[coin], parts[coin - 1], own);
    const n = /(.{0,5})(for each|the number of) ((?:other |attacking |untapped |nontoken |differently named )*[a-z'-]+(?:(?:,? and\/or |,? and |,? or |, | )[a-z'-]+)*?) (cards? )?(you control|in your graveyard)( with power \d+ or (?:less|greater))?/.exec(s), per = n && !/plus $/.test(n[1]) && askedFor((n[3].replace(/\band\b/g, "or") + (n[6] || "")));   // "2 plus the number of ..." is worth something without them
    if (!g && !per) return;
    // a count belongs to its own half of the sentence: "create a Spider, then you gain 1 life for each Spider you control" makes one Spider in any deck
    const half = g || !n ? s : s.slice(s.lastIndexOf(", then ", n.index) + 1).split(/, then (?!.*(?:for each|the number of))/)[0], says = (c && / this way$/.test(c[1]) ? s.replace(c[0], "") : half) + (g && /\bexile the top [^.]*\.$/.test(s) && /^you may (?:play|cast) (?:that card|those cards|it|them)\b/.test(parts[i + 1] || "") ? " " + parts[i + 1] : ""), alone = readEffects(says, { kind: cl.kind, _t: says, _trig: cl._trig, _cost: cl._cost, _base: cl._base, _cond: cl._cond, repeat: cl.repeat }, []);
    alone.forEach(e => { const hit = fx.slice(from).find(x => x.k === e.k && x.n === e.n && String(x.kw) === String(e.kw) && x.p === e.p && x.kind === e.kind && !x.within && !x.per && !x.granted); if (!hit) return; const scales = e.k !== "grant" && (n && n[2] === "for each" ? typeof e.n === "number" || e.k === "pump" || e.k === "mana" || e.n === "X" : e.n === "X" || e.p === "X" || e.t === "X"); if (g) hit.within = g.on === "is" && /\b(?:another|other) target\b/.test(t) ? Object.assign({ other: true }, g) : g; if (per && scales) hit.per = Object.assign({ on: /graveyard/.test(n[5]) ? "graveyard" : "control" }, per, { each: plainWords(n[3]) + " " + (n[4] || "") + n[5] + (n[6] || "") }); });
  });
}

// ----- costs -----
const TAP_OTHERS = new RegExp("tap " + N + " (?:other )?untapped ([^,]*)"), SAC_COST = new RegExp("sacrifice " + N + "? ?(?:other )?([^,]*)"), REMOVE_COST = new RegExp("remove " + N + " ([a-z+/1-]+ )?counters? from (.*)");
function readCost(mana, other) {
  const o = normalizeCost(other), c = {}; let m;
  if (mana) { c.mana = mana; c.mv = manaOf(mana); if (/\{X\}/.test(mana)) c.x = true; }
  if (!o) return Object.keys(c).length ? c : null;
  c.text = other.trim();
  if (/(^|, )tap(,|$)/.test(o)) c.tapSelf = true;
  if ((m = TAP_OTHERS.exec(o))) c.tapOthers = { n: amount(num(m[1]), 2), what: readFilter(m[2].replace(/ you control.*/, "")), phrase: m[0] };
  if ((m = SAC_COST.exec(o))) {
    if (/sacrifice (~|this)/.test(o) || /^sacrifice (?!an?\b|another|two|three|four|five|one|x\b)/.test(m[0])) c.sacSelf = true;
    else c.sacrifice = { n: amount(num(m[1]), 2), what: readFilter(m[2]), phrase: m[0] };
  }
  if (/discard (~|this card)/.test(o)) c.discardSelf = true;
  else if ((m = /discard (a|an|two|three|your|another) ?([^,]*)/.exec(o))) c.discard = { n: m[1] === "your" ? 3 : amount(num(m[1])), what: m[2].replace(/^cards?$/, "") };
  if ((m = /pay (\d+|x) life/.exec(o))) c.life = m[1] === "x" ? "X" : +m[1];
  if ((m = REMOVE_COST.exec(o))) c.removeCounter = { n: amount(num(m[1]), 2), kind: (m[2] || "any").trim(), from: /~|this/.test(m[3]) || !/you control/.test(m[3]) ? "self" : "any_of_yours" };
  if (/exile (~|this card) from your graveyard/.test(o)) c.exileSelfFromGraveyard = true;
  else if (/exile .* from your graveyard|collect evidence|forage/.test(o)) c.exileFromGraveyard = true;
  else if (/exile (~|this)/.test(o)) c.exileSelf = true;
  if (/waterbend/.test(o)) c.waterbend = true;
  if ((m = /blight (\d+|x)/.exec(o))) c.blight = m[1] === "x" ? "X" : +m[1];
  if ((m = /loyalty ([+-]?)(\d+|x)/.exec(o))) c.loyalty = (m[1] || "") + m[2].toUpperCase();
  if (/return (an?|this|~)[^,]* to its owner's hand/.test(o)) c.returnToHand = true;
  if ((m = /^crew (\d+)/.exec(o))) c.crew = +m[1];
  if ((m = /^saddle (\d+)/.exec(o))) c.saddle = +m[1];
  if (/power-up/.test(o)) c.powerUp = true;
  if (/put a [a-z]+ counter on/.test(o)) c.addCounter = /put a ([a-z]+) counter/.exec(o)[1];
  return c;
}
function normalizeCost(s) { return String(s || "").toLowerCase().replace(/−/g, "-").replace(/’/g, "'").trim(); }

// ----- zones -----
// The table files nearly every activated ability under "battlefield". An ability that moves its own card out of your hand or graveyard, as a cost or as its effect, works
// only from there (rule 113.6): "{2}{B}, Discard this card: ...", "{3}, Exile this card from your graveyard: ...", "{1}{B}: Return this card from your graveyard to the battlefield".
const FROM_ZONE = /(?:^|, |\band |\bthen )(?:exile|put|return|reveal|shuffle) ~(?: and [^,.]*?)? from your (hand|graveyard)\b/;
// "Mountaincycling {2}" is cycling with a search in place of the card you draw (rule 702.29e): an activated ability from your hand, which the table files as a line without a cost
const TYPECYCLING = /^((?:[a-z]+ )?[a-z]+)cycling ((?:\{[^}]+\})+)\.?$/;
function ownZone(cl) {
  const k = cl.costLeftOfColon || {}, m = FROM_ZONE.exec(cl._costSays || "") || FROM_ZONE.exec(cl._t.replace(/"[^"]*"?/g, "")); return m ? m[1] : k.discardSelf ? "hand" : cl.worksFrom;
}
// A printed line can have several sentences ("{6}, {T}: Destroy target permanent. This ability costs {3} less ..."). The table gives each its own row and repeats the whole
// cost there, but you pay it once: the later rows hang on the first. Two lines with the same cost are two abilities.
function sameLine(face, a, b) {
  const start = x => x.effectRightOfColon.toLowerCase().replace(/[.\s]+$/, "").slice(0, 24), x = start(a), y = start(b); if (/^equip/.test(y)) return false;
  return (face.oracle || "").toLowerCase().split("\n").some(l => { const i = l.indexOf(x); for (let j = i < 0 ? -1 : l.indexOf(y, i + 1); j >= 0; j = l.indexOf(y, j + 1)) if (/[.,;] $/.test(l.slice(0, j))) return true; return false; });
}

// When can this clause do its work?
const WINDOW_OF_FAM = { enters_self: "etb_immediate", cast_self: "etb_immediate", door: "precombat_main", turned_up: "instant_any", chapter: "precombat_main", end_step: "end_step", upkeep: "upkeep_delayed",
  combat_begin: "combat", main: "precombat_main", attacks: "combat", attacks_self: "combat", blocks: "combat", damage_player: "combat", deals_damage: "combat", landfall: "precombat_main", enters: "instant_any" };

// Reads all rows of one card.  Returns clauses with the public fields of Block 2 plus working fields that start with "_" and are never written out.
// "another Frog | Rabbit, Raccoon, or Squirrel you control enters, put ...": the ability table cuts every trigger at its first comma, also when that comma sits inside a list.
// [1] is the rest of the list, [2] the real effect.
const CUT_LIST = /^(?!(?:[Uu]ntil|[Ww]hen|[Ww]henever|[Aa]t|you|it|he|she|they|that|this|each|target|draw|put|create|if|may|exile|return|sacrifice|look|choose|deal|destroy|untap|tap|gain|discard|mill|scry|surveil|then|for|until|reveal|search|double|attach|up)\b)((?:(?:the )?[A-Za-z][\w'’-]*(?: [\w'’-]+){0,3}, )*(?:or|and|and\/or) [^,]+|non-?[A-Za-z]+ [^,]+), ([\s\S]+)$/;
// "Then if you control three or more Bears, draw two cards.": the table files the whole sentence under the condition and leaves the bare word "Then." as the effect.
// The outcome starts after the first comma that a verb or a new subject follows, so "a Mutant, Ninja, or Turtle, double the number" is cut in the right place.
const OUTCOME = "(?:each|you|it|he|she|they|that|this|there|target|another|up to|draw|put|create|exile|return|sacrifice|destroy|untap|tap|gain|lose|discard|mill|scry|surveil|search|double|attach|remove|transform|repeat|copy|blight|take|choose|deal|reveal|look|add)\\b";
const TURNS_AT = new RegExp("^((?:(?!, " + OUTCOME + ").)+), (" + OUTCOME + ".*)$", "i"), HIDDEN_TRIGGER = /^(?:[A-Z][^.]{0,40} \u2014 )?(?:When|Whenever|At) ((?!you next )[^,]+?)(?:\.|, (.+))$/;
const sentence = s => cap(s) + (/[.!?")]$/.test(s) ? "" : ".");
// "total toughness 10 or greater and total toughness 20 or greater": the second says it all, and so does one half of "X and X"
function sayOnce(cond) {
  const mask = t => t.toLowerCase().replace(/\b(?:one|two|three|four|five|six|seven|eight|nine|ten|\d+)\b/g, "#");
  for (let i = cond.indexOf(" and "); i >= 0; i = cond.indexOf(" and ", i + 1)) if (mask(cond.slice(0, i)) === mask(cond.slice(i + 5))) return cond.slice(i + 5);
  return cond;
}
// "Max speed (long dash) {T}: Add {C}{C}.": the words in front are no label but a condition. The ability is there only at speed 4 (rule 702.178a). Speed starts at 1 and goes up by one,
// at most once in each of your turns, and only when an opponent loses life in it (rule 702.179). The ability table leaves the words out, so the printed line decides.
const MAX_SPEED = "you have max speed";
function underMaxSpeed(face, when, cost, mana, does) {
  const says = String(does).replace(/\.$/, "").slice(0, 60), lines = face.oracle.split("\n"), holds = l => l.indexOf(says) >= 0 && (!when || l.indexOf(when) >= 0) && (!mana || l.indexOf(mana) >= 0);
  return lines.some(l => l.indexOf("Max speed \u2014 ") === 0 && holds(l)) && !lines.some(l => l.indexOf("Max speed \u2014 ") !== 0 && holds(l));
}
function readClauses(c, rows, faces) {
  const out = [], byId = {}, frontRe = selfNameRegex(faces.front.name, c.legendary), backRe = faces.back ? selfNameRegex(faces.back.name, /Legendary/.test(faces.back.typeLine)) : null;
  let level = 0, inReminder = false, trigger = {};
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]; if (r.Kind === "Card") continue;
    const back = r.Face === "Back", re = back && backRe ? backRe : frontRe, face = back ? faces.back || faces.front : faces.front;
    const cl = { abIndex: +r["#"], kind: KIND[r.Kind] || "static", worksFrom: r["Works From"] === "stack (as a spell)" ? "stack" : r["Works From"] || "battlefield" };
    if (back) cl.face = "back";
    let does = r.Does, cond = r["If (Condition)"], other = r["Other Cost"], striation = null, m;
    // a reminder that the source broke over two lines is still a reminder, not two abilities
    if (does[0] === "(" && does.indexOf(")") < 0) { inReminder = true; continue; } if (inReminder) { inReminder = !/\)/.test(does); continue; }
    if (cond && does.length < 16 && /^activate only\.?$/i.test(does.trim()) && out.length) { const prev = out[out.length - 1]; if ((prev.face || "") === (back ? "back" : "") && (prev.kind === "loyalty" || prev.kind === "activated")) { const L = prev.limitsAndTiming = Object.assign({}, prev.limitsAndTiming); L.text = (L.text ? L.text + ", " : "") + "only if " + cond; cl.limitOf = prev.abIndex; } }
    // "if Quicksilver, Brash Blur is in your opening hand, ...": cut at the comma in the card's own name
    if (cond && face.name.indexOf(cond + ", ") === 0 && does.indexOf(face.name.slice(cond.length + 2)) === 0 && (m = /^([^,]+), (.+)$/.exec(does))) { cond += ", " + m[1]; does = cap(m[2]); }
    // "6+ | Flying": a station striation. The Other Cost column sometimes carries the threshold of an activated ability.
    const bar = does.indexOf("+ |") > 0 || other.indexOf("+ |") > 0; if (bar && (m = /^(\d+)\+ \| ?(.*)$/.exec(does))) { striation = +m[1]; does = m[2]; }
    if (bar && (m = /(?:^|, )(\d+)\+ \|/.exec(other))) { striation = +m[1]; other = other.replace(/,? ?\d+\+ \|/, ""); }
    if (cl.kind === "static" && (m = /^Crew (\d+)\. Activate only /.exec(does))) { cl.kind = "activated"; other = "crew " + m[1]; does = "crew"; }   // a crew ability with a limit behind it is still a crew ability
    let parent = null;
    if (cond && (m = /mode of #(\d+)/.exec(cond))) { parent = byId[m[1]] || null; cond = ""; cl.modeOf = +m[1]; }
    let when = r["When (Trigger)"];
    if (does.length < 9 && /^then\.?$/i.test(does.trim()) && (m = TURNS_AT.exec(cond))) { cond = sayOnce(m[1]); does = sentence(m[2]); }
    // "Descend 4 (long dash) Whenever ~ attacks, if ...": behind an ability word the trigger itself ends up in the effect column, and the outcome once more in the condition
    if (cl.kind === "static" && (m = HIDDEN_TRIGGER.exec(does))) { const cut = !m[2] && TURNS_AT.exec(cond); if (m[2] || cut) { cl.kind = "triggered"; when = m[1]; if (cut) cond = cut[1]; does = sentence(m[2] || cut[2]); } }
    if (when && /\d$/.test(when) && (m = /^(\d{3}[^,]*), (.+)$/.exec(does))) { when += "," + m[1]; does = sentence(m[2]); }   // "there are 1,000 or more time counters on ~, sacrifice it": cut at the comma in the number
    // "transforms into Ashling | Rekindled, you may discard a card": cut at the comma in a name
    if (when) for (const f of [faces.front, faces.back]) { const at = f ? f.name.indexOf(", ") : -1; if (at > 0 && when.slice(-at) === f.name.slice(0, at) && does.indexOf(f.name.slice(at + 2)) === 0 && (m = /^([^,]*), (.+)$/.exec(does.slice(f.name.length - at - 2)))) { when += ", " + f.name.slice(at + 2) + m[1]; does = sentence(m[2]); break; } }
    if (when && face.name.indexOf(", ") > 0 && / into [^,]+$/.test(when) && when.slice(-face.name.indexOf(", ")) === face.name.split(", ")[0]) when += face.name.slice(face.name.indexOf(", "));
    // A replacement effect ("if X would happen, Y instead") is not an intervening "if" (rule 603.4): put the sentence back together.
    let replacement = false;
    if (cond && /\bwould\b/.test(cond)) { replacement = true; does = (/^until end of turn\.?$/i.test(does.trim()) ? "Until end of turn, if " + cond + "." : /, and\.?$/.test(does) ? cap(does.replace(/\.$/, "")) + " if " + cond + "." : "If " + cond + ", " + does); cond = ""; }
    if (does[0] === "L" && /^Level (\d)/.test(does)) level = +RegExp.$1;
    if (when && cl.kind === "triggered" && (m = CUT_LIST.exec(does))) { if (cond) cond += ", " + m[1]; else when += ", " + m[1]; does = cap(m[2]); }
    if (when && when === trigger.cut && trigger.whole.indexOf(when + ", ") === 0) when = trigger.whole; else trigger = { cut: r["When (Trigger)"], whole: when };   // the second half of the same ability had its trigger cut at the same comma
    cl._t = lean(normalize(does, re)); if (/^~\.?$/.test(cl._t)) cl._t = normalize(does);   // a card named like the one thing it tells you to do ("Manifest dread.")
    cl._when = normalize(when, re);
    cl._cond = normalize(cond, re);
    let cost = readCost(r["Mana Cost"], other);
    // "Equip—Pay {3} or discard a card": the ability table keeps only the first half, so go back to the printed line
    if (cl._t === "equip" && (m = /\bEquip—([^\n]*)/.exec(face.oracle || ""))) {
      const line = m[1].replace(/ Activate only.*$/, "").replace(/\.\s*$/, ""), pay = /\{[^ ]*\}/.exec(line), either = /^Pay (\{[^ ]+\}) or (.*)$/.exec(line);
      if (either) cost = { mana: either[1], mv: manaOf(either[1]), text: "or instead: " + either[2], orElse: readCost("", either[2]) };
      else cost = readCost(pay ? pay[0] : "", line.replace(/\{[^ ]*\},? ?/, ""));
      cl._t = "equip—" + line.toLowerCase(); does = "equip";
    }
    if (cost && cl.kind !== "alt_cast") cl.costLeftOfColon = cost; if (cost && cost.text) cl._costSays = normalize(cost.text, re);
    if (cl.kind === "alt_cast") { m = /\(([a-z-]+)\)/.exec(does.toLowerCase()); cl._alt = { mode: m ? m[1] : "alt", mana: r["Mana Cost"], mv: manaOf(r["Mana Cost"]), from: r["Works From"] }; cl.costLeftOfColon = { mana: r["Mana Cost"], mv: manaOf(r["Mana Cost"]) }; }
    if (cl._t.indexOf("beam me up {") === 0 && (m = /^beam me up ((?:\{[^}]+\})+)/.exec(String(does).trim().toLowerCase()))) {   // TRK: cast again from the graveyard, returning a creature you control to hand (rule 702.196)
      cl.kind = "alt_cast"; cl.worksFrom = "graveyard"; cl._alt = { mode: "beam_me_up", mana: m[1].toUpperCase(), mv: manaOf(m[1].toUpperCase()), from: "graveyard" };
      cl.costLeftOfColon = { mana: m[1].toUpperCase(), mv: cl._alt.mv, text: "return a creature you control to its owner's hand" };
    }
    if ((face.oracle || "").indexOf("Max speed \u2014 ") >= 0 && underMaxSpeed(face, when, other, r["Mana Cost"], r.Does)) { cond = MAX_SPEED + (cond ? " and " + cond : ""); cl._cond = MAX_SPEED + (cl._cond ? " and " + cl._cond : ""); cl._max = true; }
    if (when) cl.triggerWhen = when;
    if (cond) cl.conditionIf = cond;
    cl.effectRightOfColon = does;
    if (replacement) cl.replacement = true;
    // "Equip {4}. This ability costs {1} less ..." is filed as a static line, but it is an activated ability at sorcery speed. So is "Equip worthy {1}", which counts as the first equip if there is no plain one
    if (cl.kind === "static" && ((m = /^equip ((?:\{[^}]+\})+)/.exec(cl._t)) || (m = /^equip [a-z]+ ((?:\{[^}]+\})+)/.exec(cl._t)) && !/(?:^|\n|\u2014 )Equip(?: \{|\u2014)/.test(face.oracle || ""))) { cl.kind = "activated"; cl.costLeftOfColon = { mana: m[1].toUpperCase(), mv: manaOf(m[1].toUpperCase()) }; cl._equipLine = true; }
    if (cl.kind === "static" && (m = /^disguise ((?:\{[^}]+\})+)\. /.exec(cl._t))) { cl.kind = "activated"; cl.costLeftOfColon = { mana: m[1].toUpperCase(), mv: manaOf(m[1].toUpperCase()) }; cl._maskLine = true; }   // "Disguise {5}{R}. This cost is reduced by {1} for each ..."
    if (!cl.costLeftOfColon && (cl.kind === "static" || cl.kind === "spell") && cl._t.indexOf("cycling {") > 0 && (m = TYPECYCLING.exec(cl._t))) {
      const land = m[1] === "basic land" ? "basic land" : subtypeOf(m[1]) || m[1]; cl.kind = "activated"; cl.costLeftOfColon = { mana: m[2].toUpperCase(), mv: manaOf(m[2].toUpperCase()), text: "discard this card", discardSelf: true }; cl._typecycling = land;
      cl.effectRightOfColon = does.replace(/\s*(?:\{[^}]+\})+\.?$/, "");   // the word as printed. Its payment stands on the left now
    }
    if (cl.kind === "activated") cl.worksFrom = ownZone(cl);
    if (cl.kind === "activated" && cl.costLeftOfColon) { const k = cl.costLeftOfColon, first = out.find(x => x.kind === "activated" && x.face === cl.face && !x._head && x.costLeftOfColon && x.costLeftOfColon.mana === k.mana && x.costLeftOfColon.text === k.text && sameLine(face, x, cl)); if (first) cl._head = first; }
    // limits and timing
    const lim = r.Limits.toLowerCase(), L = {};
    if (cl._equipLine || lim && /sorcery/.test(lim)) L.sorcerySpeedOnly = true;
    if (lim && /once per turn|once each turn/.test(lim) || cl._t.indexOf("only once each turn") >= 0) L.oncePerTurn = true;
    if (lim && /once \(exhaust\)/.test(lim) || (cost && cost.powerUp)) L.onceEver = cost && cost.powerUp ? "power-up" : "exhaust";
    if (!L.onceEver && cl.kind === "activated" && /Activate only once\.(?! )|Activate only once\. *(\n|$)/.test(face.oracle || "")) { const line = face.oracle.split("\n").find(x => /Activate only once\./.test(x)); if (line && line.indexOf(does.slice(0, 24)) >= 0) L.onceEver = "once"; }
    if (!L.onceEver && cl.kind === "activated" && lim && /\band only once$/.test(lim.replace(/[.\s]+$/, ""))) L.onceEver = "once";
    if (lim && /only during your turn/.test(lim)) L.yourTurnOnly = true;
    if (level && !/^Level/.test(does) && cl.kind !== "keyword") L.level = level;
    if (striation !== null) L.stationThreshold = striation;
    const extra = lim && r.Limits.replace(/sorcery speed|once per turn|once \(exhaust\)|one loyalty ability per turn|only during your turn/gi, "").replace(/^[,\s]+|[,\s]+$/g, "");
    if (extra) L.text = extra; else if (cl._maskLine) L.text = "turn face up";
    if (Object.keys(L).length) cl.limitsAndTiming = L;
    cl._atoms = r.Atoms; cl._parent = parent; cl._face = face; cl._stn = striation;
    cl._trig = cl._when ? readTrigger(cl._when) : parent ? parent._trig : null;
    if (cl.kind === "chapter") cl._trig = { fams: ["chapter"], self: true, oneShot: true, w: cl._when };
    cl._cost = cl.costLeftOfColon || (parent && parent._cost) || null;
    cl._base = parent && (cl.kind === "mode") ? parent._base || parent.kind : cl.kind;
    // how often, and in which window
    const c0 = cl._cost || {}, lim0 = cl.limitsAndTiming || (parent && parent.limitsAndTiming) || {};
    cl._sorcery = !!lim0.sorcerySpeedOnly || cl._base === "loyalty" || (cl._base === "spell" && !face.instant);
    if (cl._base === "static" || cl._base === "keyword") cl.repeat = "static";
    else if (cl._base === "triggered") cl.repeat = cl._trig.oneShot ? "one_shot" : lim0.oncePerTurn || /triggers only once each turn|for the first time each turn/.test(cl._t + cl._when) ? "once_per_turn" : "repeatable";
    else if (cl._base === "activated") cl.repeat = lim0.onceEver ? "once_ever" : c0.sacSelf || c0.exileSelf || c0.discardSelf || c0.exileSelfFromGraveyard ? "one_shot" : c0.tapSelf || lim0.oncePerTurn ? "once_per_turn" : "repeatable";
    else if (cl._base === "loyalty") cl.repeat = "once_per_turn";
    else if (cl._base === "alt_cast") cl.repeat = "one_shot";
    else cl.repeat = "one_shot";
    if (/^level \d/.test(cl._t)) cl.repeat = "once_ever";
    if (cl.kind === "chapter" && (cl._when.match(/\b[ivx]+\b/g) || []).length >= 3) { cl.repeat = "once_per_turn"; cl._chapters = true; }
    // "If a creature an opponent controls would die, exile it instead. When you do, create ...": the second half triggers each time (rule 603.12)
    if (cl._base === "static" && cl._t.indexOf(" would die, ") > 0 && (m = /^if ([^,]*? would die), exile it instead\. when you do, /.exec(cl._t))) { cl.repeat = "repeatable"; cl._each = m[1]; }
    if (parent && cl.kind === "mode" && /hasn't been chosen(?! this turn)/.test(parent._t)) cl.repeat = "one_shot";
    if (cl.repeat === "repeatable" && /(player|opponent) gains control of ~/.test(cl._t)) cl.repeat = "one_shot";   // you only get to do this once
    if (cl.repeat === "repeatable" && cl._trig && /counter is put on ~$|^there are /.test(cl._trig.w) && /(?:^|counters on ~, )(?:sacrifice|exile) (?:~|it)\b/.test(cl._t)) { cl.repeat = "one_shot"; cl._last = true; }   // "When the fourth plan counter is put on it, sacrifice it, draw a card": after that the card is gone
    // "Then if it has five or more point counters on it, sacrifice it and create a Treasure token": past the threshold the card is gone or turned over, so that happens once
    if ((cl.repeat === "repeatable" || cl.repeat === "once_per_turn") && cl._cond && !/\byou may\b|\bunless\b/.test(cl._t) && (/(?:^|[,.] |\band )(?:sacrifice|exile|transform) ~/.test(cl._t) || /\bit has |counters on it$/.test(cl._cond) && /(?:^|[,.] |\band )(?:sacrifice|exile|transform) it\b/.test(cl._t) || /\buntap ~ and transform it\b/.test(cl._t))) cl.repeat = "one_shot";
    if (cl._base === "triggered" || cl._base === "chapter") { const f = cl._trig.fams, w = f.map(x => WINDOW_OF_FAM[x]).filter(Boolean); cl.window = w[0] || "instant_any"; }
    else if (cl._base === "activated" || cl._base === "loyalty") cl.window = cl._sorcery ? "precombat_main" : "instant_any";
    else if (cl._base === "spell" || cl._base === "alt_cast" || cl._base === "extra_cost") cl.window = face.instant || (c.kw.indexOf("flash") >= 0) ? "instant_any" : "precombat_main";
    else cl.window = cl._each ? "instant_any" : "static";
    byId[r["#"]] = cl; out.push(cl);
  }
  return out;
}

/* ================================================================== */
/* 4. EFFECTS OF A CLAUSE                                              */
/* ================================================================== */
// readEffects() turns the right-hand side of one clause into small facts such
// as { k:"draw", n:2 } or { k:"grant", kw:"trample", to:"attached" }.  It works
// on the printed words, so rows the v0.6.2 compiler marks opaque still count.

const OPP = /(target opponent|each opponent|each of your opponents|your opponents|that opponent|an opponent|its controller|its owner|their controllers?|their owners?|cards?'s? owners?|that player|defending player|the player|they)\b[^,.;]*$/;
function scopeOf(s) {                                               // whose permanent does the phrase talk about?
  s = s.trim();
  if (/creatures? target (player|opponent) controls/.test(s)) return /opponent/.test(s) ? "opp_team" : "team";
  if (/\btarget\b/.test(s)) return /you control/.test(s) && !/don't control/.test(s) ? "target_own" : /(opponents?('s)? control|you don't control|defending player controls|that player controls)/.test(s) ? "target_opp" : "target_any";
  if (/\b(equipped|enchanted|fortified)\b/.test(s)) return "attached";
  if (/opponents? controls?\b/.test(s)) return "opp_team";
  if (/\byou control\b/.test(s)) return /^(?:.*\b(?:then|and|,) )?(a|an|another|one|up to one|up to two|that|the(?= creature you control)) [^,]*you control/.test(s) ? "target_own" : "team";
  if (/^(each|all) /.test(s)) return "everyone";
  if (/\b(that (creature|permanent|token|artifact|vehicle)|those|the token|each of (them|those)|them)\b/.test(s)) return "that";
  if (/~|\b(it|he|she|they|him|her)\b|^$/.test(s)) return "self";
  return "other";
}
// "Whenever a creature you control attacks alone, it gains double strike": the bonus is for the creature that attacks
const ITS_OWN = /^(?:an?|another|one or more) (?:[a-z'-]+ )*creatures? you control (?:attacks|blocks|becomes blocked|enters?)\b/;
function theirOwn(cl, to, who) {
  const tr = cl._trig; if (to !== "self" || !tr || tr.self || !ITS_OWN.test(tr.w) || !/^(?:[^.]*\. )?(?:until end of turn, )?(?:it|that creature)(?: gets? [+-][0-9x]+\/[+-][0-9x]+(?: until end of turn)?,? and)?\s*$/.test(who.trim() + " ")) return null;
  return { alone: /\battacks (?:a player )?alone\b/.test(tr.w) || undefined };
}
// "target Ally you control", "target creature with power 2 or less": who may be chosen?  Plain "target creature" needs no filter.
function lastPart(s) { return s.split(/, then /).pop(); }            // "create a Villain token, then creatures you control get +1/+0": the second half says who gets it
function targetFilter(s) {
  const i = s.lastIndexOf("target "); if (i < 0) return undefined;
  let p = s.slice(i + 7).replace(/,? and (?:an?|one|two|three) [a-z0-9+\/-]+ counters? .*$/, ""); const e = p.search(/\b(gets?|gains?|can't|has|have|becomes?|until|to|then|and (put|untap|it|you))\b|[.;]/); if (e > 0) p = p.slice(0, e);
  const f = readFilter(p); if (/\+1\/\+1 counter on it/.test(p)) f.withCounter = true;
  if (/\b(?:artifact|enchantment) creatures?\b/.test(p) && !f.either) f.both = true;                    // "target artifact creature" has to be both
  if (f.types && f.types.indexOf("creature") >= 0 && f.sub === undefined && !f.both) delete f.types; delete f.other; if (!/^(?:[a-z'-]+ ){0,3}tokens?\b/.test(p)) delete f.token; if (f.sub && /\b(?:another|other) $/.test(s.slice(0, i))) f.other = true;   // "another target Goblin": not this one
  return Object.keys(f).length ? f : undefined;
}
// "hexproof from each of its colors", "hexproof from monocolored", "protection from instants": that keeps off a part of what the plain keyword keeps off (rules 702.11d and 702.16a)
const LIMITED = { hexproof: /\bhexproof from ([a-z, ]+?)(?: and (?:gets?|has|have|gains?)\b.*| until .*)?$/, protection: /\bprotection from ([a-z, ]+?)(?: and (?:gets?|has|have|gains?)\b.*| until .*)?$/ };
function limitOf(k, list) { const m = LIMITED[k] && LIMITED[k].exec(list.trim()); return !m ? undefined : /\b(?:its|their) colors?\b|\bthat color\b/.test(m[1]) ? "its_colors" : m[1].trim(); }
const GRANT_KW = ["flying", "trample", "menace", "first strike", "double strike", "deathtouch", "lifelink", "haste", "vigilance", "reach", "hexproof", "indestructible", "ward", "prowess", "protection"];
const TOKEN_ART = ["treasure", "food", "clue", "map", "lander", "blood", "mutagen", "gold", "junk", "powerstone", "heartwood"];
const GRANT_RE = {}; GRANT_KW.forEach(k => { GRANT_RE[k] = new RegExp("\\b" + k + "\\b"); });
const COLOR_RE = ["white", "blue", "black", "red", "green"].map(w => new RegExp("\\b" + w + "\\b"));
const BORN = /\bcreates? [^.]*\btokens?\b[^.]*\. (?:it|they) (?:has|have) [^.§]*$/;   // "Create a 4/4 Dragon creature token named Reliquary Dragon. It has flying, lifelink, and ..."
const COUNTER_WORD = "([+-]\\d+/[+-]\\d+|[a-z]+(?: strike)?)";
// "put a +1/+1 counter and a flying counter on X" places two kinds of counter; KIND_LIST finds such lists so each kind is read on its own
const ONE_KIND = "(?:an?|two|three|four|five|x|\\d+) (?:[+-]\\d+/[+-]\\d+|[a-z]+(?: strike)?) counters?";
const KIND_LIST = new RegExp("(puts?|enters with) ((?:" + ONE_KIND + "(?:, and |, | and ))+)(" + ONE_KIND + ") on ([^.,;]*)", "g");
const splitKinds = t => t.replace(KIND_LIST, (s, verb, list, last, on) => list.split(/, and |, | and /).filter(Boolean).concat(last).map((k, i) => (i ? "put" : verb) + " " + k + " on " + on).join(", "));
const RE = {
  draw: new RegExp("\\bdraws? (?:" + N + " (?:additional |more )?cards?|(cards) equal|(that) card)"),
  discard: new RegExp("\\bdiscards? (?:" + N + " |(your hand|their hand|that many|any number))"),
  token: new RegExp("creates? (?:[a-z0-9 .'-]{1,40}, )?" + N + " (?:(tapped) )?(?:and attacking )?(?:legendary )?(\\d+|x|\\*)/(\\d+|x|\\*) ([a-z0-9 ,'-]*?)tokens?\\b([^.]*)", "g"),
  art: new RegExp("creates? " + N + " (?:tapped )?(?:[a-z]+ )?(" + TOKEN_ART.join("|") + ")(?: artifact)? tokens?", "g"),
  art2: new RegExp("(?:and|plus) " + N + " (" + TOKEN_ART.join("|") + ")(?: artifact)? tokens?", "g"),
  copyTok: new RegExp("creates? (?:" + N + " )?(?:tapped )?(?:and attacking )?tokens? (?:that's|that are|that is) (?:an? )?(?:tapped )?cop(?:y|ies) of ([^.,]*)"),
  counter: new RegExp("puts? (?:an additional |up to )?" + N + " (?:additional )?" + COUNTER_WORD + " counters? on ([^.,;]*)", "g"),
  distribute: new RegExp("distribute " + N + " ([+-]\\d+/[+-]\\d+) counters? among ([^.,;]*)"),
  entersWith: new RegExp("enters?(?: the battlefield)?(?: tapped)? with (?:" + N + "|(a number of)|(an additional)) " + COUNTER_WORD + " counters? on"),
  extraEnters: new RegExp("enters? with (?:an|" + N + ") additional " + COUNTER_WORD + " counters? on"),
  pump: /([^.;§]*?)\bgets? ([+-](?:\d+|x))\/([+-](?:\d+|x))([^.;]*)/g,
  grant: /([^.;§]*?)\b(gains?|has|have) ([a-z0-9, {}]*)/g,
  damage: /deals? (?:(\d+|x|twice x|that much|that amount of) damage|damage equal to ([^.]*?)) to ([^.,;]*)/g,
  lose: /([^.;,]*?)\blos(?:es|e) (\d+|x|that much|life equal|half)/g,
  gain: /\b(?:you |and )?gains? (\d+|x|that much|life equal|twice that much)(?: life)?/, youGain: /\byou (?:also )?gain (\d+|x|that much|life equal|twice that much)\b(?! control)/,
  damageTo: /deals? damage to ([^.,;]*?) equal to ([^.]*)/g,
  remove: /\b(destroy|exile) (?:up to (?:one|two|three|four|x) )?(?:another |other |each of )?(?:any number of |one or two |x |two |three )?(?:other )?target ([^.;]*)/,
  bounce: /return (?:up to (?:one|two|three|x) )?(?:any number of |one or two |two )?(?:another |other )?target ([^.;]*?) to (?:its|their) owners?'?s? hands?/,
  untap: /\buntap (target|another target|up to [a-z]+ (?:other )?target|each|all|~|it\b|that creature|enchanted|equipped|those|them|a |an |two |one )([^.;]*)/,
  tapDown: /\btap (target|another target|up to [a-z]+ (?:other )?target|each|all|x target|one or two target|it\b|that creature)([^.;]*)/,
  less: /([^.;"]*?)\bcosts? (\{\d+\}|\{x\}|\{[wubrgc]\}) less(?: to (cast|activate))?/,
  add: /\badd (?:an (?:additional|amount of) )?((?:\{[^}]+\})+|x|that much|one|two|three|four|five|ten|an amount|mana)([^.;]*)/
};

// "creature you control of that type" -> "creatures you control of that type"
function manyWords(s) { return s.replace(/^([+\/0-9a-z'-]+ )*?(?=[a-z]+(?: (?:you|that|on|in|of|who|target|among|an)\b|$))/, x => x).replace(/^((?:[+\/0-9a-z'-]+ )*?[a-z]+)(?= (?:you|that|on|in|of|who|target|among|an)\b|$)/, (x) => /s$/.test(x) ? x : /y$/.test(x) ? x.slice(0, -1) + "ies" : x + "s"); }
// "~'s power and toughness are each equal to the number of lands you control", "~'s power is equal to ..." (rule 604.3)
const OWN_SIZE = /~'s (power and toughness are each|power is|toughness is) equal to ((?:\w+ plus )?the (?:number|total) of [^.]*)/;
const KEYWORD_ROW = /^(?:(?:flying|trample|lifelink|haste|vigilance|deathtouch|first strike|double strike|flash|reach|menace|hexproof|indestructible|defender|prowess|changeling|convoke)(?:, |$))+$/;
const MILL = new RegExp("\\bmills? " + N + " cards?");
// "Lands you control have {T}: Add one mana of any color" fixes colors. A land makes one mana anyway, so it adds none.
function onlyFixesColors(e) { const f = e.granted && e.granted.filter; return e.k === "mana" && e.n === 1 && !!f && !f.sub && (f.types || []).join() === "land"; }
// who in "Frogs you control have ..." gets the ability, in words
function groupWords(f) { const one = f && f.sub ? [].concat(f.sub).join(" or ") : f && f.types && f.types.length ? f.types.join(" or ") : "permanent"; return "each " + (f && f.token ? one + " token" : one) + " you control"; }
// "Return up to two target nonland permanent cards from your graveyard to your hand, then return up to two target land cards from your graveyard to the battlefield": two steps, and each takes its own
// kind of card. null: only one place to go, or both steps take the same kind
const GRAVE_STEP = /\b(?:return|put) (?:up to [a-z]+ |any number of |one or two |two |x |all |each )?(?:target |an? |another |those )*([^.]*?\bcards?\b)[^.]*? from your graveyard (?:to|onto|into) (your hand|the battlefield)\b/g;
function graveSteps(t) {
  const l = []; GRAVE_STEP.lastIndex = 0; let m; while ((m = GRAVE_STEP.exec(t))) l.push({ what: m[1], to: m[2] === "your hand" ? "hand" : "battlefield" });
  return l.length === 2 && l[0].to !== l[1].to && l[0].what !== l[1].what ? l : null;
}
function readEffects(text, cl, out, granted) {
  const add = (k, o) => { const e = o || {}; e.k = k; e.cl = cl; if (granted) e.granted = granted; out.push(e); return e; };
  if (cl.kind === "keyword" && KEYWORD_ROW.test(text)) return out;
  if (/^(equip|ward)(—|$)/.test(text)) return out;                  // equip and ward costs are not effects (a ward cost is paid by the opponent)
  const later = !granted && cl.kind === "chapter" && text.indexOf("whenever ") === 0 && /^whenever (an? (?:[a-z'-]+ )*creature you control attacks(?: alone)?) this turn, (.*)$/.exec(text);
  if (later) { const tr = readTrigger(later[1]); return readEffects(later[2], Object.assign({}, cl, { _outer: cl, _trig: tr, _t: later[2], window: "combat" }), out, granted); }
  let t = text; const quotes = []; let m;
  const has = s => t.indexOf(s) >= 0;
  if (has('"')) t = t.replace(/"([^"]*)"?/g, (q, g, off) => { quotes.push({ text: g, before: t.slice(Math.max(0, off - 110), off), told: t.slice(0, off) }); return "§"; });
  const before = (i, n) => t.slice(Math.max(0, i - (n || 60)), i);
  const punisher = (has("opponent may") || has("unless")) && (/opponent may [^.]*\.? if (they|that player|no one) (don't|doesn't)/.test(t) || /unless (that player|any opponent|they|an opponent|target opponent)[^.]*(pays?|discards?|sacrifices?|loses?)/.test(t));

  // ----- replacement and multiplier statics -----
  if (has("would ") || has("additional time") || has("twice") || has("double")) {
    if (/would (be )?(put|have|enter with)[^.]*counters?/.test(t) && /(twice that many|that many plus|plus one|plus an additional|double)/.test(t)) {
      m = /one or more ([+-]?[a-z0-9+/-]+ )?counters?/.exec(t);
      const on = /on (an?|another) ([a-z, ]*?)(?:you control|or player|$)/.exec(t);
      add("counter_mult", { add: /plus/.test(t) ? 1 : 0, factor: /twice|double/.test(t) ? 2 : 1, kind: m && m[1] ? m[1].trim() : "any", on: on ? (/permanent/.test(on[2]) ? "permanent" : /spacecraft|vehicle/.test(on[2]) ? "creature_or_craft" : /creature/.test(on[2]) ? "creature" : /artifact/.test(on[2]) ? "artifact" : "permanent") : "permanent", byCost: !/an effect would/.test(t) });
      return out;
    }
    if (/would (be created|create)[^.]*tokens?/.test(t) || /tokens? would be created/.test(t)) { add("token_mult", { factor: /twice|double/.test(t) ? 2 : /three times/.test(t) ? 3 : 1, replaces: !/(twice|double|three times|plus)/.test(t), only: (/\b(?:one or more|a|an) (artifact|creature) tokens? would be created\b|\bwould create (?:one or more|a|an) (artifact|creature) tokens?\b/.exec(t) || []).slice(1).find(Boolean) }); return out; }
    if (/would deal[^.]*damage|damage[^.]*would be dealt/.test(t) && /(twice|double|triple|plus)/.test(t) && !/prevent/.test(t)) add("damage_mult", { plus: /plus/.test(t) });
    if (/would lose[^.]*life/.test(t) && /twice/.test(t)) add("damage_mult", { life: true });
    if (/would gain[^.]*life/.test(t) && /(twice|plus|double)/.test(t)) add("life_mult", {});
    if (/would draw[^.]*card/.test(t) && /draw (two|three) cards? instead|draw that many/.test(t)) add("draw_mult", {});
    if (/lose unspent mana|don't lose unspent/.test(t)) add("mana_keep", {});
    if (/triggers? an additional time/.test(t)) add("trigger_mult", { what: t.slice(0, t.search(/triggers? an additional time/)).slice(-140) });
    if (/produces? (twice|three times)|adds? (twice|an additional)/.test(t) && /mana/.test(t)) add("mana_mult", {});
    if (/double the number of [^.]*counters?/.test(t)) add("double_counters", { on: /\bdouble the number of [^.]*?counters? on (?:it|them)\b/.test(t) && (cl._trig && !cl._trig.self || /^that creature\b/i.test(cl.conditionIf || "") || /\btarget creature\b/.test(t)) ? "that" : scopeOf((/counters? on ([^.]*)/.exec(t) || ["", "~"])[1]) });   // v2.4: "Whenever a creature you control attacks, double the counters on it": that creature, not this card
    if (/doubles? (its|~'s|target [a-z ]*'s|the|each [a-z ]*'s) (base )?power/.test(t) || /double [^.]*power/.test(t)) { const of1 = /\bdouble the power(?: and toughness)? of ([^.;]*?)(?: until\b|[.;]|$)/.exec(t); add("double_power", { on: scopeOf(of1 ? of1[1] : (/double ([^.]*?)(?:'s)? power/.exec(t) || ["", "~"])[1]) }); }   // v2.4: "of target creature you control", "of each creature you control"
  }
  if (has("win the game") && !/can't win/.test(t)) add("win", {});
  if (has("lose the game") && /you lose the game/.test(t) && !/don't lose/.test(t)) add("lose_game", {});
  if (has("extra turn")) add("extra_turn", {});
  if (has("additional combat phase") || has("extra combat")) add("extra_combat", {});
  if (has("additional land")) add("extra_land", {});
  // v2.4. "Earthbend N": target land you control becomes a 0/0 creature with haste that's still a land, with N +1/+1 counters on it. When it dies or is exiled, it comes back tapped (rule 701.65)
  if (has("earthbend") && !/^whenever [^,]*earthbend/.test(t)) { const l = t.replace(/\([^()]*\)/g, "").match(/\bearthbend (?:\d+|x)\b/g); if (l) { const n = l.map(q => num(q.slice(10))); add("earthbend", { n: n.some(q => q === "X") ? "X" : Math.max.apply(null, n), lands: l.length, amountIs: (/\bearthbend x, where x is ([^.]*)/.exec(t) || [])[1] }); } }

  // ----- cards -----
  if (has("draw")) {
    if ((m = RE.draw.exec(t))) { const whose = cl._trig && /that player $/.test(t.slice(0, m.index)) ? (/\beach player's (?:draw step|upkeep|end step)\b/.test(cl._trig.w) ? "each player" : /\b(?:enchanted|equipped) creature's controller\b/.test(cl._trig.w) ? "its controller" : null) : null, opp = !whose && OPP.test(before(m.index)) || m[0].indexOf("draws") === 0 && /\b(?:that player|that opponent|target opponent|each opponent|an opponent|its (?:controller|owner)) [^.;]*, then $/.test(t.slice(0, m.index)); add("draw", { n: m[1] ? num(m[1]) : "X", perMana: num(m[1]) === "X" && /\bwhere x is the amount of mana spent to cast that spell\b/.test(t) || undefined, gift: opp, punisher: punisher && !opp, whose: whose || undefined }); if (!opp) { const rest = t.slice(m.index + m[0].length), m2 = RE.draw.exec(rest); if (m2 && !OPP.test(rest.slice(0, m2.index))) out[out.length - 1].n2 = num(m2[1]); } }
  }
  if (has("investigate") || has("investigates")) add("token_art", { art: "clue", n: /investigate twice/.test(t) ? 2 : /investigate x|that many/.test(t) ? "X" : 1 });
  if (has("discard")) {
    if ((m = RE.discard.exec(t)) && !/^~? ?,? ?discard (this|~)/.test(t)) {
      const opp = OPP.test(before(m.index)) || /their hand/.test(m[0]);
      if (opp || /(?:unless that player|each opponent may|target opponents? each) [^.]*$/.test(t.slice(0, m.index)) || /(target player|each player)[^,.;]*$/.test(before(m.index)) && !/draws? [^.]*, then $/.test(before(m.index))) add("opp_discard", { n: num(m[1]) || 1 });
      else add("discard_self", { n: m[1] ? num(m[1]) : "X", optional: /you may discard|may discard/.test(t) });
    }
  }
  if (has("hand") && /reveals? (their|his or her) hand|look at target opponent's hand|look at target player's hand/.test(t) && /(discard|exile|choose)/.test(t)) add("opp_discard", { n: 1, until: /\bexile [^.]* until ~ leaves\b/.test(t) });
  if (has("connive") && /connives?\b/.test(t)) add("loot", { n: 1, connive: true });
  if (has("exile the top") || has("exiles the top") || has("exile cards from the top")) { if (/(you may|may) (play|cast)|you may cast/.test(t)) add("impulse", { n: amount(num((new RegExp("exile the top " + N + " cards?").exec(t) || [])[1]), 3), free: /without paying/.test(t) }); }
  if (has("remain exiled") && /^for as long as (?:they|it) remains? exiled, you may play (?:them|it)\b/.test(t)) add("impulse", { n: /\bthem\b/.test(t) ? 2 : 1 });
  if (/^put (?:a|one|the) cards? exiled with ~ into its owner's hand\b/.test(t)) add("linked_hand", {});
  if (has("into your hand") && /(look at|reveal) (the top|cards from the top|the first)/.test(t) && /put[^.]*into your hand/.test(t)) add("dig", { n: 1 });
  if (has("into your hand") && /put (?:the top|that card|it|a [^.]*card)[^.]*into your hand/.test(t) && /mill|from among/.test(t)) add("dig", { n: 1 });
  if (has("search target opponent's ") && /\bsearch target opponent's graveyard, hand, and library for [^.]*\bcards with (?:that|the same) name[^.]*\bexile them\b/.test(t)) add("strip_name", {});
  if (has("search your library") && !OPP.test(before(t.indexOf("search your library"), 40))) {
    m = /search your library (?:and\/or [a-z ]+ )?for ([^.]*?)(?:,| and put| and reveal|\.|$)/.exec(t);
    const what = m ? m[1] : "", field = /onto the battlefield/.test(t), land = /\b(land|plains|island|swamp|mountain|forest|planet|town|cave|desert|gate)\b/.test(what) && !/nonland|creature|permanent card/.test(what);
    const n = /any number of/.test(what) ? "any" : (m = new RegExp("^(?:up to )?" + N + " ").exec(what)) ? num(m[1]) : 1;
    // v2.4. "Put one of them onto the battlefield tapped and the other into your hand": one land enters. "An opponent chooses two of those cards. Put the chosen cards into your graveyard and the rest onto the battlefield": two of four
    const shared = land && field && /\bput one (?:of (?:them|those cards) )?onto the battlefield\b[^.]*\bthe other into your hand\b/.test(t), lost = land && field && (/\ban opponent chooses (one|two|three) of those cards\. put the chosen cards into your graveyard and the rest onto the battlefield\b/.exec(t) || [])[1];
    if (land) add(field ? "ramp" : "land_to_hand", { n: n === "any" ? 3 : shared ? 1 : lost && typeof n === "number" ? n - num(lost) : n });
    else add(field ? "cheat" : "tutor", { n: n, what: what, filter: readFilter(what), self: /named ~|with the same name/.test(what), from: "library" });
  }

  // "Empower Jace 2" puts two loyalty counters on your Jace token and makes that token first if you have none (rule 701.71a). "~": the card is a Jace itself
  if (has("empower") && (m = /\bempower ([a-z]+|~) (\d+|x)\b/.exec(t))) add("empower", { n: m[2] === "x" ? "X" : +m[2], who: cap(m[1] === "~" ? ((cl._face || {}).name || "").split(/[ ,]/)[0].toLowerCase() : m[1]) });
  if (has("becomes prepared") && (m = /\b(target|each) creature(?: you control)?( that attacked this turn)? becomes prepared\b/.exec(t))) add("prepare", { to: m[1] === "each" ? "team" : "target", attacked: !!m[2] });

  // ----- tokens -----
  if (has("token")) {
    // "create a number of 1/1 red Goblin creature tokens equal to the amount of excess damage": the number is worked out later, so it is an X, and amountIs says what it counts
    const counted = has("create a number of ") ? / equal to ([^.]*)/.exec(t.slice(t.indexOf("create a number of "))) : null, made = counted ? t.replace("create a number of ", "create x ") : t, less = counted && counted[1] === "the difference" ? /\bif ([^.,]*?) is less than (\d+), create\b/.exec(t) : null,
      amountIs = counted ? less ? "the difference between " + less[2] + " and " + less[1] : counted[1].replace(/ named ~$/, " with the same name").replace(/^the amount of excess damage\b.*$/, "the excess damage it deals").replace(/~'s/g, "its") : undefined;
    // "Create a 4/4 Dragon creature token. It has flying, lifelink, and "When this token enters, ..."": the second sentence is about the token as well
    const born = /\bcreates? [^.]*\btokens?\b[^.]*\. (?:it|they) (?:has|have) ([^.§]*)§/.exec(t);
    RE.token.lastIndex = 0;
    while ((m = RE.token.exec(made))) {
      const words = m[5], opp = OPP.test(made.slice(Math.max(0, m.index - 70), m.index)) || /^[^.]*\b(target|each|that|an) opponent(?:s)? $/.test(made.slice(Math.max(0, m.index - 70), m.index)), isC = /creature/.test(words), types = [];
      if (isC) types.push("creature"); if (/artifact/.test(words)) types.push("artifact"); if (/enchantment/.test(words)) types.push("enchantment"); if (/\bland\b/.test(words)) types.push("land");
      const subs = uniq(words.split(/[\s,]+/).map(subtypeOf).filter(Boolean)), tail = m[6] || "";
      add("token", { n: num(m[1]), p: m[3] === "x" || m[3] === "*" ? "X" : +m[3], t: m[4] === "x" || m[4] === "*" ? "X" : +m[4], types: types.length ? types : ["creature"], sub: subs, kw: EVERGREEN.filter(k => new RegExp("with [^.]*" + k).test(tail) || born && GRANT_RE[k] && GRANT_RE[k].test(born[1])),
        colors: COLORS.filter((x, i) => COLOR_RE[i].test(words)), colorless: /\bcolorless\b/.test(words), legendary: /\blegendary\b/.test(m[0].slice(0, m[0].indexOf("/"))), each: (/for each ([^.]*)/.exec(tail) || [])[1], gift: opp, punisher: punisher && !opp,
        ephemeral: /sacrifice (it|them|that token|those tokens) at|exile (it|them|that token|those tokens) at/.test(t), gone: /(?:sacrifice|exile) (?:it|them|that token|those tokens) at end of combat/.test(t) ? "combat" : undefined, hasty: /\. (?:it|they) gains? [^.]*\bhaste\b[^.]*until end of turn/.test(t) || undefined, attacking: /attacking/.test(m[0]), fire: (/firebending (\d+|x)/.exec(tail) || [])[1], amountIs: amountIs });
    }
    RE.art.lastIndex = 0;
    while ((m = RE.art.exec(made))) { const each = num(m[1]) === 1 && (/^ for each ([^.,]*)/.exec(made.slice(m.index + m[0].length)) || /(?:^|\. )for each ([^.,]*), $/.exec(made.slice(0, m.index))); add("token_art", { art: m[2], n: each ? "X" : num(m[1]), gift: OPP.test(made.slice(Math.max(0, m.index - 70), m.index)), punisher: punisher, amountIs: each ? "the number of " + plainWords(manyWords(each[1])) : amountIs }); }
    RE.art2.lastIndex = 0;
    while ((m = RE.art2.exec(t))) add("token_art", { art: m[2], n: num(m[1]), punisher: punisher });
    if (/land token/.test(t) && !out.some(e => e.k === "token" && e.types.indexOf("land") >= 0)) add("ramp", { n: 1, token: true, landName: (/named ([a-z' ]+?)(?: with|\.|$| §)/.exec(t) || [])[1] });
    else if (/\bcreates? [^.]*\bartifact tokens?\b/.test(t) && !/\bcop(?:y|ies) of\b/.test(t) && !out.some(e => e.k === "token" || e.k === "token_art")) add("token_art", { art: /\bequipment artifact tokens?\b/.test(t) ? "equipment" : "artifact", n: 1 });
    if ((m = RE.copyTok.exec(t))) add("copy_token", { n: num(m[1]) || 1, of: m[2], self: /^~|^this|^it\b/.test(m[2]), gift: OPP.test(before(m.index)), ephemeral: /sacrifice (it|them|that token|those tokens)|exile (it|them|that token|those tokens)/.test(t) });
    if ((m = /creates? an? ([a-z]+) role token attached to ([^.]*)/.exec(t))) { add("counter", { kind: "+1/+1", n: 1, on: scopeOf(m[2]) === "self" ? "target_own" : scopeOf(m[2]), role: m[1] }); if (m[1] === "monster") add("grant", { kw: "trample", to: "target_own" }); if (m[1] === "royal") add("grant", { kw: "ward", to: "target_own" }); }
  }
  // Storied (rule 702.195a): with three artifacts, legendary permanents and Sagas together you have an enduring story for the rest of the game
  if (t === "storied") add("storied", {});
  // Recruit (rule 701.70a): draw a card, then discard a card. If the discarded card was no land, you get a 1/1 white Human Soldier
  if (has("recruit") && /(?:^|[,.;] |\byou |\bthen )recruit\b/.test(t)) add("recruit", {});
  // "Gift a Treasure" (rule 702.174): the opponent you promise it to gets that, never you
  if (has("gift ") && (m = /^gift (an? [a-z ]+)$/.exec(t))) add("gift", { what: m[1] });
  // "creatures can't attack you unless their controller pays {1} for each of those creatures" (rule 508.1d)
  if (has("can't attack you") && (m = /\bcreatures can't attack you( or planeswalkers you control)? unless their controller pays \{(\d+)\} for each/.exec(t))) add("attack_tax", { mana: +m[2], walkers: !!m[1] });
  // "you may pay {0} rather than pay the equip cost of the first equip ability you activate each turn"
  if (has("equip cost") && /\byou may pay \{0\} rather than pay the equip cost of the first equip ability\b/.test(t)) add("free_equip", {});
  // An Equipment that goes onto a creature without an equip cost (rule 701.3a). own: it moves itself. Otherwise it moves any Equipment of yours
  if (has("attach ") && (m = /\battach (?:up to one |any number of )?((?:other )?target equipment you control|an equipment you control|it|~) to (?:up to one )?(target [^.]*|it\b|that creature|equipped creature|the [a-z]+ army)/.exec(t)) && !/\bcreates? [^.]*equipment artifact token\b/.test(t)) {
    const own = !/equipment/.test(m[1]); if (!own || (cl._face && /\bEquipment\b/.test(cl._face.typeLine || ""))) add("attach", { own: own, to: /^target/.test(m[2]) ? "target_own" : "that", filter: /^target/.test(m[2]) ? targetFilter(m[2]) : undefined });
  }
  // "its base power and toughness become equal to ~'s power and toughness until end of turn" (layer 7b, rule 613.4b)
  if (has("base power and toughness become") && (m = /\btarget creature[^.]*\. its base power and toughness become equal to ~'s power and toughness( until end of turn)?/.exec(t))) add("base_pt", { to: /you control/.test(m[0]) ? "target_own" : "target_any", eot: !!m[1], other: /\bother target creature\b/.test(t) });
  if (has("base power and toughness become") && (m = /~'s base power and toughness become (\d+)\/(\d+)( until end of turn)?/.exec(t))) add("base_pt", { to: "self", p: +m[1], t: +m[2], eot: !!m[3] });
  if (t === "job select") add("token", { n: 1, p: 1, t: 1, types: ["creature"], sub: ["Hero"], kw: [], colors: [], colorless: true, job: true });   // "When this Equipment enters, create a 1/1 colorless Hero creature token, then attach this to it"
  const again = has("cloak them") && /\bexile [^.]*\bcreatures? you control\b[^.]*\bcloak them\b/.test(t);   // "Exile any number of face-up creatures you control ..., then cloak them": as many bodies as before
  if (again) add("turn_down", {}); else if ((has("manifest") || has("cloak")) && /manifest dread|\bcloak\b|manifest the top/.test(t)) add("token", { n: 1, p: 2, t: 2, types: ["creature"], sub: [], kw: [], colors: [], faceDown: true });
  if (has("amass") && (m = /amass ([a-z]+ )?(\d+|x)/.exec(t))) add("token", { n: 1, p: 1, t: 1, types: ["creature"], sub: [m[1] ? subtypeOf(m[1].trim()) : "", "Army"].filter(Boolean), kw: [], colors: ["B"], amass: true });   // one Army that grows: a second amass makes no second body
  if (has("mobilize") && (m = /mobilize (\d+|x)/.exec(t))) add("token", { n: num(m[1]), p: 1, t: 1, types: ["creature"], sub: ["Warrior"], kw: [], colors: ["R"], ephemeral: true, attacking: true, onAttack: true });
  if (has("endure") && (m = /endures? (\d+|x)/.exec(t))) add("counter", { kind: "+1/+1", n: num(m[1]), on: "self" });

  // ----- counters -----
  if (has("counter")) {
    const ct = splitKinds(t), start = cl.kind === "static" ? /^(?:if [^,]*, )?(?:~ (enters) with|as ~ (?:(enters)\b|is turned face up\b))/.exec(t) : null;   // "~ enters with two +1/+1 counters and a lifelink counter on it", "as ~ is turned face up, put four +1/+1 counters on it": that happens once
    if ((m = RE.extraEnters.exec(t)) && !/^~ enters/.test(t)) add("counter", { kind: m[2], n: num(m[1]) || 1, on: "team", enters: true, filter: readFilter(t.slice(0, m.index).split(/[.,] /).pop() + " " + m[0].split(/ enters? /)[0]) });
    else if ((m = RE.entersWith.exec(ct))) {
      const on = /^(~|if [^,]*, ~|it|as ~)/.test(t) || cl._trig === null && /^~/.test(t) ? "self" : /(creatures|vampires|[a-z]+s) you control enter/.test(t) ? "team" : "that";
      add(on === "self" ? "enters_with" : "counter", { kind: m[4], n: m[1] ? num(m[1]) : m[3] ? 1 : "X", on: on, enters: true });
    }
    RE.counter.lastIndex = 0;
    while ((m = RE.counter.exec(ct))) {
      if (m[2] === "the") continue;
      const rest = /^(?:, [a-z'-]+)+,? (?:and\/or|and|or) [a-z'-]+ you control/.exec(ct.slice(m.index + m[0].length)); if (rest) m[3] += rest[0];
      const each = / for each ([^.]*)$/.exec(m[3]), counts = each && num(m[1]) === 1 && m[2] === "hone" ? each[1] : undefined; if (counts) { m[3] = m[3].slice(0, each.index); m[1] = "x"; }
      let on = scopeOf(m[3]); const prior = ct.slice(0, m.index);
      if (on === "self" && /\b(it|him|her|them)\b/.test(m[3]) && /(target [a-z ]*creature|token|that creature|up to one)/.test(prior) && !/~/.test(m[3])) on = /you control|token/.test(prior) ? "target_own" : "target_any";
      if (on === "self" && /^ ?it\b/.test(m[3]) && /\bputs? (?:an?|up to one|one|target|that) [^.~]*\bonto the battlefield\b/.test(prior)) on = "that";
      if (on === "everyone") on = "team"; if (on === "self" && !/^ ?~/.test(m[3]) && cl._trig && /\b(another|a|an) (?:[a-z'-]+ )*(creature|permanent)\b/.test(cl._trig.w) && /\b(it|that creature)\b/.test(m[3])) on = "that";
      const lone = on === "that" && cl._trig && /\battacks (?:a player )?alone\b/.test(cl._trig.w) || undefined;
      if (/each of (up to )?|one or two|up to (one|two|three)/.test(m[3])) on = /opponent/.test(m[3]) ? "target_opp" : "target_any";
      if (start && on === "self") { const n = num(m[1]) === null ? 1 : num(m[1]); if (start[1] || start[2]) add("enters_with", { kind: m[2], n: n, on: on, enters: true }); else add("counter", { kind: m[2], n: n, on: on, arrival: true }); continue; }
      add("counter", { kind: m[2], n: num(m[1]) === null ? 1 : num(m[1]), on: on, filter: on === "team" ? readFilter(m[3]) : /^target/.test(on) ? targetFilter(/target/.test(m[3]) ? m[3] : /^ ?(?:an?|another|one|up to one) .*you control/.test(m[3]) ? "target " + m[3] : /\bcreates? [^.]*\btokens?\b/.test(prior) ? "" : prior) : undefined, alone: lone, opp: /opponent/.test(m[3]), amountIs: counts ? "the number of " + plainWords(manyWords(counts)) : undefined });
      const also = on === "self" ? null : / and (a|an|one|two|three) ([+-]\d\/[+-]\d|[a-z]+) counters? on ~/.exec(m[3]); if (also) add("counter", { kind: also[2], n: num(also[1]) || 1, on: "self" });   // "a +1/+1 counter on it and a +1/+1 counter on this creature"
    }
    if (has("a number of ") && (m = /\bputs? a number of ([+-]\d\/[+-]\d|[a-z]+) counters? (?:equal to ([^.]*?) )?on (~|him|her|it\b|that creature|up to one (?:other )?target creature|each [^.]*?)(?: equal to ([^.]*))?(?:\.|$)/.exec(t)) && (m[2] || m[4])) {
      const at = m[3], on = /^~$/.test(at) || /^(?:it|him|her)$/.test(at) ? "self" : at === "that creature" ? "that" : /^each/.test(at) ? "team" : "target_any";
      add("counter", { kind: m[1], n: "X", on: on, counted: true, filter: on === "team" ? readFilter(at) : undefined, amountIs: plainWords((m[2] || m[4]).replace(/~'s/g, "its")) });
    }
    if ((m = RE.distribute.exec(t))) add("counter", { kind: m[2], n: num(m[1]), on: "target_any", split: true });
    if (/remove[^.]*-1\/-1 counters?/.test(t)) add("shed_minus", { on: /from (~|it)/.test(t) ? "self" : "team" });
    if (/put another counter of that kind|put (that many|another) of each of those|copies? (its|those) counters/.test(t)) add("proliferate", { one: true, filter: targetFilter(t.split(/\. /)[0]) });
  }
  if (has("proliferate") && (m = /\bproliferate(?: (x|twice|two|three) times| twice)?\b/.exec(t))) add("proliferate", { times: /twice/.test(m[0]) ? 2 : m[1] === "x" ? "X" : num(m[1]) || undefined, xIs: m[1] === "x" ? (/where x is ([^.]*)/.exec(t) || [])[1] : undefined });
  if (has("blight") && (m = /\bblight (\d+|x)/.exec(t))) add("counter", { kind: "-1/-1", n: num(m[1]), on: "target_own", blight: true });

  // ----- size and keywords -----
  if (has("get +") || has("gets +") || has("get -") || has("gets -")) {
    RE.pump.lastIndex = 0;
    while ((m = RE.pump.exec(t))) {
      const neg = m[2][0] === "-" || m[3][0] === "-" && m[2] !== "+x" && !/^\+[1-9]/.test(m[2]), x = v => v.slice(1) === "x" ? "X" : +v.slice(1), its = theirOwn(cl, scopeOf(m[1]), m[1]), to = its ? "that" : /^\s*if you control [^,]*, it\s*$/.test(m[1]) && /\btarget creature\b/.test(t.slice(0, m.index)) ? "target_any" : scopeOf(m[1]);   // v2.4: "if you control three or more creatures, it gets": the target
      add(neg ? "shrink" : "pump", { alone: its && its.alone, p: x(m[2]), t: x(m[3]), to: to, eot: /until end of turn|this turn/.test(m[4]) || /until end of turn/.test(m[1]), scaling: /for each|where x|equal to/.test(m[4]) || m[2].slice(1) === "x", filter: to === "team" ? readFilter(lastPart(m[1])) : /^target/.test(to) ? targetFilter(m[1]) : undefined, phrase: (m[1] + " " + m[4]).trim() });
    }
  }
  if (/\b(gains?|has|have)\b/.test(t) && !/becomes? a copy of/.test(t)) {
    RE.grant.lastIndex = 0;
    while ((m = RE.grant.exec(t))) {
      const list = m[3], to = /^control of (?:that|target) /.test(list) && !/\bkicked\b/.test(t) ? "target_any" : scopeOf(m[1]); if (/^(no|any|fewer|more)\b/.test(list) || /\b(those|that|the|each|these) tokens?\b|\btokens? (gains?|has|have)/.test(m[1]) || BORN.test(t.slice(0, m.index + m[0].length)) && t[m.index + m[0].length] === "§") continue;   // what a new token gets is part of the token
      const its = theirOwn(cl, to, m[1]);
      GRANT_KW.forEach(k => { if (GRANT_RE[k].test(list)) add("grant", its ? { kw: k, to: "that", eot: /until end of turn|this turn/.test(t), alone: its.alone } : { wardMana: k === "ward" && /\bward \{(\d+)\}/.test(list) ? +RegExp.$1 : undefined, kw: k, partial: limitOf(k, list), to: to === "self" && /target [^.]*creature/.test(t.slice(0, m.index)) && !/~/.test(m[1]) ? (/you control/.test(t.slice(0, m.index)) ? "target_own" : "target_any") : to, eot: /until end of turn|this turn/.test(t), filter: to === "team" ? readFilter(lastPart(m[1])) : /target /.test(m[1]) || to === "self" && /target /.test(t.slice(0, m.index)) && !/~/.test(m[1]) ? targetFilter(/target /.test(m[1]) ? m[1] : t.slice(0, m.index)) : undefined, cond: /as long as|while|during your turn/.test(m[1] + t) }); });
    }
  }
  if (has("can't be blocked") && (m = /([^.;§]*?)can't be blocked([^.;]*)/.exec(t))) {
    if (!/^ (except by|by) (?!two or more)/.test(m[2])) add("grant", { kw: /two or more/.test(m[2]) ? "menace" : "unblockable", to: scopeOf(m[1]) === "self" && /target [^.]*creature/.test(m[1]) ? "target_any" : scopeOf(m[1]), eot: /this turn/.test(m[2]), filter: /target /.test(m[1]) ? targetFilter(m[1]) : scopeOf(m[1]) === "team" ? readFilter(m[1].split(/(?:get|gets|gain|gains|have) /)[0]) : undefined });
    else add("grant", { kw: "semi-evasion", to: scopeOf(m[1]), eot: /this turn/.test(m[2]), filter: /target /.test(m[1]) ? targetFilter(m[1]) : scopeOf(m[1]) === "team" ? readFilter(m[1].split(/(?:get|gets|gain|gains|have) /)[0]) : undefined });
  }
  if (has("can't block") && /(target|up to [a-z]+ target|x target)[^.;]*creatures?[^.;]*can't block/.test(t) || /creatures[^.;]*(your opponents control|without flying|an opponent controls)[^.;]*can't block/.test(t)) add("no_block", {});
  if (has("firebending") && (m = /([^.;§]*?)\bfirebending (\d+|x)([^.;]*)/.exec(t)) && !out.some(e => e.k === "token" && e.fire)) {
    const who = /\b(gains?|has|have)\b/.test(m[1]) ? scopeOf(m[1].replace(/\b(gains?|has|have)\b.*/, "")) : "self";
    if (!/creatures? with firebending|becomes? tapped/.test(t) || who !== "self") add("combat_mana", { n: m[2] === "x" ? "X" : +m[2], colors: ["R"], to: who, until: "end_of_combat", firebending: true, cond: /as long as|if /.test(t), xIs: (/where x is ([^.]*)/.exec(m[3] + t) || [])[1] });
  }

  // ----- damage and life -----
  if (has("damage")) {
    RE.damage.lastIndex = 0;
    while ((m = RE.damage.exec(t))) {
      const n = m[2] || /^(?:twice x|that much|that amount of)$/.test(m[1]) ? "X" : num(m[1]), to = m[3];
      if (to === "itself" && /\btarget creature $/.test(t.slice(0, m.index))) { add("damage", { n: "X", to: "creature", ownPower: true }); continue; }
      if (/^that (?:creature|permanent)'s controller\b/.test(to) && !(cl._trig && /\bopponents? controls?\b/.test(cl._trig.w))) { add("damage", { n: n, to: "face", theirs: true }); continue; }
      if (/any (other )?target|any one target|target (player|opponent) or|creature, player|up to one target$/.test(to)) add("damage", { n: n, to: "any" });
      else if (cl._trig && /\bopponents? controls?\b/.test(cl._trig.w) && /^that (?:creature|permanent)'s controller\b/.test(to)) add("damage", { n: n, to: "face" });   // the player who controls the creature that set it off
      else if (/each opponent|target opponent|target player|that player|each player|its controller|defending player|each of your opponents|them\b/.test(to) && !/^(?:up to one )?(?:other |another )?target (?:[a-z-]+ )*?(?:creature|planeswalker|permanent) that player controls/.test(to)) add("damage", { n: n, to: "face", and: /and (each|all) creature/.test(to) });
      else if (/each (other )?creature|all creatures|each creature|each non-?[a-z]+ creature/.test(to)) add("sweep", { n: n, spares: (/each non-?([a-z]+) creature/.exec(to) || [])[1], oneSided: /opponent|you don't control/.test(to) });
      else if (/\byou\b/.test(to) && !/target/.test(to)) add("self_damage", { n: n });
      else if (/target|that (?:creature|permanent)|it\b|up to/.test(to)) add("damage", { n: n, to: "creature", own: /you control/.test(to), bite: /(its|their|that creature's|~'s) power/.test(m[2] || "") });
    }
    // "deals damage to target creature equal to the number of lands you control": the size comes last
    if (has(" divided as you choose among ") && (m = /deals? (\d+|x) damage divided as you choose among ([^.]*)/.exec(t))) add("damage", { n: num(m[1]) || "X", to: /creature/.test(m[2]) ? "creature" : "any" });   // "deals 3 damage divided as you choose among one, two, or three targets"
    RE.damageTo.lastIndex = 0;
    while ((m = RE.damageTo.exec(t))) if (/\btarget [^.]*(?:creature|planeswalker|permanent)/.test(m[1])) add("damage", { n: "X", to: "creature", own: /you control/.test(m[1]) && !/don't control/.test(m[1]), bite: /(its|their|that creature's|~'s) power/.test(m[2]) });
  }
  if (has("life")) {
    RE.lose.lastIndex = 0;
    while ((m = RE.lose.exec(t))) { if (/opponent|that player|target player|each player|defending player|controller|they\b/.test(m[1])) add("damage", { n: num(m[2]) || "X", to: "face", life: true, punisher: punisher }); else if (/\byou\b/.test(m[1]) || m[1].trim() === "") add("self_damage", { n: num(m[2]) || "X", life: true }); }
    if (((m = RE.youGain.exec(t)) || (m = RE.gain.exec(t)) && !OPP.test(before(m.index, 50))) && /life/.test(t.slice(m.index, m.index + 40))) add("life", { n: num(m[1]) || "X", cond: /\bif [^.]*$/.test(t.slice(0, m.index).split(".").pop()) || /^[^.]*life if /.test(t.slice(m.index)) });
  }

  // ----- removal and tempo -----
  if (has("destroy") || has("exile")) {
    if ((m = RE.remove.exec(t))) {
      const what = m[2], own = /^[^,]*\byou control\b/.test(what) && !/don't control/.test(what), back = /(then |\. ?)(return|put) (it|that card|those cards|them|the exiled card)[^.]*(to|onto) the battlefield|returns? (it|that card|them) to the battlefield/.test(t);
      if (/graveyard/.test(what)) add("gy_hate", {});
      else if (m[1] === "exile" && back && !/reveal cards from the top/.test(t)) add("blink", { delayed: /(next|at the beginning of the) (end step|upkeep)/.test(t) && !/^~ /.test(t), own: own, what: what });
      else if (own && m[1] === "exile") add("exile_own", {});
      else if (!/spell|ability/.test(what.split(" ").slice(0, 3).join(" ")) || /permanent/.test(what)) {
        const ctl = /(its|their|that (creature|permanent|player)'s) (controller|owner)s? (may )?([a-z]+)/.exec(t);
        add("remove", { mode: m[1], what: what, filter: readFilter(what), until: /until ~ leaves/.test(t), canHitOwn: !/(opponent controls|opponents control|you don't control|that player controls|defending player)/.test(what), gives: ctl && /create|draw|gain|search|amasses/.test(ctl[5]) ? ctl[5] : undefined });
      }
    }
    if (/\b(destroy|exile) (all|each)\b/.test(t) && !/graveyard/.test((/\b(?:destroy|exile) (?:all|each) ([^.]*)/.exec(t) || ["", ""])[1])) add("sweep", { n: "all" });
  }
  if (has(" get") && /creatures (get|gets) -\d|all (other )?creatures get -|each creature gets -/.test(t)) add("sweep", { n: 1 });
  if (has("fight")) add("remove", { mode: "fight", what: "creature", filter: { types: ["creature"] }, canHitOwn: false });
  if (has("sacrifice") && /(opponent|player|opponents)[^.]* sacrifices? (a|an|two|x|one)/.test(t) && !/you sacrifice/.test(t)) add("edict", {});
  if (has("counter target")) add("counterspell", { what: (/counter target ([^.]*)/.exec(t) || [])[1] });
  if (has("owner's hand") || has("owners' hands") || has("your hand")) {
    if ((m = RE.bounce.exec(t))) { const own = /you control/.test(m[1]) && !/don't control/.test(m[1]); if (/from your graveyard/.test(m[1])) { /* handled below */ } else add(own ? "bounce_own" : "bounce", { what: m[1], filter: readFilter(m[1]), canHitOwn: !own && !/opponent|don't control/.test(m[1]) }); }
    else if (/return (a|an|another|one or more|up to one|two) ([^.]*?)you control to (its|their) owner'?s'? hands?/.test(t)) add("bounce_own", { what: RegExp.$2, filter: readFilter(RegExp.$2) });
    else if (/return ~ to (its owner's|your) hand/.test(t)) add("bounce_self", {});
  }
  if (has("you may exile it, then return it to the battlefield") && !has("transformed") && cl._trig && cl._trig.fams.indexOf("damage_player") >= 0) add("blink", { own: true, what: "creature you control", delayed: false, hitter: true });
  if (has("airbend") && (m = /airbend (?:up to (?:one|two) )?(?:another |other )?(?:target )?([^.]*)/.exec(t))) add("blink", { airbend: true, own: !/opponent/.test(m[1]), what: m[1], delayed: false });
  if (has("untap") && (m = RE.untap.exec(t))) {
    // "Birds and Rats you control get +1/+1. Untap them", "target artifact you control becomes a creature. Untap it": the sentence before says who that is
    const who = (m[1] + m[2]).trim(), prior = t.slice(0, m.index), told = prior.trim().split(/(?<=\.) /).pop(), all = /^them\b/.test(who) && /^(.*? you control) (?:gets?|gains?) /.exec(told), it = !all && /^(?:it|that [a-z]+)\b/.test(who) && /target /.test(prior) ? targetFilter(prior) : undefined;
     if (!/doesn't untap|don't untap|not to untap|untap [^.]*during (your|each)/.test(t)) add("untap", { to: all ? "team" : /^(target|another target|up to)/.test(m[1]) ? (/opponent/.test(m[2]) ? "target_opp" : /you control/.test(m[2]) ? "target_own" : "target_any") : /^(each|all)/.test(m[1]) ? "team" : /^~|^it/.test(m[1]) ? (/target [^.]*creature/.test(t.slice(0, m.index)) ? "target_own" : "self") : "that", what: who, filter: all ? readFilter(all[1]) : it || readFilter(m[2]) }); }
  if (has("tap") || has("stun")) { if (/stun counter/.test(t) || ((m = RE.tapDown.exec(t)) && !/you control/.test(m[2]) && cl.kind !== "activated" | (m && /target/.test(m[1]) && !/you control/.test(m[2])))) { if (!/^~ enters|on ~|each ~/.test(t)) add("tap_down", { stun: /stun counter/.test(t) }); } }
  if (has("enchanted ") && cl._face && /\bAura\b/.test(cl._face.typeLine || "") && (/^enchanted (?:creature|permanent) [^.]*(?:\bloses all (?:other )?abilities\b|\bdoesn't untap during\b|\bcan't become untapped\b|\bcan't attack\b)/.test(t) || /\btap enchanted (?:creature|permanent)\b/.test(t))) add("lock", { sheds: /\bremove all counters from it\b/.test(t) || undefined });
  if (has("prevent all damage that would be dealt by ") && /\bdealt by (?:up to one )?target [^.]*\bfor as long as ~ remains\b/.test(t)) add("lock", { until: true });
  if (has("the top or bottom of their library") && (m = /(?:\btarget ([a-z, ]*?)'s owner|\bthe owner of (?:up to one )?(?:other )?target ([a-z ,']*?)) puts it on /.exec(t))) { const what = m[1] || m[2]; add("remove", { mode: "tuck", what: what, filter: readFilter(what), canHitOwn: !/you don't control|opponent/.test(what) }); }
  if (has("control of") && /gain control of|exchange control/.test(t)) add("steal", { temp: /until end of turn/.test(t) });

  // ----- zones -----
  if (has("graveyard")) {
    const steps = graveSteps(t), stepTo = to => { const s = steps && steps.find(x => x.to === to); return s ? s.what : null; };
    if (/return ~ from your graveyard to the battlefield|put ~ from your graveyard onto the battlefield|return it to the battlefield/.test(t) && !/target/.test(t.split("return")[0] || "")) add("self_recur", { to: "battlefield" });
    else if (/(return|put) (up to [a-z]+ )?(one or two |two |x )?(another |other )?target [^.]*(from (your|a) graveyard|in your graveyard)[^.]*(to|onto) the battlefield|(return|put) [^.]*card[^.]* from (your|a) graveyard (to|onto) the battlefield|\bput all [^.]*cards from all graveyards onto the battlefield|assimilate target creature card/.test(t)) add("reanimate", { what: stepTo("battlefield") || (/\bput all ([^.]*?cards) from all graveyards/.exec(t) || [])[1] || (/target ([^.]*?) (?:from|in)/.exec(t) || /(?:return|put) (?:up to [a-z]+ |any number of |one or two |two |x |all |each )?(?:another |other |an? |those )?([^.]*?\bcards?\b)[^.]* from (?:your|a) graveyard/.exec(t) || [])[1] || "card", everyGrave: /\bput all [^.]*cards from all graveyards onto the battlefield under your control\b/.test(t) || undefined, bare: /\bgraveyard (?:to|onto) the battlefield\b.*\b(?:has no abilities|loses all (?:other )?abilities)\b/.test(t) || undefined });
    if (/return ~ from your graveyard to your hand/.test(t)) add("self_recur", { to: "hand" });
    else if (/(return|put) [^.]* from your graveyard (in)?to your hand|return target [^.]*card[^.]* from your graveyard to your hand/.test(t)) add("regrow", { what: stepTo("hand") || (/(?:return|put) (?:up to [a-z]+ |any number of |one or two |two |all )?(?:(?:another |other )?target |an? |another |those )?([^.]*?\bcards?\b)[^.]* from (?:your|a) graveyard/.exec(t) || [])[1] || "card" });
    if (/you may cast ~ from your graveyard|cast this card from (your )?graveyard/.test(t)) add("self_recur", { to: "cast" });
    else if (/(you may|may) (cast|play)[^.]*from your graveyard|(play|cast) [^.]*cards? from your graveyard/.test(t) && !/^as an additional cost/.test(t)) add("gy_cast", { what: t });
    if (/becomes? a copy of target creature card in your graveyard/.test(t)) add("copy_from_gy", {});
    if (/exile[^.]*from (a|target player's|target opponent's|each opponent's|all) graveyards?|exile target [^.]*card[^.]*from a graveyard/.test(t)) add("gy_hate", {});
    // "Put target card from a graveyard on the bottom of its owner's library": you may aim at your own graveyard, and the card leaves it
    if (t.indexOf("librar") >= 0 && (m = /\b(?:put|shuffles?) (?:up to [a-z]+ )?(?:target |an? |all )?([^.~]*?\bcards?) from (?:your|a|their) graveyard (?:on (?:the bottom|top) of|into) (?:your|its owner's|their) librar/.exec(t)) && !/this card/.test(m[1]) && !/library has no cards/.test(t + " " + cl._cond)) add("gy_library", { what: m[1] });
  }
  if (has("return ") && cl._trig && cl._trig.fams.indexOf("dies_self") >= 0 && (m = /\breturn (?:it|them|him|her) to the battlefield\b[^.]*\. (?:it's|they're|he's|she's) an (artifact|enchantment)\b/.exec(t)) && /\b(?:it was|they were|he was|she was) a creature\b/.test(cl._cond + " " + t)) add("stays_as", { what: m[1] });
  if (has("a copy of") && /becomes? a copy of/.test(t) && !/graveyard/.test(t)) add("become_copy", { what: (/becomes? a copy of ([^.]*)/.exec(t) || [])[1] });
  if (has("as a copy of") && /enters? as a copy of/.test(t)) add("enter_copy", {});
  if (has("onto the battlefield") && /onto the battlefield/.test(t) && !has("search your library") && !/from (your|a) graveyard|from all graveyards|assimilate|search their library/.test(t)) {
    const land = /\bland cards?\b/.test(t) && !/nonland|permanent|creature cards?/.test(t);
    if (!/return/.test(t.split("onto the battlefield")[0].split(".").pop())) add(land || (cl._trig && /land cards/.test(cl._trig.w)) ? "ramp" : "cheat", { n: /\bput up to one land card [^.]*onto the battlefield\b/.test(t) ? 1 : /all|any number|two/.test(t) ? 2 : 1, from: /from your hand/.test(t) ? "hand" : /\bfrom (?:that player's|an opponent's|target opponent's|their) graveyards? onto the battlefield\b|\bcards in your opponents' graveyards\b/.test(t) ? "opponent_graveyard" : "library", what: t });
  }
  if (has("without paying") && /without paying (its|their|that card's|the) mana costs?/.test(t)) add("free_cast", { many: /any number of spells|the copies|cast spells|up to three/.test(t), once: /the exiled card/.test(t) });
  if (has("top ") && /(you may|may) (play|cast) [^.]*from the top of your library|top card of your library has plot/.test(t)) add("top_cast", {});
  if (has("you control enchanted") && /^you control enchanted (creature|permanent|artifact)/.test(t)) add("steal", {});
  if (has("assigns combat damage") && /assigns combat damage equal to its toughness/.test(t)) add("toughness_hits", { to: /^(?:it|as long as|equipped|enchanted)\b/.test(t) ? "attached" : "team" });
  if (has("in your graveyard gains") && (m = /\btarget ([a-z ]+?) cards? in your graveyard gains (flashback|harmonize|~)(?= until end of turn)/.exec(t))) add("gy_grant", { how: m[2] === "~" ? "flashback" : m[2], what: m[1], free: /\bflashback \{0\}/.test(t) || undefined });
  if (has("becomes a") && (m = /^(until end of turn, )?(?:~|if ~ isn't a creature, it) becomes an? (\d+)\/(\d+) [^.]*?\bcreature\b([^.]*)/.exec(t))) add("animate", { p: +m[2], t: +m[3], eot: !!m[1] || /until end of turn/.test(m[4]), kw: EVERGREEN.filter(k => new RegExp("\\bwith [^.]*\\b" + k + "\\b").test(m[4])) });
  if (has("becomes a") && quotes.length && (m = /^~ becomes an? [a-z ]*\bcreature in addition to its other types and gains \u00a7( until end of turn)?/.exec(t))) { const q = quotes.map(q => OWN_SIZE.exec(q.text)).find(Boolean); if (q) add("animate", { p: "X", t: "X", eot: !!m[1], kw: [], amountIs: q[2] }); }
  if (has("discover") && (m = /\bdiscover (\d+|x)/.exec(t))) add("free_cast", { n: num(m[1]), discover: true });
  if (has("surveil") && (m = /\bsurveils? (\d+|x|that many)/.exec(t))) add("surveil", { n: num(m[1]) });
  if (has("scry") && (m = /\bscry (\d+|x)/.exec(t))) add("scry", { n: num(m[1]) });
  if (has("mill") && (m = MILL.exec(t))) { if (/opponent/.test(before(m.index))) add("mill_opp", { n: num(m[1]) }); else add("mill", { n: num(m[1]), any: /target player|each player/.test(before(m.index)) }); }
  if (has("explore") && /\bexplores?\b/.test(t)) add("counter", { kind: "+1/+1", n: 1, on: "self", explore: true });

  // ----- mana and costs -----
  if (has("add") && /\badd\b/.test(t) && (m = RE.add.exec(t)) && !/additional cost/.test(t)) {
    const syms = (t.match(/\{[wubrgc]\}/g) || []), cols = uniq(syms.map(s => s[1].toUpperCase()).filter(c => c !== "C")), tail = m[2] || "";
    let n = m[1][0] === "{" ? (/ or \{/.test(tail) ? 1 : m[1].split("}{").length) : m[1] === "x" || m[1] === "that much" || m[1] === "an amount" || m[1] === "mana" ? "X" : num(m[1]) || 1;
    if (/for each|equal to/.test(tail)) n = "X"; const perLand = /\bwhenever you tap an? ([a-z]+) for mana, add an additional\b/.exec(t); if (perLand) n = "X";
    const any = /any (one )?color|any type|any combination/.test(t), rest = /spend this mana only (?:to |on )?([^.]*)/.exec(t);
    const onAttack = cl._trig && cl._trig.fams.some(f => f === "attacks" || f === "attacks_self");
    add(onAttack ? "combat_mana" : "mana", { n: n, colors: any ? COLORS.slice() : cols, only: rest ? rest[1] : undefined, not: (/\bthis mana can't be spent to cast ([^.]*)/.exec(t) || [])[1], until: onAttack ? (/end of turn/.test(t) ? "end_of_turn" : "end_of_step") : undefined, to: "self", scaling: n === "X" && !/^\{x\}/.test(m[1]), perLand: perLand ? cap(perLand[1]) : undefined, xIs: perLand ? "the number of " + cap(perLand[1]) + "s you tap for mana that turn" : n === "X" ? (/(?:where x is|equal to) ([^.]*)/.exec(t) || [])[1] : undefined });
  }
  if (has("less") && (m = RE.less.exec(t))) {
    const who = m[1].trim(), self = /^(~|this spell|this ability|it)\b|this (spell|ability)$/.test(who.split(",").pop().trim()) || /\bthis (spell|ability)$/.test(who), v = m[2] === "{x}" ? "X" : /\d/.test(m[2]) ? +m[2].replace(/\D/g, "") : 1;
    add("cheaper", { n: v, self: self, what: who, act: m[3] === "activate" || /equip|exhaust|abilities/.test(who) });
  }
  if (has("affinity") && /affinity for/.test(t)) add("cheaper", { n: "X", self: true, what: t });
  if (has("exhaust abilit") && /exhaust abilit/.test(t)) { if (/copy it/.test(t)) add("copy_exhaust", {}); else if (/as though they haven't been activated/.test(t)) add("reset_exhaust", {}); }
  if (has("copy ") && /copy (target|that|this|it|them|the)\b/.test(t) && !/exhaust/.test(t)) { if (/copy (target |that )?(activated |triggered |activated or triggered )+ability|copy target [a-z ,]*ability/.test(t)) add("copy_ability", {}); else if (/spell|it\b|that card|card/.test(t)) add("copy_spell", {}); }
  if (has("as though") && /as though (it|they) didn't have defender/.test(t)) add("undefend", { to: scopeOf(t) });
  if (has("legend rule") && /legend rule" doesn't apply|legend rule doesn't/.test(t)) add("no_legend_rule", {});
  if (has("untapped") && /enters? untapped/.test(t)) add("enter_untapped", {});
  if (has("can't attack") && /can't attack this turn|can't attack alone/.test(t)) add("attack_limit", {});

  // ----- quoted abilities: granted to a group, or printed on a token -----
  quotes.forEach(q => {
    const onToken = (/token[^.]*$/.test(q.before) || BORN.test(q.told)) && !/tokens? you control (have|gain)/.test(q.before), to = onToken ? "token" : scopeOf(q.before.replace(/\b(have|has|gains?|gain) ?$/, "").split(/[.;]/).pop());
    let g = q.text.trim().replace(/^[a-z' ]+ \u2014 (?=(?:when|whenever|at) )/, ""), tr = null, c2 = cl; const mm = /^(when|whenever|at) ([^,]*), (.*)$/.exec(g);
    if (mm) { tr = readTrigger(mm[2]); g = mm[3]; c2 = Object.assign({}, cl, { _outer: cl, _prep: null, _trig: tr, _t: g, repeat: tr.oneShot ? "one_shot" : "repeatable", window: WINDOW_OF_FAM[tr.fams[0]] || "instant_any" }); }
    else if (/^[^.]*: /.test(g)) { const i = g.indexOf(": "); c2 = Object.assign({}, cl, { _outer: cl, _prep: null, _costSays: "", _trig: null, window: "instant_any", _cost: readCost((g.slice(0, i).match(/\{[^t}][^}]*\}/g) || []).join("").toUpperCase(), g.slice(0, i).replace(/\{t\}/g, "tap").replace(/\{[^}]+\},? ?/g, "")), _t: g.slice(i + 2), repeat: /sacrifice ~|\{t\}/.test(g) ? "once_per_turn" : "repeatable", window: "instant_any" }); g = g.slice(i + 2); }
    const loyal = /^\[([+-]?(?:\d+|x))\]: /.exec(q.text.trim()); if (loyal && c2 !== cl) { c2._cost = { text: "loyalty " + loyal[1], loyalty: loyal[1].toUpperCase() }; c2.repeat = "once_per_turn"; }   // "Planeswalkers you control have [-4]: ..."
    readEffects(g, c2, out, { to: to, trig: tr, filter: to === "team" ? readFilter(q.before.split(/[.;]/).pop()) : undefined });
  });
  return out;
}

/* ================================================================== */
/* 5. BLOCK 1: ceilingTier                                             */
/* ================================================================== */
// 0 flat filler   1 one-shot value or answer   2 repeatable or permanent force multiplier   3 compounding build-around
// The tier answers one question: if you keep feeding this card, does it keep paying, and does the pay-off itself grow?
// It says nothing about how strong the card is on the turn you play it. A 6/2 for three mana is strong and flat.

const ENGINE_REPEAT = { "static": 1, repeatable: 1, once_per_turn: 1 };
const KW_DAMAGE = ["double strike", "flying", "menace", "unblockable", "trample", "deathtouch", "lifelink", "haste", "first strike", "indestructible", "hexproof", "prowess"];
const MINE = { self: 1, target_own: 1, target_any: 1, team: 1, attached: 1, that: 1, token: 1, other: 1, everyone: 1 };

// ----- prepare -----
// "This creature enters prepared", "it becomes prepared": while the creature is prepared you may cast a copy of its spell from exile for the spell's own cost, and that uses the designation up. The spell can't
// be cast from your hand. So it comes once with the creature, once more whenever the creature enters again as a new object (rule 400.7), and turn after turn if a line prepares the creature again.
const ENTERS_PREPARED = /^~ enters prepared\b/, GETS_PREPARED = /(?:~|\bit) becomes prepared\b/, PAID_PREP = /\byou may ((?:sacrifice|tap|exile|return|remove|discard|reveal|behold) [^.]*)\. if you do, (?:~|it) becomes prepared\b/;   // "you may exile eight cards from your graveyard. If you do, ..."
function readPrepared(clauses, back) {
  if (!back || !/Instant|Sorcery/.test(back.typeLine)) return; const enters = clauses.find(cl => !cl.face && ENTERS_PREPARED.test(cl._t)), line = clauses.find(cl => !cl.face && GETS_PREPARED.test(cl._t)); if (!enters && !line) return;
  const again = line && line.repeat !== "one_shot" ? line : null, first = enters || (again ? null : line), pay = again && PAID_PREP.exec(again._t), twins = new Map();
  const P = { name: back.name, mv: manaOf(back.cost), x: /\{X\}/.test(back.cost) || undefined, instant: back.instant, first: first, again: again, price: pay ? costGate({ text: pay[1] }) : null, line: null }; if (line) line._prepares = P;
  clauses.forEach(cl => { if (cl.face !== "back") return; cl._prep = first ? Object.assign({}, P, { again: null }) : P; P.line = P.line || cl; if (!first && cl.repeat === "one_shot") cl.repeat = again.repeat; });
  // with both lines the same spell counts twice: once as the creature enters, and again and again under the condition of the second line
  P.later = cl => { let t = twins.get(cl); if (!t) { t = cl._outer ? Object.assign({}, cl, { _outer: P.later(cl._outer) }) : Object.assign({}, cl, { _twin: cl, repeat: again.repeat, _prep: Object.assign({}, P, { first: null }) }); twins.set(cl, t); } return t; };
  return P;
}

const LAST_DEED = /\bif (?:it|~) has [a-z]+ or more [a-z0-9+\/-]+ counters? on it, sacrifice (?:it|~)\. (?:if|when) you do, (.*)$/;
function markLast(clauses, fx) {
  clauses.forEach(cl => {
    const t = cl._t; if (t.indexOf("you do, ") < 0) return; let m = LAST_DEED.exec(t), gate = null;
    if (!m && cl.kind === "chapter") { const end = clauses.find(x => x !== cl && x.kind === "chapter" && x._when === cl._when && x._cond && /^sacrifice ~/.test(x._t)); m = end && /\bif you do, (.*)$/.exec(t); gate = m && conditionGate(end._cond); }
    if (!m) return; const late = readEffects(m[1], Object.assign({}, cl, { _t: m[1] }), []);
    fx.forEach(e => { if (e.cl !== cl || !late.some(l => l.k === e.k && l.n === e.n && l.p === e.p && l.kind === e.kind && l.art === e.art)) return; e.last = true; if (gate && !e.within) e.within = Object.assign({}, gate, { self: true }); });
  });
}
const KW_RE = EVERGREEN.map(k => new RegExp("(^|[|,] ?)" + k + "( |,|$)")), PURE_KW = new RegExp("^(" + EVERGREEN.join("|") + "|firebending \\d+|ward[^,]*|, )*$");
function buildFacts(c, clauses, prep) {
  const fx = [];
  clauses.forEach(cl => { if (cl.kind === "alt_cast" || cl.kind === "extra_cost") return; const from = fx.length; readEffects(cl._t, cl, fx); markLimits(cl, fx, from); if (cl._trig && cl._trig.theirCall) for (let i = from; i < fx.length; i++) fx[i].gift = fx[i].theirCall = true; });   // theirCall: your own cards never set it off, so nothing in the deck may count on it
  markLast(clauses, fx);
  if (prep && prep.first && prep.again) fx.filter(e => (e.cl._outer || e.cl)._prep).forEach(e => { fx.push(Object.assign({}, e, { cl: prep.later(e.cl) })); });
  const F = { fx: fx, by: Object.create(null), cl: clauses, kw: c.kw.slice(), prep: prep || null };
  fx.forEach(e => { (F.by[e.k] = F.by[e.k] || []).push(e); });
  F.creature = c.types.indexOf("creature") >= 0; F.land = c.types.indexOf("land") >= 0; F.artifact = c.types.indexOf("artifact") >= 0; F.enchantment = c.types.indexOf("enchantment") >= 0;
  F.walker = c.types.indexOf("planeswalker") >= 0; F.instant = c.types.indexOf("instant") >= 0; F.backInstant = !!(c.adventure && (c.adventure.spellTypes || []).indexOf("instant") >= 0); F.sorcery = c.types.indexOf("sorcery") >= 0; F.spell = F.instant || F.sorcery; F.perm = !F.spell;
  F.power = (c.pt || [0])[0]; F.equipment = c.sub.indexOf("Equipment") >= 0; F.aura = c.sub.indexOf("Aura") >= 0; F.vehicle = c.sub.indexOf("Vehicle") >= 0; F.craft = c.sub.indexOf("Spacecraft") >= 0; F.saga = c.sub.indexOf("Saga") >= 0;
  F.shackled = F.creature && clauses.some(cl => !cl.face && cl.kind === "static" && /(?:^|\u2014 )~ can't attack(?: or block)? unless\b/.test(cl._t));
  F.station = clauses.some(cl => cl._t === "station"); F.stationMax = Math.max(0, ...clauses.map(cl => cl._stn || 0)); F.stationMin = Math.min(99, ...clauses.map(cl => cl._stn || 99));
  F.crew = (clauses.find(cl => cl._cost && cl._cost.crew) || { _cost: {} })._cost.crew || 0; F.saddle = (clauses.find(cl => cl._cost && cl._cost.saddle) || { _cost: {} })._cost.saddle || 0;
  F.changeling = !!c.changeling || clauses.some(cl => cl._t === "changeling");
  const kwText = clauses.filter(cl => cl.kind === "static" || cl.kind === "keyword").map(cl => cl._t).join(" | ");
  if (kwText && clauses.some(cl => !cl._stn && !cl.face && (cl.kind === "static" || cl.kind === "keyword") && PURE_KW.test(cl._t))) EVERGREEN.forEach((k, i) => { if (F.kw.indexOf(k) < 0 && KW_RE[i].test(kwText)) F.kw.push(k); });
  F.hasKw = k => F.kw.indexOf(k) >= 0;
  F.any = (k, f) => { const l = F.by[k]; if (l) for (let i = 0; i < l.length; i++) if (!l[i].gift && (!f || f(l[i]))) return true; return false; };   // asked about 270,000 times in a build, and nearly always there is nothing
  F.all = (k, f) => { const l = F.by[k], out = []; if (l) for (let i = 0; i < l.length; i++) if (!l[i].gift && (!f || f(l[i]))) out.push(l[i]); return out; };
  // modal choices: each one is a "dilemma" (rule 700.17)
  F.modal = clauses.filter(cl => cl.kind !== "mode" && (/choose (one|two|three|up to [a-z]+|any number|one or both|one or more|x)\b[^.]*(—|-|that hasn't been chosen|\. if you have no cards)/.test(cl._t) || /^(tiered|spree)/.test(cl._t)) && clauses.some(m => m.modeOf === cl.abIndex || cl.kind === "spell" || /^(tiered|spree)/.test(cl._t)));
  if (!F.modal.length && clauses.some(cl => /^spree/.test(cl._t))) F.modal = [clauses.find(cl => /^spree/.test(cl._t))];
  // "~'s power and toughness are each equal to the number of ..."
  F.cda = clauses.find(cl => cl.kind === "static" && /~'s (power|toughness)[^.]* (is|are)[^.]* equal to/.test(cl._t)) || null;
  // enters with -1/-1 (or stun) counters of its own, and how it gets rid of them
  F.drawback = F.all("enters_with", e => e.kind === "-1/-1" || e.kind === "stun")[0] || null;
  const own = clauses.find(cl => cl.kind === "triggered" && /put [a-z]+ stun counters? on ~/.test(cl._t)); if (!F.drawback && own) F.drawback = { k: "stun_self", kind: "stun", n: 1, cl: own };
  F.impending = clauses.some(cl => /impending/.test(cl._t)); F.shed = F.any("shed_minus", e => e.on === "self");
  F.granted = fx.filter(e => e.granted && e.granted.to !== "token");
  return F;
}
function isRep(e) { return !!ENGINE_REPEAT[e.cl.repeat] && !e.arrival && !e.last; }   // arrival: it belongs to the moment the card is turned face up, so it comes once
// net cards from one clause: "draw a card, then discard a card" is selection, not an extra card
function netCards(F, cl) {
  let d = 0, x = 0, cond = false;
  F.fx.forEach(e => { if (e.cl.abIndex !== cl.abIndex || e.cl.face !== cl.face) return; if (e.k === "draw" && !e.gift) d += e.perMana ? 4 : amount(e.n, 2); if (e.k === "discard_self") { x += amount(e.n, 2); if (/unless/.test(cl._t)) cond = true; } });
  return cond ? d : d - x;
}
// Does this effect change the board, the hand or life totals enough to call it a pay-off?
function strongEffect(F, e) {
  const actMv = e.cl._base === "activated" && e.cl._cost ? (e.cl._cost.mv || 0) : 0;
  switch (e.k) {
    case "draw": return !e.gift && netCards(F, e.cl) > 0;
    case "token": case "token_art": return !e.gift && (!e.ephemeral || e.onAttack || isRep(e));
    case "counter": if (!MINE[e.on] || e.opp) return e.kind === "-1/-1" || e.kind === "stun"; return e.kind === "+1/+1" || e.kind === "loyalty" || e.kind === "hone" || KEYWORD_COUNTERS.indexOf(e.kind) >= 0;
    case "pump": if (e.to === "self" && actMv) return e.scaling || amount(e.p) / Math.max(1, actMv) >= 1 && e.cl.repeat === "repeatable" && actMv <= 2 && amount(e.p) >= 1 && amount(e.p) + amount(e.t) >= 2; return amount(e.p) + amount(e.t) > 0;
    case "grant": return KW_DAMAGE.indexOf(e.kw) >= 0 && !(e.to === "self");
    case "damage": return true;
    case "remove": return !(e.until && false);
    case "mana": return e.scaling || amount(e.n) >= 2 || !!(e.granted && e.granted.to === "team") || (e.cl._trig && !e.granted);
    case "life": return amount(e.n, 3) >= 3 && isRep(e);
    case "empower": return amount(e.n, 3) >= 2 || isRep(e);
    case "untap": return e.to !== "self";
    case "earthbend": return e.n === "X" || amount(e.n) >= 2 || isRep(e);
    case "recruit": return true; case "base_pt": return e.to !== "self";
    case "combat_mana": case "copy_token": case "sweep": case "shrink": case "bounce": case "edict": case "opp_discard": case "reanimate": case "regrow": case "dig": case "impulse": case "tutor": case "ramp": case "extra_land":
    case "cheat": case "free_cast": case "steal": case "copy_spell": case "copy_ability": case "tap_down": case "blink": case "double_power": case "double_counters": case "proliferate": case "gy_cast": case "gy_grant": case "counterspell": case "bounce_own":
    case "top_cast": case "copy_exhaust": case "reset_exhaust": case "copy_from_gy": case "become_copy": case "extra_combat": case "shed_minus": return true;
  }
  return false;
}
const EFFECT_WORDS = { draw: "draws cards", token: "makes creatures", token_art: "makes artifact tokens", counter: "adds counters", pump: "adds power", grant: "hands out keywords", damage: "deals damage", remove: "removes permanents", mana: "makes mana",
  combat_mana: "makes mana in combat", copy_token: "copies permanents", sweep: "clears the board", shrink: "shrinks creatures", bounce: "bounces permanents", edict: "forces sacrifices", opp_discard: "empties their hand", reanimate: "brings cards back", regrow: "returns cards to hand",
  dig: "finds cards", impulse: "exiles cards to play", tutor: "finds cards", ramp: "adds lands", extra_land: "adds land drops", cheat: "puts cards straight into play", free_cast: "casts spells for free", steal: "takes permanents", copy_spell: "copies spells", copy_ability: "copies abilities",
  tap_down: "taps them down", blink: "flickers permanents", double_power: "doubles power", double_counters: "doubles counters", proliferate: "adds counters", gy_cast: "casts from the graveyard", gy_grant: "casts spells again from the graveyard", animate: "becomes a creature", untap: "untaps permanents", life: "gains life", copy_exhaust: "copies exhaust abilities",
  reset_exhaust: "reuses exhaust abilities", bounce_own: "picks up your own permanents", become_copy: "becomes a copy", extra_combat: "adds combats", counterspell: "counters spells", copy_from_gy: "copies a card in your graveyard", shed_minus: "sheds its drawback counters", top_cast: "plays cards off the top of your library", empower: "empowers Jace", earthbend: "turns a land into a creature", prepare: "prepares creatures", recruit: "recruits", base_pt: "makes a small creature big", attach: "attaches Equipment", attack_tax: "makes their attacks cost mana", free_equip: "equips for nothing", lock: "shuts a creature down" };

// text that leaves a card flat: keywords, a tapped land, plain mana, cycling, an alternative way to cast the same body
const FLAT_TEXT = /^(~ enters tapped[^.]*\.?|~ can't block\.?|[a-z ]*cycling .*|disguise .*|as ~ enters, (you may pay \d life|choose a color)[^]*|if you don't, it enters tapped\.?|this spell can't be countered\.?|choose one \u2014|start your engines!|devoid|unearth .*)$/;
function whenPhrase(e) {
  if (e.cl._chapters) return "chapter after chapter, on three turns or more"; if (e.cl._each) return "each time " + plainWords(e.cl._each).replace(/ would die$/, " would die and is exiled");
  const prep = (e.cl._outer || e.cl)._prep; if (prep && prep.again) return whenPhrase({ cl: prep.again }); const tr = e.cl._trig; if (UNCAST.test(e.cl._cond || "")) return "each time a nontoken creature of yours enters without being cast"; const asks = !tr || tr.oneShot ? null : dear(e) ? e.within : (g => g && g.on === "cast" && g.mvMin !== undefined && /\bmana was spent to cast it$/.test(e.cl._cond) ? g : null)(conditionGate(e.cl._cond));
  if (asks) return "each time you cast " + (/\bnoncreature\b/.test(tr.w) ? "a noncreature spell" : /\binstant or sorcery\b/.test(tr.w) ? "an instant or sorcery spell" : "a spell") + " for " + asks.mvMin + " mana or more";
  if (tr && tr.w && !tr.oneShot) {
    let w = tr.w.replace(/^the beginning/, "at the beginning");
    const who = e.granted && e.granted.to !== "token" ? (e.granted.to === "team" ? "one of them" : "its wearer") : "it";
    w = w.replace(/^~ (?=(attack|deal|enter|die|become|block)\b)/, "they ").replace(/^~/, who).replace(/~/g, "it");
    return /^at the/.test(w) ? w : "each time " + w;
  }
  return e.cl.repeat === "static" ? "as long as it stays in play" : "every turn you pay for it";
}
function flatReason(c, F) {
  if (F.spell) {
    if (F.any("remove") || F.any("bounce") || F.any("counterspell") || F.any("sweep") || F.any("damage") || F.any("edict") || F.any("shrink")) return "An answer: it trades for something once and is done.";
    if (F.any("draw") || F.any("dig") || F.any("impulse") || F.any("tutor")) return "Cards or selection, once.";
    if (F.any("pump") || F.any("grant")) return "A trick that lasts one turn.";
    return "One spell, one effect: it does its job once.";
  }
  const call = F.fx.find(e => e.theirCall && EFFECT_WORDS[e.k]); if (call) return "It " + EFFECT_WORDS[call.k] + " only when an opponent targets " + (call.cl._trig.self ? "it" : "one of your creatures") + ", and you can't make them do that.";
  if (F.equipment || F.aura) return F.any("remove") || F.any("tap_down") || F.any("steal") ? "An answer stapled to one permanent." : "A fixed bonus on one creature.";
  if (F.fx.some(e => e.cl._trig && e.cl._trig.oneShot && !e.gift)) return "Its value comes once, when it enters or leaves. The rest is a fixed body.";
  if (F.any("grant", e => e.to === "team" && e.cl.repeat === "static")) return "A small standing bonus that adds no damage of its own.";
  return F.land ? "A land with one extra use." : "Some useful text, but nothing that repeats for value or grows.";
}

function ceilingOf(c, F) {
  let best = { tier: 0, why: F.land ? "Makes mana and nothing that grows." : "A body with no text that grows or repeats." };
  const up = (tier, why, cl) => { if (tier > best.tier) best = { tier: tier, why: cl && cl._max ? why.replace(/\.$/, ", once you have max speed.") : why, src: cl ? cl.abIndex : undefined, cl: cl }; };
  const small = e => (e.k === "mana" && !strongEffect(F, e)) || (F.land && (e.k === "life" || e.k === "surveil" || e.k === "scry")) || (e.k === "grant" && e.to === "self" && !e.eot);
  const read = {}; F.fx.forEach(e => { read[e.cl.abIndex + (e.cl.face || "")] = true; }); if (F.prep) [F.prep.first, F.prep.again].forEach(cl => { if (cl) read[cl.abIndex] = true; }); const inTurn = F.fx.some(dear) ? F.fx.filter(e => !dear(e)).concat(F.fx.filter(dear)) : F.fx;   // what every spell sets off speaks first
  const unread = F.cl.filter(cl => cl.kind !== "keyword" && cl.kind !== "alt_cast" && cl.kind !== "extra_cost" && !cl.limitOf && !read[cl.abIndex + (cl.face || "")] && cl._t.length > 3 && cl !== F.cda && !FLAT_TEXT.test(cl._t) && !/^(equip|station|level \d|crew|saddle|spree|tiered|teamwork|beam me up|impending \d|job select$|as (?:~|this [a-z]+) enters, choose [a-z]+ or [a-z]+\.?$|~ doesn't untap during your untap step)/.test(cl._t) && F.modal.indexOf(cl) < 0);
  if (F.spell || F.fx.some(e => !small(e)) || F.modal.length > 0 || F.equipment || F.aura) up(1, flatReason(c, F));
  else if (unread.length) up(1, F.land ? "A land with one extra use." : "Has rules text that neither repeats for value nor grows, as far as the compiler can read it.");

  inTurn.forEach(e => {
    if (e.gift) return;
    if (e.k === "recruit" && e.cl._trig && e.cl._trig.fams.indexOf("opp_cast") >= 0) { up(1, "It recruits only when an opponent casts such a spell, and they decide when.", e.cl); return; }
    if (onlyFixesColors(e)) { up(1, "Your lands make any color, but no more mana than before.", e.cl); return; }
    const cl = e.cl, rep = isRep(e) && !F.spell, prep = cl._prep, mv = prep ? prep.mv + ((prep.again || {})._cost || { mv: 0 }).mv || 0 : cl._base === "activated" && cl._cost ? (cl._cost.mv || 0) : 0, who = prep ? "its prepared spell" : "it", words = EFFECT_WORDS[e.k] || "does its thing";
    // ----- tier 3 -----
    if (e.k === "counter_mult") up(3, "Every counter you place gets bigger, so it scales with everything else you do.", cl);
    if (e.k === "token_mult") up(3, "Changes or multiplies every token you make.", cl);
    if (e.k === "trigger_mult") up(3, "Makes other abilities trigger again.", cl);
    if (e.k === "draw_mult" || e.k === "mana_mult") up(3, "Multiplies every " + (e.k === "draw_mult" ? "card you draw" : "mana you make") + ".", cl);
    if (e.k === "damage_mult" && rep) up(3, "Raises all the damage you deal.", cl);
    if (e.k === "win") up(3, "Wins the game outright once its count is met.", cl);
    if (e.k === "extra_turn") up(F.spell ? 2 : 3, "Takes an extra turn.", cl);
    if (e.k === "extra_combat") up(rep ? 3 : 2, "Adds a whole extra combat.", cl);
    if (e.k === "double_counters") up(rep ? 3 : 2, "Doubles what is already there, so each use is worth more than the last.", cl);
    if (e.k === "double_power" && rep) up(e.on === "self" ? 2 : 3, "Doubles power again and again.", cl);
    if (rep && (e.k === "cheat" || (e.k === "free_cast" && !e.once) || e.k === "reanimate") && !(e.k === "cheat" && e.self)) up(3, "Skips mana costs again and again: " + who + " " + words + " " + whenPhrase(e) + ".", cl);
    if (F.spell && e.k === "free_cast" && e.many) up(3, "Casts several spells for free at once.", cl);
    if (rep && e.k === "copy_token" && e.self && !/^that/.test(e.of) && /^~|^this/.test(e.of)) up(3, "Copies itself, so its numbers double.", cl);
    if (rep && e.k === "mana" && (e.scaling || (e.granted && e.granted.to === "team")) && mv <= 5) up(3, "Its mana grows with your board.", cl);
    if (rep && e.k === "combat_mana" && e.n === "X") up(3, "Its combat mana grows with its own size or your board.", cl);
    if (rep && strongEffect(F, e) && /\binstead\b/.test(cl._t) && /(if|has) [^.]*(or more|six|seven|five|four|three) [^.]*counters/.test(cl._t)) up(3, "Its own counter climbs, and past the threshold every trigger pays more.", cl);
    if (rep && strongEffect(F, e) && e.k === "counter" && e.n === "X" && e.on !== "self" && mv === 0 && !e.counted) up(3, "Puts on more counters the bigger your turn is.", cl);
    // ----- tier 2 -----
    if (e.k === "life_mult" || e.k === "mana_keep") up(2, "A standing bonus on something you already do.", cl);
    if (e.k === "cheaper" && !e.self && cl.repeat === "static") up(2, "Makes other cards cheaper for the rest of the game.", cl);
    if (e.k === "extra_land" && rep) up(2, "An extra land drop every turn.", cl);
    if (e.k === "pump" && cl.repeat === "static" && (e.scaling || e.to === "team")) up(2, e.to === "team" ? "Each creature you add gets the bonus too." : "Grows with the number of things it counts.", cl);
    if (e.k === "toughness_hits" && cl.repeat === "static") up(2, e.to === "team" ? "Each creature with more toughness than power hits with its toughness." : "A creature with much toughness hits with all of it, for as long as it wears this.", cl);
    if (e.k === "counter" && cl.repeat === "static" && e.on === "team") up(2, "Each creature you add gets the bonus too.", cl);
    if (e.k === "tutor" && (e.n === "any" || amount(e.n) >= 2)) up(2, "One card turns into a handful.", cl);
    if (e.k === "self_recur" && rep) up(2, "Keeps coming back.", cl);
    // a card for a card, but every turn: nothing can block the creature that has to connect
    if (rep && (e.k === "loot" || e.k === "draw" || e.k === "discard_self") && cl._trig && cl._trig.self && cl._trig.fams.indexOf("damage_player") >= 0 && F.any("grant", g => g.kw === "unblockable" && g.to === "self" && g.cl.repeat === "static" && !g.partial)) up(2, "Repeats: it trades cards each time it deals combat damage to a player, and it can't be blocked.", cl);
    // "Whenever a player loses life, that player mills that many cards"
    if (rep && e.k === "mill" && e.n === "X" && cl._trig && cl._trig.fams.indexOf("life_loss") >= 0) up(2, "Repeats: it fills the graveyard each time a player loses life.", cl);
    // what an opponent has to supply, and what comes once and only when this very card goes, is one use and no engine
    const lent = (e.k === "free_cast" || e.k === "cheat") && (F.any("counterspell", x => x.cl === cl) && /\bcountered this way\b/.test(cl._t) || e.from === "opponent_graveyard" && F.spell), leaves = e.k === "cheat" && !F.creature && cl._trig && cl._trig.oneShot && cl._trig.fams.indexOf("dies_self") >= 0 && !F.cl.some(x => (x._cost || {}).sacSelf || /\bsacrifice ~/.test(x._t));
    if (lent) up(1, "One free spell or permanent, and the opponent decides which ones there are.", cl); else if (e.last && (e.k === "cheat" || e.k === "free_cast")) up(1, "One big payoff at the end of a long count, and then the card is gone.", cl); else if (leaves) up(1, "It pays once, when it goes to the graveyard, and nothing on the card puts it there.", cl);
    else if ((e.k === "cheat" || e.k === "free_cast" || e.k === "copy_exhaust") && !rep) up(2, "Skips a mana cost once, and the target decides how much that is worth.", cl);
    if (F.spell && ((e.each && e.k === "token") || (e.scaling && e.to === "team") || ((e.k === "draw" || e.k === "token") && e.n === "X" && /where x|equal to|for each/.test(cl._t) && !/\bexcess damage\b/.test(e.amountIs || "")) || e.k === "reanimate" && e.everyGrave)) up(2, e.everyGrave ? "Scales with the graveyards of all players instead of doing a fixed amount." : "Scales with your board instead of doing a fixed amount.", cl);
    if (e.granted && e.granted.to === "token" && !F.fx.some(x => (x.k === "token" || x.k === "token_art") && isRep(x))) return;   // an ability printed on a one-time token
    if (rep && strongEffect(F, e) && !(cl.repeat === "static" && !e.granted && e.k !== "grant" && e.k !== "gy_cast" && e.k !== "top_cast" && e.k !== "mana" && e.k !== "combat_mana") && mv <= 5 && !(cl.repeat === "static" && (e.to === "attached") && !e.granted && e.k === "grant" && e.kw !== "double strike") && !(e.k === "grant" && cl.repeat === "static" && e.to !== "team" && e.to !== "attached"))
      up(2, "Repeats: " + who + " " + words + " " + whenPhrase(e) + ".", cl);
  });
  F.modal.forEach(cl => { const n = /hasn't been chosen(?! this turn)/.test(cl._t) && cl.repeat !== "one_shot" ? F.cl.filter(m => m.modeOf === cl.abIndex && !/you lose the game/.test(m._t)).length : 0; if (n >= 2 && cl._trig && cl._trig.fams.indexOf("opp_cast") >= 0) up(1, "Each of its " + n + " useful modes works once, and the opponent's spells decide when.", cl); else if (n >= 2) up(2, "Each of its " + n + " useful modes works once, one after the other. Then the list is empty.", cl); });
  if (F.hasKw("prowess")) up(2, "Prowess: every noncreature spell makes it bigger, with no cap per turn.");
  if (F.hasKw("double strike") && F.creature) up(2, "Double strike: every point of power you add counts twice.");
  if (F.cda) up(2, "Its size is a count of your board, so it grows as you build.", F.cda);
  if (F.walker) up(2, "A new activation every turn.");
  if (F.drawback && F.shed && F.drawback.kind === "-1/-1") up(amount(F.drawback.n) >= 4 ? 3 : 2, "Starts buried under " + amount(F.drawback.n) + " -1/-1 counters and is worth far more than its cost once they are gone.", F.drawback.cl);
  if (best.tier === 2 && F.any("token", e => isRep(e) && !e.ephemeral) && F.any("pump", e => e.to === "team" && e.cl.repeat === "static")) up(3, "Makes creatures and makes them bigger: each half feeds the other.");
  const open = unread.filter(cl => !/^as an additional cost to cast (?:this spell|~), /.test(cl._t)); if (open.length) best.unread = open.map(cl => cl.abIndex);
  return best;
}

/* ================================================================== */
/* 6. BLOCKS 3 AND 4: BOTTLENECKS, TECH AND TRAPS                      */
/* ================================================================== */
// The four buckets hold only the flags named in the spec. Anything else goes to extraHazards.
// severity: 1 minor, 2 real, 3 the thing that usually stops the card.

function attackPlan(c, F) {                                        // is it trying to win through combat, and does its power grow?
  const grows = F.hasKw("prowess") || F.hasKw("double strike") || !!F.cda || (F.drawback && F.shed) || F.any("counter", e => e.kind === "+1/+1" && e.on === "self" && (isRep(e) || e.cl.repeat === "once_ever")) || F.any("pump", e => e.to === "self" && (e.scaling || (isRep(e) && e.cl._trig))) ||
    F.any("double_counters", e => e.on === "self") || F.any("double_power", e => e.on === "self") || F.any("counter", e => e.on === "self" && KEYWORD_COUNTERS.indexOf(e.kind) >= 0);
  const connects = F.fx.some(e => e.cl._trig && e.cl._trig.fams.indexOf("damage_player") >= 0 && (e.cl._trig.self || (e.granted && e.granted.to !== "token")));
  return { grows: grows, connects: connects, team: F.fx.some(e => e.cl._trig && e.cl._trig.fams.indexOf("damage_player") >= 0 && !e.cl._trig.self) };
}
// ----- "Whenever ~ attacks" on a creature without haste -----
// The creature can't attack on the turn it arrives (rule 302.6), so the trigger is a turn late. That matters only where the attack leaves something behind: mana, a card, a body or a useful
// token, a permanent, a free spell, another combat, growth that stays, damage or removal. More power for one combat, a keyword, a loot, some life or one untapped permanent is no such engine.
// Not counted: the beginning of combat (507.1), which works on the first turn, "whenever you attack" and "whenever a creature you control attacks", which another creature can set off, and combat damage.
const LASTS = { combat_mana: 1, mana: 1, ramp: 1, token: 1, token_art: 1, copy_token: 1, draw: 1, dig: 1, impulse: 1, top_cast: 1, regrow: 1, gy_cast: 1, land_to_hand: 1, free_cast: 1, cheaper: 1, reanimate: 1, cheat: 1, blink: 1, steal: 1, copy_from_gy: 1, extra_combat: 1, counter: 1, double_counters: 1, damage: 1, remove: 1, bounce: 1, tap_down: 1, opp_discard: 1 };
// The same in the printed words, where the reading of effects has no word for it: counters by a number that is worked out, earthbend X, a blight or flood counter on a land, flashback for a card,
// "return the chosen card to the battlefield", "if it's suspected, exile it", recruit, a prepared spell, a card that was exiled earlier, "create a number of ... tokens", empower, damage by a
// number that is worked out, and a permanent that loses its abilities for a whole turn
const LASTS_SAYS = /\bcreate a number of [^.]*tokens?\b|\bempower\b|\bdeals damage to defending player equal to\b|\bloses all abilities until your next turn\b|\bput a number of \+1\/\+1 counters on\b|\bearthbend (?:\d+|x)\b|\bput an? (?:blight|flood) counter on target land\b|\bcard in your graveyard gains flashback\b|\breturn the chosen card to the battlefield\b|\bif it's suspected, exile it\b|\brecruit\b|\b(?:it|~) becomes prepared\b|\byou may play (?:a|one|that) card exiled with ~/;
function waitsForCombat(c, F) {
  if (!F.creature || F.land || F.hasKw("haste") || c.mv < 2) return null;
  const swings = e => e.cl._trig && e.cl._trig.fams.indexOf("attacks_self") >= 0 || e.k === "combat_mana" && e.firebending && e.to === "self" && !e.granted || e.k === "token" && e.onAttack;
  const fx = F.fx.filter(e => !e.cl.face && !e.gift && swings(e));
  const lasts = e => {
    const same = fx.filter(x => x.cl === e.cl); if (e.k === "untap") return e.to === "team"; if (!LASTS[e.k]) return false;
    if (e.k === "draw" || e.k === "dig") return !(typeof e.n === "number" && e.n <= same.filter(x => x.k === "discard_self").reduce((a, x) => a + (x.n || 1), 0));
    if (e.k === "counter") return e.on !== "target_opp" && !/^(-1\/-1|stun|time|blight|flood)$/.test(e.kind); if (e.k === "tap_down") return !same.some(x => x.k === "counter" && x.kind === "stun" && x.on === "self"); return true;
  };
  // Sela exiles a card from a graveyard as she attacks, and her own next line pays for every card that leaves yours. Krang & Shredder exile a card that their next line casts for free
  const own = F.cl.some(cl => !cl.face && cl._trig && cl._trig.fams.indexOf("leaves_graveyard") >= 0), stores = F.cl.some(cl => !cl.face && /\b(?:cast|play) a card exiled with ~/.test(cl._t)), attacks = cl => !cl.face && cl._trig && cl._trig.fams.indexOf("attacks_self") >= 0 && cl.kind !== "mode";
  const good = (fx.filter(lasts)[0] || {}).cl || F.cl.find(cl => attacks(cl) && (LASTS_SAYS.test(cl._t) || own && /\bexile [^.]*\bcards? from (?:a|your) graveyard\b/.test(cl._t) || stores && /\bexiles? cards? from the top of\b/.test(cl._t))); if (!good) return null;
  return { src: good.abIndex, early: !!(good._trig && good._trig.fams.indexOf("enters_self") >= 0) };
}
function isEvasive(F) { return F.kw.some(k => k === "flying" || k === "trample" || k === "menace") || F.any("grant", e => e.to === "self" && !e.cond && (e.kw === "unblockable" || e.kw === "flying" || e.kw === "trample" || e.kw === "menace") && (e.cl.repeat === "static" || !/(?:^|[.;] )if (?!you do)[^.]*\bgains?\b/i.test(String(e.cl.effectRightOfColon || "")) && (F.any("counter", x => x.on === "self" && x.cl === e.cl) || F.any("pump", x => x.to === "self" && x.cl === e.cl)))); }   // or the same trigger that makes it bigger also takes it past blockers

// onceOnly: the tier comes from a single enters or cast bonus, so there is nothing in play worth protecting
const GY = ["threshold", "delirium", "descend", "graveyard"];
const taxOf = mv => mv >= 6 ? 3 : mv >= 4 ? 2 : 1;
const WHILE_HERE = /\buntil ~ leaves the battlefield\b|\bfor as long as (?:~ remains on the battlefield|you control ~)/, YOURS_ONLY = /\byou may (?:play|cast)\b|\bexile [^.]*\byou control until\b/;   // "You may play that card for as long as you control ~" does nothing to them
function bottlenecksOf(c, F, tier, onceOnly, best) {
  const B = { survivalRisks: [], combatBlockers: [], tempoLag: [], resourceTaxes: [], extraHazards: [] };
  const add = (bucket, flag, severity, note, src) => { if (!B[bucket].some(x => x.flag === flag)) { const o = { flag: flag, severity: severity, note: note }; if (src !== undefined) o.src = src; B[bucket].push(o); } };
  const pt = c.pt || [0, 0], plan = attackPlan(c, F), safe = F.hasKw("ward") || F.hasKw("hexproof") || F.hasKw("indestructible"), engine = tier >= 2 && !onceOnly;
  // ----- survival -----
  if (F.creature && !F.land) {
    const t = pt[1], printed = c.ptPrinted || pt;
    if (t <= 1 && !c.starPT) add("survivalRisks", "dies_to_1dmg_ping", engine ? 3 : 1, "1 toughness: any 1-damage ping or -1/-1 effect kills it.");
    else if (t === 2 && c.mv >= 2) add("survivalRisks", "dies_to_shock_2dmg", engine ? 2 : 1, "2 toughness: cheap 2-damage burn trades up against it.");
    else if (t === 3 && c.mv >= 3 && engine) add("survivalRisks", "dies_to_bolt_3dmg", 2, "3 toughness on an engine you paid " + c.mv + " for: 3-damage burn undoes the turn.");
    if (engine && !safe) add("survivalRisks", "no_innate_protection", c.mv >= 3 ? 2 : 1, "No ward, hexproof or indestructible: one removal spell ends the engine.");
    if (printed !== pt && F.drawback) add("extraHazards", "shrunk_until_counters_leave", 1, "Printed " + printed.join("/") + ", but it enters as " + pt.join("/") + " until its counters come off.", F.drawback.cl.abIndex);
  }
  if (F.aura && !/opponent/.test(String(c.enchant || "")) && !F.any("remove") && !F.any("tap_down")) add("survivalRisks", "aura_2for1_risk", F.cl.some(cl => cl._trig && cl._trig.fams.indexOf("dies_self") >= 0) ? 1 : 2, "Kill the creature and you lose both cards" + (F.any("draw", e => e.cl._trig && e.cl._trig.fams.indexOf("dies_self") >= 0) ? ", though this one replaces itself." : "."));
  // ----- combat -----
  if (F.creature && !F.land) {
    if (plan.grows && !isEvasive(F)) add("combatBlockers", "chump_blocked_no_evasion", 3, "Its power grows but it has no trample or evasion: a 1/1 blocker absorbs the whole attack.");
    else if (engine && plan.connects && !isEvasive(F)) add("combatBlockers", "chump_blocked_no_evasion", 2, "It has to connect, and any ground body can stand in the way.");
    if (pt[0] <= 1 && !c.starPT && (plan.grows || plan.connects)) add("combatBlockers", "low_base_power", 2, pt[0] + " base power: it hits for almost nothing until you feed it.");
    if (F.hasKw("defender")) add("combatBlockers", "defender_cant_attack", F.any("undefend") ? 1 : 2, "Defender: it stays home" + (F.any("undefend") ? " until its condition is met." : "."));
  }
  const dmg = F.fx.find(e => e.cl._trig && e.cl._trig.fams.indexOf("damage_player") >= 0 && !e.gift);
  if (dmg) add("combatBlockers", "combat_damage_player_gate", 2, "Pays only when combat damage reaches a player.", dmg.cl.abIndex);
  // ----- tempo -----
  F.cl.forEach(cl => {
    const k = cl._cost || {}, mv = k.mv || 0, fxHere = F.fx.filter(e => e.cl.abIndex === cl.abIndex && (e.cl.face || "") === (cl.face || "") || cl._prepares && !cl._prepares.first && e.cl._prep), manaOnly = fxHere.length > 0 && fxHere.every(e => e.k === "mana");
    if (cl._base === "activated" && k.tapSelf && F.creature && !F.hasKw("haste")) add("tempoLag", "summoning_sick_tap_delay", manaOnly ? 1 : 2, "Its {T} ability has to wait a turn (rule 302.6).", cl.abIndex);
    if (cl._base === "activated" && cl._sorcery && !manaOnly && cl._t !== "station") add("tempoLag", "sorcery_speed_only", F.equipment ? 1 : 2, "Sorcery timing: it can't be used in combat or on their turn.", cl.abIndex);
    if (cl.kind === "static" && /^~ enters tapped/.test(cl._t)) add("tempoLag", "enters_tapped_lag", 1, "Enters tapped" + (/unless/.test(cl._t) ? " unless its condition is met." : "."), cl.abIndex);
    if (cl.repeat === "once_ever" && !/^level/.test(cl._t)) add("tempoLag", "once_ever_exhaust_cap", 2, "One activation for as long as it stays on the battlefield.", cl.abIndex);
    if (cl._base === "activated" && mv >= 3 && !manaOnly) add("tempoLag", "mana_sink_3plus_tax", taxOf(mv), "Asks for " + mv + " more mana on top of its cost.", cl.abIndex);
    if (cl._base === "triggered" && !cl._trig.oneShot && fxHere.some(e => strongEffect(F, e)) && (cl._trig.fams.indexOf("end_step") >= 0 || cl._trig.fams.indexOf("upkeep") >= 0)) add("tempoLag", "delayed_upkeep_or_end_step", cl._trig.fams.indexOf("upkeep") >= 0 ? 2 : 1, cl._trig.fams.indexOf("upkeep") >= 0 ? "First pay-off comes on your next upkeep, so they get a turn to answer it." : "Pays at the end step, after the attack it could have helped.", cl.abIndex);
  });
  const wait = waitsForCombat(c, F); if (wait) add("tempoLag", "attack_trigger_waits_a_turn", wait.early || c.mv < 3 ? 1 : 2, wait.early ? "Its attack trigger has to wait a turn (rule 302.6). It also pays when it enters, so the first turn is not empty." : "It pays only when it attacks, so the first payoff waits a turn (rule 302.6).", wait.src);
  if (F.sorcery && (F.any("remove") || F.any("bounce") || F.any("pump", e => e.eot))) add("tempoLag", "sorcery_speed_only", 1, "Sorcery: your main phase only, never in response.");
  // speed goes up by one a turn at most, and only when an opponent loses life in your turn. From speed 1 that takes three of your turns, the turn this card arrives included
  const fast = F.cl.find(cl => cl._max); if (fast) add("extraHazards", "needs_max_speed", best && best._max ? 2 : 1, "One line works only at max speed. Your speed starts at 1 and goes up by 1 in each of your turns in which an opponent loses life, until it is 4 (rules 702.178a and 702.179).", fast.abIndex);
  if (F.saga) add("extraHazards", "saga_clock", 1, "A new chapter each turn, then it is sacrificed.");
  // ----- resources -----
  if (F.equipment && (F.any("token", e => e.job) || F.any("attach", e => e.own && e.to === "that" && e.cl._trig && e.cl._trig.fams.indexOf("enters_self") >= 0 && F.any("token", x => x.cl === e.cl)))) { /* a creature comes with it */ }
  else if (F.equipment || (F.aura && /creature/.test(String(c.enchant || "creature")))) add("resourceTaxes", "requires_creature_host", 2, "Does nothing without a creature to wear it.");
  else if (F.spell && !F.any("remove") && F.fx.length && F.fx.every(e => (e.k === "pump" || e.k === "grant" || e.k === "untap" || (e.k === "counter" && e.on !== "team")) && /^target/.test(String(e.to || e.on)))) add("resourceTaxes", "requires_creature_host", 2, "A trick: it needs a creature of yours already in play.");
  if (F.crew) add("resourceTaxes", "requires_pilot_power_" + F.crew, F.crew >= 3 ? 3 : 2, "Crew " + F.crew + ": tap creatures with " + F.crew + " total power each time it fights.");
  if (F.saddle) add("resourceTaxes", "requires_pilot_power_" + F.saddle, F.saddle >= 3 ? 2 : 1, "Saddle " + F.saddle + ": another " + F.saddle + " power has to stay home, at sorcery speed.");
  if (F.station) add("extraHazards", "requires_station_charge_" + F.stationMax, F.stationMax >= 10 ? 3 : 2, "Needs " + F.stationMax + " charge counters, paid by tapping creatures at sorcery speed, before its last line turns on.");
  F.cl.forEach(cl => {
    const k = cl._cost || {}, t = cl._t;
    if (k.discard || t.indexOf("as an additional cost") === 0 && /^as an additional cost to cast this spell, (you may )?discard/.test(t)) add("resourceTaxes", "requires_discard_fodder", /you may/.test(t) ? 1 : 2, "Wants a card in hand you are happy to throw away.", cl.abIndex);
    if (k.sacrifice || t.indexOf("as an additional cost") === 0 && /^as an additional cost to cast this spell, (you may )?sacrifice (?!~)/.test(t)) add("resourceTaxes", "requires_sac_fodder", /you may/.test(t) ? 1 : 2, "Needs something expendable to sacrifice.", cl.abIndex);
    else if (t.indexOf("you may sacrifice") >= 0 && /you may sacrifice (another|an?) /.test(t)) add("resourceTaxes", "requires_sac_fodder", 1, "Better with something expendable to sacrifice.", cl.abIndex);
    if (k.exileFromGraveyard || t.indexOf("from your graveyard") >= 0 && /exile (two|three|four|five|six|seven|eight|x) [^.]*cards? from your graveyard/.test(t)) add("resourceTaxes", "requires_stocked_graveyard", 2, "Spends cards from your graveyard, so it starts slow.", cl.abIndex);
  });
  if (F.fx.some(e => (e.k === "reanimate" || e.k === "copy_from_gy" || e.k === "regrow" || e.k === "gy_cast") && !e.gift)) add("resourceTaxes", "requires_stocked_graveyard", F.any("reanimate") || F.any("copy_from_gy") ? 2 : 1, "Needs the right card in the graveyard first.");
  if (F.cl.some(cl => (GY.some(w => cl._t.indexOf(w) >= 0) || cl._cond.indexOf("graveyard") >= 0 || GY.some(w => cl._cond.indexOf(w) >= 0)) && /(threshold|delirium|descend \d)|(seven|four) or more (cards|card types|permanent cards) (in|among)[^.]*graveyard/.test(cl._t + " " + cl._cond))) add("resourceTaxes", "requires_stocked_graveyard", 2, "Switched off until your graveyard fills up.");
  if (c.legendary && F.perm && !F.land) add("resourceTaxes", "legendary_duplicate_friction", 1, "Legendary: a second copy in play costs you the first (rule 704.5j).");
  // a counter engine that would also feed its own drawback
  const mult = F.all("counter_mult")[0];
  if (mult && mult.kind === "any") add("resourceTaxes", "amplifies_own_drawback_counters", mult.on === "permanent" ? 2 : 1, "The bonus is not optional and counts every kind: -1/-1, stun and time counters on your side grow too.", mult.cl.abIndex);
  else if (F.drawback) add("resourceTaxes", "amplifies_own_drawback_counters", 1, "Counter boosters make its own " + F.drawback.kind + " counters worse.", F.drawback.cl.abIndex);
  // ----- extra hazards -----
  const gives = F.fx.find(e => e.gift && !e.theirCall); if (gives) add("extraHazards", "gives_opponent_value", 2, "Hands the opponent something for free.", gives.cl.abIndex);
  if (F.fx.some(e => e.k === "remove" && e.gives)) add("extraHazards", "gives_opponent_value", 1, "The removal leaves them a consolation prize.");
  if (F.fx.some(e => e.punisher)) add("extraHazards", "opponent_chooses", 2, "The opponent picks the outcome, so count on the weaker half.", F.fx.find(e => e.punisher).cl.abIndex);
  if (F.any("remove", e => e.until)) add("extraHazards", "answer_is_temporary", 1, "They get the permanent back if this leaves.");
  else { const tied = F.perm && F.cl.find(cl => cl._trig && cl._trig.fams.indexOf("enters_self") >= 0 && WHILE_HERE.test(cl._t) && !YOURS_ONLY.test(cl._t)); if (tied) add("extraHazards", "answer_is_temporary", 1, F.any("opp_discard", e => e.until) ? "They get the card back if this leaves." : "What it did as it entered ends when this leaves.", tied.abIndex); }
  if (F.fx.some(e => e.k === "lose_game")) add("extraHazards", "can_lose_you_the_game", 3, "One line on this card makes you lose the game.");
  if (F.creature && F.cl.some(cl => cl.kind === "static" && cl._t[0] === "~" && (cl._t.indexOf("can't attack") >= 0 || cl._t.indexOf("can't block") >= 0))) add("extraHazards", "combat_restriction", 1, "Can't always attack or block.");
  return B;
}

// ----- Block 4: rulebook notes that follow from the printed text -----
// Each rule is true for every card its test accepts. Rule numbers: Comprehensive Rules of June 19, 2026; TRK terms from the Star Trek release notes.
const TECH_RULES = [
  { id: "keyword_counter", kind: "loophole", title: "The keyword is a counter, so it stays", rules: ["122.1b", "122.2"],
    test: (c, F) => F.all("counter", e => KEYWORD_COUNTERS.indexOf(e.kind) >= 0 && e.on !== "target_opp")[0],
    text: (c, F, e) => "A " + e.kind + " counter does not wear off at end of turn. It lasts until the creature leaves the battlefield. A second copy of the same counter adds nothing." },
  { id: "once_ever_new_object", kind: "hidden_mode", title: "The once-only limit belongs to this object", rules: ["702.177a", "400.7", "122.2"],
    test: (c, F) => F.cl.find(cl => cl.repeat === "once_ever" && !/^level/.test(cl._t)),
    text: (c, F, cl) => { const kept = F.fx.some(e => e.cl === cl && e.k === "counter" && e.on === "self"); return "If it leaves and returns it is a new object and the ability is fresh." + (kept ? " The counters it earned are gone as well, so a flicker buys the activation back and throws away what the first one paid for." : ""); } },
  { id: "instant_speed_combat", kind: "hidden_mode", title: "Hold the activation until blocks", rules: ["602.1", "509.1"],
    test: (c, F) => F.creature && F.cl.find(cl => cl._base === "activated" && !cl._sorcery && !(cl._cost || {}).tapSelf && F.fx.some(e => e.cl === cl && ((e.k === "counter" && e.on === "self") || (e.k === "pump" && e.to === "self") || e.k === "double_counters"))),
    text: () => "Nothing limits it to sorcery speed. Attack first, let them block the small version, then activate before damage." },
  { id: "tapped_is_tapped", kind: "loophole", title: "Any tap counts, not just an attack", rules: ["508.1f", "302.6"],
    test: (c, F) => F.creature && F.cl.find(cl => cl._trig && cl._trig.fams.indexOf("tapped_self") >= 0 && cl._trig.self && !/teamwork/.test(cl._trig.w)),
    text: () => "Crew, station, convoke, waterbend and \"tap an untapped creature\" costs all tap it, and none of them uses {T}, so it works the turn it arrives." },
  { id: "tap_cost_no_sickness", kind: "loophole", title: "Summoning-sick creatures can pay", rules: ["302.6", "602.5a"],
    test: (c, F) => F.cl.find(cl => (cl._cost && cl._cost.tapOthers) || /^convoke/.test(cl._t) || (cl._cost && (cl._cost.crew || cl._cost.waterbend))),
    text: () => "The cost taps creatures without using their {T} symbol. A creature that arrived this turn can pay it." },
  { id: "station_math", kind: "loophole", title: "Station counts power when it resolves", rules: ["702.184a"],
    test: (c, F) => F.station,
    text: (c, F) => "Summoning-sick creatures can station, because the cost is not a {T} ability. Power is read on resolution, so a pump in response adds counters. " + (F.craft && c.pt ? "Once it has been yours since your turn began it can attack the same turn it becomes a creature." : "Extra counters past the last threshold do nothing on their own.") },
  { id: "dilemma", kind: "hidden_mode", title: "Choosing a mode is a dilemma", rules: ["700.17", "601.2b"],
    test: (c, F) => F.modal[0],
    text: (c, F, cl) => "Picking the mode is facing a dilemma. It happens as " + (cl._base === "triggered" ? "the trigger goes on the stack" : cl._base === "activated" ? "you activate" : "you cast") + ", before anything resolves, and still counts if this is countered. Two modes chosen at once are one dilemma." },
  { id: "self_compensation", kind: "loophole", title: "It can hit your own permanent", rules: ["115.1", "608.2c"],
    test: (c, F) => F.all("remove", e => e.canHitOwn && e.gives)[0],
    text: (c, F, e) => "It never says \"an opponent controls\". Aim it at your own token or a creature that has done its job, and the consolation prize is yours" + (c.types.indexOf("sorcery") >= 0 ? ". Sorcery speed, so you can't do it in response to removal." : ", even in response to removal.") },
  { id: "drawback_counters_copy", kind: "loophole", title: "Copies can skip the drawback counters", rules: ["707.2", "614.12"],
    test: (c, F) => F.drawback && F.drawback.k === "enters_with" && F.creature,
    text: (c, F) => "The counters are placed as it enters. Something already in play that becomes a copy of it gets the full " + (c.ptPrinted || c.pt).join("/") + " body with none of them. A new token copy still enters with them." },
  { id: "counters_cancel", kind: "loophole", title: "+1/+1 counters erase -1/-1 counters", rules: ["122.3", "704.5q"],
    test: (c, F) => F.drawback && F.drawback.kind === "-1/-1",
    text: () => "The two kinds cancel in pairs, so each +1/+1 counter you add strips one for good." },
  { id: "cast_trigger_first", kind: "hidden_mode", title: "The trigger beats the spell", rules: ["603.3", "702.108a"],
    test: (c, F) => F.hasKw("prowess") || F.cl.find(cl => cl._trig && cl._trig.fams.indexOf("cast") >= 0 && F.fx.some(e => e.cl === cl && strongEffect(F, e))),
    text: (c, F) => "It triggers on casting, so it resolves before the spell does and still happens if the spell is countered. Copies of a spell are not cast and do not trigger it." },
  { id: "combat_mana_window", kind: "hidden_mode", title: "Attack mana has a short life", rules: ["702.189a", "511.2"],
    test: (c, F) => F.all("combat_mana", e => e.to !== "token")[0],
    text: (c, F, e) => e.until === "end_of_turn" ? "The mana stays until end of turn, so it can pay for instants, abilities in combat and a second-main-phase play." : "The mana lasts until end of combat. Instants and instant-speed abilities can use it. Equip, creature spells without flash and anything at sorcery speed cannot." },
  { id: "granted_triggers", kind: "loophole", title: "Every creature gets its own trigger", rules: ["603.2", "702.4b"],
    test: (c, F) => F.fx.find(e => e.granted && e.granted.to === "team" && e.granted.trig && e.granted.trig.fams.indexOf("damage_player") >= 0),
    text: (c, F, e) => "The ability belongs to each creature, so three creatures that connect make three triggers" + (/you may pay/.test(e.cl._t) ? ", each with its own payment" : "") + ". Double strike deals damage twice and triggers it twice." },
  { id: "free_cast_x", kind: "nonbo_trap", title: "Free spells have X = 0", rules: ["118.9a", "107.3"],
    test: (c, F) => F.all("free_cast")[0],
    text: () => "A spell cast without paying its mana cost can't use another alternative cost, and X is 0. Kicker and other additional costs can still be paid." },
  { id: "federation_changeling", kind: "nonbo_trap", title: "Changelings are Borg", rules: ["702.73a"],
    test: (c, F) => F.cl.find(cl => /creature types among non-borg creatures/.test(cl._t)),
    text: () => "Federation skips Borg creatures. A changeling is every creature type, Borg included, so it adds nothing. Creatures with two or three printed types are the real fuel." },
  { id: "land_names", kind: "nonbo_trap", title: "Same name counts once", rules: ["201.2"],
    test: (c, F) => F.cl.find(cl => /differently named lands you control/.test(cl._t)),
    text: () => "Basics count once per name and so do New Planet tokens, however many you make. One copy each of many nonbasic lands beats four copies of one." },
  { id: "beam_return", kind: "loophole", title: "The returned creature is part of the cost", rules: ["702.196", "601.2h"],
    test: (c, F) => F.cl.find(cl => cl._alt && cl._alt.mode === "beam_me_up"),
    text: () => "It goes back to hand while you cast, so nobody can respond by killing it. A token works, and so does a creature whose enters ability you want again. Don't target the creature you return: it is gone before the spell resolves." },
  { id: "until_leaves", kind: "nonbo_trap", title: "Its answer walks out with it", rules: ["610.3"],
    test: (c, F) => F.all("remove", e => e.until)[0],
    text: () => "The exiled permanent comes back when this leaves, so flickering or bouncing it returns their card first and lets you pick again." },
  { id: "mandatory_counter_mult", kind: "nonbo_trap", title: "The counter bonus is not optional", rules: ["614.1", "616.1"],
    test: (c, F) => F.all("counter_mult", e => e.kind === "any")[0],
    text: () => "It applies to every kind of counter on your side, including -1/-1, stun and time counters. With several counter effects you choose the order: add first, then double." },
  { id: "legend_discard", kind: "hidden_mode", title: "Spare copies are discard fodder", rules: ["704.5j"],
    test: (c, F) => c.legendary && F.creature && F.cl.some(cl => cl._cost && cl._cost.discard),
    text: () => "Extra copies you can't keep in play pay its own discard cost." }
];
function techOf(c, F) {
  const out = [];
  TECH_RULES.forEach(r => { const hit = r.test(c, F); if (hit) out.push({ id: r.id, kind: r.kind, title: r.title, explanation: r.text(c, F, hit === true ? null : hit), rules: r.rules, source: "auto" }); });
  return out;
}

/* ================================================================== */
/* 7. BLOCK 5: SIGNALS                                                 */
/* ================================================================== */
// offers: what this card hands to others.  wants: what it needs from others.
// Both are objects with a window and qualifiers, so two cards only shake
// hands when the timing, the size, the type and the side of the table fit.

const CREATURE_ROLE_WORDS = /^(human|borg)$/;
function mergeFilter(a, b) { const o = {}; [a || {}, b || {}].forEach(f => Object.keys(f).forEach(k => { o[k] = f[k]; })); return o; }
function accessCost(c, F) {                                        // the cheapest real way to get this card's main text working
  let mv = F.castMv + (c.extraMv || 0), how = "cast";
  F.cl.forEach(cl => { if (cl._alt && ["plot", "sneak", "web-slinging", "evoke", "warp"].indexOf(cl._alt.mode) >= 0 && cl._alt.mv < mv) { mv = cl._alt.mv; how = cl._alt.mode; } });
  return { mv: mv, how: how };
}
// What a "whenever you cast" trigger counts besides the card type. Most of these payoffs do not count every spell: only blue ones, only legendary ones,
// only the second one each turn, only what is cast from exile. The matcher needs the limit to suggest cards that really set them off.
const COLOR_WORDS = { white: "W", blue: "U", black: "B", red: "R", green: "G" };
function spellLimits(w, cond) {
  const o = {}, m = /you expend (\d+)/.exec(w), colors = uniq((w.match(/\b(?:white|blue|black|red|green)\b/g) || []).map(x => COLOR_WORDS[x]));
  if (m) o.expend = +m[1];
  if (/third spell/.test(w)) o.nth = 3; else if (/other than your first spell/.test(w)) o.nth = 2; else if (/(your|their) first spell/.test(w)) o.nth = 1;
  if (/second spell/.test(w)) o.second = true;
  if (/from exile/.test(w)) o.zone = "exile"; else if (/from anywhere other than your hand/.test(w)) o.zone = "not_hand";
  if (/opponent's turn/.test(w) || /it's not their turn/.test(cond)) o.opponentsTurn = true;
  if (/while ~ is attacking/.test(w)) o.whileAttacking = true;
  if (/multicolored/.test(w)) o.multicolor = true; else if (/colorless spell/.test(w)) o.colorless = true; else if (/one or more colors/.test(w)) o.ofColors = COLORS.slice(); else if (colors.length) o.ofColors = colors;
  if (/legendary spell/.test(w)) o.legend = true;
  if (/\{x\} in its mana cost/.test(w)) o.hasX = true;
  if (/modal spell/.test(w)) o.modal = true;
  if (/outlaw spell/.test(w)) o.outlaw = true;
  if (/mana from a treasure/.test(cond)) o.treasure = true;
  if (/mana value equal to ~'s power/.test(w)) o.mvIsPower = true;
  if (/targets? (?:only )?(?:a single |an? |one or more )?(?:creatures? you control|~|this creature)/.test(w)) o.aimsAt = "yours"; else if (/targets? (?:only )?(?:a single |an? |one or more )?creatures?\b/.test(w)) o.aimsAt = "creature";
  else if (/targets an opponent/.test(w)) o.aimsAt = "theirs"; else if (/targets an artifact or land/.test(w)) o.aimsAt = "artifact_or_land"; else if (/with a single target/.test(w)) o.aimsAt = "anything";
  if (/don't own|chosen type|chosen color|mana produced by|prepared spell|less than its mana value/.test(w + " " + cond)) o.special = true;   // depends on something a card list can't show
  if (/\bprepared spell\b/.test(w)) o.prepared = true;              // ... except for this one: codex_match.js knows which creatures bring such a spell
  return o;
}
// "If five or more mana was spent to cast that spell, ...": an effect that only a dear spell sets off, beside one that every spell sets off
const dear = e => !!e.within && e.within.on === "cast" && e.within.mvMin !== undefined && /\bmana was spent to cast\b/.test(e.within.when);
function windowOf(e) { return e.cl.window === "static" ? "always" : e.cl.window; }
function speedOf(cl, F) { return cl._prep && cl._base === "spell" ? (cl._prep.instant ? "instant" : "sorcery") : cl._base === "spell" && cl._trig ? "trigger" : cl._base === "spell" ? ((cl.face ? F.backInstant : F.instant) ? "instant" : "sorcery") : cl._base === "activated" ? (cl._sorcery ? "sorcery" : "instant") : cl._base === "loyalty" ? "sorcery" : cl._base === "static" || cl._base === "keyword" ? "always" : "trigger"; }

function graveLimit(e) {                                            // how big may the card be that comes back?
  const t = e.cl._t, m = /mana value (\d+) or less/.exec(t); if (m) return +m[1];
  return /lesser mana value|mana value less than|power \d or less|mana value x/.test(t) ? 3 : undefined;
}
function graveKind(e) {                                             // "return all land cards": then a big creature is no help
  const m = /(?:return|put)[^.]*?\b(land|artifact|enchantment|aura|equipment|instant|sorcery|planeswalker)s?(?: or [a-z]+)? cards?\b[^.]*(?:graveyard|battlefield)/.exec(e.cl._t); if (m) return !/creature|permanent card/.test(m[0]) ? m[1] : undefined;
  const kin = /target ([a-z]+)(?: and [a-z]+)? cards?\b/.exec(e.cl._t) || /(?:return|put) all ([a-z]+)(?: and [a-z]+)? cards?\b/.exec(e.cl._t), sub = kin && subtypeOf(kin[1]); return sub ? sub.toLowerCase() : undefined;   // "target Cave card", "target Vampire card"
}
const cnt0 = /\b(?:number of|for each) (?:other )?[a-z' -]+? you control\b/;
const LEFT_TODAY = /\b(?:(two|three|four|five) or more|one or more|a) cards? left your graveyard this turn\b/;
const LIFE_TODAY = /\byou(?:'ve)? gained (?:(\d+|[a-z]+) or more |or lost |and lost )?life this turn\b|\blife you(?:'ve)? gained this turn\b/;
// "Activate only during your turn and only if a card left your graveyard this turn": the ability table files that under Limits and not under If
const ONLY_IF = /\bonly if (.*?)(?:,? and only (?:once(?: each turn)?|as a sorcery|during your turn))*$/;
function limitGate(cl) {
  const s = ((cl.limitsAndTiming || (cl._parent || {}).limitsAndTiming || {}).text || "").toLowerCase(); if (s.indexOf("only if ") < 0) return null; const m = ONLY_IF.exec(s); if (!m) return null;
  const name = ((cl._face || {}).name || "").toLowerCase(), short = name.split(",")[0]; let c = m[1].replace(/\bthis (?:creature|artifact|land|enchantment|permanent|vehicle|equipment|spacecraft)\b/g, "~"); if (name) c = c.split(name).join("~"); if (short && short.length > 3) c = c.split(short).join("~");
  return conditionGate(c);
}
const LATER_BONUS = { creature_died: 1, opp_life_loss: 1 }, DIED_TODAY = /\b(?:an?(?:other)?|a non-[a-z]+|two or more) creatures? died (?:under your control )?this turn\b/;
const CAST_TODAY = /\byou've cast (?:an?(?:other)?|both a creature spell and an?) (instant or sorcery|noncreature) spell\b/;
// "creatures you control with +1/+1 counters on them", "each creature you control with a counter on it": which counters count?
const BEARERS = /\byou control with (?:an? |one or more )?(\+1\/\+1)? ?counters? on (?:it|them)\b/;
// "whenever you put counters on a Goblin, Orc, or Army": only those creatures count
function kinFilter(m) { const f = m ? readFilter(m[1]) : {}; return f.sub ? { sub: f.sub } : undefined; }
// ----- what an offer is tied to -----
// gate: the special kind of card its trigger, its cost or its condition asks for. Without one nothing happens, however good the effect is. codex_match.js asks
// for every pair whether one of the two cards brings it. A second limit, if there is one, hangs on the first as `also`.
const NEVER_TIED = { etb_silencer: 1, trigger_multiplier: 1, counter_multiplier: 1, token_multiplier: 1, damage_multiplier: 1, mana_keep: 1, no_legend_rule: 1, enters_with_counters: 1, cost_reducer: 1, spell_tax: 1, undefend: 1, optional_extra_cost: 1, graveyard_exiler: 1 };
// "Enchanted creatures you control get +2/+2" is a bonus for the team, but only with Auras around. "As long as ~ is equipped, it has" is about the card itself.
const WORN = /\b(equipped|enchanted)(?: attacking)? creatures you control|\beach (equipped|enchanted)(?: attacking)? creature\b/;
// ----- haste for whom? -----
// Haste cures a creature that has to wait only if it goes to the creature that you have just cast. elsewhere: it goes to a copy, a token, a creature that you take or put into play, or the line
// only asks whether something has haste. The offer stays, because "create a token that's a copy of target creature you control" still aims at your own creature, but nobody is rescued by it.
function hasteFor(e, cl) {
  const t = cl._t, at = t.search(/haste/), before = t.slice(0, at), not = w => ({ elsewhere: w });
  if (/\bcop(?:y|ies) of\b|\bthe copy\b/.test(before)) return not("copy");
  if (/gain control of/.test(before)) return not("stolen");
  if (/onto the battlefield/.test(before)) return not("put_into_play");
  if (/for its warp cost/.test(before)) return not("warped");
  if (/\bif (?:that|it|the)[^.]*\bhas $/.test(before)) return not("condition");
  if (e.to !== "team" && /create [^.]*creature tokens?/.test(before)) return not("token");
  if (e.to === "everyone") return { to: "team", filter: { types: ["creature"] } };
  if ((e.to === "self" || e.to === "that") && cl._trig && cl._trig.fams.indexOf("enters") >= 0 && /^it (?:gets|gains)\b/.test(t)) return { to: "team", filter: { types: ["creature"], other: true } };
  const next = e.to === "self" && /(?:you next cast|spent on) an? (?:([a-z]+) )?creature spell/.exec(before); if (next) return { to: "that", filter: next[1] ? { sub: [cap(next[1])] } : undefined };
  return null;
}
function wearerOf(e) { return e.to !== "attached" ? e.to : WORN.test(e.cl._t) ? "team" : /(?:^| )~ is (?:equipped|enchanted)\b/.test(e.cl._t) ? "self" : e.to; }
// "If this is the second time this ability has resolved this turn, draw a card": the card's own arrival is the first time, so it is not enough
const SECOND_TIME = /\b(?:second|third|fourth) time this ability has resolved/;
function onlyLater(cl, e) { const t = cl._t.split(/(?<=\.) +/).filter(s => !SECOND_TIME.test(s)).join(" "); return !readEffects(t, Object.assign({}, cl, { _t: t }), []).some(x => x.k === e.k && x.n === e.n); }
// "Surveil 2 if this is the first time this ability has resolved this turn. If it's the second time, ... If it's the third time, put a creature card from a graveyard onto the battlefield": the trigger has to
// happen that often in one turn
const NTH_TIME = /^if (?:it's|this is) the (second|third|fourth) time\b/, num2 = w => ({ second: 2, third: 3, fourth: 4 })[w];
function nthTime(cl, e) {
  const t = cl._t; if (t.indexOf(" time") < 0 || !/\bif (?:it's|this is) the (?:second|third|fourth) time\b/.test(t)) return null;
  const s = t.split(/(?<=\.) +/).find(s => NTH_TIME.test(s) && readEffects(s, Object.assign({}, cl, { _t: s }), []).some(x => x.k === e.k && x.n === e.n && x.kind === e.kind && x.p === e.p)); return s ? NTH_TIME.exec(s)[1] : null;
}
// Half of the time the same line is asked about again. Where neither the effect nor the count of a turn has a say in it, the answer is worked out once
function gateOf(cl, e, noCost) {
  if (e && (e.within || e.granted || e.to === "attached") || cl._t.indexOf(" time") >= 0 || cl._cond && cl._cond.indexOf(" time") >= 0) return readGate(cl, e, noCost);
  const kept = noCost ? readGates.unpaid : readGates.whole; let g = kept.get(cl); if (g === undefined) kept.set(cl, g = readGate(cl, null, noCost) || null); return g ? Object.assign({}, g) : undefined;
}
function readGate(cl, e, noCost) {
  const up = cl._parent || {}, tr = cl._trig, list = [tr && triggerGate(tr.w), !noCost && costGate(cl._cost, cl._costSays || up._costSays), (g => g && g.on === "is" && tr && tr.self ? null : g)(conditionGate(cl._cond || up._cond)), limitGate(cl)];
  if (e && e.within) {                                              // "whenever another creature you control enters ... if it's a Spider": the two halves make one gate
    const g = e.within, joins = g.on === "is" && tr && !tr.self && !tr.oneShot, ev = joins && GATE_EVENT.find(x => tr.fams.indexOf(x[0]) >= 0);
    list.push(joins ? Object.assign({}, g, { on: ev ? ev[1] : "is", other: g.other || /\b(?:another|other)\b/.test(tr.w) || undefined, when: plainWords(tr.w) + " and " + g.when }) : g);
  }
  if (e && e.granted && e.granted.to === "team") { const a = MATCH.util.specialGroup(e.granted.filter, true); if (a) list.push(Object.assign({ on: "have" }, a, { when: "you control " + MATCH.util.oneOf(a) })); }
  const worn = e && e.to === "attached" && WORN.exec(cl._t); if (worn) { const how = worn[1] || worn[2]; list.push({ on: "have", sub: [how === "equipped" ? "Equipment" : "Aura"], when: "you control an " + how + " creature" }); }
  if (cl._outer && cl._outer !== cl && e && e.granted && e.granted.to !== "team") list.push(gateOf(cl._outer, null));   // an ability printed on a token is only there once the token is
  if (cl._prep) list.push(gateOf(cl._prep.again || cl._prep.first, null), cl._prep.again && cl._prep.price);   // a prepared spell waits for what its line waits for
  const charge = (cl.limitsAndTiming || {}).stationThreshold; if (charge >= 3) list.push({ on: "have", act: "station", n: charge, when: "it has " + charge + " or more charge counters" });   // the part of a Spacecraft or Planet that has to be stationed first
  if (cl._each && /\bopponents? controls?\b/.test(cl._each)) list.push({ on: "event", theirs: true, when: plainWords(cl._each) });   // when their creature dies is not up to this card alone
  if (cl._solve) list.push(cl._solve);                              // the last part of a Case works once the Case is solved
  if (cl._driven) list.push(cl._driven);                            // a Vehicle attacks only with a crew, a Spacecraft only once it is a creature
  if (list[0] && list[0].self && e && (SECOND_TIME.test(cl._cond || "") || SECOND_TIME.test(cl._t) && onlyLater(cl, e))) { list[0] = Object.assign({}, list[0]); delete list[0].self; }
  // "Whenever you cast an instant or sorcery spell, ... if five or more mana was spent to cast that spell": it has to be that kind of spell as well
  const kind = tr && (/\bnoncreature spell\b/.test(tr.w) ? { notTypes: ["creature"] } : /\binstant or sorcery spell\b/.test(tr.w) ? { types: ["instant", "sorcery"] } : null); if (kind) list.forEach((g, i) => { if (g && g.on === "cast" && g.mvMin !== undefined && !g.types) list[i] = Object.assign({}, g, kind); });
  list.forEach((g, i) => { const m = g && g.on === "cast" && g.mvMin !== undefined && /\b(?:at least )?([a-z]+)(?: or more)? mana was spent to cast (?:it|that spell)$/.exec(g.when); if (m && tr && tr.fams.indexOf("cast") >= 0) list[i] = Object.assign({}, g, { spent: true, when: "you spend " + m[1] + " or more mana on " + (g.notTypes ? "a noncreature spell" : g.types ? "an instant or sorcery spell" : "a spell") }); });
  const nth = e && list.some(Boolean) && nthTime(cl, e); if (nth) { const i = list.findIndex(Boolean); list[i] = Object.assign({}, list[i], { n: num2(nth), when: list[i].when + " for the " + nth + " time in a turn" }); delete list[i].self; }
  const all = list.filter(Boolean), clean = g => { const o = {}; Object.keys(g).forEach(k => { if (g[k] !== undefined) o[k] = g[k]; }); return o; };
  return !all.length ? undefined : clean(all.length > 1 ? Object.assign({}, all[0], { also: all.slice(1).map(clean) }) : all[0]);
}
// Which of its triggers need somebody on board: a Vehicle or Spacecraft that is no creature by itself neither attacks nor deals combat damage
const ON_THE_MOVE = { attacks_self: 1, damage_player: 1, deals_damage: 1, blocks: 1 };
function markDriven(F) {
  const gives = F.cl.some(cl => (cl._t.indexOf("counter") >= 0 || cl._t.indexOf("blight") >= 0 || cl._t.indexOf("token") >= 0) && GIVES_COUNTERS.test(cl._t)); F.cl.forEach(cl => { cl._gives = gives; });
  F.cl.forEach(cl => { const text = (cl._face || {}).oracle || ""; if (text.indexOf("To solve") < 0) return; const ask = /To solve \u2014 ([^.(]+)/.exec(text), at = text.indexOf("Solved \u2014 "), says = cl.effectRightOfColon.replace(/^If /, "").slice(0, 24); if (ask && at >= 0 && text.toLowerCase().indexOf(says.toLowerCase(), at) >= 0) cl._solve = conditionGate(ask[1].toLowerCase()); });
  if (F.creature || !F.vehicle && !F.craft) return; const act = F.vehicle && F.crew ? "crew" : F.craft && F.stationMax >= 3 ? "station" : null; if (!act) return;
  F.cl.forEach(cl => { const tr = cl._trig; if (!tr || !tr.self || !/^~/.test(tr.w) || !tr.fams.some(f => ON_THE_MOVE[f]) || (cl.limitsAndTiming || {}).stationThreshold) return; const g = { on: "event", act: act, n: act === "crew" ? F.crew : F.stationMax, when: plainWords(tr.w) }; if (tr.fams.indexOf("enters_self") >= 0) g.self = true; cl._driven = g; });
}
// What this card does itself of the deeds other cards wait for (DEEDS, part 3): 1 once, 2 again and again. An effect that first waits for that very deed does not
// count, and one that waits for something else counts as once. Bodies to tap, cheap spells and the like can be seen on every card, so codex_match.js works those out.
const HOSTILE = /\btarget (?:opponents?|players?|(?:[a-z]+ )?spell(?! you control)|(?:activated|triggered)[a-z ,]* ability(?! you control))\b|\bany (?:other )?target\b|\btarget [^.;]*?(?:opponents? controls?|opponent's|defending player|that player controls|don't control)\b|\btarget [^.;]*?cards? (?:from|in) (?:a |a single )?graveyards?\b|\bdamage (?:equal to [^.]*? )?to (?:up to [a-z]+ )?(?:another |other )?target (?!(?:[a-z-]+ ){0,4}you (?:control|own))|\b(?:tap|exile) (?:up to [a-z]+ |one or two |x |another )?(?:other )?target (?!cards? |[^.]*?your graveyard|(?:[a-z-]+ ){0,4}you (?:control|own))/, HARM = { remove: 1, bounce: 1, shrink: 1, tap_down: 1, steal: 1, no_block: 1, damage: 1, gy_hate: 1, counterspell: 1 };
const USED_UP = { treasure: ["expend"], gold: ["expend"], food: ["life_gain"], clue: ["second_draw"], blood: ["discard", "second_draw", "graveyard", "descend"], map: ["explore", "counters", "modified"], mutagen: ["counters", "modified", "own_target"], lander: [], junk: [], artifact: [], powerstone: ["expend"], equipment: [], heartwood: ["expend"] }, STAYS_PUT = { artifact: 1, powerstone: 1, equipment: 1, heartwood: 1 };   // what their tokens do when you spend them, and the tokens that are not used up
const OWN_AIM = { target_own: 1, target_any: 1 }, GRAVE_DEEDS = ["graveyard", "descend"];
// The same deeds once more in the printed words, for sentences that make no signal of their own: "each opponent loses 2 life and you gain 2 life", "put the rest into
// your graveyard", "sacrifice two lands". "create" and "sacrifice" are yours, "creates" and "sacrifices" are somebody else's. Last come the words without which the pattern need not be tried.
const YOURS = "(?:^|[.,;:] |\\b(?:then|and|or|you|you may|when you do,) )", SAYS = [
  [["life_gain"], /\byou (?:also )?gain (?!control|twice that much life|that much life plus)[^.]*\blife\b|\b(?:gains?|ha(?:s|ve)|with) [^.]*\blifelink\b|\blifelink(?:,| or)[^.]* counter\b|\blifelink counter\b/, "life"], [["second_draw", "discard", "graveyard", "descend"], /\brecruits?\b/, "recruit"], [["counters", "modified"], /\bamass\b/, "amass"], [["second_draw"], /\byou (?:may )?draw\b|\beach player [^.]*\bdraws?\b/, "draw"],
  [["discard", "graveyard", "descend"], new RegExp(YOURS + "discard (?:an?|two|three|up to|any|your|x|that many)\\b|\\beach player (?:may )?discards?\\b"), "discard"], [GRAVE_DEEDS, new RegExp("\\b(?:rest|other|cards?|it|them|those) (?:from among them )?(?:and [^.]* )?into your graveyard\\b|\\brevealed this way [^.]*into your graveyard\\b|" + YOURS + "mill\\b|\\beach player mills\\b"), "into your graveyard", "mill"],
  [["counters", "modified"], /(?<!you've )\b(?:puts?|enters?|returns?|distribute|moves?) [^.]*\+1\/\+1 counters?\b|\bproliferate\b|\bexplores?\b|\bearthbend/, "counter", "proliferate", "explore", "earthbend"], [["explore"], /\bexplores?\b/, "explore"], [["any_counter", "modified"], /\benters? with (?:an?|two|three) (?:additional )?(?!\+1)[a-z0-9\/-]+ counters? on (?:it|them)\b/, "enter"],
  [["leaves_graveyard"], /\b(?:cast|play|put|puts|return|returns|exile|shuffle|shuffles) [^.]*\bfrom (?:your|a|all|their|single|each) graveyards?\b|\bin your graveyard (?:has|have|gains?)\b/, "graveyard"], [["tap_theirs"], /\btap (?:up to [a-z]+ |one or two |x |another )?(?:other )?target (?![^.]*you control)/, "tap "], [["burn"], /\bdeals? damage (?:equal to [^.]*? )?to (?:any|each opponent|target (?:player|opponent)|that player|each player)\b/, " damage "],
  [["warp"], /\b(?:destroy|exile) (?:up to one )?(?:other )?target (?:nonland )?permanent\b(?! cards?| you control)/, "permanent"]
], KEYWORD_DEEDS = [[/^increment\b/, ["counters", "modified"], 2], [/^bargain\b/, ["sacrifice", "own_leaves", "warp", "descend"], 1], [/^(?:offspring|job select)\b/, ["two_enter"], 1], [/^devour\b/, ["sacrifice", "counters", "modified"], 1], [/^riot\b/, ["counters", "modified"], 1], [/^paradigm\b/, ["elsewhere", "second_spell"], 2], [/^cascade\b/, ["second_spell"], 1], [/^ninjutsu\b/, ["pick_up"], 1]], ART_WORD = /\b(treasure|food|clue|blood|map|mutagen|lander|gold) tokens?\b/g;
// What goes when "sacrifice ..." is yours, phrase by phrase.  void asks for a nonland permanent, and a land is none.  descend asks for a permanent card in your graveyard (rule 108.2b),
// and a token is no card: it is gone before it gets there (rule 111.7). "Create a token that's a copy of it. Sacrifice it at the beginning of the next end step" is such a token.
const GIVES_UP = new RegExp(YOURS + "sacrifice (~|(?:an?|another|two|three|four|five|six|seven|eight|ten|x|any|it|them|that|those|this|all|one|half)\\b[^.,;:]*)", "g"), TOKEN_KINDS = { Treasure: 1, Food: 1, Clue: 1, Blood: 1, Map: 1, Gold: 1, Junk: 1, Powerstone: 1, Mutagen: 1, Lander: 1, Shard: 1 };
const AIMS = /\btarget [^.;]*\b(?:creature|permanent)s?\b|\bany target\b|\bamong [^.;]*\btargets\b/;
const MORE_LIFE = /\bif you would gain life\b|\byou would gain life\b/;   // "If you would gain life, you gain twice that much life instead" starts no life gain of its own
const SENT_AWAY = /\bexile ((?:an?|another|two|three|x|one or more|any number of)\b[^.,:;]* you control)\b/;   // "Exile a creature you control: Harness ~"
const landOnly = f => !!f && !f.either && !f.token && (f.types ? f.types.length > 0 && f.types.every(t => t === "land") && !(f.sub || []).some(s => !BASIC[s]) : !!f.sub && f.sub.every(s => BASIC[s])), tokenOnly = f => !!f && (!!f.token || !f.types && !!f.sub && f.sub.every(s => TOKEN_KINDS[s]));
function givenUp(t, F, raw, w) {                                    // w: the trigger.  self: the card itself.  any: something else.  nonland and card: what it counts as
  const o = { self: false, any: false, nonland: false, card: false }, quoted = i => (t.slice(0, i).match(/"/g) || []).length % 2 === 1; GIVES_UP.lastIndex = 0; let m;
  while ((m = GIVES_UP.exec(t))) {
    if (/\bopponents? (?:may|must)\b[^.]*$/.test(t.slice(0, m.index + 1))) continue;   // "each opponent may discard a card or sacrifice a permanent": theirs
    const what = m[1], at = m.index + m[0].length, inside = quoted(at), start = inside ? t.lastIndexOf('"', at) : m.index, told = t.slice(0, start).split(/(?<=[.;]) /).slice(-3).join(" "), self = what === "~" || /^this\b/.test(what);
    if (self && !inside || what.indexOf("it") === 0 && F.land && !told.trim() && /^~ /.test(w || "")) { o.self = true; if (!F.land) o.nonland = true; o.card = true; continue; }
    o.any = true; if (self || /^(?:it|them|that|those)\b/.test(what)) {   // an ability in quotes belongs to the token, the copy or the creature that gets it, and "it" is what the sentence before brought
      const token = /\bsacrifice this token\b/i.test(raw || "") || /\bcreates? [^.]*\btokens?\b/.test(told) && !/\bonto the battlefield\b/.test(told), theirs = /\bunder your control\b/.test(told) && !/\bfrom (?:your|a|a single) graveyard\b/.test(told);   // a card you took goes back to its owner's graveyard
      o.nonland = true; if (!token && !theirs) o.card = true; continue;
    }
    what.replace(/ (?:unless|if|at|then|and|this|to|for) .*/, "").split(/ or /).forEach(w => { const f = readFilter(w); if (!landOnly(f)) o.nonland = true; if (!tokenOnly(f)) o.card = true; });   // "a token or a land": one half is no land, the other is a card
  }
  return o;
}
// What the card is as you cast it. A split card, a Room, an Adventure and an Omen are cast one half at a time, so each half has its own colors (rule 709.3b) and its own {X}
function spellKinds(c, F, faces) {
  const out = [], b = faces && faces.back, halves = (F.land || !c.cost ? [] : [c.cost]).concat(b && b.cost && /Instant|Sorcery|\bRoom\b/.test(b.typeLine) ? b.cost : []); if (b && halves.length > 1 && faces.front) halves[0] = faces.front.cost;
  for (const cost of halves) { let n = 0; if (c.colors || F.land) for (let i = 0; i < 5; i++) if (cost.indexOf(COLORS[i]) >= 0) n++; if (!n) out.push("colorless_spell"); else if (n > 1) out.push("multicolored_spell"); if (cost.indexOf("{X}") >= 0) out.push("x_spell"); } return out;
}
function deedsOf(c, F, offers, wants, faces) {
  let now = null; const did = Object.create(null), stays = Object.create(null), tied = new Map(), gateAt = cl => { let g = tied.get(cl); if (g === undefined) tied.set(cl, g = gateOf(cl, null) || null); return g; };
  const does = (act, cl, n, gone) => {
    if (now && now.within && now.within.act === act || did[act] === 2 && (gone || stays[act])) return; let v = n || (cl && ENGINE_REPEAT[cl.repeat] && !F.spell ? 2 : 1);
    if (cl) { const g = gateAt(cl); if (g) { if ([g].concat(g.also || []).some(x => x.act === act)) return; if (!g.self && v > 1) v = 1; } } if (!(did[act] >= v)) did[act] = v; if (!gone && v > 0) stays[act] = true;
  };
  const all = (acts, cl, n, gone) => acts.forEach(a => does(a, cl, n, gone)), leaves = (cl, n, gone, land) => { does("own_leaves", cl, n, gone); if (!F.land && !land) does("warp", cl, n, gone); };
  F.fx.forEach(e => {
    now = e; if (e.gift) return; const cl = e.cl, t = cl._t, aimed = HARM[e.k] && !e.own && /\btarget\b|\bamong [^.]*\btargets\b/.test(t) && !(e.k === "damage" && e.to === "face" || e.k === "gy_hate" && /from your graveyard/.test(t)) && !(e.k === "remove" && e.what && /^[^,]*\byou control\b/.test(e.what) && !/don't control/.test(e.what)); if (aimed) does("crime", cl);
    switch (e.k) {
      case "draw": does("second_draw", cl); break;
      case "loot": case "recruit": all(["second_draw", "discard", "graveyard", "descend"], cl); break;
      case "base_pt": if (e.to !== "self") does("own_target", cl); break;
      case "turn_down": does("face_down", cl); break;
      case "opp_discard": does("anyone_discards", cl); break;
      case "discard_self": all(["discard", "graveyard", "descend"], cl); break;
      case "mill": all(GRAVE_DEEDS, cl); break;
      case "surveil": all(GRAVE_DEEDS, cl); does("scry", cl); break;
      case "empower": { const n = amount(e.n, 3) >= 3 && !gateAt(cl) ? 2 : undefined; all(GRAVE_DEEDS, cl, n); does("scry", cl, n); if (e.who === "Jace" && (amount(e.n, 3) >= 3 || isRep(e))) does("second_draw", cl); break; }
      case "scry": does("scry", cl); break;
      case "life": if (!MORE_LIFE.test(t + " " + cl._cond)) does("life_gain", cl); break;
      case "self_damage": does("life_loss", cl); break;
      case "token": if (e.faceDown) { does("face_down", cl); if (/\bmanifest dread\b/.test(t)) all(GRAVE_DEEDS, cl); } if (e.kw.indexOf("lifelink") >= 0) does("life_gain", cl, 2); if (e.ephemeral) { leaves(cl); does("sacrifice", cl); if (e.types.indexOf("creature") >= 0 && /\bsacrifice\b/.test(t)) does("creature_died", cl); } if (amount(e.n, 2) >= 2 || F.perm && cl._trig && cl._trig.fams.indexOf("enters_self") >= 0) does("two_enter", cl); break;
      case "token_art": all(USED_UP[e.art] || [], cl); if (!STAYS_PUT[e.art]) { does("sacrifice", cl); leaves(cl); } if (e.art === "equipment") { does("own_target", null, 2); does("modified", null, 2); } if (amount(e.n, 2) >= 2 || F.perm && cl._trig && cl._trig.fams.indexOf("enters_self") >= 0) does("two_enter", cl); break;
      case "copy_token": if (e.ephemeral) leaves(cl); break;
      case "counter": if (e.explore) does("explore", cl); if (e.kind === "charge") does("station", cl); if (!e.opp && e.on !== "target_opp" && e.kind !== "loyalty" && (e.blight || (e.on === "self" ? F.creature : e.kind !== "stun" && e.kind !== "-1/-1"))) all(["any_counter", "modified"], cl); if (e.opp || e.kind === "-1/-1" || e.kind === "stun" || e.kind !== "+1/+1" && KEYWORD_COUNTERS.indexOf(e.kind) < 0 || e.on === "self" && !F.creature || e.on === "target_opp") break; all(["counters", "modified"], cl); if (OWN_AIM[e.on]) does("own_target", cl); break;
      case "enters_with": if (F.creature) all([e.kind === "+1/+1" ? "counters" : "any_counter", "modified"], cl, 1); break;
      case "proliferate": case "double_counters": all(["counters", "built_up"], cl); break;
      case "counter_mult": all(["built_up", "station"], cl, 2); break;
      case "pump": case "grant": case "double_power": if (OWN_AIM[e.to || e.on]) does("own_target", cl); if (e.k === "grant" && e.kw === "lifelink") does("life_gain", cl); break;
      case "untap": if (OWN_AIM[e.to]) does("own_target", cl); break;
      case "blink": leaves(cl); if (!e.own && /\btarget\b/.test(t) && !/\byou own\b/.test(t)) does("crime", cl); if (e.own || !/opponent/.test(e.what || "")) does("own_target", cl); break;
      case "bounce_own": leaves(cl, undefined, false, landOnly(e.filter)); does("pick_up", cl); break;
      case "exile_own": leaves(cl, undefined, false, landOnly(e.what && readFilter(e.what))); break;
      case "remove": case "bounce": case "edict": case "sweep": if (!landOnly(e.filter)) does("warp", cl); if (e.k === "edict" || e.k === "sweep" && /\bcreatures?\b|\bpermanents?\b/.test(t) && (typeof e.n === "number" || /\bdestroy (?:all|each)\b|\bdamage\b/.test(t))) does("creature_died", cl, e.k === "sweep" ? 2 : undefined); else if (e.k === "remove" && (e.mode === "destroy" || e.mode === "fight") && (!e.filter || !e.filter.types || e.filter.types.indexOf("creature") >= 0)) does("creature_died", cl); break;
      case "damage": if (e.to !== "face") { does("warp", cl); does("creature_died", cl); } if (!e.life && e.to !== "creature") does("burn", cl); break;
      case "tap_down": if (/\btaps? (?!.*\byou control\b)/.test(t)) does("tap_theirs", cl); break;
      case "reanimate": case "regrow": case "gy_cast": case "gy_grant": case "self_recur": case "gy_hate": case "gy_library": does("leaves_graveyard", cl); break;
      case "free_cast": case "impulse": does("second_spell", cl); break;
      case "cheaper": if (!e.self && !e.act) does("second_spell", cl, 2); break;
      case "copy_exhaust": case "reset_exhaust": does("exhaust", cl, 1); break;
    }
  });
  now = null; F.cl.forEach(cl => {
    if (cl._trig && cl._trig.theirCall) return;
    const k = cl._cost || {}, t = cl._t, L = cl.limitsAndTiming || {}, aims = t.indexOf("target") >= 0; if (cl.kind === "mode" && cl._parent) { if (aims && HOSTILE.test(t)) does("crime", cl); } else {
      if (aims && cl.kind !== "alt_cast" && HOSTILE.test(t)) does("crime", cl);
      if (L.onceEver === "exhaust") does("exhaust", cl, 1);
      if (k.discard) all(["discard", "graveyard", "descend"], cl); if (k.discardSelf) all(F.spell ? ["discard", "graveyard"] : ["discard", "graveyard", "descend"], cl, 1, true); if (k.life) does("life_loss", cl);
      if (k.sacrifice) { const g = givenUp(k.sacrifice.phrase, F); does("sacrifice", cl); leaves(cl, undefined, false, !g.nonland); if (g.card) does("descend", cl); } if (k.sacSelf || k.exileSelf) { if (k.sacSelf) { does("sacrifice", cl, 1, true); does("descend", cl, 1, true); if (F.creature) does("creature_died", cl, 1, true); } leaves(cl, 1, true); }
      if (k.exileFromGraveyard || k.exileSelfFromGraveyard) does("leaves_graveyard", cl, undefined, !k.exileFromGraveyard); if (k.returnToHand) does("pick_up", cl); if (k.blight) all(["any_counter", "modified"], cl);
      const says = (cl._costSays || "") + " " + t, sent = says.indexOf("exile ") >= 0 && SENT_AWAY.exec(says); if (sent && !/\b(?:cards?|from)\b/.test(sent[1])) leaves(cl, says.indexOf("additional cost") >= 0 ? 1 : undefined, false, landOnly(readFilter(sent[1]))); else if (t.indexOf("craft with ") === 0) leaves(null, 1, true);
      if (cl.kind === "extra_cost" && /^Sacrifice an? /.test((cl.costLeftOfColon || {}).mana || "")) ["sacrifice", "own_leaves", "warp", "descend"].forEach(a => does(a, null, 1));   // "Kicker—Sacrifice an artifact or creature"
      if (says.indexOf("collect evidence") >= 0) { does("evidence", null, ENGINE_REPEAT[cl.repeat] ? 2 : 1); does("leaves_graveyard", null, 1); } if (says.indexOf("forage") >= 0 && /\bforage\b/.test(says) && !/^you forage/.test((cl._trig || {}).w || "")) { does("forage", null, ENGINE_REPEAT[cl.repeat] ? 2 : 1); does("leaves_graveyard", null, 1); } if (/^gift\b/.test(t)) does("gift", null, 1); if (says.indexOf("bend") >= 0 && /\b(?:waterbend|earthbend|firebend|airbend)/.test(says)) does("bend", null, ENGINE_REPEAT[cl.repeat] && !F.spell ? 2 : 1);
      if (cl._alt) { const m = cl._alt.mode; if (/\bdiscard a card\b/i.test(cl._alt.mana || "")) all(["discard", "graveyard", "descend"], null, 1); if (m === "evoke") ["sacrifice", "own_leaves", "warp", "descend"].forEach(a => does(a, null, 1, true)); if (m === "warp") { does("warp", null, 1); does("own_leaves", null, 1, true); } if (cl._alt.from === "graveyard" || m === "beam_me_up") { does("leaves_graveyard", null, 1); does("second_spell", null, 1); } if (m === "beam_me_up" || m === "sneak" || m === "web-slinging") does("pick_up", null, 1); }
      if (/^disguise|^morph/.test(t) || t.indexOf(" face up") >= 0 && /\bturn (?:it|target face-down [a-z]+|[^.]*) face up\b/.test(t) && !/can't be turned/.test(t)) does("face_down", null, 1);
      if (F.spell && aims && (cl.kind === "spell" || cl._parent) && AIMS.test(t)) does("aimed_spell", null, 1);
    }
    if (F.spell && aims && cl._parent && AIMS.test(t)) does("aimed_spell", null, 1);
    if (t.indexOf("lifelink") >= 0 && (cl.kind === "keyword" || cl.kind === "static")) does("life_gain", cl, 1);
    if (t.length < 40) for (let i = 0; i < KEYWORD_DEEDS.length; i++) if (KEYWORD_DEEDS[i][0].test(t)) KEYWORD_DEEDS[i][1].forEach(a => does(a, null, KEYWORD_DEEDS[i][2]));
    if (t.length < 12 || cl.kind === "keyword" || cl.kind === "extra_cost" || /^ward/.test(t)) return;
    for (let i = 0; i < SAYS.length; i++) { const S = SAYS[i], acts = S[0]; let at = 2; while (at < S.length && t.indexOf(S[at]) < 0) at++; if (at < S.length && (did[acts[0]] !== 2 || did[acts[acts.length - 1]] !== 2 || !stays[acts[0]]) && S[1].test(t)) all(acts, cl); }
    if (t.indexOf("sacrifice ") >= 0) { const g = givenUp(t, F, cl.effectRightOfColon, (cl._trig || {}).w), gone = !g.any; if (g.any || g.self) { all(["sacrifice", "own_leaves"], cl, undefined, gone); if (g.nonland) does("warp", cl, undefined, gone); if (g.card) does("descend", cl, undefined, gone); } }
    if (t.indexOf("token") >= 0 && /\bcreated?\b/.test(t)) { ART_WORD.lastIndex = 0; let m; while ((m = ART_WORD.exec(t))) { all(USED_UP[m[1]], cl); does("sacrifice", cl); leaves(cl); } }
  });
  offers.forEach(o => { const n = ENGINE_REPEAT[o.repeat] && !(o.gate && !o.gate.self) ? 2 : 1; if (o.kind === "sac_outlet") { const at = F.cl.find(x => x.abIndex === o.src && (x.face || "") === (o.face || "")), g = givenUp(((at._cost || {}).sacrifice || {}).phrase || at._t, F); ["sacrifice", "own_leaves"].concat(g.nonland ? "warp" : [], g.card ? "descend" : [], !o.what || !o.what.types && !o.what.sub || (o.what.types || []).indexOf("creature") >= 0 ? "creature_died" : []).forEach(a => does(a, null, n)); } else if (o.kind === "discard_outlet") ["discard", "graveyard", "descend"].concat(o.draws ? "second_draw" : []).forEach(a => does(a, null, n)); else if (o.kind === "mana" && o.window !== "combat" && !o.conditional) does("expend", null, n); else if (o.kind === "cast_elsewhere") { if (!(o.gate && o.gate.act === "elsewhere")) does("elsewhere", null, n); if (o.how === "prepared" && !(o.gate && o.gate.act === "second_spell")) does("second_spell", null, n); } else if (o.kind === "recursion") does("leaves_graveyard", null, n); });
  wants.forEach(w => { if (w.kind === "mana_sink" && !w.special && !w.onlyFor) { does("expend", null, w.once ? (w.amount >= 3 ? 1 : 0) : 2); if (!w.zone && !w.perTrigger) does("no_spell", null, w.once ? 1 : 2); } });
  if (F.cl.some(cl => cl._alt && (cl._alt.mode === "plot" || cl._alt.mode === "foretell" || cl._alt.from === "graveyard")) || F.land && F.cl.some(cl => cl._base === "activated" && !F.fx.some(e => e.cl === cl && e.k === "mana"))) does("no_spell", null, 1);   // a card you cast from exile or the graveyard is no spell from your hand, and a land's ability is no spell at all
  F.modal.forEach(cl => does("dilemma", cl));
  if (F.hasKw("lifelink")) does("life_gain", null, 2); if (F.hasKw("disguise") || F.hasKw("morph")) does("face_down", null, 1); if (F.saga) { does("own_leaves", null, 1, true); does("warp", null, 1, true); }
  if (F.equipment) { does("own_target", null, 2); does("modified", null, 2); } else if (F.aura && hostsCreature(hostOf(F))) { does("own_target", null, 1); does("modified", null, 2); }
  if (did.discard) did.anyone_discards = Math.max(did.anyone_discards || 0, did.discard);
  // "At the beginning of your end step, if you descended this turn, put a +1/+1 counter on ~": sacrificing the card itself brings that about, but then nobody is left to get the counter
  const alone = g => { const last = g.act && !g.self && !g.other && did[g.act] && !stays[g.act], also = g.also && g.also.map(alone); return last || also && also.some((h, i) => h !== g.also[i]) ? Object.assign({}, g, last ? { other: true } : {}, also ? { also: also } : {}) : g; };
  offers.concat(wants).forEach(s => { if (s.gate) { s.gate = alone(s.gate); if (s.kind === "life_gain") delete s.conditional; } });   // where a gate names the condition, the word alone says nothing more
  if (did.any_counter && did.any_counter <= (did.counters || 0)) delete did.any_counter;   // a +1/+1 counter is a counter, so it is not listed twice
  spellKinds(c, F, faces).forEach(a => { did[a] = 1; });
  const out = Object.create(null); let any = false; Object.keys(did).sort().forEach(a => { if (did[a]) { out[a] = did[a]; any = true; } }); return any ? out : undefined;
}
// plus: only +1/+1 counters will do.  gives: the card can put one on another creature, which is the only way it helps the rest of the team
const hasCounter = (plus, gives, who) => Object.assign({ on: "have", act: plus ? "counters" : "any_counter" }, gives ? {} : { other: true }, { when: (who || (gives ? "a creature of yours" : "another creature of yours")) + " has a " + (plus ? "+1/+1 " : "") + "counter on it" }), PLUS_ONE = /\+1\/\+1 counters? on (?:it|them)\b/;
const PUT_COUNTER = { on: "event", act: "counters", when: "you've put a +1/+1 counter on it this turn" };
const PUT_TODAY = /\bthat you've put (?:a|one or more) \+1\/\+1 counters? on this turn\b/, GIVES_COUNTERS = /\bcounters? (?:on|among) (?!~|(?:it|him|her|them|this|itself|himself|herself)\b|[^.]*\bwith (?:a |one or more )?(?:\+1\/\+1 )?counters? on (?:it|them)\b)|\bcounters? from ~ onto (?!~)|\bblight (?:\d|x)\b|\b(?:mutagen|map) tokens?\b/;   // a counter on the card itself is no help to the others
function tie(offers, from, cl, e, noCost) {
  if (from >= offers.length) return; const g = gateOf(cl, e, noCost);
  for (let i = from; i < offers.length; i++) {
    const s = offers[i]; if (NEVER_TIED[s.kind] && !cl._solve && !cl._max) continue; if (g) { s.gate = g; const paid = [g].concat(g.also || []).find(x => x.spent); if (paid) s.manaSpentMin = paid.mvMin; } if (e && e.per) s.per = e.per;
    const has = s.filter && s.filter.withCounter ? hasCounter(PLUS_ONE.test(cl._t), cl._gives) : cl._t.indexOf("that you've put") >= 0 && PUT_TODAY.test(cl._t) ? cl._gives ? PUT_COUNTER : Object.assign({ other: true }, PUT_COUNTER) : null; if (has) s.gate = g ? Object.assign({}, g, { also: (g.also || []).concat(has) }) : has;   // "each creature you control with a +1/+1 counter on it has trample"
    // a bonus for a special group only: keep the trigger in words, because "again and again" would promise too much
    if (!g && s.filter && cl._trig && !cl._trig.oneShot && cl._base === "triggered" && /^(?:team|target|that)/.test(s.on || s.to || "") && MATCH.util.specialGroup(s.filter, (s.on || s.to) === "team")) s.when = plainWords(cl._trig.w);
  }
}
const ABOUT = { subtype_bodies: 1, legendary_bodies: 1, artifact_bodies: 1, tappers: 1, host: 1, evasion: 1 }, AT = { counters: "on", grant: "to", pump: "to", untap: "to" }, BESIDE = { enters_value: 1, noncreature_spell: 1, sac_outlet: 1, discard_outlet: 1, tap_outlet: 1 };
const ENGINE_OF = { noncreature_spell: "cheap_noncreature_spells", instant_or_sorcery: "cheap_noncreature_spells", any_spell: "many_spells", creature_spell: "creature_spells", modal_choice: "modal_choices", land_enters: "lands_entering", artifact_enters: "artifacts_entering", enchantment_enters: "enchantments_entering",
    creature_enters: "creatures_entering", token_enters: "tokens", tokens_made: "tokens", life_gain: "life_gain", draw: "drawing_cards", discard_outlet: "discarding", creature_dies: "creatures_dying", leaves_graveyard: "cards_leaving_graveyard", permanents_to_graveyard: "filling_graveyard", graveyard_fuel: "filling_graveyard",
    library_to_graveyard: "filling_graveyard", be_tapped: "tapping_creatures", counters_placed: "counters", counters_removed: "filling_graveyard", creature_types: "creature_type_count", land_names: "land_name_count", targeted_by_you: "targeting_your_own", exhaust_activation: "exhaust_abilities", artifact_bodies: "artifact_creatures", connect: "connecting", free_spells: undefined, bounced_permanent: "picking_up_permanents" };
const SMALL_WORDS = Object.assign({}, EFFECT_WORDS, { loot: "trades cards", surveil: "surveils", scry: "scries", mill: "fills the graveyard", land_to_hand: "finds a land", gy_hate: "exiles from graveyards", no_block: "clears a blocker", bounce_self: "returns to hand", self_recur: "brings itself back", extra_turn: "takes an extra turn" });
// how the creature gets prepared again: "every turn", "each time it attacks", "when you tap it and two other creatures"
function paceOf(cl) {
  const tr = cl._trig, k = cl._cost || {}; if (tr) return tr.fams.every(f => f === "upkeep" || f === "main") ? "every turn" : whenPhrase({ cl: cl });
  return k.tapOthers && !k.mv ? "when you tap " + (k.tapSelf ? "it and " : "") + ({ 1: "another", 2: "two other", 3: "three other" })[k.tapOthers.n] + " creature" + (k.tapOthers.n > 1 ? "s" : "") : "when you pay for it";
}
// "Enchant artifact you control": an Aura can only be on what its first line names, and it targets that as you cast it (rule 303.4a).  host says what that is and whose.
// A plain "Enchant creature" needs no filter, because codex_match.js takes a bonus for what a card is attached to as a bonus for a creature. Any other host is a filter on such offers
const PERMANENTS = ["artifact", "creature", "enchantment", "land", "planeswalker"];
function hostOf(F) {
  if (!F.aura) return null; const cl = F.cl.find(x => !x.face && x._t.indexOf("enchant ") === 0); if (!cl) return null;
  const p = cl._t.slice(8).replace(/\.$/, ""), f = readFilter(p), h = {};
  if (/\b(?:player|opponent)$/.test(p) && !f.types) h.player = true; else if (f.types) h.types = f.types; else if (!f.sub) h.types = PERMANENTS.slice();
  if (f.sub) { h.sub = f.sub; if (f.types) h.either = true; } const non = /\bnon-([a-z]+)\b/.exec(p), not = non && subtypeOf(non[1]); if (not) h.notSub = [not];
  if (/\byou control\b/.test(p)) h.yours = true; else if (/\bopponents? controls?\b|\byou don't control\b/.test(p)) h.theirs = true;
  return h;
}
// what the Aura gives goes to such a card only.  null: any creature of yours, as for an Equipment
function hostFilter(h) {
  if (h.player) return { types: ["player"] }; const plain = !h.sub && !h.notSub && !h.theirs && h.types && h.types.length === 1 && h.types[0] === "creature"; if (plain) return null;
  const f = {}; if (h.types) f.types = h.types; if (h.sub) f.sub = h.sub; if (h.either) f.either = true; if (h.notSub) f.notSub = h.notSub; if (h.theirs) f.theirs = true; return f;
}
const hostsCreature = h => !!h && !h.player && !h.theirs && (!h.types || h.types.indexOf("creature") >= 0);   // can it sit on a creature of yours?
// "Exile target creature you control, then return that card ... with a +1/+1 counter on it": who may be taken stands before the first comma
function blinkFilter(what) { if (!what) return undefined; const f = readFilter(String(what).split(/,| then | and (?=return|put)|\./)[0].replace(/\bspells?\b/g, "")); delete f.other; delete f.withCounter; return Object.keys(f).length ? f : undefined; }
// An enters bonus that only a cast pays for: "if you cast it", "if it was kicked", "if it was bargained", "if the gift was promised", "if his sneak cost was paid", "if they were cast using web-slinging",
// "if evidence was collected". Put back by a blink or from the graveyard, the card was not cast, so none of these is true (rules 400.7 and 603.4)
const CAST_IT = /^(?:if )?(?:you cast (?:it|him|her|them|~)|(?:it|~|he|she) was cast)/, PAID_FOR = /^(?:if )?(?:(?:it|~|he|she|they) (?:was|were) (kicked|bargained)|(?:it|~|he|she|they) (?:was|were) cast using (web-slinging)|the (gift) was promised|(?:its|his|her|their) (sneak) cost was paid|(evidence) was collected)\b/;
function castNeed(cl) { const k = cl._cond || ""; if (CAST_IT.test(k)) return true; const m = PAID_FOR.exec(k); return m ? m[1] || m[2] || m[3] || m[4] || m[5] : false; }
const extra = t => t.charCodeAt(0) === 97 && t.indexOf("as an additional cost") === 0;   // "As an additional cost to cast this spell, ..."
function signalsOf(c, F, tier, B, front) {
  const offers = [], wants = [], acc = accessCost(c, F); markDriven(F);
  const offer = (kind, o, cl) => { const s = { kind: kind }; for (const k in o) { const v = o[k]; if (v !== undefined && v !== null && v !== false) s[k] = v; } if (cl) { s.src = cl.abIndex; if (cl.face) s.face = "back"; const L = cl.limitsAndTiming || {}; if (L.level >= 2) s.atLevel = L.level; if (L.stationThreshold) s.atCharge = L.stationThreshold; if ((cl._base === "loyalty" || cl._outer) && cl._cost && /^-/.test(cl._cost.loyalty || "")) s.loyalty = cl._cost.loyalty; } offers.push(s); return s; };
  const want = (kind, o, cl) => { const s = { kind: kind }; for (const k in o) { const v = o[k]; if (v !== undefined && v !== null && v !== false) s[k] = v; } if (cl) { s.src = cl.abIndex; if (cl.face) s.face = "back"; } wants.push(s); return s; };
  const actMana = cl => (cl._cost && cl._cost.mv) || cl._prep && cl._prep.mv || 0, rep = cl => cl.repeat;
  const locked = e => F.cl.some(cl => new RegExp("you can't sacrifice " + e.art).test(cl._t));   // Quark: "You can't sacrifice Treasure tokens"

  // ---------------- what it is ----------------
  // a split card is cast one half at a time, so each half has its own price
  const half = F.spell && front && front.back && /Instant|Sorcery/.test(front.back.typeLine) && !/Adventure|Omen/.test(front.back.typeLine) ? { mv: manaOf(front.back.cost), instant: front.back.instant } : null;
  const spellSide = F.spell ? { mv: half ? manaOf(front.front.cost) : c.mv, instant: F.instant, cl: null } : c.adventure ? { mv: c.adventure.mv, instant: c.adventure.spellTypes.indexOf("instant") >= 0, back: true } : null;
  if ((!F.creature && !F.land) || spellSide) {
    const s = spellSide || { mv: F.castMv, instant: F.hasKw("flash") };
    const recasts = F.cl.filter(cl => cl._alt && (cl._alt.from === "graveyard" || cl._alt.mode === "beam_me_up"));
    const ownOne = g => !g.other && (g.sub || []).some(s => c.sub.indexOf(s) >= 0) || F.any("token", t => !g.sub && (g.token || (g.types || []).indexOf("artifact") >= 0 && t.types.indexOf("artifact") >= 0) || (t.sub || []).some(s => (g.sub || []).indexOf(s) >= 0)) || F.any("token_art") && !g.sub && (g.types || []).indexOf("artifact") >= 0;
    const cant = F.fx.some(e => !(e.k === "draw" && (gateOf(e.cl, e) || e.per && !ownOne(e.per))) && (e.k === "draw" || e.k === "dig" || e.k === "impulse" || (e.k === "token_art" && e.art === "clue")) && !e.gift && (!s.back || e.cl.face === "back") && (F.spell || e.cl._trig && e.cl._trig.oneShot) && (e.k !== "draw" || netCards(F, e.cl) > 0) && !/^when (?:that|the|target) (?:creature|permanent) dies|\. when (?:that|the) (?:creature|permanent) dies/.test(e.cl._t));
    offer("noncreature_spell", { mv: s.mv, spell: spellSide ? true : undefined, window: s.instant ? "instant_any" : "precombat_main", replacesItself: cant && !/\{X\}/.test(spellSide && s.back ? front.back.cost : c.cost), castAgainFor: recasts.length ? recasts[0]._alt.mv : undefined, how: recasts.length ? recasts[0]._alt.mode : undefined, spree: c.extraMv ? c.extraMv : undefined, face: s.back ? "back" : undefined });
  }
  if (half) offer("noncreature_spell", { mv: half.mv, spell: true, window: half.instant ? "instant_any" : "precombat_main", face: "back" });
  // source: the moment of the choice. Modes of a spell are picked as you cast it, spree and tiered included, and those of a trigger when it triggers: as the card enters, or as it leaves
  const choiceAt = cl => F.spell ? "spell" : cl._base === "activated" ? "activated" : cl._base !== "triggered" ? "other" : !cl._trig.oneShot ? "trigger" : cl._trig.fams.indexOf("enters_self") >= 0 ? "enters" : cl._trig.fams.some(f => f === "leaves_self" || f === "dies_self") ? "leaves" : "trigger";
  F.modal.forEach(cl => { const from = offers.length, modes = F.cl.filter(m => m.modeOf === cl.abIndex && (m.face || "") === (cl.face || "")), aimed = modes.filter(m => /\btarget\b/.test(m._t)).length, several = /\bchoose (?:two|three|four|one or both|one or more|up to (?:two|three|four|five)|any number|x)\b/.test(cl._t) || /^spree/.test(cl._t);
    offer("modal_choice", { modes: modes.length || undefined, aimedModes: modes.length ? aimed : undefined, singleTarget: several && aimed >= 1 && aimed < modes.length || undefined, source: choiceAt(cl), when: cl._trig ? cl._trig.w : undefined, window: F.spell ? (F.instant ? "instant_any" : "precombat_main") : cl.window, repeat: F.spell ? "one_shot" : cl.repeat, spree: /^spree/.test(cl._t) || undefined, mana: F.spell ? c.extraMv || undefined : cl._base === "activated" ? actMana(cl) : undefined, mv: c.mv, landOnly: F.land || undefined, usesUp: /hasn't been chosen(?! this turn)/.test(cl._t) || undefined, theirTiming: (cl._trig && /opponent/.test(cl._trig.w)) || undefined }, cl); tie(offers, from, cl); });
  if (c.adventure && /choose (one|two)/.test(c.adventure.text.toLowerCase())) offer("modal_choice", { source: "spell", window: "precombat_main", repeat: "one_shot", mv: c.adventure.mv });

  // ---------------- what its clauses do ----------------
  F.cl.forEach(cl => {
    const k = cl._cost || {}, from = offers.length;
    // costs that tap your other creatures
    if (cl._t === "station") offer("tap_outlet", { form: "station", window: "precombat_main", speed: "sorcery", repeat: "repeatable", counters: "charge" }, cl);
    else if (k.crew) offer("tap_outlet", { form: "crew", power: k.crew, window: "instant_any", speed: "instant", repeat: "repeatable" }, cl);
    else if (k.saddle) offer("tap_outlet", { form: "saddle", power: k.saddle, window: "precombat_main", speed: "sorcery", repeat: "repeatable" }, cl);
    else if (k.tapOthers) offer("tap_outlet", { form: "tap_n", n: k.tapOthers.n, filter: k.tapOthers.what, window: cl._sorcery ? "precombat_main" : "instant_any", speed: cl._sorcery ? "sorcery" : "instant", repeat: cl.repeat, counters: F.fx.some(e => e.cl === cl && e.k === "counter" && !e.opp) ? (F.fx.find(e => e.cl === cl && e.k === "counter").kind) : undefined }, cl);
    else if (k.waterbend) offer("tap_outlet", { form: "waterbend", window: "instant_any", speed: cl._sorcery ? "sorcery" : "instant", repeat: cl.repeat }, cl);
    if (/^convoke$/.test(cl._t) || /\bhave convoke|has convoke/.test(cl._t)) offer("tap_outlet", { form: "convoke", window: F.instant || F.hasKw("flash") ? "instant_any" : "precombat_main", speed: "while casting", repeat: "one_shot" }, cl);
    let m;
    if ((m = /^teamwork (\d+)/.exec(cl._t))) offer("tap_outlet", { form: "teamwork", power: +m[1], window: F.instant ? "instant_any" : "precombat_main", speed: "while casting", repeat: "one_shot" }, cl);
    if (/as an additional cost to cast this spell, tap (two|three|four|an) untapped/.test(cl._t)) offer("tap_outlet", { form: "tap_n", n: num(/tap ([a-z]+) untapped/.exec(cl._t)[1]), window: "precombat_main", speed: "while casting", repeat: "one_shot" }, cl);
    if (cl._trig && /you may tap (an?other|two|three|any number of|five) [^.]*untapped/.test(cl._t)) offer("tap_outlet", { form: "tap_n", n: num(/tap ([a-z]+)/.exec(cl._t)[1]) || 1, filter: readFilter(/untapped ([^.]*?) you control/.exec(cl._t) ? RegExp.$1 : ""), window: cl.window, speed: "trigger", repeat: cl.repeat }, cl);
    // discard and sacrifice outlets
    if (/^ward/.test(cl._t)) return;
    const extraCost = (extra(cl._t) && /^as an additional cost to cast this spell/.test(cl._t));
    const disc = (k.discard && !/named/.test(k.discard.what || "")) || (extra(cl._t) && /^as an additional cost to cast this spell, (you may )?discard (a|two) card/.test(cl._t)) || (cl._altDiscard);
    const fxDisc = F.fx.find(e => e.cl === cl && (e.k === "discard_self" || e.k === "loot") && e.cl.abIndex === cl.abIndex);
    const equipDiscard = !!(k.orElse && k.orElse.discard) || /^equip—discard a card/.test(cl._t);
    if (disc || fxDisc || equipDiscard) {
      const drawn = F.fx.filter(e => e.cl === cl && e.k === "draw" && !e.gift).reduce((a, e) => a + amount(e.n, 2), 0);
      offer("discard_outlet", { mana: equipDiscard ? 0 : actMana(cl), n: k.discard ? k.discard.n : fxDisc ? amount(fxDisc.n, 1) : 1, asCost: !!(disc || equipDiscard), repeat: equipDiscard ? "repeatable" : extraCost ? "one_shot" : cl.repeat, window: equipDiscard || extraCost ? "precombat_main" : cl.window, draws: drawn || (fxDisc && fxDisc.k === "loot" ? 1 : 0), what: k.discard && k.discard.what ? k.discard.what : undefined, when: cl._trig ? cl._trig.w : undefined, insteadOf: equipDiscard && k.mana ? k.mana : undefined, life: k.life, tap: k.tapSelf || undefined }, cl);
    }
    const sacWhat = k.sacrifice ? k.sacrifice.what : /you may sacrifice (another|an?|one or more) ([^.]*?)(\.|,| if)/.test(cl._t) ? readFilter(RegExp.$2) : (extra(cl._t) && /^as an additional cost to cast this spell, sacrifice (an?|two) ([^.]*)/.test(cl._t)) ? readFilter(RegExp.$2) : null;
    if (sacWhat && cl._base !== "keyword") offer("sac_outlet", { what: sacWhat, mana: actMana(cl), repeat: extraCost ? "one_shot" : cl.repeat, window: extraCost ? "precombat_main" : cl.window, optional: !k.sacrifice, self: undefined, when: cl._trig ? cl._trig.w : undefined }, cl);
    tie(offers, from, cl, null, true);
  });

  F.fx.forEach(e => {
    if (e.gift) return;
    const from = offers.length, cl = e.cl, w = windowOf(e), mana = actMana(cl), r = e.last ? "one_shot" : cl.repeat, ch = e.punisher ? "opponent_chooses" : undefined, onTok = e.granted && e.granted.to === "token", fast = onTok && cl._trig ? "trigger" : speedOf(cl, F), paid = cl._base === "activated" && !onTok, taps = paid && !!(cl._cost && cl._cost.tapSelf) || undefined, sick = taps && F.creature && !F.hasKw("haste") || undefined, zone = paid && (cl.worksFrom === "hand" || cl.worksFrom === "graveyard") ? cl.worksFrom : undefined, grp = e.granted && e.granted.to === "team" ? e.granted.filter : undefined;
    switch (e.k) {
      case "combat_mana":
        offer("mana", { window: "combat", amount: e.n, colors: e.colors, until: e.until, needs: "an attack", holder: e.to === "self" ? (e.granted ? (onTok ? "its token" : "a creature you choose") : "itself") : e.to === "team" ? "each creature you control" : "a creature you choose", repeat: cl._base === "spell" ? "one_shot" : "once_per_turn", amountIs: e.n === "X" ? (e.xIs || "").replace(/firebending.*$/, "").replace(/~'s/g, "its") : undefined, conditional: e.cond, mana: mana || undefined }, cl); break;
      case "mana":
        if (F.land && !e.scaling && amount(e.n) < 2 || onlyFixesColors(e)) break;
        offer("mana", { window: cl._trig ? w : "instant_any", amount: e.n, colors: e.colors, only: e.only, notFor: e.not, perLand: e.perLand, repeat: r, tap: !!(cl._cost && cl._cost.tapSelf), mana: mana || undefined, holder: onTok ? "its token" : grp ? groupWords(e.granted && e.granted.filter) : "itself", sick: onTok && !!(cl._cost && cl._cost.tapSelf) && /\bcreature tokens?\b/.test(((cl._outer || cl)._t || "").split('"')[0]) || undefined, scaling: e.scaling, amountIs: e.n === "X" && e.xIs ? e.xIs.replace(/~'s/g, "its") : undefined, conditional: /if (it's|this is) the (second|third|fourth) time|if you('ve| have)|only if/.test(cl._t + " " + cl._cond) || undefined }, cl); break;
      case "token":
        offer("tokens", { n: e.n, power: e.p, toughness: e.t, types: e.types, sub: e.sub.length ? e.sub : undefined, kw: e.kw.length ? e.kw : undefined, colorless: e.colorless, legendary: e.legendary, wearsIt: e.job, repeat: e.onAttack ? "once_per_turn" : e.job ? "one_shot" : r, window: e.onAttack ? "combat" : e.job ? "etb_immediate" : w, perEach: e.each, shortLived: e.ephemeral, gone: e.gone, hasty: e.hasty, attacking: e.attacking, certainty: ch, mana: mana || undefined, group: grp, faceDown: e.faceDown, amass: e.amass, amountIs: e.amountIs }, cl);
        if (e.fire) offer("mana", { window: "combat", amount: e.fire === "x" ? "X" : +e.fire, colors: ["R"], until: "end_of_combat", needs: "an attack", holder: "its token", repeat: "once_per_turn" }, cl); break;
      case "token_art":
        offer("tokens", { n: e.n, types: ["artifact"], sub: e.art === "artifact" ? undefined : [cap(e.art)], noSac: locked(e) || undefined, repeat: r, window: w, certainty: ch, mana: mana || undefined, amountIs: e.amountIs }, cl);
        if (e.art === "heartwood") offer("mana", { window: "instant_any", amount: e.n, colors: ["R", "G"], repeat: "once_per_turn", tap: true, holder: "its token" }, cl); break;   // a Heartwood token taps for {R} or {G}, turn after turn (rule 111.10)
      case "copy_token": offer("token_copy", { of: e.self ? "itself" : e.of, repeat: r, window: w, shortLived: e.ephemeral, mana: mana || undefined }, cl); break;
      case "counter":
        if (e.opp || e.on === "target_opp") { offer("shrink_or_stun", { counter: e.kind, n: e.n, repeat: r }, cl); break; }
        // a hone counter gives the wearer of its Equipment +1/+0 for as long as it is there (rule 122.1j)
        if (e.kind === "hone" && e.on === "self" && F.equipment) offer("pump", { p: e.n, t: 0, to: "attached", speed: "always", window: "always", repeat: "static", scaling: e.n === "X" || undefined, amountIs: "the hone counters on it", via: "hone counters" }, cl);
        offer("counters", { alone: e.alone, gives: e.kind === "hone" ? "+1/+0 to its wearer" : undefined, amountIs: e.amountIs, counter: e.kind, n: e.n, on: e.on, repeat: e.arrival ? "one_shot" : r, window: w, mana: mana || undefined, enters: e.enters, filter: e.filter && Object.keys(e.filter).length ? e.filter : undefined, blight: e.blight, on_event: cl._trig ? cl._trig.fams[0] : undefined, conditional: /if (it's|this is) the (second|third) time/.test(cl._t) || (cl.limitsAndTiming && cl.limitsAndTiming.level >= 2) || undefined }, cl); break;
      case "enters_with": { const g = conditionGate(cl._cond); if (g && LATER_BONUS[g.act]) { offer("enters_with_counters", { counter: e.kind, n: e.n, maybe: true, gate: g }, cl); break; } }
        offer("enters_with_counters", { counter: e.kind, n: e.n, maybe: cl._cond && !/^you cast (?:it|~)/.test(cl._cond) ? true : undefined }, cl); break;   // maybe: only if kicked, only after an attack ...
      case "grant":
        if (onTok) { const gear = e.kw === "haste" && e.to === "attached" ? /\bequipment artifact token\b.*\bequip \{(\d+)\}/.exec(cl._t) : null; if (gear) offer("grant", { kw: "haste", to: "target", speed: "sorcery", window: "precombat_main", repeat: "once_per_turn", mana: +gear[1] || undefined, via: "Equipment token", filter: { types: ["creature"] } }, cl); break; }   // Mabel makes an Equipment that gives haste
        const hs = e.kw === "haste" ? hasteFor(e, cl) : null;
        offer("grant", { kw: e.kw, wardMana: e.wardMana, partial: e.partial, alone: e.alone, taps: taps, sick: sick, to: hs && hs.to || wearerOf(e), untilEndOfTurn: e.eot, speed: speedOf(cl, F), window: w, repeat: r, mana: mana || undefined, filter: hs && hs.filter || (e.filter && Object.keys(e.filter).length ? e.filter : undefined), elsewhere: hs && hs.elsewhere || undefined, conditional: e.cond && e.to === "self" ? true : undefined }, cl); break;
      case "pump": if (!onTok) offer("pump", { newcomer: e.to === "that" && cl._trig && cl._trig.fams.indexOf("enters") >= 0 && cl._trig.fams.indexOf("attacks") < 0 || undefined, p: e.p, t: e.t, alone: e.alone, to: wearerOf(e), untilEndOfTurn: e.eot, scaling: e.scaling, speed: speedOf(cl, F), window: w, repeat: r, mana: mana || undefined, filter: e.filter && Object.keys(e.filter).length ? e.filter : undefined }, cl); break;
      case "animate": offer("animates", { power: e.p, toughness: e.t, amountIs: e.amountIs, kw: e.kw.length ? e.kw : undefined, untilEndOfTurn: e.eot || undefined, land: F.land || undefined, sick: true, mana: mana || undefined, repeat: r, window: w }, cl); break;
      case "attack_tax": offer("attack_tax", { mana: e.mana, each: "attacking creature", walkers: e.walkers }, cl); break;
      case "free_equip": offer("cost_reducer", { what: "the first equip ability each turn", n: "X", filter: { sub: ["Equipment"] }, abilities: true, firstEquip: true }, cl); { const g = gateOf(cl, e); if (g) offers[offers.length - 1].gate = g; } break;
      case "attach": { const pq = /\byou may pay ((?:\{[^}]+\})+)/.exec((cl._outer || cl)._t); offer("free_attach", { own: e.own || undefined, to: e.to, filter: e.filter, repeat: r, window: w, mana: mana || (pq ? manaOf(pq[1].toUpperCase()) : 0) || undefined }, cl); break; }
      case "lock": offer("tempo", { locks: true, sheds: e.sheds, repeat: cl._base === "static" ? "static" : r }, cl); break;
      case "base_pt": offer("sets_size", { to: e.to, power: e.p === undefined ? F.power : e.p, toughness: e.t === undefined ? (c.pt || [0, 0])[1] : e.t, other: e.other || undefined, untilEndOfTurn: e.eot || undefined, repeat: r, window: w, mana: mana || undefined }, cl); break;
      case "shrink": if (e.within && e.within.act === "creature_died") offer("shrink_or_stun", { n: e.t, repeat: r, window: w }, cl); break;   // "-13/-13 instead if a creature died this turn"
      case "edict": if (e.within && e.within.act === "creature_died") offer("shrink_or_stun", { edict: true, repeat: r, window: w }, cl); break;
      case "no_block": offer("grant", { kw: "clears_a_blocker", to: "target_any", untilEndOfTurn: true, speed: speedOf(cl, F), window: w, repeat: r, mana: mana || undefined }, cl); break;
      case "untap": offer("untap", { to: e.to, filter: e.filter && Object.keys(e.filter).length ? e.filter : undefined, repeat: r, window: w, speed: speedOf(cl, F), mana: mana || undefined }, cl); break;
      case "counter_mult": offer("counter_multiplier", { counter: e.kind, on: e.on, plus: e.add || undefined, times: e.factor > 1 ? e.factor : undefined, timing: cl._trig || cl._base === "activated" ? "for the rest of the turn, once it has been set off" : "always", coversCosts: e.byCost }, cl); break;
      case "token_mult": offer("token_multiplier", { times: e.factor, replaces: e.replaces, only: e.only }, cl); break;
      case "trigger_mult": if (/\bif a triggered ability of equipped creature triggers\b/.test((cl._cond ? "if " + cl._cond + ": " : "") + cl._t)) offer("doubles_wearer_triggers", { to: "attached", times: 2 }, cl);
        offer("trigger_multiplier", { what: ((cl._cond ? cl._cond + ": " : "") + cl._t).slice(0, 200) }, cl); break;
      case "damage_mult": offer("damage_multiplier", {}, cl); break;
      case "double_counters": offer("counter_doubler", { on: e.on, repeat: r, mana: mana || undefined }, cl); break;
      case "proliferate": offer("counters", { counter: "any", n: e.times || 1, on: "team", proliferate: e.one ? undefined : true, amountIs: e.xIs, repeat: r, window: w, mana: mana || undefined, filter: e.filter }, cl); break;
      case "double_power": offer("pump", { p: "double", t: 0, to: e.on, untilEndOfTurn: true, speed: speedOf(cl, F), window: w, repeat: r, mana: mana || undefined }, cl); break;
      case "blink": offer("flicker", { own: e.own, delayed: e.delayed, airbend: e.airbend, speed: speedOf(cl, F), repeat: r, window: w, mana: mana || undefined, what: e.filter || blinkFilter(e.what) }, cl); break;
      case "bounce_own": if (!/land/.test(e.what) || /nonland/.test(e.what)) offer("pick_up", { what: e.filter, speed: speedOf(cl, F), repeat: r, window: w, mana: mana || undefined }, cl); break;
      case "copy_exhaust": offer("exhaust_support", { how: "copy", mana: mana }, cl); break;
      case "reset_exhaust": offer("exhaust_support", { how: "reset" }, cl); break;
      case "cheaper":
        if (e.self) break;
        if (/exhaust/.test(e.what)) offer("exhaust_support", { how: "discount", n: e.n }, cl);
        else if (/activated abilities|equip/.test(e.what)) offer("cost_reducer", { what: e.what, n: e.n, abilities: true }, cl);
        else offer("cost_reducer", { what: e.what, n: e.n, filter: readFilter(e.what) }, cl);
        break;
      case "mill": case "surveil": if (amount(e.n, 3) >= 1) offer("graveyard_fill", { n: e.n, how: e.k, repeat: r, window: w, mana: mana || undefined }, cl); if (e.k === "mill" && e.any) offer("mills_them", { n: e.n, repeat: r, window: w, mana: mana || undefined, orYou: true }, cl); break;
      case "mill_opp": offer("mills_them", { n: e.n, repeat: r, window: w, mana: mana || undefined }, cl); break;
      case "reanimate": offer("recursion", { to: "battlefield", what: e.what, repeat: r, mana: mana || cl.face && F.otherHalf && F.otherHalf.mv || undefined, mass: /\b(?:return|put) (?:all|each) [^.]*\bcards?\b[^.]*graveyards? (?:to|onto) the battlefield\b/.test(cl._t) || undefined, graves: e.everyGrave ? "all" : undefined, bare: e.bare }, cl); break;
      case "regrow": offer("recursion", { to: "hand", what: e.what, repeat: r, mana: mana || undefined }, cl); break;
      case "gy_library": offer("recursion", { to: "library", what: e.what, repeat: r, mana: mana || undefined }, cl); break;   // no card for you, but a card that leaves your graveyard
      case "copy_from_gy": offer("copy_from_graveyard", { repeat: r, window: w }, cl); break;
      case "become_copy": offer("becomes_copy", { of: e.what, self: /~ becomes? a copy|have (?:it|~) become a copy/.test(cl._t) || undefined, repeat: r, window: w }, cl); break;
      case "tutor": offer("tutor", { what: e.self ? "more copies of itself" : e.what, n: e.n, filter: Object.keys(e.filter).length ? e.filter : undefined, repeat: r, self: e.self }, cl); break;
      case "cheat": {
        const short = e.what && e.what.length < 70 && !/^(put|you may|look|reveal|choose|sacrifice|exile)/.test(e.what) ? e.what : (/(?:put|reveal) ((?:an?|any number of|up to [a-z]+) [a-z ]*?cards?)/.exec(cl._t) || [])[1];
        offer("cheat_into_play", { what: short, filter: e.filter && Object.keys(e.filter).length ? e.filter : undefined, from: /exiled with/.test(cl._t) ? "exile" : e.from, zone: e.from === "opponent_graveyard" ? e.from : undefined, repeat: r }, cl); if (e.from === "opponent_graveyard") want("opponent_graveyard", { effect: "takes creatures out of their graveyard", weight: 2 }, cl); break;
      }
      case "free_cast": offer("free_cast", { many: e.many, repeat: r }, cl); break;
      case "life": if (MORE_LIFE.test(cl._t + " " + cl._cond)) break; offer("life_gain", { n: e.n, repeat: r, window: w, conditional: e.cond }, cl); break;
      case "draw": if (netCards(F, cl) > 0) offer("draw", { n: e.n, amountIs: e.perMana ? "the mana spent on that spell" : undefined, whose: e.whose, repeat: r, window: w, certainty: ch, theirs: cl._trig && /^(?:an|each) opponent (?:casts|draws|searches|activates|plays)|ability an opponent controls$|each opponent's|during an opponent's turn/.test(cl._trig.w) || undefined }, cl); break;
      // v2.4. landFrom "hand": it needs a land that you hold, like an extra land drop. fuel names the piece of a landfall engine that this is
      case "ramp": { const gone = /\bsacrifice (a|an|one|two|three) (?:[a-z]+ )?lands?\b/.exec(cl._t), hand = /\bland cards? from (?:your hand|among cards in your hand)\b/.test(cl._t) && !/search your library/.test(cl._t); offer("land_enters", { n: e.n, forLands: gone ? num(gone[1]) : undefined, repeat: r, window: w, name: e.landName, landFrom: hand ? "hand" : undefined, fuel: F.land && cl._cost && cl._cost.sacSelf ? "fetch_land" : undefined }, cl); } break;
      case "extra_land": { const now = / an additional land this turn\b/.test(cl._t); offer("land_enters", { n: 1, repeat: now ? r === "static" ? "one_shot" : r : "once_per_turn", extraDrop: true, landFrom: "hand", fuel: "extra_land_drop", thisTurn: now || undefined }, cl); } break;   // "this turn": once, and not every turn
      // the land attacks at once, and it is a body that no removal spell gets rid of: it comes back tapped, and that is one more land that enters
      case "earthbend": offer("earthbend", { n: e.n, lands: e.lands > 1 ? e.lands : undefined, power: e.n, toughness: e.n, kw: ["haste"], returns: "battlefield_tapped", amountIs: e.amountIs, repeat: r, window: w, mana: mana || undefined, fuel: "earthbend" }, cl); break;
      case "land_to_hand": offer("land_card", { n: e.n, repeat: r }, cl); break;
      case "remove": offer("removal", { mode: e.mode, what: e.what, filter: e.filter, ownOk: e.canHitOwn, gives: e.gives, speed: fast, repeat: r, temporary: e.until, mana: mana || undefined, taps: taps, sick: sick, zone: zone }, cl); break;
      case "bounce": offer("removal", { mode: "bounce", what: e.what, filter: e.filter, ownOk: e.canHitOwn, speed: fast, repeat: r, mana: paid && mana || undefined, taps: taps, sick: sick, zone: zone }, cl); break;
      case "damage": if (e.to === "creature" || e.to === "any") offer("removal", { mode: "damage", n: e.n, amountIs: e.ownPower ? "its own power" : undefined, anyTarget: e.to === "any", speed: fast, repeat: r, mana: paid && mana || undefined, taps: taps, sick: sick, zone: zone }, cl); else offer("face_damage", { n: e.n, repeat: r, window: w }, cl); break;
      case "extra_combat": offer("extra_combat", { repeat: r }, cl); break;
      case "mana_keep": offer("mana_keep", {}, cl); break;
      case "no_legend_rule": offer("no_legend_rule", {}, cl); break;
      case "undefend": if (e.to !== "self") offer("undefend", {}, cl); break;
      case "self_recur": offer("discard_fodder", { why: e.to === "cast" ? "you can cast it from the graveyard" : "it comes back from the graveyard", n: 1, repeat: r, returns: F.creature && cl._t.indexOf("exile ~, then return it") < 0 && cl._t.indexOf("creature cards in your graveyard gain") < 0 ? e.to : undefined, again: F.creature ? e.to === "cast" ? F.castMv : mana || manaOf(((/\byou may pay ((?:\{[^}]+\})+)/.exec(cl._t) || [])[1] || "").toUpperCase()) || undefined : undefined, finality: F.creature && cl._t.indexOf("finality counter") >= 0 || undefined }, cl); offer("sac_fodder", { what: "a body that comes back", n: 1 }, cl); break;
      case "strip_name": offer("strips_a_name", { zones: ["graveyard", "hand", "library"], repeat: r, window: w }, cl); break;
      case "exile_own": break;
    }
    tie(offers, from, cl, e);
  });
  // "Empower Jace 5: put five loyalty counters on a Jace token you control. If you don't control one, first create it": such a card brings its own planeswalker
  // That token says "-1: Surveil 1" and "-3: Draw a card", so three counters and more mean a surveil turn after turn
  F.all("empower").forEach(e => {
    const from = offers.length, cl = e.cl, mana = actMana(cl) || undefined; offer("tokens", { n: 1, types: ["planeswalker"], sub: [e.who], repeat: "one_shot", window: windowOf(e), mana: mana }, cl);
    offer("graveyard_fill", { n: 1, how: "surveil", repeat: amount(e.n, 3) >= 3 || isRep(e) ? "once_per_turn" : "one_shot", window: "precombat_main", mana: mana, holder: "its token" }, cl);
    if (e.who === "Jace" && (amount(e.n, 3) >= 3 || isRep(e))) offer("draw", { n: 1, repeat: "one_shot", window: "precombat_main", mana: mana, holder: "its token", loyaltyCost: 3, later: amount(e.n, 3) < 3 || undefined }, cl);
    offer("counters", { counter: "loyalty", n: e.n, on: "that", repeat: cl.repeat, window: windowOf(e), mana: mana, filter: { types: ["planeswalker"], sub: [e.who], token: true }, holder: "your " + e.who + " token" }, cl); tie(offers, from, cl, e);
  });
  F.all("recruit").forEach(e => {
    const from = offers.length, cl = e.cl, once = cl.repeat === "one_shot", mana = actMana(cl), cond = cl._cond || (/(?:^|[.;] )if ([^.;]*?), recruit\b/.exec(cl._t) || [])[1], w = windowOf(e);
    offer("discard_outlet", { mana: mana, n: 1, repeat: cl.repeat, window: w, draws: 1, when: cl._trig ? cl._trig.w : cond ? "if " + cond : undefined, once: once || undefined }, cl);
    offer("tokens", { n: 1, power: 1, toughness: 1, types: ["creature"], sub: ["Human", "Soldier"], repeat: cl.repeat, window: w, mana: mana || undefined }, cl);
    offer("sac_fodder", { what: "tokens", n: 1, repeat: cl.repeat, types: ["creature"] }, cl); tie(offers, from, cl, e);
    const land = { on: "event", act: "discard", self: true, when: "you discarded a nonland card this way" }; [offers[from + 1], offers[from + 2]].forEach(o => { o.gate = o.gate ? Object.assign({}, o.gate, { also: (o.gate.also || []).concat(land) }) : land; });
  });
  F.all("prepare").forEach(e => { const from = offers.length; offer("prepares", { to: e.to, attacked: e.attacked, repeat: e.cl.repeat, window: windowOf(e), mana: actMana(e.cl) || undefined }, e.cl); tie(offers, from, e.cl, e); });
  // cards you are glad to see in the graveyard or leave play
  if (F.any("tutor", e => e.self && (e.n === "any" || amount(e.n) >= 2))) { const e = F.any("tutor", e => e.self) && F.all("tutor", e2 => e2.self)[0]; offer("discard_fodder", { why: "it fetches its own extra copies", n: 3, burst: true }, e.cl); }
  F.cl.forEach(cl => {
    if (cl._alt && (cl._alt.from === "graveyard" || cl._alt.mode === "beam_me_up")) offer("discard_fodder", { why: "it can be cast from the graveyard", n: 1, again: cl._alt.mv, returns: F.creature ? "cast" : undefined }, cl);
    else if (cl.worksFrom === "graveyard" && cl._base === "activated" && !offers.some(o => o.kind === "discard_fodder" && o.src === cl.abIndex && (o.face || "") === (cl.face || ""))) { offer("discard_fodder", { why: "it has an ability that works from the graveyard", n: 1 }, cl); if (cl._max) tie(offers, offers.length - 1, cl, null); }
  });
  if (F.creature && F.fx.some(e => e.cl._trig && e.cl._trig.fams.indexOf("dies_self") >= 0 && !e.gift && strongEffect(F, e)) && c.mv <= 3) offer("sac_fodder", { what: "a body that pays you when it dies", n: 1 });
  F.all("stays_as").forEach(e => offer("sac_fodder", { what: "a body that stays as " + (e.what === "artifact" ? "an artifact" : "an enchantment"), n: 1, repeat: "one_shot" }, e.cl));
  const free = l => l.sort((a, b) => (a.last ? 1 : 0) - (b.last ? 1 : 0) || (gateOf(a.cl, a) ? 1 : 0) - (gateOf(b.cl, b) ? 1 : 0));   // tokens that need nothing special first
  const toks = F.all("token", e => !e.ephemeral && !e.punisher && !(F.spell && /dies this turn/.test(e.cl._t))); free(toks); if (toks.length) { offer("sac_fodder", { what: "tokens", n: toks[0].n, repeat: toks[0].job || toks[0].last ? "one_shot" : toks[0].cl.repeat, types: toks[0].types }, toks[0].cl); tie(offers, offers.length - 1, toks[0].cl, toks[0]); }
  const arts = F.all("token_art", e => !e.punisher && !locked(e)); free(arts); if (arts.length) { offer("sac_fodder", { what: "artifact tokens", n: arts[0].n, repeat: arts[0].cl.repeat, types: ["artifact"] }, arts[0].cl); tie(offers, offers.length - 1, arts[0].cl, arts[0]); }
  // "Create a Dragon token with "When this token enters, it deals 3 damage"": that bonus belongs to the token. Satoru pays for what nobody cast, so his own cast brings nothing
  const asItEnters = e => e.cl._trig && e.cl._trig.fams.indexOf("enters_self") >= 0 && !e.gift && !(e.granted && e.granted.to === "token") && !UNCAST.test(e.cl._cond || "");
  const ready = !!F.prep && !!F.prep.first && F.fx.some(e => e.cl._prep && !e.gift), etb = F.perm && !F.land && F.fx.some(e => asItEnters(e) && !e.punisher && !e.self && e.k !== "recruit" && (strongEffect(F, e) || e.k === "life" || e.k === "surveil"));
  if (etb) {
    const entry = F.fx.filter(e => asItEnters(e) && e.k !== "recruit" && (strongEffect(F, e) || e.k === "life" || e.k === "surveil")), needsCast = cl => !!castNeed(cl), hasX = /\{X\}/.test(c.cost || ""), byX = cl => /\bx\b/.test(cl._t) && (hasX || /\bx is the amount of mana spent to cast\b/.test(cl._t)), frail = hasX && F.creature && c.pt && !(c.pt[1] > 0);
    const need = entry.every(e => needsCast(e.cl)) ? entry.map(e => castNeed(e.cl)).find(k => k !== true) || true : entry.every(e => needsCast(e.cl) || byX(e.cl)) || frail ? "x" : undefined;
    offer("enters_value", { mv: F.castMv, types: c.types, castOnly: need, legendToken: entry.every(e => e.k === "token" && e.legendary) || undefined, readies: ready && !F.prep.first._cond && F.prep.mv || undefined }, (entry.find(e => !needsCast(e.cl)) || entry[0]).cl);   // "When this enters, if you cast it": coming back from the graveyard or from a blink pays nothing
    if (entry.every(e => { const g = gateOf(e.cl, e); return g && !g.self || e.per; })) tie(offers, offers.length - 1, entry[0].cl, entry[0]);   // it pays nothing without the special card either
  }
  // "~ enters prepared" is no trigger, but each time the creature enters again as a new object (rule 400.7) there is another copy of its spell to cast. `readies`: the same beside an enters trigger
  else if (ready) { offer("enters_value", { mv: F.castMv, types: c.types, prepared: true, mana: F.prep.mv || undefined, maybe: !!F.prep.first._cond || undefined }, F.prep.first); tie(offers, offers.length - 1, F.prep.first, null); }
  // Impending N—{cost}: cast for that cost it has N time counters and is no creature until the last one is gone (rule 702.176a). Blinked or copied, it has no counters
  const imp = F.impending && F.cl.map(cl => /^impending (\d+)\s*[—-]\s*((?:\{[^}]+\})+)/.exec(cl._t) && { cl: cl, m: /^impending (\d+)\s*[—-]\s*((?:\{[^}]+\})+)/.exec(cl._t) }).find(Boolean); if (imp) offer("impending", { n: +imp.m[1], mana: manaOf(imp.m[2].toUpperCase()), saves: c.mv - manaOf(imp.m[2].toUpperCase()), repeat: "one_shot", window: "precombat_main" }, imp.cl);
  // "~ doesn't untap during your untap step": vigilance, or a card that untaps it, makes up for that (rules 502.3 and 702.20b)
  const stay = F.creature && F.cl.find(cl => /^~ doesn't untap during your untap step\b/.test(cl._t)); if (stay) want("untap_skip", { effect: "untaps it", weight: 2, unless: (/\bunless ([^.]*)/.exec(stay._t) || [])[1], ownUntap: F.any("untap", e => e.to === "self") || undefined }, stay);
  // a spell you cast from somewhere other than your hand
  const elsewhere = (zone, how, cl, o) => { if (!offers.some(x => x.kind === "cast_elsewhere" && x.how === how)) offer("cast_elsewhere", Object.assign({ zone: zone, how: how }, o), cl); };
  F.cl.forEach(cl => { if (!cl._alt) return; const m = cl._alt.mode; if (cl._alt.from === "graveyard") elsewhere("graveyard", "again", cl, { mana: cl._alt.mv }); else if (m === "plot" || m === "warp" || m === "foretell") elsewhere("exile", m, cl, { mana: m === "warp" ? F.castMv : cl._alt.mv }); });
  if (front && front.back && /Adventure/.test(front.back.typeLine)) elsewhere("exile", "adventure", null, { mana: F.castMv });
  if (F.prep) { const P = F.prep; (P.first && P.again ? [P.line, P.later(P.line)] : [P.line]).forEach(cl => { const from = offers.length; offer("cast_elsewhere", { zone: "exile", how: "prepared", mana: P.mv, x: P.x, instant: P.instant || undefined, repeat: cl.repeat, maybe: !cl._twin && !!P.first && !!P.first._cond || undefined }, cl); tie(offers, from, { _t: "", _prep: cl._prep }, null);
    const only = cl._prep.again && cl._prep.again._cond, o = offers[from]; if (o.gate || !cl._prep.again) return;
    if (only && !/isn't prepared$/.test(only)) o.when = plainWords(only); else o.pace = paceOf(cl._prep.again); }); }   // when: a condition that no partner is asked about, "if you control eight or more lands"
  const elsewhereBy = (list, zone, how) => list.forEach(e => { const from = offers.length; const only = how === "from_graveyard" && /\bcast ((?:[a-z]+ )?spells? with [^.]*?) from your graveyard/.exec(e.cl._t), f = only && readFilter(only[1]); elsewhere(zone, how, e.cl, { repeat: e.cl.repeat, mana: actMana(e.cl) || undefined, filter: f && (f.ptMax !== undefined || f.powerMax !== undefined || f.mvMax !== undefined) ? f : undefined }); tie(offers, from, e.cl, e); });
  elsewhereBy(F.all("impulse", e => !e.gift), "exile", "impulse"); elsewhereBy(F.all("free_cast", e => e.discover), "exile", "discover");
  // v2.4. "You may play lands from your graveyard": lands are played and never cast (rule 305.1), so that line casts nothing. It has an offer of its own
  const landsBack = e => /\bplay (?:an? )?(?:[a-z]+ )?lands?(?: cards?)?\b(?=[^.]*\bfrom your graveyard\b)/.test(e.cl._t), onlyLands = e => landsBack(e) && !/\bcast\b/.test(e.cl._t);
  F.all("gy_cast", e => !e.gift && landsBack(e)).forEach(e => { const from = offers.length; offer("graveyard_land_play", { repeat: e.cl.repeat === "one_shot" ? "one_shot" : "static", fuel: "graveyard_land_play" }, e.cl); tie(offers, from, e.cl, e); });
  elsewhereBy(F.all("gy_cast", e => !e.gift && !onlyLands(e)), "graveyard", "from_graveyard");
  F.cl.forEach(cl => { const m = /\byou may cast an? ((?:artifact|instant|sorcery|enchantment|creature|legendary|,| |or|and)+?) (?:spell|card) from your graveyard(?! with)/.exec(cl._t); if (!m || /legendary/.test(m[1])) return; want("spell_to_recast", { how: "from_graveyard", types: ["artifact", "instant", "sorcery", "enchantment", "creature"].filter(t => m[1].indexOf(t) >= 0), repeat: cl.repeat, effect: "casts it again from your graveyard", weight: 2 }, cl); });
  F.all("gy_grant").forEach(e => { const from = offers.length; offer("cast_elsewhere", { zone: "graveyard", how: e.how, what: { types: ["instant", "sorcery"] }, free: e.free, repeat: e.cl.repeat, mana: actMana(e.cl) || undefined }, e.cl); tie(offers, from, e.cl, e); want("spell_to_recast", { how: e.how, effect: "casts it again from your graveyard", weight: 3, free: e.free }, e.cl); }); elsewhereBy(F.all("top_cast", e => !e.gift), "library", "from_library"); elsewhereBy(F.all("blink", e => e.airbend), "exile", "airbend");
  if (F.any("linked_hand")) { const e = F.all("linked_hand")[0], n = (e.cl._when.match(/\b[ivx]+\b/g) || []).length; offers.forEach(o => { if (o.kind === "land_card" && !o.arrives) o.arrives = "one with " + (n > 1 ? "each of the next " + n + " chapters" : "a later chapter"); }); }
  // facts that mostly matter for traps and odd rules
  F.cl.forEach(cl => {
    const xm = cl.kind === "extra_cost" ? /^(kicker|bargain|offspring)/.exec(cl._t) : /^(gift|teamwork|casualty|replicate)\b/.exec(cl._t); if (xm) offer("optional_extra_cost", { how: xm[1], theyGet: xm[1] === "gift" ? plainWords((/^gift (an? [a-z ]+)$/.exec(cl._t) || ["", ""])[1]) || undefined : undefined }, cl);
    const gx = cl._t.indexOf("would be put into") >= 0 && /if (an?|one or more) ([a-z ]*?)cards? (?:or token )?would be put into (an?|your|an opponent's) graveyard from anywhere/.exec(cl._t);
    if (gx && /exile/.test(cl._t) && !/opponent/.test(gx[3]) && !/this turn/.test(cl._t)) offer("graveyard_exiler", { only: gx[2].trim() || undefined }, cl);
    const mute = cl._base === "static" && cl._t.indexOf("don't cause abilities to trigger") > 0 && /^([a-z ,]+?) entering(?: the battlefield)? don't cause abilities to trigger\b/.exec(cl._t); if (mute) offer("etb_silencer", { types: readFilter(mute[1]).types || PERMANENTS.slice() }, cl);
  });
  F.all("copy_spell").forEach(e => { offer("copies_spells", { repeat: e.cl.repeat }, e.cl); tie(offers, offers.length - 1, e.cl, e); });
  F.all("tap_down").forEach(e => { offer("tempo", { stun: e.stun, repeat: e.cl.repeat }, e.cl); tie(offers, offers.length - 1, e.cl, e); });

  // v2.4. The modes of a Siege ("Jeskai — Whenever one or more creatures you control deal combat damage to a player, draw a card.") are triggers like any other: they happen when they say, and not always
  const sieges = F.cl.map(cl => { const m = cl.kind === "mode" && /^[a-z]+ \u2014 (?:when|whenever|at) ([^,]*), /.exec(cl._t); return m && F.cl.some(h => h.abIndex === cl.modeOf && /^as (?:~|this [a-z]+) enters, choose [a-z]+ or [a-z]+\.?$/.test(h._t)) ? { cl: cl, tr: readTrigger(m[1]) } : null; }).filter(Boolean);
  sieges.forEach(q => offers.forEach(o => { if (o.src !== q.cl.abIndex || o.face || o.repeat !== "static" || o.window !== "always") return; const f = q.tr.fams[0]; o.repeat = q.tr.oneShot ? "one_shot" : /^(?:upkeep|end_step|combat_begin|main|draw)$/.test(f) || /\bonly once each turn\b/.test(q.cl._t) ? "once_per_turn" : "repeatable"; o.window = WINDOW_OF_FAM[f] || "instant_any"; }));

  // ---------------- wants ----------------
  const payoff = cl => { const l = F.fx.filter(x => x.cl === cl || (x.cl.modeOf === cl.abIndex && x.cl.kind === "mode") || cl._prepares && x.cl._prep).filter(x => !x.gift && strongEffect(F, x)), e = l.find(x => !dear(x)) || l[0]; return e ? EFFECT_WORDS[e.k] : null; };
  const strongCl = cl => F.fx.some(e => (e.cl === cl || e.cl.modeOf === cl.abIndex || cl._prepares && e.cl._prep || (e.cl.abIndex === cl.abIndex && (e.cl.face || "") === (cl.face || ""))) && !e.gift && (strongEffect(F, e) || e.k === "surveil" || e.k === "life" || e.k === "loot" || e.k === "scry" || e.k === "attach" || e.k === "base_pt" || (e.k === "counter" && !e.opp)));
  if (F.prep) { const e = F.fx.find(x => x.cl._prep && !x.gift && strongEffect(F, x)) || F.fx.find(x => x.cl._prep && !x.gift); want("prepared", { weight: 2, effect: e && SMALL_WORDS[e.k] || "its spell again" }, F.prep.line); }   // another card may prepare it as well
  if (F.hasKw("prowess")) want("noncreature_spell", { weight: 3, effect: "+1/+1 for the turn", window: "instant_any" }, F.cl.find(cl => /prowess/.test(cl._t)));
  F.cl.forEach(cl => {
    const siege = cl.kind === "mode" && / died /.test(cl._t) && /^[a-z]+ \u2014 (?:at|whenever) [^,]*, (if [^,]* this turn), /.exec(cl._t); if (siege && DIED_TODAY.test(siege[1])) want("creature_died", { effect: F.fx.some(e => e.cl === cl && e.k === "edict") ? "makes each opponent sacrifice a creature" : "its effect", weight: 2, unlocks: true, yours: / under your control /.test(siege[1]) || undefined }, cl);
    if (cl.kind === "mode" || cl.kind === "extra_cost") return;
    const k = cl._cost || {}, mv = k.mv || 0, t = cl._t, tr = cl._trig, onlyIf = cl._cond || (cl.limitsAndTiming || {}).text ? t + " " + cl._cond + " " + ((cl.limitsAndTiming || {}).text || "") : t;
    const pay = payoff(cl);
    // Mana sinks, with the window in which the mana can be spent. Every activated ability with a mana cost is one, whatever zone it works from (rule 602.1). Equip is asked about through the
    // creature it needs, and turning a card face up is no ability at all (rule 116.2b). A sink that nobody makes mana for, such as a landcycling, a {1} once a turn or a mana ability that costs mana
    // itself, is marked onlyFor: "ability_mana". Mana that can pay for nothing but abilities is glad of it, any other mana has better things to do.
    if (cl._base === "activated" && (mv >= 1 || k.x) && !cl._head && cl.kind !== "alt_cast" && !/^equip/.test(t)) {
      const parts = F.cl.filter(x => x === cl || x._parent === cl || x._head === cl), fxHere = F.fx.filter(e => parts.indexOf(e.cl) >= 0), manaOnly = fxHere.length && fxHere.every(e => e.k === "mana"), faceUp = /turn face up/.test((cl.limitsAndTiming || {}).text || ""), colored = pipOptions(k.mana), says = parts.map(x => x._t).join(" "),
        useful = e => strongEffect(F, e) || e.k === "animate" && !e.eot || e.k === "pump" || e.k === "counter" || e.k === "loot" || e.k === "surveil" || e.k === "life", first = fxHere.find(useful) || fxHere[0], cycles = /^((?:basic )?(?:land|[a-z]+)?cycling)\b/i.exec(cl.effectRightOfColon || ""),
        real = mv >= 1 && !manaOnly && !cl._typecycling && (mv >= 2 || cl.repeat === "repeatable") && (fxHere.some(useful) || /^level/.test(t)) && !(fxHere.length && fxHere.every(e => e.k === "grant" && e.to === "self")), makes = fxHere.some(e => e.k === "mana" && !e.granted) && !/\btarget\b/.test(says);
      if (real || !faceUp) want("mana_sink", { amount: mv, generic: mv - colored.length, colors: uniq([].concat.apply([], colored)), hybrid: colored.some(p => p.length > 1) || undefined, window: cl._sorcery || /^level/.test(t) ? "main_only" : "instant_or_combat", once: cl.repeat === "once_ever" || cl.repeat === "one_shot", tap: !!k.tapSelf, beforeBlocks: !cl._sorcery && fxHere.some(e => e.k === "no_block" || e.k === "grant" && /^(?:unblockable|menace|flying|semi-evasion)$/.test(e.kw)) || undefined, effect: pay || (/^level/.test(t) ? "levels up" : cl._typecycling ? "finds " + (/^(?:basic land|Plains|Island|Swamp|Mountain|Forest)$/.test(cl._typecycling) ? "a land" : an2(cl._typecycling)) : first && SMALL_WORDS[first.k] || "another use"), weight: !real ? 1 : cl.repeat === "once_ever" ? 3 : 2,
        exhaust: cl.limitsAndTiming && cl.limitsAndTiming.onceEver ? cl.limitsAndTiming.onceEver : undefined, special: faceUp || undefined, x: k.x || undefined, zone: cl.worksFrom === "hand" || cl.worksFrom === "graveyard" ? cl.worksFrom : undefined, called: cycles ? cycles[1].toLowerCase() : undefined, manaAbility: makes || undefined, onlyFor: real ? undefined : "ability_mana" }, cl);   // a mana ability makes mana and has no target (rule 605.1a)
    }
    const craft = cl.kind === "static" && t.indexOf("craft with ") === 0 && /^craft with [^{]*((?:\{[^}]+\})+)\.?$/.exec(t);   // craft is an activated ability as well (rule 702.167a)
    if (craft) { const cost = craft[1].toUpperCase(), colored = pipOptions(cost), n = manaOf(cost); want("mana_sink", { amount: n, generic: n - colored.length, colors: uniq([].concat.apply([], colored)), window: "main_only", once: true, effect: "turns it over", weight: 1, called: "craft", onlyFor: "ability_mana" }, cl); }
    const pays = t.indexOf("you may pay {") >= 0, pm = pays && /you may pay ((?:\{[^}]+\})+)/.exec(t), early = !!pm && !!tr && tr.fams.every(f => f === "combat_begin" || f === "main" || f === "upkeep") && !/\b(?:second|each|postcombat) (?:of your )?main/.test(tr.w);   // such a trigger resolves before attackers are declared (rules 507.1 and 508.1m)
    if (pm && tr) want("mana_sink", { amount: manaOf(pm[1].toUpperCase()), generic: manaOf(pm[1].toUpperCase()) - pipOptions(pm[1].toUpperCase()).length, colors: uniq([].concat.apply([], pipOptions(pm[1].toUpperCase()))), window: tr.fams.some(f => ["attacks", "attacks_self", "damage_player", "combat_begin"].indexOf(f) >= 0) ? "combat" : tr.fams.every(f => ["main", "upkeep", "end_step", "landfall", "draw", "enters_self"].indexOf(f) >= 0) ? "main_only" : "instant_or_combat", perTrigger: true, beforeAttack: early || undefined, effect: pay || "an extra effect", weight: 2 }, cl);
    const gq = pays && F.fx.find(e => e.cl.abIndex === cl.abIndex && e.granted && e.granted.trig && e.granted.trig.fams.indexOf("damage_player") >= 0);
    const asked = gq && /you may pay ((?:\{[^}]+\})+)/.exec(t); if (asked) { const cost = asked[1].toUpperCase(), colored = pipOptions(cost); want("mana_sink", { amount: manaOf(cost), generic: manaOf(cost) - colored.length, colors: uniq([].concat.apply([], colored)), window: "combat", perTrigger: true, effect: EFFECT_WORDS[gq.k], weight: 2 }, cl); }
    // triggers that listen for your other cards
    if (tr && !tr.oneShot && (strongCl(cl) || F.modal.indexOf(cl) >= 0 || F.any("counter_mult", e => e.cl === cl) || /without paying|play|untap|becomes/.test(t))) {
      const w = tr.w, base = { effect: pay || "a bonus", weight: pay ? 3 : 1, oncePerTurn: cl.repeat === "once_per_turn", capped: (cl.limitsAndTiming || {}).oncePerTurn || /^(?:it|that creature) gains [a-z, ]+ until end of turn\.?$/.test(t) || undefined }, f = tr.fams, has = x => f.indexOf(x) >= 0;
      if (has("cast")) {
        const min = /mana value (\d+) or greater/.exec(w) || /(?:at least|if) (four|five|six|seven|eight|\d+) (?:or more )?mana was spent/.exec(w + " " + cl._cond) || /(\d+|four|five|six|seven|eight) or more mana/.exec(w + " " + cl._cond);
        const o = Object.assign({}, base, { minManaSpent: min ? num(min[1]) : undefined, spent: min && min[0].indexOf("mana value") < 0 || undefined, mustSpendMore: /amount of mana you spent is greater/.test(cl._cond) || undefined }, spellLimits(w, cl._cond || ""));
        if (F.fx.some(e => e.cl === cl && e.perMana)) o.perMana = true;
        const costly = (kind, o) => { const e = F.fx.find(x => x.cl === cl && !x.gift && dear(x) && strongEffect(F, x) && EFFECT_WORDS[x.k] !== o.effect); if (e) want(kind, { effect: EFFECT_WORDS[e.k], weight: 3, minManaSpent: e.within.mvMin, spent: true, beside: true }, cl); };   // beside: cheap spells set off the rest of the same trigger
        // "whenever a player casts ..., they lose 2 life" hits you as well: that is no reason to cast more spells
        if (/^(?:a|any|each) player casts/.test(w) && /damage to (?:that player|them)\b|\bthey lose|that player (?:loses|discards|sacrifices)/.test(t)) offer("spell_tax", { spells: /noncreature/.test(w) ? "noncreature" : "any", offTurn: o.opponentsTurn, cheated: /less than its mana value/.test(cl._cond || "") }, cl);
        else if (/noncreature/.test(w)) { want("noncreature_spell", o, cl); costly("noncreature_spell", o); }
        else if (/instant (or|and) sorcery|instant, sorcery/.test(w) || /first instant spell, the first sorcery spell/.test(cl._cond || "")) { want("instant_or_sorcery", o, cl); costly("instant_or_sorcery", o); }
        else if (/creature spell/.test(w) && uniq(w.split(/[\s,]+/).map(subtypeOf).filter(Boolean)).length) want("subtype_bodies", Object.assign(o, { sub: uniq(w.split(/[\s,]+/).map(subtypeOf).filter(Boolean)), onCast: true }), cl);
        else if (/creature (or [a-z]+ )?spell/.test(w) || /creature or spacecraft/.test(w)) want("creature_spell", Object.assign(o, { also: subtypeOf((/creature or ([a-z]+) spell/.exec(w) || [])[1] || "") || undefined }), cl);
        else if (/artifact spell/.test(w)) want("artifact_enters", Object.assign(o, { onCast: true }), cl);
        else if (/enchantment spell/.test(w)) want("enchantment_enters", Object.assign(o, { onCast: true }), cl);
        else { const sb = uniq(w.split(/[\s,]+/).map(subtypeOf).filter(Boolean)); if (sb.length) want("subtype_bodies", Object.assign(o, { sub: sb, onCast: true }), cl); else want("any_spell", o, cl); }
      }
      if (has("dilemma")) want("modal_choice", base, cl);
      if (has("tapped_self")) want("be_tapped", Object.assign({}, base, { who: /equipped|enchanted/.test(w) ? "its wearer" : "itself", onlyFor: /teamwork/.test(w) ? "teamwork" : undefined, yourTurn: /during your turn/.test(w) || undefined }), cl);
      if (has("landfall")) want("land_enters", base, cl);
      if ((has("enters") || (has("enters_self") && /or another/.test(w))) && /from (a|your) graveyard/.test(w + " " + cl._cond + " " + (/^if [^,]*/.exec(t) || [""])[0])) want("recursion_enters", base, cl);
      else if (has("enters") || (has("enters_self") && /or another/.test(w))) {
        const ft = readFilter(w), o = Object.assign({}, base, { nontoken: ft.nontoken, powerMax: ft.powerMax, powerMin: ft.powerMin, ptMax: ft.ptMax, ptMin: ft.ptMin, kw: ft.kw, mvMax: ft.mvMax, mvMin: ft.mvMin,
          faceDown: /face-down/.test(w) || undefined, bigger: /greater (?:power or toughness )?than (?:~|this creature)|greater than (?:~|this creature)'s/.test(cl._cond || "") || undefined, wide: /toughness greater than its power/.test(w) || undefined, mustCast: /^you cast it/.test(cl._cond || "") || undefined, onNewcomer: /\bcounters? on (?:target creature that entered this turn|that creature|it)\b/.test(t) && !/\bcounters? on (?:~|each)\b/.test(t) || undefined, uncast: UNCAST.test(cl._cond || "") || undefined, fromExile: /from exile/.test(w + " " + cl._cond) || undefined });
        if (ft.sub && !ft.either) want("subtype_bodies", Object.assign(o, { sub: ft.sub, onEnter: true, legendary: ft.legendary, creatures: ft.types && ft.types.indexOf("creature") >= 0 || undefined }), cl);
        else if (ft.token) want("token_enters", o, cl);
        else if (ft.types && ft.types.indexOf("artifact") >= 0 && ft.types.length === 1) want("artifact_enters", o, cl);
        else if (ft.types && ft.types.indexOf("enchantment") >= 0) want("enchantment_enters", o, cl);
        else if (/noncreature/.test(w)) { want("artifact_enters", o, cl); want("enchantment_enters", Object.assign({}, o), cl); }
        else if (!/opponent/.test(w)) want("creature_enters", o, cl);
      }
      if (has("counter")) want("counters_placed", Object.assign({}, base, { counter: (/(?:\b(?:a|an|the|more|fourth|third|fifth|sixth|tenth) )([+-]\d\/[+-]\d|[a-z]+) counters?/.exec(w) || [])[1] || "any", on: /on ~/.test(w) ? "itself" : /on (?:(?:a|an|another|each|one or more|other) )*creatures? you control/.test(w) ? "your creatures" : "your permanents", firstEachTurn: /first time/.test(w) || undefined, filter: kinFilter(/counters? (?:are put )?on (?:one or more )?(.*?)(?: you control|$)/.exec(w)) }), cl);
      if (has("life_gain")) want("life_gain", base, cl);
      if (has("draw") ) want("draw", Object.assign({}, base, { second: /second card/.test(w) || undefined }), cl);
      if (has("discard") && !/opponent/.test(w)) want("discard_outlet", base, cl);
      if (has("sacrifice") || has("dies")) want("creature_dies", Object.assign({}, base, { what: /enchantment/.test(w) ? "enchantment" : /artifact/.test(w) && !/creature/.test(w) ? "artifact" : /food|clue|treasure/.test(w) ? "artifact" : "creature", bySacrifice: has("sacrifice") && !has("dies") || undefined, other: /another/.test(w) || undefined, any: /^a creature dies|whenever a creature dies|^another creature dies/.test(w) || undefined,
        theirs: /opponent controls|an opponent sacrifices/.test(w) || undefined, ptMax: readFilter(w).ptMax, shrunk: /toughness was less than 1/.test(cl._cond || "") || undefined, nontoken: /nontoken/.test(w) || undefined, withCounter: /\bwith (?:an?|one or more) (?:\+1\/\+1 )?counters? on (?:it|them)\b/.test(w) || undefined, only: (l => l.length ? l : undefined)(/outlaw/.test(w) ? OUTLAWS.slice() : uniq(w.split(/[\s,]+/).map(subtypeOf).filter(x => x && (NO_CREATURE_TYPE.indexOf(x) < 0 || /^(Food|Clue|Treasure)$/.test(x))))) }), cl);
      if (has("leaves_graveyard")) want("leaves_graveyard", Object.assign({}, base, { only: ((/^(?:one or more|an?) ((?:artifact|creature|land|enchantment|instant|sorcery|permanent)(?:,? (?:and\/or|and|or) (?:artifact|creature|land|enchantment|instant|sorcery|permanent))*) cards? leaves?\b/.exec(w) || [])[1] || "").match(/[a-z]{4,}/g) || undefined }), cl);
      if (has("to_graveyard")) want("permanents_to_graveyard", base, cl);
      if (has("bounced")) want("bounced_permanent", base, cl);
      if (has("target") && !tr.theirCall) want("targeted_by_you", Object.assign({}, base, { ifYours: !/opponent controls/.test(w) }), cl);
      if (has("exhaust")) want("exhaust_activation", base, cl);
      if (has("attacks") || has("attacks_self")) want("attackers", Object.assign({}, base, { self: has("attacks_self") || undefined, power: /total power (\d+) or greater/.test(w) ? +RegExp.$1 : undefined, group: /^(one or more|an?other|a|two or more|three or more) /.test(w) ? readFilter(w) : undefined }), cl);
      if (has("damage_player")) want("connect", Object.assign({}, base, { self: tr.self || undefined, group: !tr.self ? readFilter(w) : undefined, leavesCombat: F.fx.some(e => e.cl === cl && e.hitter) || undefined }), cl);
      if (has("crewed")) want("tappers", Object.assign({}, base, { form: "crew or saddle" }), cl);
      if (has("scry")) want("scry_or_surveil", base, cl);
    }
    if (onlyIf.indexOf("dilemma") >= 0 && /dilemmas? you've faced|you (?:have |'ve )?faced (?:a|an?other|one or more|two or more) dilemma/.test(t + " " + cl._cond)) want("modal_choice", { effect: pay || "a bonus", weight: /for each dilemma/.test(t) ? 3 : 2, perEach: /for each dilemma/.test(t) || undefined, window: cl.window }, cl);
    // "Activate only if you've cast an instant or sorcery spell this turn", "at the beginning of combat, if you've cast a noncreature spell this turn": one such spell a turn switches it on
    const due = onlyIf.indexOf(" cast ") >= 0 && CAST_TODAY.exec(t + " " + (cl._cond || "") + " " + ((cl.limitsAndTiming || {}).text || "").toLowerCase()); if (due && !(tr && tr.fams.indexOf("cast") >= 0)) want(due[1] === "noncreature" ? "noncreature_spell" : "instant_or_sorcery", { effect: pay || EFFECT_WORDS[(F.fx.find(e => e.cl === cl) || {}).k] || "its effect", weight: 2, unlocks: true }, cl);
    // "At the beginning of your end step, if a card left your graveyard this turn, draw a card": one card that leaves switches it on, and "three or more" asks for that many
    const left = onlyIf.indexOf("left your graveyard this turn") >= 0 && LEFT_TODAY.exec(t + " " + (cl._cond || "") + " " + ((cl.limitsAndTiming || {}).text || "").toLowerCase()); if (left) want("leaves_graveyard", { effect: pay || (F.fx.some(e => e.cl === cl && e.k === "cheaper" && e.self) ? "a lower price" : "its effect"), weight: pay ? 2 : 1, unlocks: true, n: num(left[1]) || undefined }, cl);
    // what such a condition switches on, in words
    const gets = () => { const l = F.fx.filter(e => e.cl === cl && !e.gift), e = l.find(e => e.within && e.within.on === "event") || l.find(e => SMALL_WORDS[e.k]) || l[0]; return !e ? /\bless to cast\b/.test(t) ? "a lower price" : /\bas though it had flash\b/.test(t) ? "flash" : "its effect" : e.k === "cheaper" && e.self ? "a lower price" : e.k === "enters_with" ? "a bigger body" : SMALL_WORDS[e.k] || pay || "its effect"; };
    const low = onlyIf.indexOf(" this turn") > 0 ? onlyIf.toLowerCase() : "", first = !!tr && tr.fams.every(f => f === "combat_begin" || f === "main" || f === "upkeep") && !/\b(?:second|each|postcombat) (?:of your )?main/.test(tr.w) || undefined;
    // "if an opponent lost life this turn": damage, a drain or an attacker that gets through
    if (low.indexOf("lost life this turn") > 0 && THEY_BLED.test(low)) want("opponent_life_loss", { effect: gets(), weight: 2, unlocks: true, before_combat: first && !/\bmain\b/.test((tr || {}).w || "") || undefined }, cl);
    // "if a creature died this turn": yours or theirs
    if (low.indexOf(" died ") > 0 && DIED_TODAY.test(low)) want("creature_died", { effect: gets(), weight: 2, unlocks: true, n: /\b(?:two|three|four|five) or more creatures died\b/.test(low) ? 2 : undefined, yours: /\bdied under your control\b/.test(low) || undefined }, cl);
    // "At the beginning of combat on your turn, if you've drawn two or more cards this turn": a card drawn in combat or at the end step comes too late
    if (low.indexOf("you've drawn two or more cards this turn") >= 0 && !(tr && tr.fams.indexOf("draw") >= 0)) want("draw", { effect: gets(), weight: 2, second: true, unlocks: true, before_combat: first }, cl);
    const gained = onlyIf.indexOf("gained") > 0 && LIFE_TODAY.exec(onlyIf.toLowerCase()), sum = !!gained && /\bamount of life you(?:'ve)? gained this turn\b/.test(onlyIf.toLowerCase());
    if (gained && !(tr && tr.fams.indexOf("life_gain") >= 0)) want("life_gain", { effect: pay || EFFECT_WORDS[(F.fx.find(e => e.cl === cl && !e.gift) || {}).k] || (F.fx.some(e => e.cl === cl && e.k === "cheaper" && e.self) ? "a lower price" : "its effect"), weight: 2, unlocks: !sum || undefined, counts: sum || undefined, n: num(gained[1]) || undefined }, cl);
    const held = onlyIf.indexOf("you control ") >= 0 && !cnt0.test(t) ? conditionGate(cl._cond) || (m => m && conditionGate(m[1]))(/(?:^|[ ,])(?:if|unless|as long as|while) (you control [^.,;]*)/.exec(t)) || limitGate(cl) : null;
    if (held && held.on === "control" && held.sub && held.sub.every(s => KINDS[s.toLowerCase()]) && !wants.some(w => w.kind === "subtype_bodies" && w.sub.some(s => held.sub.indexOf(s) >= 0) && !w.behold)) want("subtype_bodies", { sub: held.sub, unlocks: true, counts: true, n: held.n, other: held.other, legendary: held.legendary, creatures: /\bcreatures?\b/.test(held.when) || undefined, weight: 1, effect: /^~ can't attack\b/.test(t) ? "its attack" : gets() }, cl);
    // Ferocious: "if you control a creature with power 4 or greater", "whenever you attack while you control a creature with power 4 or greater"
    const beast = onlyIf.indexOf("with power 4 or greater") > 0 || tr && tr.w.indexOf("with power 4 or greater") > 0 ? /\byou control (an?(?:other)?) creature with power 4 or greater\b/.exec(onlyIf + " " + (tr ? tr.w : "")) : null; if (beast && !/\btarget creature with power 4\b/.test(t)) want("high_power", { how: "ferocious", n: 4, unlocks: true, other: beast[1] === "another" || undefined, weight: 2, effect: /^~ can't attack\b/.test(t) ? "its attack" : gets() }, cl);
    // "~ has all activated abilities of all Elf cards in your graveyard"
    const lends = t.indexOf(" has all activated abilities of all ") > 0 && /\bhas all activated abilities of all ([a-z]+) cards in your graveyard\b/.exec(t), whose = lends && subtypeOf(lends[1]); if (whose) want("graveyard_abilities", { sub: [whose], weight: 2, effect: "lends it their abilities" }, cl);
    if (t.indexOf("equal to its toughness") > 0 || t.indexOf("equal to their toughness") > 0) { if (/\bassigns? combat damage equal to (?:its|their) toughness\b/.test(t)) want("high_toughness", { how: "damage", effect: "deals damage with its toughness", weight: 3, to: /^(?:it|equipped creature|enchanted creature)\b/.test(t) ? "attached" : "team" }, cl); }
    const most = t.indexOf(" less to cast") > 0 && /\bcosts \{x\} less to cast, where x is the greatest (power|toughness) among creatures you control\b/.exec(t); if (most) want(most[1] === "power" ? "high_power" : "high_toughness", { how: "cost", effect: "a lower price", weight: 3 }, cl);
    if (t.indexOf("split second") > 0 && /^instant and sorcery spells you control have split second\b/.test(t)) want("instant_or_sorcery", { effect: "can't be answered", weight: 2, splitSecond: true }, cl);
    if (t.indexOf("discarded this turn") > 0 && /\bfor each card you've discarded this turn\b/.test(t)) { want("discard_outlet", { effect: /\bdraw a card for each\b/.test(t) ? "draws cards" : /\bcounters?\b/.test(t) ? "adds counters" : pay || "its effect", weight: 3, counts: true }, cl); offers.forEach(o => { if (o.kind === "counters" && o.src === cl.abIndex && (o.face || "") === (cl.face ? "back" : "")) { o.n = "X"; o.amountIs = "the number of cards you've discarded this turn"; } }); }
    if (onlyIf.indexOf("returned to your hand from the battlefield this turn") >= 0) want("bounced_permanent", { effect: pay || "a bonus", weight: 2 }, cl);
    // "X is the number of cards that were put into target player's graveyard from their library this turn": only what is milled or surveilled counts, not what is discarded
    if (t.indexOf("librar") > 0 && /\bput into [a-z' ]*graveyards? from [a-z' ]*librar(?:y|ies)\b/.test(t)) want("library_to_graveyard", { effect: pay || EFFECT_WORDS[(F.fx.find(e => e.cl === cl && !e.gift) || {}).k] || "its effect", weight: 3, counts: /\bnumber of\b|\bfor each\b/.test(t) || undefined, only: (/\b(land|creature|permanent) cards? (?:is|are|was|were) put into\b/.exec(t) || [])[1] }, cl);
    // costs and counts that ask for bodies
    if (t === "station") want("tappers", { form: "station", threshold: F.stationMax, first: F.stationMin < F.stationMax ? F.stationMin : undefined, power: "as much as possible", weight: 3 }, cl);
    else if (k.crew || k.saddle) want("tappers", { form: k.crew ? "crew" : "saddle", power: k.crew || k.saddle, weight: 2 }, cl);
    else if (k.tapOthers) want("tappers", { form: "tap_n", n: k.tapOthers.n, filter: k.tapOthers.what, weight: k.tapOthers.n >= 5 ? 3 : 2, effect: pay }, cl);
    const cnt = t.indexOf(" you control") >= 0 && (t.indexOf("number of") >= 0 || t.indexOf("for each") >= 0) && /(?:number of|for each) (other )?([a-z' -]+?) (?:creatures? )?you control(?! named)/.exec(t);
    if (cnt) { const ft = readFilter(cnt[2] + " "), first = F.fx.find(x => x.cl === cl && !x.gift && strongEffect(F, x)), grows = first && first.k === "token_art" && typeof first.n === "number" && F.fx.find(x => x.cl === cl && !x.gift && x.scaling && strongEffect(F, x)), pay = grows ? EFFECT_WORDS[grows.k] : payoff(cl); if (/creature types among/.test(t)) { /* federation, below */ } else if (ft.sub) want("subtype_bodies", { sub: ft.sub, counts: true, creatures: /\bcreatures? you control/.test(cnt[0]) || undefined, legendary: ft.legendary, base: /\badditional\b|\b(?:one|two|three|\d+) plus the number\b/.test(t) || undefined, weight: 3, effect: pay || "its size" }, cl); else if (/artifact/.test(cnt[2])) want("artifact_bodies", { counts: true, creature: /creature/.test(cnt[0]), weight: 3, effect: pay || "its size" }, cl); else if (/^creatures?$/.test(cnt[2].trim())) { const b = BEARERS.exec(t.slice(cnt.index)); if (b) want("counters_placed", { counter: b[1] || "any", on: "your creatures", weight: 2, effect: pay || "more size" }, cl); else want("creature_bodies", { counts: true, weight: 2, effect: pay || "its size" }, cl); } else if (/enchantment/.test(cnt[2])) want("enchantment_enters", { counts: true, weight: 2 }, cl); else if (/^(?:untapped )?lands?$/.test(cnt[2].trim())) want("land_count", { counts: true, weight: F.spell ? 2 : 3, effect: cl === F.cda || F.any("animate", e => e.cl === cl) ? "its size" : pay || EFFECT_WORDS[(F.fx.find(e => e.cl === cl && !e.gift) || {}).k] || "a bigger effect" }, cl); }
    // "behold an Elf": an Elf you control, or an Elf card in your hand that you show (rule 701.4a)
    const seen = t.indexOf("behold ") >= 0 && /\bbehold (an?|two|three) ([a-z]+)\b/.exec(t), kind = seen && subtypeOf(seen[2]); if (kind) want("subtype_bodies", { sub: [kind], behold: true, n: seen[1].length > 2 ? num(seen[1]) : undefined, weight: 1, effect: /\buntap that land\b|\bthis land enters tapped\b|~ enters tapped\b/.test(t) ? "an untapped land" : /^as an additional cost\b/.test(t) ? "a cheaper cast" : pay ? "its bonus" : "its behold" }, cl);
    // Storied asks for three such permanents once, and what it switches on stays on
    if (t === "storied") { const on = F.fx.find(e => /\benduring story\b/.test(e.cl._cond + " " + e.cl._t) && e.k !== "storied"); want("storied", { n: 3, once: true, weight: on && !(on.to === "self") ? 2 : 1, effect: on ? on.to === "self" ? "its own bonus" : on.k === "free_equip" ? "a free equip each turn" : on.k === "attack_tax" ? "a tax on their attacks" : on.k === "grant" ? on.kw + " for your team" : EFFECT_WORDS[on.k] || "its story" : "its story" }, cl); }
    const th = onlyIf.indexOf(" counters on ") >= 0 && !/sacrifice ~/.test(t) && (pay || !/\bsacrifice it\b/.test(t + " " + cl._cond)) && /(?:if|has|have) [^.]*?(two|three|four|five|six|seven|ten|twelve|twenty) or more ([a-z]+) counters on (?:it|~|him|her)/.exec(t + " " + cl._cond); if (th && KEYWORD_COUNTERS.indexOf(th[2]) < 0) want("counter_threshold", { counter: th[2], n: num(th[1]), weight: 3, effect: pay || "its next level", last: F.fx.some(e => e.cl === cl && e.last) || undefined }, cl);
    if (t.indexOf("creature types among non-borg creatures you control") >= 0) want("creature_types", { weight: 3, effect: pay || "a bigger effect" }, cl);
    if (onlyIf.indexOf("differently named lands") >= 0) want("land_names", { weight: 3, effect: pay || "a bigger effect", threshold: /(five|six|seven) or more differently/.test(t + " " + cl._cond + " " + ((cl.limitsAndTiming || {}).text || "")) ? num(RegExp.$1) : undefined }, cl);
    // costs that eat cards
    if (k.discard && /named/.test(k.discard.what)) { /* only its own namesake will do */ }
    else if (k.discard || (extra(t) && /^as an additional cost to cast this spell, (you may )?discard/.test(t)) || (k.orElse && k.orElse.discard) || /^equip—discard a card/.test(t)) want("discard_fodder", { weight: cl.repeat === "repeatable" && !mv ? 3 : 2, n: k.discard ? k.discard.n : 1, repeat: /^equip/.test(t) ? "repeatable" : cl.repeat, free: !mv || /^equip/.test(t), window: cl.window, effect: pay || (/^equip/.test(t) ? "a free equip" : "its effect"), land: /^land card/.test(k.discard ? k.discard.what : "") || undefined, only: (/^(artifact|creature|enchantment) card/.exec(k.discard ? k.discard.what : "") || [])[1], legendary: /legendary/.test(k.discard ? k.discard.what : "") || undefined }, cl);
    else if (F.fx.some(e => e.cl === cl && (e.k === "discard_self" || e.k === "loot" || e.k === "recruit"))) want("discard_fodder", { weight: 1, n: 1, repeat: cl.repeat, loot: true, window: cl.window, effect: F.fx.some(e => e.cl === cl && e.k === "recruit") ? "a card and a 1/1 Soldier" : "a better card" }, cl);
    if (k.sacrifice) want("sac_fodder", { weight: 3, what: k.sacrifice.what, n: k.sacrifice.n, repeat: cl.repeat, mana: mv || undefined, effect: pay || "its effect" }, cl);
    else if (/you may sacrifice (another|an?) ([^.]*?)(\.|,| if)/.test(t)) want("sac_fodder", { weight: 2, what: readFilter(RegExp.$2), n: 1, repeat: cl.repeat, effect: pay || "its effect" }, cl);
    else if ((extra(t) && /^as an additional cost to cast this spell, (you may )?sacrifice (an?|two) ([^.]*)/.test(t))) want("sac_fodder", { weight: 2, what: readFilter(RegExp.$3), n: 1, repeat: "one_shot", effect: "casting it" }, cl);
    if (cl._alt && cl._alt.mode === "beam_me_up") want("creature_to_pick_up", { weight: 2, mana: cl._alt.mv, effect: "casting it again" }, cl);
    if (cl._alt && (cl._alt.mode === "sneak" || cl._alt.mode === "web-slinging")) want("creature_to_pick_up", { weight: 2, mana: cl._alt.mv, attacker: true, effect: "its cheaper cost" }, cl);
  });
  // filters on static bonuses: "artifact creatures you control have ..."
  F.fx.forEach(e => {
    if (e.gift || F.spell || (e.granted ? e.granted.to !== "team" || e.cl._base !== "static" : e.cl.repeat !== "static")) return;
    const ft = e.granted ? e.granted.filter : e.filter, to = e.granted ? e.granted.to : e.to; if (to !== "team" || !ft) return;
    if (ft.both) want("artifact_bodies", { creature: true, weight: 3, effect: EFFECT_WORDS[e.k] || "a bonus", lord: true }, e.cl);   // "artifact creatures and Heroes you control"
    if (ft.sub) want("subtype_bodies", { sub: ft.sub, weight: 3, effect: EFFECT_WORDS[e.k] || "a bonus", lord: true, creatures: ft.types && ft.types.indexOf("creature") >= 0 || e.k === "pump" || undefined, legendary: ft.legendary }, e.cl);
    else if (ft.any && ft.types.indexOf("creature") >= 0) want("creature_bodies", { weight: 2, effect: EFFECT_WORDS[e.k] || "a bonus", lord: true }, e.cl);
    else if (ft.types && ft.types.indexOf("artifact") >= 0) want("artifact_bodies", { creature: ft.types.indexOf("creature") >= 0, weight: 3, effect: EFFECT_WORDS[e.k] || "a bonus", lord: true, attack: e.granted && e.granted.trig ? true : undefined }, e.cl);
    else if (ft.legendary) want("legendary_bodies", { weight: 2, effect: EFFECT_WORDS[e.k] || "a bonus", lord: true }, e.cl);
    else if (ft.token) want("token_enters", { weight: 2, effect: EFFECT_WORDS[e.k] || "a bonus", lord: true }, e.cl);
    else if (ft.types && ft.types.indexOf("creature") >= 0 && ft.withCounter && !ft.kw && !ft.nontoken) {   // "Creatures you control with +1/+1 counters on them have trample": a plain body gets nothing, so it asks for counters
      if (F.any("counter_mult") || wants.some(w => w.kind === "counters_placed" && w.src === e.cl.abIndex)) return; const b = BEARERS.exec(e.cl._t), kws = uniq(F.fx.filter(x => x.cl === e.cl && x.k === "grant").map(x => x.kw)).filter(w => /^[a-z ]+$/.test(w));
      want("counters_placed", { counter: b && b[1] || "any", on: "your creatures", weight: 1, lord: true, effect: "one more creature " + (kws.length ? "with " + kws.join(" and ") : "that gets its bonus") }, e.cl);
    }
    else if (ft.types && ft.types.indexOf("creature") >= 0 && !ft.kw && !ft.nontoken) want("creature_bodies", { weight: 2, effect: EFFECT_WORDS[e.k] || "a bonus", lord: true, chosen: ft.chosen, other: ft.other, colored: e.k === "grant" && e.partial === "its_colors" || undefined, hasteOnly: e.k === "grant" && e.kw === "haste" && F.fx.filter(x => x.cl === e.cl && !x.gift).every(x => x.k === "grant" && x.kw === "haste") || undefined }, e.cl);
  });
  F.all("cheaper", e => !e.self && e.n === "X" && /^instant and sorcery spells you cast\b/.test(e.what)).forEach(e => want("instant_or_sorcery", { effect: "a lower price", weight: 2, mvMin: 4, discount: true }, e.cl));
  if (F.any("base_pt", e => e.to !== "self")) { const e = F.all("base_pt", e => e.to !== "self")[0]; want("small_attackers", { weight: 2, power: F.power, toughness: (c.pt || [0, 0])[1], effect: "hits with its size" }, e.cl); }
  if (F.any("counter_mult")) { const e = F.all("counter_mult")[0]; want("counters_placed", { counter: e.kind, on: e.on === "creature" ? "your creatures" : e.on === "artifact" ? "your artifacts" : "your permanents", weight: 3, effect: e.factor > 1 ? "twice as many" : "one extra each time", afterTap: !!(e.cl._trig && e.cl._trig.fams.indexOf("tapped_self") >= 0) }, e.cl); }
  if (F.any("double_counters", e => isRep(e))) want("counters_placed", { counter: "+1/+1", on: F.all("double_counters")[0].on === "self" ? "itself" : "your creatures", weight: 2, effect: "more to double" }, F.all("double_counters")[0].cl);
  if (F.any("token_mult")) { const e = F.all("token_mult")[0]; want("tokens_made", { weight: 3, effect: "more tokens", only: e.only, swaps: e.replaces || undefined }, e.cl); }
  // gate: the trigger or the cost that has to come first. "Whenever an enchantment you control enters ..., put a creature card from a graveyard onto the battlefield" needs the enchantment as well as the card
  if (F.any("reanimate") || F.any("copy_from_gy")) { const e = F.all("reanimate")[0] || F.all("copy_from_gy")[0], g = gateOf(e.cl, e), fuel = want("graveyard_fuel", { only: graveKind(F.all("reanimate")[0] || F.all("copy_from_gy")[0]), mvMax: graveLimit(F.all("reanimate")[0] || F.all("copy_from_gy")[0]), weight: 3, what: F.any("copy_from_gy") ? "a big creature" : "a strong permanent", effect: F.any("copy_from_gy") ? "a copy of it" : "bringing it back" }, e.cl); if (g && !g.self) fuel.gate = g; }
  if (F.drawback && F.shed) want("counters_removed", { counter: "-1/-1", n: amount(F.drawback.n), weight: 3, effect: "its full size" }, F.drawback.cl);
  F.all("free_cast", e => e.many && isRep(e)).forEach(e => want("free_spells", { weight: 2, mvMax: /mana value less than or equal to the number of ([a-z]+) you control/.test(e.cl._t) ? "the number of " + titleCase(RegExp.$1) + " you control" : undefined, sub: /number of ([a-z]+) you control/.test(e.cl._t) ? subtypeOf(RegExp.$1) || undefined : undefined }, e.cl));
  F.all("cheat", e => isRep(e) && e.from === "library" && e.what && !/^put|^you may/.test(e.what)).forEach(e => want("big_target", { filter: e.filter, counters: /with ([a-z]+) charge counters/.test(e.cl._t) ? num(RegExp.$1) : undefined, weight: 2, effect: "put straight into play" }, e.cl));
  if (F.any("blink", e => e.own) || F.any("bounce_own")) want("enters_value", { weight: 2, effect: "its enters bonus again" }, (F.all("blink", e => e.own)[0] || F.all("bounce_own")[0]).cl);
  if (F.any("tutor", e => e.self && e.n === "any")) want("discard_outlet", { weight: 2, spares: true, effect: "puts the spare copies to work" }, F.all("tutor", e => e.self)[0].cl);
  if (F.equipment) want("host", { weight: 2, effect: "wearing it" });
  if (attackPlan(c, F).grows && F.creature && !isEvasive(F)) want("evasion", { weight: 3, effect: "getting its growing power through" });

  // "When the fourth plan counter is put on it, sacrifice it": the bonus comes once, and it takes a while
  F.cl.forEach(cl => { const m = cl._last && /^the ([a-z]+ [a-z-]+ counter) is put on ~$/.exec(cl._trig.w); if (m) offers.forEach(o => { if (o.kind === "counters" && o.src === cl.abIndex && (o.face || "") === (cl.face || "")) o.after = m[1]; }); });
  // Some cards bring what they wait for as a token that is no offer of its own: "create a Role token attached to it ... sacrifice an Aura attached to it".  self: the card meets the condition once by itself
  const told = F.cl.map(cl => cl._t).join(" "), made = told.indexOf("token") < 0 ? "" : (told.match(/\bcreates? (?:(?!tokens?\b)[^.])*tokens?\b(?! that(?:'s| are))/g) || []).join(" "), brought = { Aura: /\brole token/, enchantment: /\b(?:role token|enchantment)/, artifact: /\b(?:artifact|blood|clue|food|treasure|map|lander)\b/ };
  const bringsIt = g => !g.theirs && !g.nontoken && !/^(?:cast|graveyard|hand)$/.test(g.on) && (g.sub ? g.sub.some(x => (brought[x] || new RegExp("\\b" + x.toLowerCase() + "\\b")).test(made)) : g.types && !g.token ? g.types.some(x => brought[x] && brought[x].test(made)) : !!g.token) && !offers.some(o => o.kind === "tokens" && (g.sub ? (o.sub || []).some(x => g.sub.indexOf(x) >= 0) : g.types ? g.types.some(x => o.types.indexOf(x) >= 0) : true));
  if (made) offers.forEach(o => { if (o.gate && !o.gate.self && bringsIt(o.gate)) o.gate = Object.assign({}, o.gate, { self: true }); });

  // a trigger that only prepares the creature again: what it brings costs mana each time, so from two mana on it is a weaker reason to feed it
  if (F.prep && F.prep.again && F.prep.mv >= 2) wants.forEach(w => { if (w.src === F.prep.again.abIndex && !w.face && w.weight === 3) w.weight = 2; });
  // Feeding an ability pays only when the rest of it works too.  reach: the special kind of card that everything it does goes to ("{3}: put a +1/+1 counter on
  // target Goblin").  gate: what it takes besides this fuel ("whenever you cast an instant or sorcery spell, you may sacrifice an artifact. If you do, copy it").
  const alike = l => l.length && l.every(g => g && JSON.stringify(g) === JSON.stringify(l[0])) ? l[0] : undefined;
  wants.forEach(w => {
    if (!w.src || ABOUT[w.kind] && !F.cl.some(x => x._max && x.abIndex === w.src)) return; const same = o => o.src === w.src && (o.face || "") === (w.face || ""), does = offers.filter(o => same(o) && !BESIDE[o.kind]), outlets = offers.some(o => same(o) && BESIDE[o.kind] && o.kind !== "enters_value"), cl = F.cl.find(x => x.abIndex === w.src && (x.face || "") === (w.face || "")); if (!does.length || !cl) return;
    const reach = outlets ? undefined : alike(does.map(o => AT[o.kind] && /^(?:team|target|that)/.test(o[AT[o.kind]] || "") ? MATCH.util.specialGroup(o.filter, o[AT[o.kind]] === "team") : null)); if (reach) w.reach = reach;
    const byTrigger = cl._trig && triggerGate(cl._trig.w), whole = costGate(cl._cost, cl._costSays) || conditionGate(cl._cond) || /^(?:if|when|you may|each|planeswalkers you control|creature tokens you control|artifact creatures you control) /.test(cl._t), gate = whole && alike(does.map(o => o.gate && (byTrigger ? (o.gate.also || [])[0] : o.gate))); if (gate) w.gate = gate;
  });

  // v2.4. A Siege that pays when your creatures connect asks for creatures that connect
  sieges.forEach(q => { if (q.tr.fams.indexOf("damage_player") < 0 || q.tr.self) return; const e = F.fx.find(x => x.cl === q.cl && !x.gift && strongEffect(F, x)); if (e) want("connect", { effect: EFFECT_WORDS[e.k], weight: 3, group: { types: ["creature"] } }, q.cl); });
  // v2.4. A closed circuit: lands from the graveyard are land drops that cost no card. Lands that sacrifice themselves and cards that mill keep it going. If the card mills whenever a land enters, it looks for its own next land
  if (offers.some(o => o.kind === "graveyard_land_play")) {
    const at = F.fx.find(e => e.k === "gy_cast" && !e.gift && landsBack(e)); want("land_loop", { effect: "plays lands from your graveyard", weight: 3 }, at.cl);
    F.cl.forEach(cl => { if (cl._trig && cl._trig.fams.indexOf("landfall") >= 0 && !wants.some(w => w.kind === "land_enters") && F.fx.some(e => e.cl === cl && (e.k === "mill" || e.k === "surveil"))) want("land_enters", { effect: "mills toward the next land", weight: 2 }, cl); });
  }

  // "Whenever a creature you control with a counter on it dies": somebody has to put that counter there first
  wants.forEach(w => { if (w.gate || !(w.withCounter || (w.group || {}).withCounter)) return; const cl = F.cl.find(x => x.abIndex === w.src && (x.face || "") === (w.face || "")) || {}; w.gate = hasCounter(PLUS_ONE.test((cl._trig || {}).w || ""), cl._gives, "that creature"); });

  // ---------------- flaws and squad ----------------
  const engines = [];
  const eng = (id, why) => { if (!engines.some(x => x.id === id)) engines.push({ id: id, weight: why }); };
  wants.forEach(w => {
    const id = w.kind === "creature_dies" && w.what !== "creature" ? w.what + "s_leaving" : w.kind === "creature_enters" && w.fromExile ? "casting_from_exile" : ENGINE_OF[w.kind]; if (!id || w.theirs || w.uncast) return;
    if (w.minManaSpent >= 4 || w.discount || w.perMana) { eng("expensive_spells", w.discount ? 2 : 3); return; } if (w.splitSecond) return;   // it protects spells, it is no payoff that counts them
    if (w.kind === "any_spell") {                                  // only a payoff that counts every spell runs on "many spells"
      const own = w.zone ? "casting_from_exile" : w.expend ? "spending_mana" : w.opponentsTurn ? "spells_on_their_turn" : w.modal ? "modal_choices" : w.aimsAt === "yours" ? "targeting_your_own" : w.legend ? "legendary_spells" : null;
      if (own) { eng(own, Math.max(1, w.weight || 1)); return; }
      if (w.special || w.ofColors || w.multicolor || w.colorless || w.hasX || w.outlaw || w.treasure || w.aimsAt || w.whileAttacking || w.nth === 1) return;
    }
    if (w.mustSpendMore || w.kind === "targeted_by_you" && !w.ifYours || w.kind === "counters_placed" && w.lord) return;   // trample for whoever has a counter is a bonus, and no engine that runs on counters
      // "a spell or ability an opponent controls": your own tricks don't count
    eng(id, Math.max(1, w.weight || 1));
  });
  wants.forEach(w => { if (w.kind === "subtype_bodies" && !w.behold && !w.unlocks) (w.sub || []).forEach(s => eng("tribe:" + s, 3)); if (w.kind === "tappers" && w.filter && w.filter.sub) w.filter.sub.forEach(s => eng("tribe:" + s, 2)); });
  if (F.any("counter", e => e.kind === "+1/+1" && isRep(e) && e.on !== "self" && !e.opp) || F.any("double_counters")) eng("counters", 2);
  const squad = tier >= 2 && !F.land ? { threat: F.creature || F.walker || F.vehicle || F.craft, engines: engines.sort((a, b) => b.weight - a.weight).slice(0, 6) } : null;
  const host = hostOf(F), onlyOn = host && hostFilter(host); if (onlyOn) offers.forEach(o => { if ((o.to === "attached" || o.on === "attached") && !o.filter) o.filter = onlyOn; });
  const anchors = []; F.cl.forEach(cl => { if (!/^as (?:~|this [a-z]+) enters, choose [a-z]+ or [a-z]+\.?$/.test(cl._t)) return; F.cl.forEach(m => { const name = m.modeOf === cl.abIndex && /^([a-z]+) —/.exec(m._t); if (!name) return; anchors.push(cap(name[1])); offers.concat(wants).forEach(s => { if (s.src === m.abIndex && !s.face) s.anchor = cap(name[1]); }); }); });
  const acts = deedsOf(c, F, offers, wants, front), sig = { offers: offers, wants: wants, flaws: [], squad: squad }; if (acts) sig.acts = acts; if (host) sig.host = host; if (anchors.length) sig.anchors = anchors;
  // ward with its price.  nonMana: "Ward—Discard a card", "Ward—Sacrifice three permanents": mana does not pay it (rule 702.21a)
  if (F.hasKw("ward") || F.cl.some(cl => /^ward\b/.test(cl._t))) { const says = String((front && front.front && front.front.oracle) || c.oracle || "").split("\n").filter(l => !/"/.test(l.split(/\bward\b/i)[0])).join("\n"), price = /(?:^|[\n,] ?)ward ((?:\{[^}]+\})+)/i.exec(says), other = /(?:^|[\n,] ?)ward\s*[—-]\s*([^.(\n]+)/i.exec(says); if (price) sig.ward = { mana: manaOf(price[1].toUpperCase()) }; else if (other) sig.ward = { nonMana: true, cost: other[1].trim().toLowerCase() }; }
  // a planeswalker's loyalty steps as printed.  zero: a "0" ability.  noPlus: nothing on it adds loyalty
  if (F.walker) { const steps = F.cl.filter(cl => cl.kind === "loyalty" && !cl.limitOf && cl.costLeftOfColon && cl.costLeftOfColon.loyalty !== undefined && !cl.face).map(cl => { const s = String(cl.costLeftOfColon.loyalty).replace(/[−–]/g, "-"), n = /x/i.test(s) ? (s[0] === "-" ? "-X" : "+X") : +s; return n === 0 ? { src: cl.abIndex, n: 0, zero: true } : { src: cl.abIndex, n: n }; }), ups = steps.filter(s => s.n === "+X" || s.n > 0);
    if (steps.length) { sig.loyalty = { start: +((front && front.front && front.front.loyalty) || c.loyalty || 0) || undefined, steps: steps, plus: ups.length ? (ups.some(s => s.n === "+X") ? "X" : Math.max.apply(null, ups.map(s => s.n))) : 0 }; if (steps.some(s => s.zero)) sig.loyalty.zero = true; if (!ups.length) sig.loyalty.noPlus = true; } }
  return sig;   // flaws follow in finalizeSeats()
}

/* ================================================================== */
/* 8. LANES AND SEATS                                                  */
/* ================================================================== */
// Lanes are game plans, not colours. The 18 recipes of the v0.6.2 engine are reused as they are; the Star Trek and timing lanes are added here.
// Seat pairs: [tier 2 or 3, tier 0 or 1].  No pair puts "hero" in the second place, and finalizeSeats() checks it again after the curated merge.
const SEATS = {
  reanimator: { fillers: ["enabler", "enabler"], returners: ["hero", "amplifier"], targets: ["finisher", "finisher"] },
  aristocrats: { fodder: ["enabler", "enabler"], outlets: ["enabler", "enabler"], payoffs: ["hero", "amplifier"] },
  self_bounce: { etb: ["enabler", "enabler"], bouncers: ["hero", "amplifier"] },
  spellslinger: { payoffs: ["hero", "amplifier"], spells: ["enabler", "enabler"] },
  ramp_stompy: { ramp: ["enabler", "enabler"], haymakers: ["hero", "finisher"] },
  tokens_wide: { makers: ["hero", "enabler"], anthems: ["hero", "amplifier"] },
  counters_scale: { makers: ["amplifier", "enabler"], multipliers: ["hero", "amplifier"] },
  graveyard_leaves: { outlets: ["enabler", "enabler"], payoffs: ["hero", "amplifier"] },
  skies_tempo: { fliers: ["enabler", "enabler"], helpers: ["hero", "amplifier"] },
  flash_ambush: { ambushers: ["hero", "enabler"], answers: ["interaction", "interaction"] },
  landfall: { payoffs: ["hero", "amplifier"], enablers: ["enabler", "enabler"] },
  lifegain: { sources: ["enabler", "enabler"], payoffs: ["hero", "amplifier"] },
  artifacts_craft: { artifacts: ["enabler", "enabler"], payoffs: ["hero", "amplifier"] },
  enchantments: { enchantments: ["enabler", "enabler"], payoffs: ["hero", "amplifier"] },
  suitup_heroic: { hosts: ["hero", "enabler"], gear: ["amplifier", "amplifier"], protection: ["amplifier", "amplifier"] },
  venom_fight: { deathtouch: ["enabler", "enabler"], bite: ["interaction", "interaction"] },
  raid_burn: { raiders: ["enabler", "enabler"], reach: ["amplifier", "amplifier"] },
  control_sweep: { answers: ["interaction", "interaction"], sweepers: ["interaction", "interaction"], flow: ["finisher", "enabler"] }
};
const SEAT_RANK = { hero: 0, finisher: 1, amplifier: 2, interaction: 3, enabler: 4 };
const LANE_TITLES = { station_spacecraft: "Man the Station", tap_matters: "Becomes Tapped", dilemma_modal: "Hard Choices", federation_diversity: "Many Species, One Crew", strange_new_worlds: "Strange New Worlds", combat_mana: "Burn Mana in Combat", exhaust_engines: "Exhaust Everything", borg_swarm: "Artifact Creature Swarm", beam_me_up: "Beam Me Up", discard_engine: "Cards Worth Discarding" };

// The Borg lane is for the Borg: the type, their tokens or assimilate. Payoffs for artifact creatures in general stay in it, because its title is "Artifact Creature Swarm"
function isBorg(c, F) { return c.sub.indexOf("Borg") >= 0 || F.cl.some(cl => /\bborg\b|\bassimilates?\b/.test(cl._t)); }
const COUNTERS_AROUND = { counters: 1, enters_with_counters: 1, counter_multiplier: 1, counter_doubler: 1 }, COUNTERS_ASKED = { counters_placed: 1, counter_threshold: 1, counters_removed: 1 }, ON_YOURS = /\bcounters? on (?:~|it|(?:a|another|each|target|up to one target|one or more) (?:other )?(?:attacking )?creatures?(?! an opponent))/;
// does anything on the card back up the lane that the engine of the Google Sheet puts it in?
function backsUp(id, role, F, S) {
  if (id === "counters_scale") return S.offers.some(o => COUNTERS_AROUND[o.kind] || o.amass) || S.wants.some(w => COUNTERS_ASKED[w.kind]) || F.cl.some(cl => ON_YOURS.test(cl._t + " " + cl._when + " " + cl._cond));   // a token doubler puts no counters on anything
  if (id === "spellslinger" && !F.spell) { const l = S.wants.filter(w => SPELL_WANTS.indexOf(w.kind) >= 0); return !l.length || !l.every(w => w.treasure); }   // "if mana from a Treasure was spent to cast it"
  if (id === "suitup_heroic") return role !== "hosts" || !F.shackled;
  if (id === "control_sweep") return role !== "flow" || !F.any("self_recur") || F.any("remove") || F.any("sweep") || F.all("draw").some(e => netCards(F, e.cl) > 0);   // a card that only returns itself wins no long game
  return true;
}
function codexLanes(c, F, S, tier) {
  const L = [], hero = tier >= 2, add = (id, seat) => L.push({ laneId: id, seat: seat });
  const NONE = [], oI = Object.create(null), wI = Object.create(null); S.offers.forEach(x => { (oI[x.kind] = oI[x.kind] || []).push(x); }); S.wants.forEach(x => { (wI[x.kind] = wI[x.kind] || []).push(x); });
  const O = k => oI[k] || NONE, W = k => wI[k] || NONE;
  // a Spacecraft that repeats value is a centerpiece; one with a single enters bonus is a late finisher
  if (F.station && F.craft) add("station_spacecraft", hero ? "hero" : "finisher");
  else if (W("big_target").some(w => w.filter && (w.filter.sub || []).indexOf("Spacecraft") >= 0)) add("station_spacecraft", hero ? "hero" : "amplifier");
  else if (O("counter_multiplier").some(o => o.counter === "any" || o.counter === "charge")) add("station_spacecraft", "amplifier");
  if (W("be_tapped").length) add("tap_matters", hero ? "hero" : "amplifier"); else if (O("tap_outlet").some(o => o.speed === "instant" || o.form === "station")) add("tap_matters", "enabler"); else if (O("untap").some(o => o.to !== "self" && o.repeat !== "one_shot")) add("tap_matters", "amplifier");
  if (W("modal_choice").length) add("dilemma_modal", hero ? "hero" : "amplifier"); else if (O("modal_choice").some(o => (o.mv || 0) <= 3 || o.repeat === "repeatable")) add("dilemma_modal", "enabler");
  if (W("creature_types").length) add("federation_diversity", hero ? "hero" : F.spell ? "finisher" : "amplifier"); else if (F.creature && !F.changeling && c.sub.indexOf("Borg") < 0 && c.sub.length >= 3) add("federation_diversity", "enabler");
  if (W("land_names").length) add("strange_new_worlds", hero ? "hero" : F.spell ? "finisher" : "amplifier");
  if (O("mana").some(o => o.window === "combat")) add("combat_mana", hero && O("mana").some(o => o.window === "combat" && o.amount === "X") ? "hero" : "enabler"); else if (W("mana_sink").some(w => w.exhaust && w.window === "instant_or_combat" && F.creature)) add("combat_mana", hero ? "hero" : "enabler");
  if (O("exhaust_support").length) add("exhaust_engines", hero ? "hero" : "amplifier"); else if (W("exhaust_activation").length) add("exhaust_engines", hero ? "hero" : "amplifier"); else if (W("mana_sink").some(w => w.exhaust)) add("exhaust_engines", "enabler");
  if (W("artifact_bodies").some(w => w.creature && w.lord)) add("borg_swarm", hero ? "hero" : "amplifier"); else if (isBorg(c, F) && F.creature && F.artifact && c.mv <= 3) add("borg_swarm", "enabler"); else if (isBorg(c, F) && O("tokens").some(o => o.types.indexOf("creature") >= 0 && o.types.indexOf("artifact") >= 0)) add("borg_swarm", hero ? "hero" : "enabler");
  if (W("leaves_graveyard").length) add("graveyard_leaves", hero ? "hero" : F.spell ? "interaction" : "amplifier");   // "Whenever one or more cards leave your graveyard": what you discard and take back pays twice
  if (W("creature_to_pick_up").some(w => !w.attacker)) add("beam_me_up", "enabler"); else if (W("bounced_permanent").length) add("beam_me_up", hero ? "hero" : "amplifier");
  if (O("discard_fodder").some(o => o.n >= 2)) add("discard_engine", "enabler"); else if (O("discard_outlet").some(o => o.repeat === "repeatable" && !o.mana)) add("discard_engine", "enabler"); else if (W("discard_outlet").length) add("discard_engine", hero ? "hero" : "amplifier");
  return L;
}
// tribes with enough members and at least two cards that care, counted once over the pool
function findTribes(items) {
  const T = {};
  items.forEach(it => {
    if (it.F.creature && !it.F.changeling) it.c.sub.forEach(s => { (T[s] = T[s] || { m: 0, p: 0 }).m++; });
    uniq([].concat.apply([], it.S.wants.filter(w => w.kind === "subtype_bodies" && !w.behold && !w.unlocks || (w.kind === "tappers" && w.filter && w.filter.sub)).map(w => w.sub || w.filter.sub))).forEach(s => { (T[s] = T[s] || { m: 0, p: 0 }).p++; });
  });
  return T;
}
function lanesOf(c, F, S, tier, tags, tribes) {
  const E = engine(), got = Object.create(null), out = [];
  const put = (id, seat) => { if (tier <= 1 && seat === "hero") seat = "amplifier"; if (!got[id]) { got[id] = { laneId: id, seat: seat }; out.push(got[id]); } else if (SEAT_RANK[seat] < SEAT_RANK[got[id].seat]) got[id].seat = seat; };
  if (F.land && tier === 0) return [];
  if (F.fx.some(e => e.k === "token" && e.gift) && !F.any("token")) tags = Object.assign({}, tags, { multiToken: false, tokenMaker: false, fodder: false });   // tokens handed to the opponent are not your army
  E.ARCHETYPES.forEach(A => A.buckets.forEach(b => {
    if (!b.match(c, tags)) return;
    const pair = (SEATS[A.id] || {})[b.role]; if (!pair) return;
    if (A.id === "spellslinger" && !F.spell && S.wants.some(w => w.kind === "creature_spell") && !S.wants.some(w => SPELL_WANTS.indexOf(w.kind) >= 0)) return;   // it counts creature spells, so it is no spellslinger
    if (!backsUp(A.id, b.role, F, S)) return;
    let seat = pair[tier >= 2 ? 0 : 1];
    if (seat === "hero" && !F.perm) seat = "finisher";                      // you build around something that stays in play
    if (tags.role === "interaction" && F.spell && seat !== "interaction") seat = "interaction";
    put(A.id, seat);
  }));
  codexLanes(c, F, S, tier).forEach(l => put(l.laneId, l.seat));
  uniq([].concat.apply([], S.wants.filter(w => w.kind === "subtype_bodies" && !w.behold && !w.unlocks || (w.kind === "tappers" && w.filter && w.filter.sub)).map(w => w.sub || w.filter.sub))).forEach(s => { if (tribes[s] && tribes[s].m >= 8) put("tribal:" + s, tier >= 2 && F.perm ? "hero" : "amplifier"); });
  if (F.creature) c.sub.filter(s => tribes[s] && tribes[s].m >= 8 && tribes[s].p >= 2).sort((a, b) => tribes[b].p / tribes[b].m - tribes[a].p / tribes[a].m).slice(0, 2).forEach(s => { if (!got["tribal:" + s]) put("tribal:" + s, "enabler"); });
  return out.sort((a, b) => SEAT_RANK[a.seat] - SEAT_RANK[b.seat]).slice(0, 7);
}

/* ================================================================== */
/* 9. RECORD ASSEMBLY AND THE CURATED MERGE                            */
/* ================================================================== */
const SPELL_WANTS = ["noncreature_spell", "instant_or_sorcery", "any_spell"];
// ----- pop-off mana -----
// popOffMana answers one question: how much mana until this card does what you play it for?  That is the cast plus the payments on the battlefield its main text waits for.
// Everything else you can pay for stays in `modes` and is not added:
//   worksFrom "hand" or "graveyard"   cycling, "discard this card", "exile this card from your graveyard", flashback, beam me up: another way to use the card, no tax on the permanent
//   replacesCast                      plot, sneak, warp and the like are paid in place of the mana cost
//   optional                          an ability on a permanent that does its job without it: somewhere to put late mana. For {1} and {2} the test is stricter, see aside()
//   either                            one of several separate abilities. The first one you pay for makes the card work, so only the cheapest counts
//                                     (an Equipment needs its first equip, so its other abilities are optional)
//   perTrigger                        "you may pay {1}" while a trigger resolves. It comes up again with every trigger and you may say no, so it is shown and not added
// The levels of a Class, "if ~ is a Scout, it becomes ..." and a transformation that the best line waits for come one after the other. Those are added up.
const linesBut = (F, cl) => F.cl.filter(x => x !== cl && x._head !== cl && x._parent !== cl);
// The line the card is played for stands behind this payment: a later level, the far side of a card that transforms, the infinity ability of a Stone, "as long as he has a conqueror counter"
function opensBest(F, cl, best) {
  const t = cl._t, level = /^level (\d)/.exec(t), puts = /\bput an? ([a-z]+) counter on ~/.exec(t); if (level) return !!best && (best.limitsAndTiming || {}).level >= +level[1];
  return /\bharness\b/.test(t) || !!best && best.face === "back" && !cl.face && /\btransform/.test(t) || !!puts && linesBut(F, cl).some(x => x._t.indexOf("as long as ~ has a " + puts[1] + " counter on") >= 0);
}
// "Remove any number of +1/+1 counters from ~", "for each coin counter on ~", "sacrifice a Snail", "the number of Officers you control": it cashes in what another line of the card brings
function cashesIn(F, cl) {
  const says = (cl._costSays || "") + " " + cl._t, others = linesBut(F, cl), bring = F.fx.filter(e => !e.gift && others.indexOf(e.cl) >= 0 && !(e.cl._cost || {}).mv), kinds = []; let m;
  const ON_IT = /\bremove (?:[a-z0-9]+|any number of) ([a-z0-9+\/-]+ )?counters? from ~|\b(?:for each|number of) ([a-z0-9+\/-]+) counters? on (?:~|it)\b/g; while ((m = ON_IT.exec(says))) kinds.push((m[1] || m[2] || "any").trim());
  if (kinds.some(w => bring.some(e => (e.k === "counter" && e.on === "self" || e.k === "enters_with") && (w === "any" || e.kind === w)))) return true;
  const of = /\b(?:for each|number of) ([a-z]+) you control\b/.exec(says) || /\bsacrifice (?:an?|x|two|three|four|five) ([a-z]+)\b/.exec(cl._costSays || ""), sub = of && subtypeOf(of[1]); return !!sub && bring.some(e => (e.k === "token" && (e.sub || []).indexOf(sub) >= 0) || e.k === "token_art" && cap(e.art) === sub);
}
// Does the permanent do a whole job without that mana?  Its best line does if it costs nothing. So does any other line that makes mana, cards, bodies or a standing bonus for others at no cost,
// turn after turn or at once as the card enters. A body with keywords, a bonus for itself alone, one scry, one swap of cards or some milling on the side are no such job.
const STANDING = { mana: 1, cheaper: 1, counter_mult: 1, token_mult: 1, trigger_mult: 1, draw_mult: 1, mana_mult: 1, damage_mult: 1, life_mult: 1, mana_keep: 1, extra_land: 1, land_to_hand: 1 }, SWAPS = { loot: 1, draw: 1 };
const ARRIVES = /\binto your hand\b|\bcreates? (?:an?|two|three) |\bdraw (?:cards|two|three|that many)\b/, RISES = /\b(?:it|~) becomes? an? \d+\/\d+ /, LOCKED = /^(?:enchanted [a-z]+ (?:[^.]*\b)?(?:can't attack|can't block|doesn't untap|loses all)|(?:each player|players|your opponents) can't\b)/;
function freeLine(F, x, cl) {
  const k = x._cost || {}, L = x.limitsAndTiming || {}, own = /(?:^|[ ,])(?:his|her|its|~'s) power is (\d+) or greater\b/.exec(x._cond + " " + x._t), once = x._trig && x._trig.oneShot;
  if (x.face && !cl.face || x.kind === "keyword" || x.kind === "mode" || x._alt || x._head || k.mv || k.x || L.stationThreshold || x.worksFrom !== "battlefield" || !ENGINE_REPEAT[x.repeat] && !(once && x._trig.fams.some(f => f === "enters_self" || f === "door"))) return false;
  if (/\byou may pay \{/.test(x._t) || x._base === "activated" && /only if/.test(L.text || "") || own && F.power < +own[1]) return false;   // "draw a card if her power is 4 or greater" does nothing yet on a 2/2
  const tr = x._trig && triggerGate(x._trig.w); return !(tr && tr.act === "exhaust" && (cl.limitsAndTiming || {}).onceEver === "exhaust");   // "whenever you activate an exhaust ability": this payment is the one it waits for
}
const bestIsFree = (F, cl, best, tier) => tier >= 2 && !!best && best !== cl && best._head !== cl && best._parent !== cl && freeLine(F, best, cl);
function wholeJob(c, F, cl, best, strict) {                        // strict: a line that hands out an ability with a price of its own is no free job
  if (F.land && c.sub.some(s => BASIC[s])) return true;             // an Island taps for {U} without saying so
  const open = (best && best.limitsAndTiming || {}).level || 1;     // the level its best line needs is paid for already
  return linesBut(F, cl).some(x => {
    if (!freeLine(F, x, cl) || (x.limitsAndTiming || {}).level > open) return false; const steady = !!ENGINE_REPEAT[x.repeat], own = F.fx.filter(e => { const at = e.cl._outer || e.cl; return (at === x || at._parent === x || at._head === x) && !e.gift && !(strict && e.cl._outer && (e.cl._cost || {}).mv); });
    if (x.kind === "static" && LOCKED.test(x._t) || x._trig && (steady ? RISES.test(x._t) : ARRIVES.test(x._t) && !/\bopponents?\b/.test(x._t) && !own.some(e => SWAPS[e.k] && e.n === 1))) return true;
    return own.some(e => e.to !== "attached" && !(e.cl.repeat === "static" && !e.granted && /^(?:self|attached)$/.test(e.to || e.on || "")) && (STANDING[e.k] ? !e.self : SWAPS[e.k] && steady || strongEffect(F, e)));
  });
}
// ----- a side ability for {1} or {2} -----
// Such an ability is often the very thing the card is played for, so it has to pass more than the test for {3} and more.  It is no extra when it is the best line itself, when it is one half of an
// engine or a level, when it brings about what the best line waits for, or when it puts counters on other permanents turn after turn on a card that has no better line.
const ownLines = (F, cl) => F.cl.filter(x => x === cl || x._parent === cl || x._head === cl), within = (x, cl) => !!x && (x === cl || x._parent === cl || x._head === cl || !!x._outer && within(x._outer, cl));
function setsOff(c, F, cl, best) {                                 // "{1}, {T}: Scry 2." beside "Whenever you scry or surveil, ...": the first line works for the second
  if (!best) return false; const tr = best._trig || { fams: [], w: "" }, fx = F.fx.filter(e => within(e.cl, cl)), t = cl._t; if (tr.fams.indexOf("enters_self") >= 0) return false;
  if (tr.fams.indexOf("leaves") >= 0 && fx.some(e => e.k === "bounce_own" || e.k === "blink" || e.k === "exile_own") || /\byou don't own\b/.test(tr.w) && /\byou may (?:cast|play) (?:it|that)\b/.test(t) && /\bopponent's\b/.test(t)) return true;
  const part = Object.assign(Object.create(F), { fx: fx, cl: ownLines(F, cl), modal: [], saga: false, equipment: false, aura: false, hasKw: () => false }), did = deedsOf(c, part, [], [], null) || {}, g = gateOf(best, null);
  return !!g && [g].concat(g.also || []).some(x => x.act && did[x.act]) || !!did.counters && /\bwith (?:an?|one or more) \+1\/\+1 counters? on (?:it|them)\b/.test(best._t);
}
function aside(c, F, cl, best, tier) {
  if (/^level/.test(cl._t) || within(best, cl) || !best && tier >= 2 || opensBest(F, cl, best) || !(bestIsFree(F, cl, best, tier) || !cashesIn(F, cl) && wholeJob(c, F, cl, best, true))) return false;
  return !(!best && ENGINE_REPEAT[cl.repeat] && !(cl._cost || {}).sacSelf && F.fx.some(e => within(e.cl, cl) && e.k === "counter" && e.on !== "self" && !e.opp)) && !setsOff(c, F, cl, best);
}
// "~ becomes a Kithkin Scout" and then "if ~ is a Scout, it becomes ...": each step needs the one before
const NEXT_STEP = /^if ~ is an? [a-z' -]+, (?:it|he|she|they) becomes?\b/, ANY_STEP = /^(?:if ~ is an? [a-z' -]+, )?(?:~|it|he|she|they) becomes?\b/;
// An ability that the card can do without, or one from another zone, is a nuisance at most. What stops a card is the mana that its job asks for on the battlefield
function easeTax(B, tel, best) {
  const at = B.tempoLag.findIndex(x => x.flag === "mana_sink_3plus_tax"), tax = B.tempoLag[at], rows = tax ? (tel.modes || []).filter(m => m.src !== undefined) : [], it = rows.find(m => m.src === tax.src); if (!it) return;
  // one of several separate abilities: the card works with the cheapest. A once-only ability keeps its mark, because exhaust support looks for it
  if (it.either && !it.optional) { const low = Math.min.apply(null, rows.filter(m => m.either).map(m => m.mana)); if (it.mana > low && !it.once && !(best && best.abIndex === it.src)) { tax.severity = 1; tax.note = "One ability asks for " + it.mana + " mana. It is one of several, and the cheapest asks for " + low + "."; } return; }
  if (!it.worksFrom && !it.optional && !it.replacesCast) return;
  const must = rows.filter(m => !m.worksFrom && !m.optional && !m.replacesCast && !m.perTrigger && m.mana >= 3)[0]; if (!must && it.replacesCast) { B.tempoLag.splice(at, 1); return; } if (must) { tax.src = must.src; tax.severity = taxOf(must.mana); tax.note = "Asks for " + must.mana + " more mana on top of its cost."; return; }
  tax.severity = 1; tax.note = it.worksFrom ? "Its ability from your " + it.worksFrom + " asks for " + it.mana + " mana." : "One ability asks for " + it.mana + " mana. It is an extra: the card does its job without it.";
}
// "Whenever another creature with power 2 or less enters, you may pay {1}. If you do, draw a card."  This is paid as the trigger resolves (rules 603.3 and 608.2) and activates nothing
// (rule 602.1), so mana that may only be spent on abilities can't pay it. The need itself is the mana_sink with perTrigger in block 5.
const MAY_PAY = /\byou may (?:[a-z ]+ or )?pay ((?:\{[^}]+\})+)/, WHEN_ASKED = [["enters_self", "as it enters"], ["dies_self", "as it goes to the graveyard"], ["leaves_self", "as it leaves the battlefield"], ["main", "as your first main phase begins"], ["combat_begin", "as combat begins"], ["attacks_self", "when it attacks"], ["end_step", "in the end step"], ["upkeep", "in your upkeep"]];
function asksFor(cl, S) {
  const m = cl.kind === "mode" || cl.kind === "extra_cost" || cl._base === "spell" ? null : MAY_PAY.exec(cl._t); if (!m || !cl._trig && !S.wants.some(w => w.kind === "mana_sink" && w.perTrigger && w.src === cl.abIndex && (w.face || "") === (cl.face || ""))) return null;
  const cost = m[1].toUpperCase(), fams = cl._trig ? cl._trig.fams : [], says = /\bnext end step, you may pay\b/.test(cl._t) ? "in the next end step" : fams.indexOf("enters_self") >= 0 && fams.indexOf("attacks_self") >= 0 ? "as it enters or attacks" : (WHEN_ASKED.find(x => fams.indexOf(x[0]) >= 0) || [])[1], grave = cl.worksFrom === "graveyard" || /\breturn ~ from your graveyard\b/.test(cl._t);
  return { src: cl.abIndex, label: "you may pay " + (says && !grave ? says : "when it triggers") + (grave ? " (from graveyard)" : cl.face === "back" ? " (back side)" : ""), mana: manaOf(cost), window: cl.window, once: cl.repeat === "one_shot" || undefined, x: cost.indexOf("{X}") >= 0 || undefined, worksFrom: grave ? "graveyard" : undefined, perTrigger: true };
}
function telemetryOf(c, F, S, ceiling, lanes) {
  const modes = [], steps = [], best = (ceiling.cl || {})._twin || ceiling.cl, climbs = F.cl.some(cl => cl._base === "activated" && NEXT_STEP.test(cl._t)), sink = cl => !opensBest(F, cl, best) && (bestIsFree(F, cl, best, ceiling.tier) || !cashesIn(F, cl) && wholeJob(c, F, cl, best));
  // You pay a disguise cost instead of the mana cost, after {3} for the face-down card (rule 702.168a). Only a card that waits for being turned face up asks for it
  const waits = !F.equipment && F.cl.some(cl => /^~ (?:or another [^,]*?)?is turned face up/.test((cl._trig || {}).w || "") || /^as ~ is turned face up/.test(cl._t));
  F.cl.forEach(cl => {
    const k = cl._cost || {}; if (!cl._alt && (cl._base !== "activated" || !k.mv || cl.kind === "mode" || cl._head)) return;   // the modes and the later sentences of an ability share its one payment
    const word = /^((?:basic )?[a-z]*cycling)\b/i.exec(cl.effectRightOfColon || ""), label = cl._alt ? cl._alt.mode.replace(/_/g, " ") : cl.limitsAndTiming && cl.limitsAndTiming.onceEver ? cl.limitsAndTiming.onceEver : /^level/.test(cl._t) ? cl._t.replace(/\.$/, "") : /^equip/.test(cl._t) ? "equip" : k.crew ? "crew " + k.crew : word ? word[1].toLowerCase() : "activate";
    if (cl._alt) { const again = cl._alt.from === "graveyard" || cl._alt.mode === "beam_me_up"; modes.push({ src: cl.abIndex, label: label + (again ? " (from graveyard)" : ""), mana: cl._alt.mv, window: cl.window, worksFrom: again ? "graveyard" : undefined, replacesCast: !again || undefined }); return; }
    if (F.fx.some(e => e.cl === cl) && F.fx.filter(e => e.cl === cl).every(e => e.k === "mana") && k.tapSelf) return;
    if (/^disguise\b/.test(cl._t)) { modes.push({ src: cl.abIndex, label: "disguise (cast face down for 3)", mana: k.mv, window: cl.window, x: k.x || undefined, replacesCast: !waits || k.mv >= 3 && (sink(cl) || ceiling.tier >= 2 && !best) || undefined }); return; }
    const zone = cl.worksFrom === "hand" || cl.worksFrom === "graveyard" ? cl.worksFrom : undefined, optional = !zone && label !== "equip" && (k.mv >= 3 ? sink(cl) : aside(c, F, cl, best, ceiling.tier));
    if (!zone && !optional && (/^level/.test(cl._t) || climbs && ANY_STEP.test(cl._t) || opensBest(F, cl, best) || best === cl && best.face === "back")) steps.push(modes.length);
    modes.push({ src: cl.abIndex, label: label + (zone ? " (from " + zone + ")" : optional ? " (optional)" : ""), mana: k.mv, window: cl.window, once: cl.repeat === "once_ever" || undefined, x: k.x || undefined, worksFrom: zone, optional: optional || undefined });
  });
  if (F.otherHalf) { const door = F.otherHalf.room && F.otherHalf.mv >= 3 && !(ceiling.cl && ceiling.cl.face) && sink({ _t: "" }); modes.push(F.otherHalf.room ? { label: "unlock the other door" + (door ? " (optional)" : ""), mana: F.otherHalf.mv, window: "precombat_main", once: true, optional: door || undefined } : { label: "the other half", mana: F.otherHalf.mv, window: F.otherHalf.instant ? "instant_any" : "precombat_main", replacesCast: true }); }
  // a prepared spell is cast for its own cost
  if (F.prep && F.prep.mv) { const P = F.prep, extra = P.mv >= 3 ? sink(P.line) : aside(c, F, P.line, best, ceiling.tier); modes.push({ src: P.line.abIndex, label: "its prepared spell" + (extra ? " (optional)" : ""), mana: P.mv, window: P.instant ? "instant_any" : "precombat_main", x: P.x, optional: extra || undefined }); }
  F.cl.forEach(cl => { const m = asksFor(cl, S); if (m) modes.push(m); });
  // What comes one after the other is added up. Of several separate abilities the cheapest is enough, and beside the steps to the best line the others are extras
  const due = modes.filter((m, i) => !m.replacesCast && !m.worksFrom && !m.optional && !m.perTrigger && m.src !== undefined && steps.indexOf(i) < 0), worn = due.filter(m => m.label === "equip"), own = due.some(m => m.label !== "equip" && !!best && best.abIndex === m.src);
  // An Equipment does nothing for anybody before its first equip, unless the line it is played for is an ability of its own
  if (steps.length || worn.length && !own) due.forEach(m => { if (m.label === "equip") return; m.optional = true; m.label += " (optional)"; });
  const choice = steps.length ? [] : due.filter(m => !m.optional); if (choice.length > 1) choice.forEach(m => { m.either = true; if (m.label !== "equip") m.label += " (one of " + choice.length + ")"; });
  const must = modes.filter(m => !m.replacesCast && !m.worksFrom && !m.optional && !m.perTrigger), any = must.filter(m => m.either), activation = must.filter(m => !m.either).reduce((a, m) => a + m.mana, 0) + (any.length ? Math.min.apply(null, any.map(m => m.mana)) : 0);
  // the window in which the card does its main job
  const src = ceiling.src !== undefined ? F.cl.find(cl => cl.abIndex === ceiling.src && !cl.face) : null, main = src || F.cl.find(cl => F.fx.some(e => e.cl === cl && strongEffect(F, e)) && cl.kind !== "keyword");
  const plan = attackPlan(c, F), COMBAT = ["pump", "double_power", "extra_combat"];
  let w;
  if (F.spell) w = F.instant ? "instant_any" : "precombat_main";
  else if (F.land) w = main && main.window !== "static" ? main.window : "precombat_main";
  else if (F.creature && (plan.grows && ceiling.tier >= 2 && (!src || src.kind === "keyword" || src.window === "static"))) w = "combat";
  else if (src && src.window !== "static") w = /^(a |an |another |one or more )?.*(enters|cast)/.test((src._trig || {}).w || "") && !(src._trig || {}).oneShot && src.window === "instant_any" && !/noncreature|instant/.test(src._trig.w) ? "precombat_main" : src.window;
  else if (src && src.window === "static") w = F.fx.some(e => e.cl.abIndex === src.abIndex && (COMBAT.indexOf(e.k) >= 0 || (e.granted && e.granted.trig && e.granted.trig.fams.some(f => f === "damage_player" || f === "attacks_self")))) ? "combat" : "precombat_main";
  else if (main && main.window !== "static") w = main.window;
  else w = F.creature ? (F.hasKw("flash") ? "instant_any" : "combat") : "precombat_main";
  const t = { castMv: F.castMv, pips: c.pips, activationMana: activation, popOffMana: F.castMv + activation, manaHungry: activation >= 2 && F.castMv + activation >= 5, primaryWindow: w, ceilingTier: ceiling.tier, ceilingReason: ceiling.why, archetypeLanes: lanes };
  if (c.extraMv) t.hiddenCastCost = c.extraMv;
  if (modes.length) t.modes = modes.map(strip);
  if (ceiling.unread) t.unreadClauses = ceiling.unread;
  t.engine = { solo: round(c.score.q), role: c.score.role };
  return t;
}
function strip(o) { const r = {}; Object.keys(o).forEach(k => { if (o[k] !== undefined && o[k] !== null && k[0] !== "_") r[k] = o[k]; }); return r; }
function clauseOut(cl, compiledIds) {
  const o = { abIndex: cl.abIndex, kind: cl.kind, worksFrom: cl.worksFrom };
  if (cl.face) o.face = cl.face; if (cl.modeOf !== undefined) o.modeOf = cl.modeOf; if (cl.limitOf !== undefined) o.limitOf = cl.limitOf;
  if (cl.costLeftOfColon) o.costLeftOfColon = cl.costLeftOfColon;
  if (cl.triggerWhen) o.triggerWhen = cl.triggerWhen; if (cl.conditionIf) o.conditionIf = cl.conditionIf;
  o.effectRightOfColon = cl.effectRightOfColon; if (cl.replacement) o.replacement = true;
  if (cl.limitsAndTiming) o.limitsAndTiming = cl.limitsAndTiming;
  o.window = cl.window; o.repeat = cl.repeat; o.compiledStatus = compiledIds;
  return o;
}

// ----- keys -----
// A key never changes once published. Sets listed in data/collector_numbers.json use <SET>-<number>; every other set uses <SET>-<slug>.
// The slug form always works as an alias. STD-xxxx is the row order of the last Scryfall sync, so it is carried as a lookup only and never used to attach curated work.
function keyFor(set, name, numbers) {
  const slugKey = set + "-" + slug(name.split(" // ")[0]), tab = numbers && numbers[set], n = tab && tab.numbers ? tab.numbers[name] || tab.numbers[name.split(" // ")[0]] : undefined;
  return n !== undefined && tab.keyStyle !== "slug" ? { key: set + "-" + String(n).padStart(3, "0"), alias: slugKey, number: n } : { key: slugKey, alias: n !== undefined ? set + "-" + String(n).padStart(3, "0") : undefined, number: n };
}

// ----- curated layer -----
// Overrides mirror the record. Plain values replace. Lists are matched item by item, so an override never has to repeat what the compiler already knows:
//   clauses by abIndex (+ face), bottlenecks by flag, techAndTraps by title or "replaces": "<auto id>", signals by kind + src, flaws by flag, engines by id.
// { "remove": true } drops the matching automatic item. Everything touched is marked curated: true, plain values are listed in curatedFields.
const LIST_ID = {
  clauses: x => x.abIndex + "|" + (x.face || ""), survivalRisks: x => x.flag, combatBlockers: x => x.flag, tempoLag: x => x.flag, resourceTaxes: x => x.flag, extraHazards: x => x.flag,
  techAndTraps: x => x.replaces || x.id || x.title, offers: x => x.kind + "|" + (x.src === undefined ? "" : x.src) + (x.tag ? "|" + x.tag : ""), wants: x => x.kind + "|" + (x.src === undefined ? "" : x.src) + (x.tag ? "|" + x.tag : ""), flaws: x => x.flag, engines: x => x.id,
  archetypeLanes: x => x.laneId, pin: x => x.channel + "|" + x.name, avoid: x => x.name, turnPlan: x => x.step, modes: x => x.src + "|" + x.label
};
const META = { name: 1, oracleHash: 1, why: 1 };
function clone(x) { return x === null || typeof x !== "object" ? x : Array.isArray(x) ? x.map(clone) : Object.keys(x).reduce((o, k) => { o[k] = clone(x[k]); return o; }, {}); }
function mergeCurated(rec, ov) {
  const fields = rec.curatedFields ? rec.curatedFields.slice() : [];
  const mark = p => { if (fields.indexOf(p) < 0) fields.push(p); };
  function walk(target, patch, path) {
    Object.keys(patch).forEach(k => {
      if (!path && META[k]) return;
      const v = patch[k], p = path ? path + "." + k : k;
      if (Array.isArray(v) && LIST_ID[k] && v.every(x => x && typeof x === "object")) {
        const list = target[k] = Array.isArray(target[k]) ? target[k] : [], id = LIST_ID[k];
        v.forEach(item => {
          const key = id(item), at = item.nth > 1 && (k === "offers" || k === "wants") ? list.map((x, j) => id(x) === key ? j : -1).filter(j => j >= 0) : null, i = at ? (at.length >= item.nth ? at[item.nth - 1] : -1) : list.findIndex(x => id(x) === key || (k === "techAndTraps" && x.title === item.title));
          if (k === "modes" && i < 0) { const j = list.findIndex(x => x.perTrigger && !x.curated && x.src === item.src); if (j >= 0) list.splice(j, 1); }   // a payment written by hand takes the place of the automatic line about the same trigger
          if (item.remove) { if (i >= 0) list.splice(i, 1); mark(p + "[-" + key + (item.nth > 1 ? "|" + item.nth : "") + "]"); return; }
          const merged = Object.assign({}, i >= 0 ? list[i] : {}, clone(item)); delete merged.replaces; delete merged.nth; merged.curated = true; if (k === "techAndTraps") { merged.source = "curated"; if (item.replaces) merged.id = item.replaces; } if (k === "clauses") merged.compiledStatus = "curated";
          if (i >= 0) list[i] = merged; else list.push(merged);
        });
      } else if (v && typeof v === "object" && !Array.isArray(v)) { if (!target[k] || typeof target[k] !== "object") target[k] = {}; walk(target[k], v, p); }
      else { target[k] = clone(v); mark(p); }
    });
  }
  walk(rec, ov, "");
  if (fields.length) rec.curatedFields = fields;
  rec.curated = true;
  return rec;
}
// The rule that fixes the flat-hero bug, applied last so that neither layer can break it.
function finalizeSeats(rec) {
  const t = rec.telemetry;
  t.archetypeLanes.forEach(l => { if (t.ceilingTier <= 1 && l.seat === "hero") { l.seat = rec.types.indexOf("instant") >= 0 || rec.types.indexOf("sorcery") >= 0 ? "interaction" : "amplifier"; } });
  if (t.ceilingTier <= 1 && rec.signals.squad) rec.signals.squad = null;
  t.archetypeLanes.sort((a, b) => SEAT_RANK[a.seat] - SEAT_RANK[b.seat]);
  t.popOffMana = t.castMv + t.activationMana;
  // the flaws a partner can cure are the bottlenecks with severity 2 or 3, read again here because the curated layer may have changed them
  const flaws = []; ["survivalRisks", "combatBlockers", "tempoLag", "resourceTaxes"].forEach(b => rec.bottlenecks[b].forEach(x => { if (x.severity >= 2) flaws.push({ flag: x.flag, bucket: b, severity: x.severity }); })); rec.signals.flaws = flaws;
  return rec;
}
// Accepts several override files. Later files win: seed first, then <SET>_overrides.json.
function collectOverrides(files) {
  const list = [];
  (files || []).forEach(f => { const cards = f.data.cards || {}; Object.keys(cards).forEach(k => list.push({ key: k, ov: cards[k], file: f.file })); });
  return list;
}

function compileCodex(cardValues, abilityValues, opt) {
  opt = opt || {};
  const now = opt.now || (() => 0), E = engine(), t0 = now();
  cardValues = cleanValues(cardValues); abilityValues = cleanValues(abilityValues);
  const cardRows = rowsOf(cardValues), byName = new Map(), abil = new Map();
  SUBTYPES = { army: "Army" }; KINDS = {}; forgetGates(); const walkers = {};
  cardRows.forEach(r => {
    const n = r["Full Card Name"]; if (byName.has(n)) byName.get(n).push(r); else byName.set(n, [r]);
    const p = r["Type Line"].split("—")[1]; if (p) p.trim().split(/\s+/).forEach(s => { const k = s.toLowerCase(); SUBTYPES[k] = s; if (/Planeswalker/.test(r["Type Line"])) walkers[k] = true; else if (/Creature/.test(r["Type Line"]) && NO_CREATURE_TYPE.indexOf(s) < 0) KINDS[k] = true; });
  });
  Object.keys(walkers).forEach(k => { delete KINDS[k]; });
  rowsOf(abilityValues).forEach(r => { if (abil.has(r.Card)) abil.get(r.Card).push(r); else abil.set(r.Card, [r]); });
  const tRead = now(), R = E.compilePool(cardValues, abilityValues), ctx = E.preparePool(R.pool), tEngine = now();
  const faceOf = r => r && { name: r["Card Name"], typeLine: r["Type Line"], oracle: r["Oracle Text"].replace(/\(([^()\n]*)\n([^()]*)\)/g, "($1 $2)"), cost: r["Mana Cost"], pt: r["P/T"].trim(), loyalty: r["Starting_Loyalty"], instant: /\bInstant\b/.test(r["Type Line"]) };
  // Short loops on purpose: running one step over all cards before the next is about a fifth faster than finishing card after card.
  const items = R.pool.map(c => {
    const rows = byName.get(c.name), front = rows.find(r => r.Face !== "Back") || rows[0], back = rows.find(r => r.Face === "Back");
    return { c: c, F: null, row: front, faces: { front: faceOf(front), back: faceOf(back) }, cl: null, ceiling: null, B: null, S: null, tags: null, tech: null, lanes: null, tel: null, out: null };
  });
  items.forEach(it => { it.cl = readClauses(it.c, abil.get(it.c.name) || [], it.faces); });
  items.forEach(it => { applyResidualFixes(it.c, it.cl); if (it.faces.back) it.prep = readPrepared(it.cl, it.faces.back); });
  items.forEach(it => { it.c.score = E.scoreCard(it.c, ctx); it.c.scoreCtx = ctx; });
  items.forEach(it => { it.F = buildFacts(it.c, it.cl, it.prep); });
  // the sheet's mana value of a Room or a split card is the sum of both halves, but you cast one half at a time: the price is that of the front half
  items.forEach(it => { const f = it.faces.front, b = it.faces.back, spell = t => /Instant|Sorcery/.test(t) && !/Adventure|Omen/.test(t), room = !!b && /\bRoom\b/.test(f.typeLine); it.F.castMv = it.c.mv; if (room || b && spell(f.typeLine) && spell(b.typeLine)) { it.F.castMv = manaOf(f.cost); it.F.otherHalf = { mv: manaOf(b.cost), room: room, instant: b.instant }; } });
  const tFacts = now();
  items.forEach(it => { it.ceiling = ceilingOf(it.c, it.F); });
  items.forEach(it => { const src = it.ceiling.src === undefined ? null : it.F.cl.find(cl => cl.abIndex === it.ceiling.src && !cl.face); it.B = bottlenecksOf(it.c, it.F, it.ceiling.tier, !!src && src.repeat === "one_shot" && it.F.perm && !(it.F.drawback && it.F.shed), it.ceiling.cl); });
  items.forEach(it => { it.S = signalsOf(it.c, it.F, it.ceiling.tier, it.B, it.faces); });
  items.forEach(it => { it.tags = it.F.land && !it.ceiling.tier ? null : E.archTags(it.c, ctx); });
  items.forEach(it => { it.tech = techOf(it.c, it.F); });
  const tribes = findTribes(items);
  items.forEach(it => { it.lanes = it.tags ? lanesOf(it.c, it.F, it.S, it.ceiling.tier, it.tags, tribes) : []; });
  items.forEach(it => { it.tel = telemetryOf(it.c, it.F, it.S, it.ceiling, it.lanes); easeTax(it.B, it.tel, it.ceiling.cl); });
  items.forEach(it => { const opaque = {}; it.c.ab.forEach(a => { if (a.kind === "opaque") opaque[a.id] = true; }); it.out = it.F.cl.map(cl => clauseOut(cl, opaque["a" + cl.abIndex] && !cl.face ? "atom_socket" : "full")); });
  const records = items.map(it => {
    const c = it.c, F = it.F, row = it.row, set = c.sets[0], k = keyFor(set, c.name, opt.numbers);
    const rec = { key: k.key };
    if (k.alias) rec.aliases = [k.alias];
    rec.cardId = row["Card ID"]; rec.name = c.name; rec.set = set; if (k.number !== undefined) rec.number = k.number; rec.rarity = c.rarity; rec.cost = c.cost; rec.mv = F.castMv; rec.colors = c.colors;
    let symbols = c.cost + (it.faces.back ? it.faces.back.cost : "");   // every mana symbol printed on the card, costs and rules text
    F.cl.forEach(cl => { if (cl._cost && cl._cost.mana) symbols += cl._cost.mana; if (cl._t.indexOf("{") >= 0) symbols += (cl._t.match(/\{[wubrg]\}/g) || []).join("").toUpperCase(); });
    const identity = COLORS.filter(x => symbols.indexOf(x) >= 0).join("");
    if (identity !== c.colors) rec.identity = identity;
    rec.typeLine = it.faces.front.typeLine; rec.types = c.types; rec.sub = c.sub; if (c.legendary) rec.legendary = true; if (F.changeling) rec.changeling = true;
    if (c.pt) rec.pt = c.ptPrinted || c.pt; else if (it.faces.front.pt) rec.pt = it.faces.front.pt.split("/").map(x => parseFloat(x) || 0); if (c.ptPrinted) rec.ptEnters = c.pt; if (c.starPT) rec.ptVaries = true;
    const shrunk = /enters with (\w+) -1\/-1 counters? on it if you cast it from your hand/.exec(it.faces.front.oracle); if (shrunk && rec.pt && !rec.ptEnters) rec.ptEnters = rec.pt.map(v => v - num(shrunk[1]));   // casting it from your hand is the normal case
    if (it.faces.front.loyalty) rec.loyalty = +it.faces.front.loyalty || it.faces.front.loyalty;
    if (F.kw.length) rec.kw = F.kw;
    rec.oracle = it.faces.front.oracle;
    if (it.faces.back) rec.back = strip({ name: it.faces.back.name, typeLine: it.faces.back.typeLine, cost: it.faces.back.cost || undefined, pt: it.faces.back.pt || undefined, oracle: it.faces.back.oracle });
    rec.telemetry = it.tel;
    rec.clauses = it.out;
    rec.bottlenecks = it.B; rec.techAndTraps = it.tech; rec.signals = it.S;
    return rec;
  });
  records.forEach(useCosts); records.forEach(physicsOf);
  const tRecords = now();
  // ----- the curated layer goes on last, matched by key, alias or exact name -----
  const index = new Map(); records.forEach(r => { index.set(r.key, r); (r.aliases || []).forEach(a => index.set(a, r)); index.set("name:" + r.name, r); });
  const merge = { applied: 0, cards: [], orphans: [], stale: [] }, generated = new Map();   // the untouched automatic version of every card that gets a curated layer
  collectOverrides(opt.overrides).forEach(x => {
    const rec = index.get(x.key) || (x.ov.name && index.get("name:" + x.ov.name));
    if (!rec) { merge.orphans.push({ key: x.key, file: x.file }); return; }
    if (x.ov.oracleHash && x.ov.oracleHash !== hash(rec.oracle)) { merge.stale.push({ key: rec.key, file: x.file }); rec.curatedStale = true; }
    if (!generated.has(rec.key)) generated.set(rec.key, finalizeSeats(clone(rec)));
    mergeCurated(rec, x.ov); merge.applied++; if (merge.cards.indexOf(rec.key) < 0) merge.cards.push(rec.key);
  });
  records.forEach(finalizeSeats); records.forEach(r => { if (r.curated) { useCosts(r); physicsOf(r); } });          // a line added by hand gets the price of its ability and its physics as well
  const tEnd = now();
  return { spec: SPEC, records: records, generated: generated, byKey: index, pool: R.pool, stats: R.stats, merge: merge, tribes: tribes,
    timing: { readMs: tRead - t0, engineMs: tEngine - tRead, factsMs: tFacts - tEngine, signalsMs: tRecords - tFacts, mergeMs: tEnd - tRecords, totalMs: tEnd - t0 } };
}
// v2.3.1: what one use of an ability costs. Many offers and wants already say it (mana, amount). Where they don't, act is the mana left of the colon in the line they
// come from: "{4}{W}: Until end of turn, ..." has act 5. {X} alone has no number, and an ability that is paid from the graveyard already carries its price in again
function useCosts(rec) {
  const S = rec.signals, line = {}; rec.clauses.forEach(c => { const k = c.costLeftOfColon; if (c.kind === "activated" && k && k.mana && k.mv > 0) line[c.abIndex + (c.face === "back" ? "b" : "")] = k.mv; });
  const put = s => { if (s.act !== undefined || s.mana !== undefined || s.amount !== undefined && s.kind === "mana_sink" || s.again !== undefined || s.src === undefined) return; const n = line[s.src + (s.face === "back" ? "b" : "")]; if (n) s.act = n; };
  S.offers.forEach(put); S.wants.forEach(put);
}
/* ---- v2.4: quantitative physics ---------------------------------------------------------------------------------------------------------------------
 * Every offer that makes something bigger says how. scale: "double" (the number doubles, so it grows by powers of two), "per_board" (it counts creatures, lands,
 * artifacts ...) or "flat" (the printed number). target: self, any_creature (you choose one) or team. persist: true for counters, tokens and standing bonuses, false for
 * power that is gone at end of turn. delivery: how the damage arrives, so trample, flying, menace, unblockable, or direct when no combat is needed.
 * signals.costReduce lists what a card pays less for: who "self" is its own price, who "others" is what your other cards save while it is in play.
 * It reads the finished record, so a line of the hand-written layer gets the same fields. */
const DELIVERS = ["trample", "flying", "menace", "unblockable"], aimOf = x => x === "self" ? "self" : x === "team" ? "team" : x ? "any_creature" : undefined, COUNTED = /\b(?:number|total|amount) of\b|\bfor each\b|\bgreatest\b|\btotal\b/;
function physicsOf(rec) {
  const S = rec.signals, at = o => o.src + (o.face || ""), own = DELIVERS.filter(k => (rec.kw || []).indexOf(k) >= 0), kwOf = o => S.offers.filter(g => g.kind === "grant" && o.src !== undefined && at(g) === at(o) && DELIVERS.indexOf(g.kw) >= 0 && aimOf(g.to) === aimOf(o.to || o.on)).map(g => g.kw);
  const lines = {}; rec.clauses.forEach(c => { lines[c.abIndex + (c.face || "")] = [c.triggerWhen, c.conditionIf, c.effectRightOfColon].filter(Boolean).join(" "); }); const said = o => o.src === undefined ? rec.oracle : lines[at(o)] || "";
  const slippery = S.offers.some(g => g.kind === "grant" && g.to === "self" && g.kw === "unblockable" && !g.gate && !g.mana && !g.act) ? ["unblockable"] : [];
  const put = (o, scale, target, persist, delivery) => { o.scale = scale; if (target) o.target = target; o.persist = persist; if (delivery && delivery.length) o.delivery = uniq(delivery); };
  S.offers.forEach(o => {
    const to = aimOf(o.to || o.on), way = () => to === "self" ? own.concat(slippery, kwOf(o)) : kwOf(o), many = o.scaling || o.n === "X" && COUNTED.test(o.amountIs || "") ? "per_board" : "flat";
    if (o.kind === "pump") put(o, o.p === "double" || o.t === "double" ? "double" : o.scaling || o.p === "X" ? "per_board" : "flat", to, !o.untilEndOfTurn, way());
    else if (o.kind === "counters" && (o.counter === "+1/+1" || o.counter === "any")) put(o, many, to, true, way());
    else if (o.kind === "counter_doubler") put(o, "double", to || "any_creature", true, way());
    else if (o.kind === "counter_multiplier") put(o, o.times > 1 ? "double" : "flat", "team", o.timing === "always");
    else if (o.kind === "token_multiplier") put(o, o.times > 1 ? "double" : "flat", "team", true);
    else if (o.kind === "damage_multiplier") {                       // "deals double that damage" doubles, "that much damage plus 1" adds one
      const t = said(o), add = /\bthat much damage plus (\d+|x|an amount)/i.exec(t); put(o, add ? "flat" : "double", /\b(?:equipped|enchanted) creature would deal\b/.test(rec.oracle) ? "any_creature" : "team", true); if (add) o.plus = /^\d/.test(add[1]) ? +add[1] : "X"; if (/\bnoncombat damage\b/i.test(t)) o.noncombat = true;
    }
    // "create a token that's a copy of this creature": the copies copy themselves as well, so their number doubles
    else if (o.kind === "token_copy") { const t = said(o), again = !!ENGINE_REPEAT[o.repeat] && !o.shortLived && ["this creature", rec.name.split(" // ")[0].split(",")[0]].some(x => t.indexOf("copy of " + x) >= 0); put(o, again ? "double" : "flat", undefined, !o.shortLived); if (again) o.copiesItself = true; }
    else if (o.kind === "extra_combat") put(o, "double", "team", false);
    else if (o.kind === "grant" && o.kw === "double strike") put(o, "double", to, !o.untilEndOfTurn, way());
    else if (o.kind === "tokens" && (o.types || []).indexOf("creature") >= 0) put(o, o.perEach || o.n === "X" && !/\bx\b/i.test(rec.cost || "") ? "per_board" : "flat", undefined, !o.shortLived, (o.kw || []).filter(k => DELIVERS.indexOf(k) >= 0));
    else if (o.kind === "face_damage") put(o, o.n === "X" ? "per_board" : "flat", undefined, true, ["direct"]);
    // "When you do, if it has four or more quest counters on it, ...": the payoff of this line waits until the count is reached
    const wait = o.src === undefined ? null : S.wants.find(w => w.kind === "counter_threshold" && at(w) === at(o) && w.n > 1); if (wait && o.counter !== wait.counter) { o.startsAt = wait.n; o.startsCounter = wait.counter; }
  });
  const cuts = costCuts(rec); if (cuts.length) S.costReduce = cuts; else delete S.costReduce;
}
// what a discount counts: "Forest you control", "instant and sorcery card in your graveyard", "creature that attacked this turn"
function countedBy(phrase) {
  const p = phrase.toLowerCase().replace(/\u2019/g, "'").trim(), f = readFilter(p + " "), g = { on: /\bgraveyard\b/.test(p) ? "graveyard" : /\battack(?:ing|ed)\b/.test(p) ? "attacks" : /\bcolors?\b/.test(p) ? "colors" : /\bdifferently named lands?\b/.test(p) ? "land_names" : /\bsacrificed\b/.test(p) ? "sacrifice" : /\btotal power\b/.test(p) ? "total_power" : /\bgreatest power\b|'s power\b/.test(p) ? "greatest_power" : /\btotal toughness\b/.test(p) ? "total_toughness" : /\bgreatest toughness\b/.test(p) ? "greatest_toughness" : /\bgreatest mana value\b/.test(p) ? "greatest_mana_value" : /\byour speed\b/.test(p) ? "speed" : "control" };
  ["sub", "types", "kw", "powerMin"].forEach(k => { if (f[k] !== undefined) g[k] = f[k]; }); g.each = phrase.trim(); return g;
}
function costCuts(rec) {
  const out = [], t = rec.oracle.replace(/\([^()]*\)/g, ""), floor = pipOptions(rec.cost).length, least = n => Math.max(floor, rec.mv - n); let m;
  if ((m = /(?:^|\n)Affinity for ([^\n]+)/.exec(t))) out.push({ who: "self", how: "affinity", n: 1, per: countedBy(m[1]), least: floor });
  if ((m = /\bThis spell costs \{(\d+)\} less to cast for each ([^.\n]+)/.exec(t))) out.push({ who: "self", how: "each", n: +m[1], per: countedBy(m[2]), least: floor });
  else if ((m = /\bThis spell costs \{X\} less to cast, where X is ([^.\n]+)/.exec(t))) out.push({ who: "self", how: "each", n: 1, per: countedBy(m[1]), least: floor });
  else if ((m = /\bThis spell costs \{(\d+)\} less to cast (if|as long as|during) ([^.\n]+)/.exec(t))) out.push({ who: "self", how: "if", n: +m[1], when: m[2] + " " + m[3].trim(), least: least(+m[1]) });
  if ((m = /(?:^|\n)(Convoke|Improvise|Delve)\b/.exec(t))) out.push({ who: "self", how: m[1].toLowerCase(), n: 1, per: m[1] === "Convoke" ? { on: "control", types: ["creature"], each: "untapped creature you control" } : m[1] === "Improvise" ? { on: "control", types: ["artifact"], each: "untapped artifact you control" } : { on: "graveyard", each: "card in your graveyard" }, least: m[1] === "Convoke" ? 0 : floor });
  if ((m = /(?:^|\n)((?:[A-Z][a-z]+ and [a-z]+ )?[Ss]pells) you cast have affinity for ([a-z ]+)/.exec(t))) out.push({ who: "others", how: "affinity", n: 1, per: countedBy(m[2]), filter: readFilter(m[1].toLowerCase() + " "), what: m[1].toLowerCase() + " you cast" });
  rec.signals.offers.forEach(o => {
    if (o.kind !== "cost_reducer" || o.abilities || !/\bspells?\b/.test(o.what || "")) return; const w = o.what, hues = Object.keys(COLOR_WORDS).filter(c => new RegExp("\\b" + c + "\\b").test(w)), f = o.filter || {}, c = { who: "others", how: "reducer", n: o.n, what: w, src: o.src };
    ["sub", "types"].forEach(k => { if (f[k]) c[k] = f[k]; }); if (hues.length) c.colors = hues.map(h => COLOR_WORDS[h]); if (/\bnoncreature\b/.test(w)) { c.notTypes = ["creature"]; delete c.types; } if (/\blegendary\b/.test(w)) c.legendary = true; if (/\bof the chosen type\b/.test(w)) c.chosen = true;
    if (/\bfirst\b/.test(w)) c.nth = 1; else if (/\bsecond\b/.test(w)) c.nth = 2; if (/\bmana value (\d+) or greater/.test(w)) c.mvMin = +/\bmana value (\d+) or greater/.exec(w)[1]; if (/\bfrom your graveyard\b/.test(w)) c.zone = "graveyard"; if (/\bother than yours\b/.test(rec.oracle)) c.offTurn = true; if (/\bface-down\b/.test(w)) c.faceDown = true; if (o.gate) c.gate = o.gate; if (o.face) c.face = o.face; if (/\bthis turn\b/.test(w)) c.thisTurn = true; const per = /\bspells you cast cost \{\d+\} less to cast for each ([^.\n]+)/.exec(t); if (per) c.per = countedBy(per[1]); out.push(c);
  });
  return out;
}
// The two parser residues of v0.6.2 (Milestone 8 sign-off, question a), repaired on the compiled ability before the engine prices it.
//   "target opponent creates ..."                      the tokens are theirs: a gift, never your token maker
//   "opponent may ... If they don't, ..."              the opponent picks the half you need less: one readable half counts 60%, two count 30% each
function applyResidualFixes(c, clauses) {
  let touched = false;
  clauses.forEach(cl => {
    const gift = /(target|each|an|that) opponents? creates?\b/.test(cl._t), choice = /opponent may [^.]*\. if (they|that player) (don't|doesn't)/.test(cl._t);
    if (!gift && !choice) return;
    const a = c.ab.find(x => x.id === "a" + cl.abIndex); if (!a || !a.do) return;
    touched = true;
    if (gift) a.do.forEach(d => {
      const own = /you (may )?create/.test(cl._t) && a.do.indexOf(d) === 0;      // "you create X. When you do, target opponent creates Y": the first token is yours
      if (d.delta && d.delta.cur === "token" && !own) { d.delta.obj = Object.assign({}, d.delta.obj, { ctrl: "$controllerOfTarget" }); delete d.emits; a.oppGift = true; }
    });
    if (choice) { const paid = a.do.filter(d => d.delta); if (paid.length > 1) paid.forEach(d => { d.delta.ifPaid = true; }); else a.gated = a.gated || "the opponent chooses"; }
  });
  if (touched) c.parts = engine().cardFeatureParts(c);
}

/* ================================================================== */
/* 11. FILES AND COMMAND LINE                                          */
/* ================================================================== */
// Two layers that never touch each other on disk:
//   data/sets/<SET>.json      generated. Holds no curated content. Rewritten by every build.
//   data/curated/*.json       hand written. This program only ever reads that folder.
// What a page reads is the merge of both, written as scripts: browsers refuse fetch() on file:// pages, but a <script src="data/..."> tag
// works there and on GitHub Pages alike.
//   data/codex_manifest.js    all cards in one slim list: names, types, tiers and the signals the four channels match on. Read once, when the page opens.
//   data/sets/<SET>.js        the finished dossiers of one set. Read when a card of that set is opened.
//   data/engine_pool.js       the cards as event_ledger_v06_2.js compiles them. Read only when the Sketchpad completes a deck.

function bySet(records) {
  const m = {}; records.forEach(r => { (m[r.set] = m[r.set] || []).push(r); });
  Object.keys(m).forEach(s => m[s].sort((a, b) => (a.number || 9999) - (b.number || 9999) || (a.key < b.key ? -1 : 1)));
  return m;
}
// one card per line, so a re-sync shows up on GitHub as the cards that changed
function setFileText(set, records) {
  return '{"spec":' + JSON.stringify(SPEC) + ',"layer":"generated","set":' + JSON.stringify(set) + ',"count":' + records.length + ',"cards":{\n' + records.map(r => JSON.stringify(r.key) + ":" + JSON.stringify(r)).join(",\n") + "\n}}\n";
}
function jsString(s) { return "'" + s.replace(/\\/g, "\\\\").replace(/'/g, "\\'").split(String.fromCharCode(0x2028)).join("\\u2028").split(String.fromCharCode(0x2029)).join("\\u2029") + "'"; }
// "\u2014" for a long dash: a browser reads a file with nothing but plain letters faster, because a single dash makes it store the whole text with two bytes a letter
function plainLetters(json) { return json.replace(/[^\x00-\x7f]/g, c => "\\u" + ("000" + c.charCodeAt(0).toString(16)).slice(-4)); }
const GENERATED = "Generated by build_codex_signals.js: do not edit, change data/curated instead.";
function setScriptText(set, records) {
  const all = "{\n" + records.map(r => JSON.stringify(r.key) + ":" + JSON.stringify(r)).join(",\n") + "\n}";
  if (all.length > 60000) return "/* Brewer's Codex, set " + set + ", both layers merged. " + GENERATED + " */\n(window.CODEX_SETS=window.CODEX_SETS||{})[" + JSON.stringify(set) + "]=JSON.parse(" + jsString(plainLetters(all)).replace(/\n/g, "\\\n") + ");\n";   // half the reading time. A handful of cards is read at once either way
  return "/* Brewer's Codex, set " + set + ", both layers merged. " + GENERATED + " */\n(window.CODEX_SETS=window.CODEX_SETS||{})[" + JSON.stringify(set) + "]={\n" + records.map(r => JSON.stringify(r.key) + ":" + JSON.stringify(r)).join(",\n").split(String.fromCharCode(0x2028)).join("\\u2028").split(String.fromCharCode(0x2029)).join("\\u2029") + "\n};\n";
}
function laneTitles(codex) {
  const t = {}; engine().ARCHETYPES.forEach(a => { t[a.id] = a.title; }); Object.keys(LANE_TITLES).forEach(k => { t[k] = LANE_TITLES[k]; });
  const used = {}; codex.records.forEach(r => r.telemetry.archetypeLanes.forEach(l => { used[l.laneId] = t[l.laneId] || (n => NO_CREATURE_TYPE.indexOf(n) < 0 ? n + " tribe" : n + " cards")(l.laneId.replace(/^tribal:/, "")); })); return Object.keys(used).sort().reduce((o, k) => { o[k] = used[k]; return o; }, {});
}
function manifestFileText(codex, sourceHash) {
  const sets = bySet(codex.records), m = MATCH.pack(Object.keys(sets).sort().map(s => [s, sets[s]]), { spec: MATCH.SPEC, source: sourceHash || null, lanes: laneTitles(codex) });
  return "/* Brewer's Codex, the slim card directory. Read it with CodexMatch.unpack(CODEX_MANIFEST). " + GENERATED + " */\nvar CODEX_MANIFEST = JSON.parse(" + jsString(plainLetters(JSON.stringify(m))) + ");\nif (typeof module !== \"undefined\" && module.exports) module.exports = CODEX_MANIFEST;\n";
}
// The engine's own compiled cards. Prices and the collection count are left out, and the rules text stays only where the engine reads it: on lands.
const ENGINE_FIELDS = ["name", "face", "sets", "rarity", "cost", "mv", "colors", "pips", "types", "sub", "legendary", "basic", "kw", "ab", "standard", "pt", "ptPrinted", "starPT", "full", "opaqueCount", "opaqueSoft", "adventure", "advUnread", "altcast", "equipMv", "enchant", "addlCost", "extraMv", "changeling", "bargain", "convoke", "entersMinus", "_modes", "pricedModes", "improvise", "waterbend", "dfc"];
function enginePoolText(codex) {
  const rows = codex.pool.map(c => { const o = {}; ENGINE_FIELDS.forEach(k => { if (c[k] !== undefined) o[k] = c[k]; }); if (c.types.indexOf("land") >= 0) o.oracle = c.oracle; return JSON.stringify(o); });
  return "/* Brewer's Codex, the pool as event_ledger_v06_2.js compiles it. " + GENERATED + " */\nvar CODEX_ENGINE_POOL = JSON.parse(" + jsString("[" + rows.join(",\n") + "]").replace(/\n/g, "\\\n") + ");\nif (typeof module !== \"undefined\" && module.exports) module.exports = CODEX_ENGINE_POOL;\n";
}

// Looks for slips in the hand written layer: names that match no card, a card text that changed since, words the spec does not know.
const FLAGS = { survivalRisks: ["dies_to_1dmg_ping", "dies_to_shock_2dmg", "dies_to_bolt_3dmg", "no_innate_protection", "aura_2for1_risk"], combatBlockers: ["chump_blocked_no_evasion", "low_base_power", "defender_cant_attack", "combat_damage_player_gate"],
  tempoLag: ["summoning_sick_tap_delay", "attack_trigger_waits_a_turn", "sorcery_speed_only", "enters_tapped_lag", "once_ever_exhaust_cap", "mana_sink_3plus_tax", "delayed_upkeep_or_end_step"], resourceTaxes: ["requires_creature_host", "requires_pilot_power_N", "requires_discard_fodder", "requires_sac_fodder", "requires_stocked_graveyard", "legendary_duplicate_friction", "amplifies_own_drawback_counters"] };
function checkCurated(codex, overrides) {
  const out = [], names = {}; codex.records.forEach(r => { names[r.name] = r; });
  codex.merge.orphans.forEach(o => out.push({ level: "error", file: o.file, key: o.key, text: "matches no card in the pool. Its entry was kept but not used." }));
  codex.merge.stale.forEach(o => out.push({ level: "warning", file: o.file, key: o.key, text: "the printed text changed after this was written. Check it, then update oracleHash." }));
  collectOverrides(overrides).forEach(x => {
    const rec = codex.byKey.get(x.key) || (x.ov.name && codex.byKey.get("name:" + x.ov.name)), say = (level, text) => out.push({ level: level, file: x.file, key: x.key, text: text });
    if (!rec) return;
    if (x.ov.name && x.ov.name !== rec.name) say("error", "is called " + rec.name + " in the pool, not " + x.ov.name + ".");
    const P = x.ov.partners || {}; ["pin", "avoid"].forEach(k => (P[k] || []).forEach(p => { if (!names[p.name]) say("error", k + " names " + p.name + ", which is not in the pool."); if (k === "pin" && CHANNELS.indexOf(p.channel) < 0) say("error", "pin for " + p.name + " has no valid channel."); }));
    ((x.ov.telemetry || {}).archetypeLanes || []).forEach(l => { if (l.seat && SEAT_RANK[l.seat] === undefined) say("error", "unknown seat " + l.seat + "."); if (l.seat === "hero" && rec.telemetry.ceilingTier <= 1) say("error", "asks for the hero seat with ceilingTier " + rec.telemetry.ceilingTier + ". The build refused it."); });
    Object.keys(x.ov.bottlenecks || {}).forEach(b => (x.ov.bottlenecks[b] || []).forEach(i => { if (b !== "extraHazards" && (!FLAGS[b] || (FLAGS[b].indexOf(i.flag) < 0 && !/^requires_(pilot_power|station_charge)_\d+$/.test(i.flag)))) say("warning", "bottleneck flag " + b + "." + i.flag + " is not in the spec."); }));
  });
  return out;
}

// The public surface, the same in Node, in a page and in Apps Script.
const API = { SPEC: SPEC, compileCodex: compileCodex, findCardPartners: findCardPartners, mergeCurated: mergeCurated, finalizeSeats: finalizeSeats, checkCurated: checkCurated, setFileText: setFileText, setScriptText: setScriptText, manifestFileText: manifestFileText, enginePoolText: enginePoolText,
  parseCSV: parseCSV, hash: hash, slug: slug, CHANNELS: CHANNELS, SEATS: Object.keys(SEAT_RANK), LANE_TITLES: LANE_TITLES, FLAGS: FLAGS, LIST_ID: LIST_ID, laneTitles: laneTitles };

if (IS_NODE) {
  const fs = require("fs"), path = require("path"), clock = () => Number(process.hrtime.bigint()) / 1e6;
  const at = p => path.join(__dirname, p);
  // price, popularity and the collection count play no part here and have no business in a public repository, so they are dropped on the way in
  const PRIVATE = ["USD", "Popularity Rank", "Owned"], cell = s => /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  API.cleanSource = function (text) {
    const head = parseCSV(text.slice(0, text.search(/[\r\n]/) < 0 ? text.length : text.search(/[\r\n]/)))[0] || []; if (!head.some(h => PRIVATE.indexOf(h) >= 0)) return text;
    const rows = parseCSV(text), keep = rows[0].map((h, i) => i).filter(i => PRIVATE.indexOf(rows[0][i]) < 0); return rows.map(r => keep.map(i => cell(r[i] || "")).join(",")).join("\n") + "\n";
  };
  // cards and abilities as CSV text, the curated files in merge order, and the collector numbers
  API.readInputs = function (o) {
    o = o || {}; const dir = at("data/curated"), num = at("data/collector_numbers.json");
    const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => /\.json$/.test(f)).sort((a, b) => (a === "seed_overrides.json" ? -1 : b === "seed_overrides.json" ? 1 : a < b ? -1 : 1)) : [];
    return { cards: API.cleanSource(fs.readFileSync(o.cards || at("data/source/standard_cards.csv"), "utf8")), abilities: fs.readFileSync(o.abilities || at("data/source/card_abilities.csv"), "utf8"), overrides: o.overrides || files.map(f => ({ file: f, data: JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) })), numbers: fs.existsSync(num) ? JSON.parse(fs.readFileSync(num, "utf8")).sets : undefined };
  };
  // Two hints for Node, good for about a sixth of the time and for nothing else: each text pattern is compiled once, straight to machine code, and the long functions, which run only a few
  // thousand times in a build, are left alone by the optimizing compiler. Afterwards it may have them again, because a list of partners runs long enough to be worth it.
  const pace = build => { try { const v8 = require("v8"); v8.setFlagsFromString("--no-regexp-tier-up"); v8.setFlagsFromString("--max-optimized-bytecode-size=" + (build ? 500 : 61440)); } catch (e) { /* the result is the same without them */ } };
  API.build = function (o) {
    pace(true);
    try {
      const inp = API.readInputs(o), t0 = clock(), codex = compileCodex(parseCSV(inp.cards), parseCSV(inp.abilities), { now: clock, numbers: inp.numbers, overrides: inp.overrides });
      codex.timing.withCsvMs = clock() - t0; codex.sourceHash = hash(inp.cards) + "-" + hash(inp.abilities); codex.problems = checkCurated(codex, inp.overrides); codex.inputs = inp;
      return codex;
    } finally { pace(false); }
  };
  // data/sets/<SET>.json gets the automatic version of every card, so nothing hand written can leak into the generated layer. data/sets/<SET>.js is the merge
  API.writeFiles = function (codex, outDir) {
    const dir = outDir || at("data"), auto = bySet(codex.records.map(r => codex.generated.get(r.key) || r)), merged = bySet(codex.records), made = [], put = (name, text) => { const f = path.join(dir, name), same = fs.existsSync(f) && fs.readFileSync(f, "utf8") === text; if (!same) { fs.writeFileSync(f, text); made.changed.push(f); } made.push(f); };
    made.changed = [];
    fs.mkdirSync(path.join(dir, "sets"), { recursive: true });
    Object.keys(auto).sort().forEach(s => { put(path.join("sets", s + ".json"), setFileText(s, auto[s])); put(path.join("sets", s + ".js"), setScriptText(s, merged[s])); });
    put("codex_manifest.js", manifestFileText(codex, codex.sourceHash)); put("engine_pool.js", enginePoolText(codex));
    // leftovers of earlier builds: sets that rotated out, and the one-file index of Milestone C1
    fs.readdirSync(path.join(dir, "sets")).forEach(f => { if (/^[A-Z0-9]+\.js(on)?$/.test(f) && !auto[f.split(".")[0]]) fs.unlinkSync(path.join(dir, "sets", f)); }); if (fs.existsSync(path.join(dir, "codex_index.js"))) fs.unlinkSync(path.join(dir, "codex_index.js"));
    return made;
  };
  if (require.main === module) {
    const argv = process.argv.slice(2), opt = n => { const i = argv.indexOf("--" + n); return i < 0 ? undefined : argv[i + 1]; }, flag = n => argv.indexOf("--" + n) >= 0;
    const codex = API.build({ cards: opt("cards"), abilities: opt("abilities") }), find = q => codex.byKey.get(q) || codex.byKey.get("name:" + q) || codex.records.find(r => r.name.toLowerCase().indexOf(String(q).toLowerCase()) === 0) || codex.records.find(r => r.name.toLowerCase().indexOf(String(q).toLowerCase()) >= 0);
    process.stdout.on("error", e => { if (e.code === "EPIPE") process.exit(0); throw e; });   // "... | head" closes the pipe early, and that is fine
    const say = s => process.stdout.write(s + "\n"), need = q => { const r = find(q); if (!r) { say("No card matches \"" + q + "\"."); process.exit(1); } return r; };
    if (flag("partners")) {
      const r = need(opt("partners")), P = findCardPartners(r, codex.records, { giantKillerRarity: flag("low-rarity"), colors: opt("colors"), limit: +opt("limit") || 8 });
      say(r.name + "  " + r.cost + "  ceiling tier " + r.telemetry.ceilingTier);
      CHANNELS.forEach(c => { say("\n" + c); P.channels[c].partners.forEach(p => say("  " + String(p.score).padStart(2) + "  " + p.name + " (" + p.set + ", " + p.rarity + ")" + (p.curated ? " [curated]" : "") + "\n        " + p.reason + (p.rules ? "  [" + p.rules.join(", ") + "]" : ""))); (P.channels[c].spotlight || []).forEach(p => say("   *  " + p.name + " (" + p.set + ", " + p.rarity + ")  " + p.reason)); });
      say("\nnear-miss traps"); P.traps.forEach(t => say("   -  " + t.name + ": " + t.title + ". " + t.explanation));
    } else if (flag("card")) say(JSON.stringify(need(opt("card")), null, 2));
    else if (flag("new-override")) { const r = need(opt("new-override")); say(JSON.stringify({ [r.key]: { name: r.name, oracleHash: hash(r.oracle), telemetry: {}, clauses: [], bottlenecks: {}, techAndTraps: [], signals: {}, partners: { pin: [], avoid: [] } } }, null, 2)); }
    else {
      const made = flag("check") ? [] : API.writeFiles(codex);
      if (!flag("check") && opt("cards")) fs.writeFileSync(at("data/source/standard_cards.csv"), codex.inputs.cards);
      if (!flag("check") && opt("abilities")) fs.writeFileSync(at("data/source/card_abilities.csv"), codex.inputs.abilities);
      say("Compiled " + codex.records.length + " cards in " + codex.timing.withCsvMs.toFixed(0) + " ms. Curated cards merged: " + codex.merge.cards.length + "." + (made.length ? " " + made.length + " generated files, " + (made.changed.length || "none") + " of them changed." : " Nothing written (--check)."));
      codex.problems.forEach(p => say((p.level === "error" ? "ERROR   " : "check   ") + p.file + "  " + p.key + "  " + p.text));
    }
  }
  module.exports = API;
}
root.CodexSignals = API;
})(typeof globalThis !== "undefined" ? globalThis : this);
