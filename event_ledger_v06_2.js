/* =====================================================================
 * EVENT LEDGER  -  spec v0.6.2-magnets  (Milestone 8, frozen)
 * Plain JavaScript, no dependencies. Runs in Node, a browser or Apps Script.
 *
 *   1-10   v0.2 engine: unifier, 30 hand-compiled cards, graph, sandbox, lift
 *   11     compilePool(): Card_Abilities rows -> Event Ledger JSON
 *   12     pool prices on the compiled pool, sub-pool refit
 *   13     intrinsic quality with the four v0.3 calibrations
 *   14     needs and supplies: the fast deck-level graph
 *   15     MOOD_PACKS and the intensity dial
 *   16     buildLedgerDeck(): 60-card prototype builder
 *   17     sandbox lift for the deck core, marginal 3rd-card rule
 *   18     runMilestone3(): validation run
 *
 * Node:  node event_ledger_v06_2.js pool_raw.json abil_raw.json
 *        (the two files are the Standard_Cards and Card_Abilities tabs as
 *         { "values": [[header...], [row...], ...] })
 * Scoring reads card physics only. USD is used solely by the optional
 * maxPrice budget filter; Popularity Rank is never read.
 * ===================================================================== */
"use strict";

/* ================================================================== */
/* 1. UNIFIER                                                          */
/* ================================================================== */
// Result: "match" | "cond" | "near" | "no".
// Structural (a mismatch is "no"): event family, zones, direction, counter
//   kind, card types, subtypes, self / other.
// Qualifiers (exactly one mismatch is a near-miss): token, ctrl, numeric
//   bounds (powerMin, powerMax, toughnessMax, mvMin, mvMax, ptSumMax), cause,
//   by, who, cost, and ability kind.

function known(v) { return v !== undefined && v !== "?"; }
function asList(v) { return Array.isArray(v) ? v : [v]; }

var NUMERIC_BOUNDS = [
  ["powerMin", "power", 1], ["powerMax", "power", -1], ["toughnessMax", "toughness", -1],
  ["mvMin", "mv", 1], ["mvMax", "mv", -1], ["ptSumMax", "ptSum", -1]];

function fitObj(pat, obj, ctx, out) {
  if (!pat) return;
  if (!obj) { out.unk.push("obj"); return; }
  if (pat.anyOf) {
    var best = null;
    for (var i = 0; i < pat.anyOf.length; i++) {
      var merged = {}, k;
      for (k in pat) if (k !== "anyOf") merged[k] = pat[k];
      for (k in pat.anyOf[i]) merged[k] = pat.anyOf[i][k];
      var trial = { hard: false, miss: [], unk: [] };
      fitObj(merged, obj, ctx, trial);
      var score = trial.hard ? 99 : trial.miss.length * 10 + trial.unk.length;
      if (best === null || score < best.score) best = { score: score, t: trial };
    }
    if (best.t.hard) out.hard = true;
    out.miss = out.miss.concat(best.t.miss);
    out.unk = out.unk.concat(best.t.unk);
    return;
  }
  if (pat.types) {
    if (!known(obj.types)) out.unk.push("obj.types");
    else if (!pat.types.some(function (t) { return obj.types.indexOf(t) >= 0; })) out.hard = true;
  }
  if (pat.notTypes) {
    if (!known(obj.types)) out.unk.push("obj.types");
    else if (pat.notTypes.some(function (t) { return obj.types.indexOf(t) >= 0; })) out.hard = true;
  }
  if (pat.sub) {
    if (!known(obj.sub)) out.unk.push("obj.sub");
    else if (!pat.sub.some(function (t) { return obj.sub.indexOf(t) >= 0; })) out.hard = true;
  }
  if (pat.notSub) {
    if (!known(obj.sub)) out.unk.push("obj.sub");
    else if (pat.notSub.some(function (t) { return obj.sub.indexOf(t) >= 0; })) out.hard = true;
  }
  if (pat.self && obj.card !== ctx.owner) out.hard = true;
  if (pat.other && obj.card === ctx.owner) out.hard = true;
  ["token", "ctrl"].forEach(function (q) {
    if (pat[q] === undefined) return;
    if (!known(obj[q])) out.unk.push("obj." + q);
    else if (obj[q] !== pat[q]) out.miss.push("obj." + q);
  });
  // v0.4: keyword qualifiers ("creature with flying"). A missing keyword is a near-miss, not a structural mismatch.
  if (pat.kw) {
    if (!known(obj.kw)) out.unk.push("obj.kw");
    else if (!pat.kw.every(function (k) { return obj.kw.indexOf(k) >= 0; })) out.miss.push("obj.kw");
  }
  if (pat.notKw) {
    if (!known(obj.kw)) out.unk.push("obj.kw");
    else if (pat.notKw.some(function (k) { return obj.kw.indexOf(k) >= 0; })) out.miss.push("obj.kw");
  }
  NUMERIC_BOUNDS.forEach(function (b) {
    if (pat[b[0]] === undefined) return;
    var v = b[1] === "ptSum" ? (known(obj.power) && known(obj.toughness) ? obj.power + obj.toughness : undefined) : obj[b[1]];
    if (!known(v)) out.unk.push("obj." + b[0]);
    else if ((b[2] === 1 && v < pat[b[0]]) || (b[2] === -1 && v > pat[b[0]])) out.miss.push("obj." + b[0]);
  });
}

var STRUCT_FIELDS = ["from", "to", "dir", "kind"];
var QUAL_FIELDS = ["cause", "by", "who", "cost", "forMana"];   // v0.5: "tap a creature for mana"

function verdict(out) {
  if (out.hard) return { r: "no", why: "structural mismatch" };
  if (out.miss.length === 0 && out.unk.length === 0) return { r: "match", why: "" };
  if (out.miss.length === 0) return { r: "cond", why: "depends on " + out.unk.join(", ") };
  if (out.miss.length === 1) return { r: "near", why: out.miss[0] };
  return { r: "no", why: "several qualifiers fail: " + out.miss.join(", ") };
}

// ctx.owner: card that owns the listener. ctx.overlap: true when `ev` is itself
// a pattern (pattern-to-pattern overlap), so "any" on either side overlaps.
function fit(listener, ev, ctx) {
  ctx = ctx || {};
  if (listener.e !== ev.e) return { r: "no", why: "different event family" };
  var out = { hard: false, miss: [], unk: [] };
  STRUCT_FIELDS.forEach(function (f) {
    if (listener[f] === undefined || listener[f] === "any") return;
    if (ctx.overlap && ev[f] === "any") return;
    if (!known(ev[f])) out.unk.push(f);
    else if (asList(listener[f]).indexOf(ev[f]) < 0) out.hard = true;
  });
  QUAL_FIELDS.forEach(function (f) {
    if (listener[f] === undefined) return;
    var v = ev[f];
    if (f === "cost" && v === undefined) v = false;
    if (ctx.overlap && v === undefined) return;
    if (!known(v)) out.unk.push(f);
    else if (asList(listener[f]).indexOf(v) < 0) out.miss.push(f);
  });
  fitObj(listener.obj, ev.obj, ctx, out);
  return verdict(out);
}

function fitDemand(demand, supply, ctx) {
  if (demand.zone !== supply.zone) return { r: "no", why: "different zone" };
  var out = { hard: false, miss: [], unk: [] };
  fitObj(demand.obj, supply.obj, ctx || {}, out);
  return verdict(out);
}

// A repeat modifier applies to ABILITIES. v0.2 fix: the ability's listener is
// turned into a representative event by expanding { self: true } into the
// owning card's real object, and "any" overlaps on both sides.
// ctx.owner = card with the modifier, ctx.abilityOwner = card with the ability.
function modifierApplies(mod, ability, ctx) {
  ctx = ctx || {};
  var asEvent = {}, k;
  for (k in ability.on) asEvent[k] = ability.on[k];
  if (ability.on.obj && ability.on.obj.self) {
    if (!ctx.abilityOwner) return { r: "cond", why: "ability owner not given" };
    asEvent.obj = selfObj(ctx.abilityOwner);
  }
  var overlap = fit(mod.on, asEvent, { owner: ctx.owner, overlap: true });
  if (overlap.r === "no") return overlap;
  if (ability.kind !== mod.appliesTo) return { r: "near", why: "kind" };
  return overlap.r === "near" ? overlap : { r: overlap.r, why: overlap.why };
}

function bind(ev, binding) {
  var out = {}, k;
  for (k in ev) out[k] = ev[k];
  if (typeof ev.obj === "string") out.obj = binding[ev.obj] || { types: "?", sub: "?", token: "?", ctrl: "?" };
  else if (ev.obj && typeof ev.obj.ctrl === "string" && ev.obj.ctrl.charAt(0) === "$") {
    out.obj = {};
    for (k in ev.obj) out.obj[k] = ev.obj[k];
    out.obj.ctrl = binding[ev.obj.ctrl] || "?";
  }
  return out;
}

/* ================================================================== */
/* 2. VOCABULARY SHORTHANDS                                            */
/* ================================================================== */

function move(from, to, obj, cause, extra) {
  var e = { e: "move", from: from, to: to, obj: obj };
  if (cause) e.cause = cause;
  for (var k in (extra || {})) e[k] = extra[k];
  return e;
}
var BF = "battlefield", GY = "graveyard", HAND = "hand", LIB = "library",
    STACK = "stack", EXILE = "exile", NOWHERE = "nowhere";
var PERMANENT_TYPES = ["creature", "artifact", "enchantment", "land", "planeswalker", "battle"];

function token(name, types, sub, ctrl, pt, kw) {
  return { card: name, types: types, sub: sub || [], token: true, ctrl: ctrl || "you",
           power: pt ? pt[0] : 0, toughness: pt ? pt[1] : 0, mv: 0, kw: kw || [] };
}
var DRAW = function () { return move(LIB, HAND, { types: "?" }, "draw", { by: "you" }); };

/* ================================================================== */
/* 3. POOL SNAPSHOT                                                    */
/* ================================================================== */
// Produced by pool_prices.js from the Standard_Cards table (card physics
// columns only; USD and popularity are never read). Replaced whenever the
// pool or the sub-pool filter changes.
var SNAP = {
 "builtFrom": "Standard_Cards",
 "rowsUsed": 4758,
 "rowsInTable": 5720,
 "vanillaCreatures": 55,
 "creatureFit": {
  "n": 2847,
  "nCommonsUncommons": 1958,
  "counts": {
   "intercept": 2847,
   "power": 2768,
   "toughness": 2834,
   "flying": 443,
   "trample": 165,
   "lifelink": 87,
   "haste": 101,
   "vigilance": 175,
   "deathtouch": 90,
   "first strike": 37,
   "double strike": 24,
   "flash": 102,
   "reach": 134,
   "menace": 104,
   "ward": 79,
   "hexproof": 4,
   "defender": 26,
   "prowess": 32,
   "indestructible": 10,
   "cardsDrawn": 372,
   "damage": 117,
   "destroy": 23,
   "tokenStats": 235,
   "counters": 459,
   "lifeGain": 158,
   "drain": 102,
   "oppDiscard": 24,
   "otherWords": 2792
  },
  "rates": {
   "intercept": 0.76,
   "power": 0.445,
   "toughness": 0.381,
   "flying": 0.51,
   "trample": -0.204,
   "lifelink": 0.06,
   "haste": 0.054,
   "vigilance": -0.017,
   "deathtouch": 0.005,
   "first strike": -0.007,
   "double strike": 1.003,
   "flash": 0.124,
   "reach": 0.151,
   "menace": -0.045,
   "ward": -0.101,
   "hexproof": 0.569,
   "defender": -0.888,
   "prowess": 0.113,
   "indestructible": 0.316,
   "cardsDrawn": 0.023,
   "damage": 0.028,
   "destroy": 0.637,
   "tokenStats": 0.106,
   "counters": 0.173,
   "lifeGain": 0.053,
   "drain": -0.009,
   "oppDiscard": 0.719,
   "otherWords": 0.036
  },
  "ratesCommonsUncommons": {
   "intercept": 0.289,
   "power": 0.522,
   "toughness": 0.444,
   "flying": 0.669,
   "trample": -0.111,
   "lifelink": 0.089,
   "haste": 0.001,
   "vigilance": -0.013,
   "deathtouch": 0.14,
   "first strike": 0.005,
   "double strike": 1.003,
   "flash": 0.099,
   "reach": 0.046,
   "menace": 0.09,
   "ward": -0.046,
   "hexproof": 0.606,
   "defender": -0.816,
   "prowess": 0.185,
   "indestructible": 0.316,
   "cardsDrawn": 0.077,
   "damage": 0.029,
   "destroy": 0.622,
   "tokenStats": 0.173,
   "counters": 0.152,
   "lifeGain": 0.031,
   "drain": -0.015,
   "oppDiscard": 0.738,
   "otherWords": 0.095
  },
  "r2": 0.643,
  "fitMs": {
   "full": 0.627,
   "subPool": 0.441
  }
 },
 "spellFit": {
  "n": 1075,
  "nCommonsUncommons": 884,
  "counts": {
   "intercept": 1075,
   "cardsDrawn": 171,
   "damage": 129,
   "destroy": 120,
   "sweeper": 17,
   "counterSpell": 51,
   "tokenStats": 79,
   "counters": 69,
   "lifeGain": 57,
   "drain": 30,
   "oppDiscard": 23,
   "instantSpeed": 582,
   "otherWords": 1075
  },
  "rates": {
   "intercept": 3.048,
   "cardsDrawn": 0.233,
   "damage": 0.061,
   "destroy": 0.24,
   "sweeper": 1.73,
   "counterSpell": 0.041,
   "tokenStats": 0.161,
   "counters": -0.201,
   "lifeGain": 0.077,
   "drain": -0.013,
   "oppDiscard": -0.378,
   "instantSpeed": -0.718,
   "otherWords": 0.033
  },
  "ratesCommonsUncommons": {
   "intercept": 2.742,
   "cardsDrawn": 0.294,
   "damage": 0.103,
   "destroy": 0.365,
   "sweeper": 1.73,
   "counterSpell": 0.178,
   "tokenStats": 0.219,
   "counters": -0.152,
   "lifeGain": 0,
   "drain": 0.077,
   "oppDiscard": -0.045,
   "instantSpeed": -0.38,
   "otherWords": -0.048
  },
  "r2": 0.119,
  "fitMs": {
   "full": 0.067,
   "subPool": 0.057
  }
 },
 "exemplars": {
  "card": {
   "n": 1,
   "mana": 3,
   "units": 2,
   "cards": [
    "Quick Study"
   ],
   "rate": 1.5
  },
  "damage": {
   "n": 7,
   "mana": 15,
   "units": 25,
   "cards": [
    "Boltwave",
    "Lightning Strike",
    "Shock",
    "Scorching Shot",
    "Sear",
    "Bombard",
    "Flame Lash"
   ],
   "rate": 0.6
  },
  "destroy": {
   "n": 5,
   "mana": 15,
   "units": 5,
   "cards": [
    "Murder",
    "Hero's Downfall",
    "Fell",
    "Bilbo's Deadly Slice",
    "Wander Off"
   ],
   "rate": 3
  },
  "counter": {
   "n": 1,
   "mana": 3,
   "units": 1,
   "cards": [
    "Cancel"
   ],
   "rate": 3
  },
  "counterNarrow": {
   "n": 2,
   "mana": 4,
   "units": 2,
   "cards": [
    "Negate",
    "Essence Scatter"
   ],
   "rate": 2
  },
  "sweeper": {
   "n": 1,
   "mana": 4,
   "units": 1,
   "cards": [
    "Day of Judgment"
   ],
   "rate": 4
  },
  "pumpStat": {
   "n": 2,
   "mana": 3,
   "units": 14,
   "cards": [
    "Giant Growth",
    "Titanic Growth"
   ],
   "rate": 0.214
  }
 },
 "bodyCurve": {
  "1": {
   "n": 190,
   "p50": [
    1,
    1
   ],
   "p75": [
    1,
    2
   ]
  },
  "2": {
   "n": 734,
   "p50": [
    2,
    2
   ],
   "p75": [
    2,
    2
   ]
  },
  "3": {
   "n": 775,
   "p50": [
    2,
    3
   ],
   "p75": [
    3,
    3
   ]
  },
  "4": {
   "n": 544,
   "p50": [
    3,
    3.5
   ],
   "p75": [
    4,
    4
   ]
  },
  "5": {
   "n": 337,
   "p50": [
    4,
    4
   ],
   "p75": [
    5,
    5
   ]
  },
  "6": {
   "n": 180,
   "p50": [
    5,
    5
   ],
   "p75": [
    6,
    6
   ]
  }
 },
 "meanMvOfCardsMv3OrLess": 2.25,
 "medianRemovalSpellMv": 3,
 "removalSpells": 120
};

function buildPrices(snap, useCommonsUncommons) {
  var c = useCommonsUncommons ? snap.creatureFit.ratesCommonsUncommons : snap.creatureFit.rates, kw = {}, k;
  ["flying", "trample", "lifelink", "haste", "vigilance", "deathtouch", "first strike", "double strike",
   "flash", "reach", "menace", "ward", "hexproof", "defender", "prowess", "indestructible"].forEach(function (name) {
    kw[name] = name === "defender" ? c[name] : Math.max(0, c[name]);   // noisy negatives are clamped to zero
  });
  var ex = snap.exemplars;
  return {
    w0: c.intercept, power: c.power, toughness: c.toughness, kw: kw,
    card: ex.card.rate, damage: ex.damage.rate, destroy: ex.destroy.rate, counter: ex.counter.rate,
    counterNarrow: ex.counterNarrow.rate, sweeper: ex.sweeper.rate, pumpStat: ex.pumpStat.rate,
    life: Math.max(0, c.lifeGain), oppDiscard: Math.max(0, c.oppDiscard),
    plusCounter: c.power + c.toughness,                 // a +1/+1 counter is one power and one toughness
    freeSpell: snap.meanMvOfCardsMv3OrLess,             // discover 3: an average card of mana value 3 or less
    landRatio: 24 / 60,
    clock: baselineClock(snap.bodyCurve)
  };
}
var PRICE = SNAP ? buildPrices(SNAP, false) : null;

function bodyValue(P, power, toughness, kw) {
  var v = P.power * power + P.toughness * toughness;
  (kw || []).forEach(function (k) { v += P.kw[k] || 0; });
  return v;
}

/* ================================================================== */
/* 4. THE 30 HAND-COMPILED CARDS (spec v0.2)                           */
/* ================================================================== */
// delta is now structured and executable:
//   { cur: "token",   n, obj }                       create n tokens described by obj
//   { cur: "cards",   n, who }                       draw n; who: "opp" means the opponent loses n cards
//   { cur: "damage",  n }                            the opponent loses n life outside combat
//   { cur: "life",    n }                            you gain (or, negative, lose) n life
//   { cur: "counters", op: "add" | "mul", n, kind, on: "self" | "target" }
//   { cur: "pt",      n: [p, t], on, until: "eot" }
//   { cur: "removal", mode: "destroy" | "damage" | "fight" | "sweep" | "counter", n }
//   { cur: "protection" | "evasion", kw, until }
//   { cur: "freeSpell", mvMax }
// n is a number, { ref: "damage_dealt" | "cards_discarded" | "target1.power" |
// "topdeck_hit_prob" }, or for an optional cost upgrade
// { base, ifPaid, n, bonus: [...], exileInstead }.
// target.defaultCtrl says whose permanent an automated builder should assume.

var CARDS = {};
function card(c) { CARDS[c.name] = c; return c; }
var CREATURE_YOU = { types: ["creature"], ctrl: "you" };
var INSECT = token("Insect token", ["creature"], ["Insect"], "you", [1, 1], ["flying"]);
var SOLDIER = token("Soldier token", ["creature"], ["Soldier"], "you", [1, 1]);
var DRAKE = token("Drake token", ["creature"], ["Drake"], "you", [2, 2], ["flying"]);
var MAP_YOURS = token("Map token", ["artifact"], ["Map"], "you");
var MAP_THEIRS = token("Map token", ["artifact"], ["Map"], "opp");

card({ name: "Infestation Sage", set: "FDN", cost: "{B}", mv: 1, types: ["creature"], sub: ["Elf", "Warlock"], pt: [1, 1],
  ab: [{ id: "dies", kind: "trigger", on: move(BF, GY, { self: true }),
    do: [{ emits: move(NOWHERE, BF, INSECT, "put"), delta: { cur: "token", n: 1, obj: INSECT } }] }] });

card({ name: "Vampire Gourmand", set: "FDN", cost: "{1}{B}", mv: 2, types: ["creature"], sub: ["Vampire"], pt: [2, 2],
  ab: [{ id: "attack", kind: "trigger", on: { e: "attack", obj: { self: true } },
    cost: [{ optional: true,
             demand: { zone: BF, n: 1, obj: { types: ["creature"], ctrl: "you", other: true } },
             emits: move(BF, GY, "$paid", "sacrifice", { cost: true }) }],
    do: [{ emits: DRAW(), delta: { cur: "cards", n: 1 } },
         { delta: { cur: "evasion", kw: "unblockable", on: "self", until: "eot" } }] }] });

card({ name: "Vengeful Bloodwitch", set: "FDN", cost: "{1}{B}", mv: 2, types: ["creature"], sub: ["Vampire", "Warlock"], pt: [1, 1],
  ab: [{ id: "drain", kind: "trigger", on: move(BF, GY, CREATURE_YOU),
    do: [{ emits: { e: "life", dir: "lose", who: "opp" }, delta: { cur: "damage", n: 1 } },
         { emits: { e: "life", dir: "gain", who: "you" }, delta: { cur: "life", n: 1 } }] }] });

card({ name: "Healer's Hawk", set: "FDN", cost: "{W}", mv: 1, types: ["creature"], sub: ["Bird"], pt: [1, 1], kw: ["flying", "lifelink"],
  ab: [{ id: "lifelink", kind: "static", on: { e: "damage", obj: { self: true } },
    do: [{ emits: { e: "life", dir: "gain", who: "you" }, delta: { cur: "life", n: { ref: "damage_dealt" } } }] }] });

card({ name: "Ajani's Pridemate", set: "FDN", cost: "{1}{W}", mv: 2, types: ["creature"], sub: ["Cat", "Soldier"], pt: [2, 2],
  ab: [{ id: "grow", kind: "trigger", on: { e: "life", dir: "gain", who: "you" },
    do: [{ emits: { e: "counter", dir: "add", kind: "+1/+1", obj: "$self" },
           delta: { cur: "counters", op: "add", n: 1, kind: "+1/+1", on: "self" } }] }] });

card({ name: "Marauding Blight-Priest", set: "FDN", cost: "{2}{B}", mv: 3, types: ["creature"], sub: ["Vampire", "Cleric"], pt: [3, 2],
  ab: [{ id: "drain", kind: "trigger", on: { e: "life", dir: "gain", who: "you" },
    do: [{ emits: { e: "life", dir: "lose", who: "opp" }, delta: { cur: "damage", n: 1 } }] }] });

card({ name: "Traveling Chocobo", set: "FIN", cost: "{2}{G}", mv: 3, types: ["creature"], sub: ["Bird"], pt: [3, 2],
  ab: [{ id: "topdeck", kind: "static",
         permission: { play: { types: ["land"] }, cast: { sub: ["Bird"] }, from: LIB },
         do: [{ delta: { cur: "cards", n: { ref: "topdeck_hit_prob" }, per: "turn" } }] },
       { id: "repeat", kind: "modifier", mode: "repeat", extra: 1, appliesTo: "trigger",
         scope: { sourceIsPermanent: true, ctrl: "you" },
         on: move("any", BF, { anyOf: [{ types: ["land"] }, { sub: ["Bird"] }], ctrl: "you" }) }] });

card({ name: "Mossborn Hydra", set: "FDN", cost: "{2}{G}", mv: 3, types: ["creature"], sub: ["Elemental", "Hydra"], pt: [0, 0], kw: ["trample"],
  ab: [{ id: "entersWith", kind: "replacement", on: move("any", BF, { self: true }),
         do: [{ emits: { e: "counter", dir: "add", kind: "+1/+1", obj: "$self" },
                delta: { cur: "counters", op: "add", n: 1, kind: "+1/+1", on: "self" } }] },
       { id: "landfall", kind: "trigger", on: move("any", BF, { types: ["land"], ctrl: "you" }),
         do: [{ emits: { e: "counter", dir: "add", kind: "+1/+1", obj: "$self" },
                delta: { cur: "counters", op: "mul", n: 2, kind: "+1/+1", on: "self" } }] }] });

card({ name: "Doubling Season", set: "FDN", cost: "{4}{G}", mv: 5, types: ["enchantment"], sub: [],
  ab: [{ id: "tokens", kind: "replacement", mode: "scale", factor: 2, on: move(NOWHERE, BF, { token: true, ctrl: "you" }) },
       { id: "counters", kind: "replacement", mode: "scale", factor: 2,
         on: { e: "counter", dir: "add", obj: { types: PERMANENT_TYPES, ctrl: "you" }, cost: false } }] });

card({ name: "Drake Hatcher", set: "FDN", cost: "{1}{U}", mv: 2, types: ["creature"], sub: ["Human", "Wizard"], pt: [1, 3], kw: ["vigilance", "prowess"],
  ab: [{ id: "prowess", kind: "trigger", on: move("any", STACK, { notTypes: ["creature"] }, "cast", { by: "you" }),
         do: [{ delta: { cur: "pt", n: [1, 1], on: "self", until: "eot" } }] },
       { id: "incubate", kind: "trigger", on: { e: "damage", obj: { self: true }, to: "player", combat: true },
         do: [{ emits: { e: "counter", dir: "add", kind: "incubation", obj: "$self" },
                delta: { cur: "counters", op: "add", n: { ref: "damage_dealt" }, kind: "incubation", on: "self" } }] },
       { id: "hatch", kind: "activated",
         cost: [{ demand: { zone: "counters", n: 3, obj: { kind: "incubation", self: true } },
                  emits: { e: "counter", dir: "remove", kind: "incubation", obj: "$self", cost: true } }],
         do: [{ emits: move(NOWHERE, BF, DRAKE, "put"), delta: { cur: "token", n: 1, obj: DRAKE } }] }] });

card({ name: "Giant Growth", set: "FDN", cost: "{G}", mv: 1, types: ["instant"], sub: [],
  ab: [{ id: "pump", kind: "spell",
    do: [{ target: { zone: BF, obj: { types: ["creature"] }, defaultCtrl: "you" },
           emits: { e: "target", obj: "$target", by: "you" },
           delta: { cur: "pt", n: [3, 3], on: "target", until: "eot" } }] }] });

card({ name: "Swiftblade Vindicator", set: "FDN", cost: "{R}{W}", mv: 2, types: ["creature"], sub: ["Human", "Soldier"], pt: [1, 1],
  kw: ["double strike", "vigilance", "trample"],
  ab: [{ id: "doubleStrike", kind: "static", mode: "scale", factor: 2, on: { e: "damage", obj: { self: true }, combat: true } }] });

card({ name: "Thrill of Possibility", set: "FDN", cost: "{1}{R}", mv: 2, types: ["instant"], sub: [],
  ab: [{ id: "loot", kind: "spell",
    cost: [{ demand: { zone: HAND, n: 1, obj: {} }, emits: move(HAND, GY, "$paid", "discard", { cost: true, by: "you" }) }],
    do: [{ emits: DRAW(), delta: { cur: "cards", n: 2 } }] }] });

card({ name: "Magmakin Artillerist", set: "DFT", cost: "{2}{R}", mv: 3, types: ["creature"], sub: ["Elemental", "Pirate"], pt: [1, 4],
  ab: [{ id: "discardPing", kind: "trigger", on: move(HAND, GY, {}, "discard", { by: "you" }),
         do: [{ emits: { e: "life", dir: "lose", who: "opp" }, delta: { cur: "damage", n: { ref: "cards_discarded" } } }] },
       { id: "cycling", kind: "activated", zone: HAND,
         cost: [{ mana: "{1}{R}" },
                { demand: { zone: HAND, n: 1, obj: { self: true } }, emits: move(HAND, GY, "$self", "discard", { cost: true, by: "you" }) }],
         do: [{ emits: DRAW(), delta: { cur: "cards", n: 1 } }] },
       { id: "cyclePing", kind: "trigger", zone: "any", on: { e: "cycle", obj: { self: true } },
         do: [{ emits: { e: "life", dir: "lose", who: "opp" }, delta: { cur: "damage", n: 1 } }] }] });

card({ name: "Zombify", set: "FDN", cost: "{3}{B}", mv: 4, types: ["sorcery"], sub: [],
  ab: [{ id: "reanimate", kind: "spell",
    do: [{ target: { zone: GY, obj: { types: ["creature"], token: false, ctrl: "you" } },
           emits: move(GY, BF, "$target", "put") }] }] });

card({ name: "Geological Appraiser", set: "LCI", rot: true, cost: "{2}{R}{R}", mv: 4, types: ["creature"], sub: ["Human", "Artificer"], pt: [3, 2],
  ab: [{ id: "discover", kind: "trigger", on: move("any", BF, { self: true }, "cast"),
    do: [{ delta: { cur: "freeSpell", mvMax: 3 } }] }] });

card({ name: "Splash Portal", set: "BLB", rot: true, cost: "{U}", mv: 1, types: ["sorcery"], sub: [],
  ab: [{ id: "blink", kind: "spell",
    do: [{ target: { zone: BF, obj: { types: ["creature"], ctrl: "you" } }, emits: move(BF, EXILE, "$target", "exile") },
         { emits: move(EXILE, BF, "$target", "put") },
         { if: { obj: "$target", sub: ["Bird", "Frog", "Otter", "Rat"] }, emits: DRAW(), delta: { cur: "cards", n: 1 } }] }] });

card({ name: "Nurturing Pixie", set: "OTJ", rot: true, cost: "{W}", mv: 1, types: ["creature"], sub: ["Faerie", "Rogue"], pt: [1, 1], kw: ["flying"],
  ab: [{ id: "bounce", kind: "trigger", on: move("any", BF, { self: true }),
    do: [{ optional: true,
           target: { zone: BF, obj: { types: PERMANENT_TYPES, notTypes: ["land"], notSub: ["Faerie"], ctrl: "you" } },
           emits: move(BF, HAND, "$target", "bounce") },
         { if: "returned", emits: { e: "counter", dir: "add", kind: "+1/+1", obj: "$self" },
           delta: { cur: "counters", op: "add", n: 1, kind: "+1/+1", on: "self" } }] }] });

card({ name: "Burglar Rat", set: "FDN", cost: "{1}{B}", mv: 2, types: ["creature"], sub: ["Rat"], pt: [1, 1],
  ab: [{ id: "etb", kind: "trigger", on: move("any", BF, { self: true }),
    do: [{ emits: move(HAND, GY, { types: "?", ctrl: "opp" }, "discard", { by: "opp" }), delta: { cur: "cards", n: 1, who: "opp" } }] }] });

card({ name: "Resolute Reinforcements", set: "FDN", cost: "{1}{W}", mv: 2, types: ["creature"], sub: ["Human", "Soldier"], pt: [1, 1], kw: ["flash"],
  ab: [{ id: "etb", kind: "trigger", on: move("any", BF, { self: true }),
    do: [{ emits: move(NOWHERE, BF, SOLDIER, "put"), delta: { cur: "token", n: 1, obj: SOLDIER } }] }] });

card({ name: "Torch the Tower", set: "WOE", rot: true, cost: "{R}", mv: 1, types: ["instant"], sub: [],
  ab: [{ id: "burn", kind: "spell",
    cost: [{ optional: true, keyword: "bargain",
             demand: { zone: BF, n: 1, obj: { ctrl: "you", anyOf: [{ types: ["artifact"] }, { types: ["enchantment"] }, { token: true }] } },
             emits: move(BF, GY, "$paid", "sacrifice", { cost: true }) }],
    do: [{ target: { zone: BF, obj: { types: ["creature", "planeswalker"] }, defaultCtrl: "opp" },
           emits: { e: "damage", obj: "$self", to: "$target" },
           delta: { cur: "removal", mode: "damage",
                    n: { base: 2, ifPaid: "bargain", n: 3, bonus: [{ cur: "scry", n: 1 }], exileInstead: true } } }] }] });

card({ name: "Fanatical Offering", set: "LCI", rot: true, cost: "{1}{B}", mv: 2, types: ["instant"], sub: [],
  ab: [{ id: "offer", kind: "spell",
    cost: [{ demand: { zone: BF, n: 1, obj: { types: ["artifact", "creature"], ctrl: "you" } },
             emits: move(BF, GY, "$paid", "sacrifice", { cost: true }) }],
    do: [{ emits: DRAW(), delta: { cur: "cards", n: 2 } },
         { emits: move(NOWHERE, BF, MAP_YOURS, "put"), delta: { cur: "token", n: 1, obj: MAP_YOURS } }] }] });

card({ name: "Midnight Reaper", set: "FDN", cost: "{2}{B}", mv: 3, types: ["creature"], sub: ["Zombie", "Knight"], pt: [3, 2],
  ab: [{ id: "reap", kind: "trigger", on: move(BF, GY, { types: ["creature"], ctrl: "you", token: false }),
    do: [{ emits: { e: "life", dir: "lose", who: "you" }, delta: { cur: "life", n: -1 } },
         { emits: DRAW(), delta: { cur: "cards", n: 1 } }] }] });

card({ name: "Get Lost", set: "LCI", rot: true, cost: "{1}{W}", mv: 2, types: ["instant"], sub: [],
  ab: [{ id: "destroy", kind: "spell",
    do: [{ target: { zone: BF, obj: { types: ["creature", "enchantment", "planeswalker"] }, defaultCtrl: "opp" },
           emits: move(BF, GY, "$target", "destroy"), delta: { cur: "removal", mode: "destroy" } },
         { emits: move(NOWHERE, BF, token("Map token", ["artifact"], ["Map"], "$controllerOfTarget"), "put"),
           delta: { cur: "token", n: 2, obj: token("Map token", ["artifact"], ["Map"], "$controllerOfTarget") } }] }] });

card({ name: "Bite Down", set: "FDN", cost: "{1}{G}", mv: 2, types: ["instant"], sub: [],
  ab: [{ id: "bite", kind: "spell",
    do: [{ target: { zone: BF, obj: { types: ["creature"], ctrl: "you" } } },
         { target: { zone: BF, obj: { types: ["creature", "planeswalker"], ctrl: "opp" } },
           emits: { e: "damage", obj: "$target1", to: "$target2" },
           delta: { cur: "removal", mode: "fight", n: { ref: "target1.power" } } }] }] });

card({ name: "Day of Judgment", set: "FDN", cost: "{2}{W}{W}", mv: 4, types: ["sorcery"], sub: [],
  ab: [{ id: "wrath", kind: "spell",
    do: [{ emits: move(BF, GY, "$eachCreature", "destroy"), delta: { cur: "removal", mode: "sweep" } }] }] });

card({ name: "Snakeskin Veil", set: "FDN", cost: "{G}", mv: 1, types: ["instant"], sub: [],
  ab: [{ id: "veil", kind: "spell",
    do: [{ target: { zone: BF, obj: { types: ["creature"], ctrl: "you" } },
           emits: { e: "counter", dir: "add", kind: "+1/+1", obj: "$target" },
           delta: { cur: "counters", op: "add", n: 1, kind: "+1/+1", on: "target" } },
         { delta: { cur: "protection", kw: "hexproof", on: "target", until: "eot" } }] }] });

card({ name: "Essence Scatter", set: "FDN", cost: "{1}{U}", mv: 2, types: ["instant"], sub: [],
  ab: [{ id: "counter", kind: "spell",
    do: [{ target: { zone: STACK, obj: { types: ["creature"] }, defaultCtrl: "opp" },
           emits: move(STACK, GY, "$target", "counter"), delta: { cur: "removal", mode: "counter" } }] }] });

card({ name: "Bitter Triumph", set: "LCI", rot: true, cost: "{1}{B}", mv: 2, types: ["instant"], sub: [],
  ab: [{ id: "kill", kind: "spell",
    cost: [{ oneOf: [
      { demand: { zone: HAND, n: 1, obj: {} }, emits: move(HAND, GY, "$paid", "discard", { cost: true, by: "you" }) },
      { demand: { zone: "life", n: 3, obj: {} }, emits: { e: "life", dir: "lose", who: "you", cost: true } }] }],
    do: [{ target: { zone: BF, obj: { types: ["creature", "planeswalker"] }, defaultCtrl: "opp" },
           emits: move(BF, GY, "$target", "destroy"), delta: { cur: "removal", mode: "destroy" } }] }] });

card({ name: "Evolving Wilds", set: "FDN", cost: "", mv: 0, types: ["land"], sub: [],
  ab: [{ id: "fetch", kind: "activated",
    cost: [{ demand: { zone: BF, n: 1, obj: { self: true } }, emits: { e: "tap", obj: "$self", cost: true } },
           { demand: { zone: BF, n: 1, obj: { self: true } }, emits: move(BF, GY, "$self", "sacrifice", { cost: true }) }],
    do: [{ emits: move(LIB, BF, { card: "basic land", types: ["land"], sub: [], token: false, ctrl: "you", mv: 0 }, "put") }] }] });

function selfObj(name, reg) {
  var c = (reg || CARDS)[name];
  return { card: name, types: c.types, sub: c.sub || [], token: false, ctrl: "you",
           power: c.pt ? c.pt[0] : 0, toughness: c.pt ? c.pt[1] : 0, mv: c.mv, kw: c.kw || [] };
}
function ability(name, id) {
  var a = CARDS[name].ab.filter(function (x) { return x.id === id; })[0];
  if (!a) throw new Error("no ability " + name + "." + id);
  return a;
}
function isPermanentCard(c) { return PERMANENT_TYPES.some(function (t) { return c.types.indexOf(t) >= 0; }); }
function intrinsic(name, how) {
  var o = selfObj(name), land = o.types.indexOf("land") >= 0;
  if (how === "cast") return move(HAND, STACK, o, "cast", { by: "you" });
  if (how === "enters") return move(land ? HAND : STACK, BF, o, land ? "play" : "cast");
  if (how === "dies") return move(BF, GY, o, "lethal");
  throw new Error("no intrinsic " + how);
}

/* ================================================================== */
/* 5. UNIFICATION TESTS                                                */
/* ================================================================== */

function L(name, id) { return ability(name, id).on; }
function cost0(name, id) { return ability(name, id).cost[0]; }
var SAGE = function () { return selfObj("Infestation Sage"); };
var PROBE_GY_ANYWHERE = move("any", GY, { types: PERMANENT_TYPES, token: false, ctrl: "you" });
var PROBE_CREW = { demand: { zone: BF, n: 1, obj: { types: ["creature"], ctrl: "you" } }, emits: { e: "tap", obj: "$paid", cost: true } };
var PROBE_TAP_LISTENER = { e: "tap", obj: { types: ["creature"], ctrl: "you" } };
var PROBE_BIRD_ENTERS_WITH = { kind: "replacement", on: move("any", BF, { types: ["creature"], sub: ["Bird"], ctrl: "you" }) };
var PROBE_LOYALTY_COST = { e: "counter", dir: "add", kind: "loyalty", obj: { card: "probe planeswalker", types: ["planeswalker"], sub: [], token: false, ctrl: "you" }, cost: true };
// v0.2 probes for numeric gates: no card in the 30 carries one.
var PROBE_POWER2_OR_LESS = { zone: BF, obj: { types: ["creature"], ctrl: "you", powerMax: 2 } };
var PROBE_MV3_OR_LESS_REANIMATE = { zone: GY, obj: { types: ["creature"], token: false, ctrl: "you", mvMax: 3 } };
var PROBE_HAND_CAST_REPEAT = { kind: "modifier", mode: "repeat", appliesTo: "trigger", on: move(HAND, BF, { types: ["land"], ctrl: "you" }) };
function getLostMaps(binding) { return bind(ability("Get Lost", "destroy").do[1].emits, binding); }

var TESTS = [
  ["A1", "Infestation Sage supplies Vampire Gourmand's sacrifice", "match",
    function () { return fitDemand(cost0("Vampire Gourmand", "attack").demand, { zone: BF, obj: SAGE() }, { owner: "Vampire Gourmand" }); }],
  ["A2", "Gourmand cannot sacrifice itself ('another')", "no",
    function () { return fitDemand(cost0("Vampire Gourmand", "attack").demand, { zone: BF, obj: selfObj("Vampire Gourmand") }, { owner: "Vampire Gourmand" }); }],
  ["A3", "The sacrifice (a cost) fires Sage's own death trigger", "match",
    function () { return fit(L("Infestation Sage", "dies"), bind(cost0("Vampire Gourmand", "attack").emits, { $paid: SAGE() }), { owner: "Infestation Sage" }); }],
  ["A4", "The same sacrifice fires Vengeful Bloodwitch", "match",
    function () { return fit(L("Vengeful Bloodwitch", "drain"), bind(cost0("Vampire Gourmand", "attack").emits, { $paid: SAGE() }), { owner: "Vengeful Bloodwitch" }); }],
  ["A5", "Insect token dying fires Vengeful Bloodwitch", "match",
    function () { return fit(L("Vengeful Bloodwitch", "drain"), move(BF, GY, INSECT, "sacrifice", { cost: true }), { owner: "Vengeful Bloodwitch" }); }],
  ["B1", "Healer's Hawk lifelink grows Ajani's Pridemate", "match",
    function () { return fit(L("Ajani's Pridemate", "grow"), ability("Healer's Hawk", "lifelink").do[0].emits); }],
  ["B2", "Healer's Hawk lifelink fires Marauding Blight-Priest", "match",
    function () { return fit(L("Marauding Blight-Priest", "drain"), ability("Healer's Hawk", "lifelink").do[0].emits); }],
  ["B3", "Bloodwitch's own life gain also fires Blight-Priest", "match",
    function () { return fit(L("Marauding Blight-Priest", "drain"), ability("Vengeful Bloodwitch", "drain").do[1].emits); }],
  ["B4", "Bloodwitch's opponent life loss does not grow Pridemate", "no",
    function () { return fit(L("Ajani's Pridemate", "grow"), ability("Vengeful Bloodwitch", "drain").do[0].emits); }],
  ["C1", "Chocobo's repeat applies to Mossborn Hydra's landfall trigger", "match",
    function () { return modifierApplies(ability("Traveling Chocobo", "repeat"), ability("Mossborn Hydra", "landfall"), { owner: "Traveling Chocobo", abilityOwner: "Mossborn Hydra" }); }],
  ["C2", "FIXED: Chocobo does not reach Hydra's real enters-with ability (Hydra is no land or Bird)", "no",
    function () { return modifierApplies(ability("Traveling Chocobo", "repeat"), ability("Mossborn Hydra", "entersWith"), { owner: "Traveling Chocobo", abilityOwner: "Mossborn Hydra" }); }],
  ["C3", "PROBE: a Bird that enters with a counter is a replacement, not a trigger", "near:kind",
    function () { return modifierApplies(ability("Traveling Chocobo", "repeat"), PROBE_BIRD_ENTERS_WITH, { owner: "Traveling Chocobo" }); }],
  ["C4", "FIXED: Chocobo does not reach Burglar Rat's real enters trigger (a Rat)", "no",
    function () { return modifierApplies(ability("Traveling Chocobo", "repeat"), ability("Burglar Rat", "etb"), { owner: "Traveling Chocobo", abilityOwner: "Burglar Rat" }); }],
  ["C4b", "Chocobo does repeat Healer's Hawk-style enters triggers on a Bird (probe ability on Hawk)", "match",
    function () { return modifierApplies(ability("Traveling Chocobo", "repeat"), { kind: "trigger", on: move("any", BF, { self: true }) }, { owner: "Traveling Chocobo", abilityOwner: "Healer's Hawk" }); }],
  ["C4c", "PROBE: 'any' overlaps a concrete zone in pattern-to-pattern tests", "match",
    function () { return modifierApplies(PROBE_HAND_CAST_REPEAT, ability("Mossborn Hydra", "landfall"), { owner: "probe", abilityOwner: "Mossborn Hydra" }); }],
  ["C5", "Evolving Wilds' fetched land (cause: put) is landfall for Hydra", "match",
    function () { return fit(L("Mossborn Hydra", "landfall"), ability("Evolving Wilds", "fetch").do[0].emits, { owner: "Mossborn Hydra" }); }],
  ["C6", "Playing Evolving Wilds itself (cause: play) is landfall too", "match",
    function () { return fit(L("Mossborn Hydra", "landfall"), intrinsic("Evolving Wilds", "enters"), { owner: "Mossborn Hydra" }); }],
  ["C7", "Doubling Season scales Hydra's landfall counters", "match",
    function () { return fit(L("Doubling Season", "counters"), bind(ability("Mossborn Hydra", "landfall").do[0].emits, { $self: selfObj("Mossborn Hydra") })); }],
  ["C8", "Doubling Season scales Hydra's enters-with counter", "match",
    function () { return fit(L("Doubling Season", "counters"), bind(ability("Mossborn Hydra", "entersWith").do[0].emits, { $self: selfObj("Mossborn Hydra") })); }],
  ["C9", "PROBE: counters placed as a cost are not scaled by Doubling Season", "near:cost",
    function () { return fit(L("Doubling Season", "counters"), PROBE_LOYALTY_COST); }],
  ["C10", "Doubling Season scales Drake Hatcher's incubation counters", "match",
    function () { return fit(L("Doubling Season", "counters"), bind(ability("Drake Hatcher", "incubate").do[0].emits, { $self: selfObj("Drake Hatcher") })); }],
  ["C11", "Giant Growth fires Drake Hatcher's prowess", "match",
    function () { return fit(L("Drake Hatcher", "prowess"), intrinsic("Giant Growth", "cast"), { owner: "Drake Hatcher" }); }],
  ["C12", "Burglar Rat (creature spell) does not fire prowess", "no",
    function () { return fit(L("Drake Hatcher", "prowess"), intrinsic("Burglar Rat", "cast"), { owner: "Drake Hatcher" }); }],
  ["C13", "Swiftblade Vindicator is a legal Giant Growth target", "match",
    function () { return fitDemand(ability("Giant Growth", "pump").do[0].target, { zone: BF, obj: selfObj("Swiftblade Vindicator") }); }],
  ["D1", "Thrill of Possibility's discard fires Magmakin Artillerist", "match",
    function () { return fit(L("Magmakin Artillerist", "discardPing"), bind(cost0("Thrill of Possibility", "loot").emits, { $paid: selfObj("Geological Appraiser") })); }],
  ["D2", "Bitter Triumph's discard option fires Magmakin Artillerist", "match",
    function () { return fit(L("Magmakin Artillerist", "discardPing"), bind(cost0("Bitter Triumph", "kill").oneOf[0].emits, { $paid: selfObj("Zombify") })); }],
  ["D3", "Bitter Triumph's pay-life option does not", "no",
    function () { return fit(L("Magmakin Artillerist", "discardPing"), cost0("Bitter Triumph", "kill").oneOf[1].emits); }],
  ["D4", "Thrill's discard stocks Zombify, if the card discarded is a creature", "cond",
    function () { return fitDemand(ability("Zombify", "reanimate").do[0].target, { zone: GY, obj: { types: "?", sub: "?", token: false, ctrl: "you" } }); }],
  ["D5", "Discarding Geological Appraiser stocks Zombify", "match",
    function () { return fitDemand(ability("Zombify", "reanimate").do[0].target, { zone: GY, obj: selfObj("Geological Appraiser") }); }],
  ["D6", "Nurturing Pixie may return Burglar Rat to hand", "match",
    function () { return fitDemand(ability("Nurturing Pixie", "bounce").do[0].target, { zone: BF, obj: selfObj("Burglar Rat") }, { owner: "Nurturing Pixie" }); }],
  ["D7", "Recasting Burglar Rat fires its enters trigger again", "match",
    function () { return fit(L("Burglar Rat", "etb"), intrinsic("Burglar Rat", "enters"), { owner: "Burglar Rat" }); }],
  ["D8", "Pixie cannot return a land", "no",
    function () { return fitDemand(ability("Nurturing Pixie", "bounce").do[0].target, { zone: BF, obj: selfObj("Evolving Wilds") }, { owner: "Nurturing Pixie" }); }],
  ["D9", "Soldier token pays Torch the Tower's bargain", "match",
    function () { return fitDemand(cost0("Torch the Tower", "burn").demand, { zone: BF, obj: SOLDIER }); }],
  ["D10", "Fanatical Offering's Map token pays bargain", "match",
    function () { return fitDemand(cost0("Torch the Tower", "burn").demand, { zone: BF, obj: MAP_YOURS }); }],
  ["D11", "Soldier token pays Fanatical Offering's sacrifice", "match",
    function () { return fitDemand(cost0("Fanatical Offering", "offer").demand, { zone: BF, obj: SOLDIER }); }],
  ["D12", "Evolving Wilds sacrificed is a permanent card to the graveyard", "match",
    function () { return fit(PROBE_GY_ANYWHERE, bind(ability("Evolving Wilds", "fetch").cost[1].emits, { $self: selfObj("Evolving Wilds") })); }],
  ["D13", "PROBE: a discarded permanent card counts for 'from anywhere'", "match",
    function () { return fit(PROBE_GY_ANYWHERE, bind(cost0("Thrill of Possibility", "loot").emits, { $paid: selfObj("Burglar Rat") })); }],
  ["D14", "PROBE: a discarded instant does not", "no",
    function () { return fit(PROBE_GY_ANYWHERE, bind(cost0("Thrill of Possibility", "loot").emits, { $paid: selfObj("Giant Growth") })); }],
  ["D15", "PROBE: tapping a creature for Crew/Convoke demands a creature and emits a tap", "match",
    function () {
      var d = fitDemand(PROBE_CREW.demand, { zone: BF, obj: selfObj("Swiftblade Vindicator") });
      return d.r === "match" ? fit(PROBE_TAP_LISTENER, bind(PROBE_CREW.emits, { $paid: selfObj("Swiftblade Vindicator") })) : d;
    }],
  ["T1", "TRAP: Insect token dying does not fire Midnight Reaper", "near:obj.token",
    function () { return fit(L("Midnight Reaper", "reap"), move(BF, GY, INSECT, "sacrifice", { cost: true }), { owner: "Midnight Reaper" }); }],
  ["T2", "Infestation Sage itself dying does fire Midnight Reaper", "match",
    function () { return fit(L("Midnight Reaper", "reap"), intrinsic("Infestation Sage", "dies"), { owner: "Midnight Reaper" }); }],
  ["T3", "TRAP: bargaining away a Soldier token does not fire Midnight Reaper", "near:obj.token",
    function () { return fit(L("Midnight Reaper", "reap"), bind(cost0("Torch the Tower", "burn").emits, { $paid: SOLDIER }), { owner: "Midnight Reaper" }); }],
  ["T4", "TRAP: a token dying is not a permanent card going to the graveyard", "near:obj.token",
    function () { return fit(PROBE_GY_ANYWHERE, move(BF, GY, SOLDIER, "lethal")); }],
  ["T5", "TRAP: Zombify returning Geological Appraiser does not discover", "near:cause",
    function () { return fit(L("Geological Appraiser", "discover"), bind(ability("Zombify", "reanimate").do[0].emits, { $target: selfObj("Geological Appraiser") }), { owner: "Geological Appraiser" }); }],
  ["T6", "TRAP: Splash Portal blinking Geological Appraiser does not discover", "near:cause",
    function () { return fit(L("Geological Appraiser", "discover"), bind(ability("Splash Portal", "blink").do[1].emits, { $target: selfObj("Geological Appraiser") }), { owner: "Geological Appraiser" }); }],
  ["T7", "Casting Geological Appraiser does discover", "match",
    function () { return fit(L("Geological Appraiser", "discover"), intrinsic("Geological Appraiser", "enters"), { owner: "Geological Appraiser" }); }],
  ["T8", "Splash Portal blinking Burglar Rat fires its enters trigger", "match",
    function () { return fit(L("Burglar Rat", "etb"), bind(ability("Splash Portal", "blink").do[1].emits, { $target: selfObj("Burglar Rat") }), { owner: "Burglar Rat" }); }],
  ["T9", "Zombify returning Burglar Rat fires its enters trigger", "match",
    function () { return fit(L("Burglar Rat", "etb"), bind(ability("Zombify", "reanimate").do[0].emits, { $target: selfObj("Burglar Rat") }), { owner: "Burglar Rat" }); }],
  ["T10", "TRAP: Zombify cannot return a token", "near:obj.token",
    function () { return fitDemand(ability("Zombify", "reanimate").do[0].target, { zone: GY, obj: SOLDIER }); }],
  ["T11", "FIXED: Get Lost's Maps, bound through defaultCtrl, cannot pay your bargain", "near:obj.ctrl",
    function () {
      var polarity = ability("Get Lost", "destroy").do[0].target.defaultCtrl;
      return fitDemand(cost0("Torch the Tower", "burn").demand, { zone: BF, obj: getLostMaps({ $controllerOfTarget: polarity }).obj });
    }],
  ["T12", "FIXED: Doubling Season does not double Get Lost's Maps under the default polarity", "near:obj.ctrl",
    function () { return fit(L("Doubling Season", "tokens"), getLostMaps({ $controllerOfTarget: ability("Get Lost", "destroy").do[0].target.defaultCtrl })); }],
  ["T12b", "Without a polarity the same edge would only be conditional (the v0.1 gap)", "cond",
    function () { return fit(L("Doubling Season", "tokens"), getLostMaps({})); }],
  ["T13", "Doubling Season doubles Resolute Reinforcements' Soldier token", "match",
    function () { return fit(L("Doubling Season", "tokens"), ability("Resolute Reinforcements", "etb").do[0].emits); }],
  ["T14", "TRAP: a nontoken creature cannot pay bargain", "near:obj.token",
    function () { return fitDemand(cost0("Torch the Tower", "burn").demand, { zone: BF, obj: SAGE() }); }],
  ["N1", "PROBE: 'power 2 or less' accepts Burglar Rat (power 1)", "match",
    function () { return fitDemand(PROBE_POWER2_OR_LESS, { zone: BF, obj: selfObj("Burglar Rat") }); }],
  ["N2", "PROBE: 'power 2 or less' rejects Marauding Blight-Priest (power 3) as a near-miss", "near:obj.powerMax",
    function () { return fitDemand(PROBE_POWER2_OR_LESS, { zone: BF, obj: selfObj("Marauding Blight-Priest") }); }],
  ["N3", "PROBE: 'mana value 3 or less' reanimation rejects Geological Appraiser (4) as a near-miss", "near:obj.mvMax",
    function () { return fitDemand(PROBE_MV3_OR_LESS_REANIMATE, { zone: GY, obj: selfObj("Geological Appraiser") }); }],
  ["N4", "PROBE: 'mana value 3 or less' reanimation accepts Midnight Reaper (3)", "match",
    function () { return fitDemand(PROBE_MV3_OR_LESS_REANIMATE, { zone: GY, obj: selfObj("Midnight Reaper") }); }],
  ["R1", "Day of Judgment's destruction fires Vengeful Bloodwitch for your creatures", "match",
    function () { return fit(L("Vengeful Bloodwitch", "drain"), bind(ability("Day of Judgment", "wrath").do[0].emits, { $eachCreature: SAGE() }), { owner: "Vengeful Bloodwitch" }); }],
  ["R2", "Snakeskin Veil targets Mossborn Hydra", "match",
    function () { return fitDemand(ability("Snakeskin Veil", "veil").do[0].target, { zone: BF, obj: selfObj("Mossborn Hydra") }); }],
  ["R3", "Snakeskin Veil's counter is scaled by Doubling Season", "match",
    function () { return fit(L("Doubling Season", "counters"), bind(ability("Snakeskin Veil", "veil").do[0].emits, { $target: selfObj("Mossborn Hydra") })); }],
  ["R4", "Snakeskin Veil fires Drake Hatcher's prowess", "match",
    function () { return fit(L("Drake Hatcher", "prowess"), intrinsic("Snakeskin Veil", "cast"), { owner: "Drake Hatcher" }); }],
  ["R5", "Essence Scatter answers a creature spell on the stack", "match",
    function () { return fitDemand(ability("Essence Scatter", "counter").do[0].target, { zone: STACK, obj: { card: "dummy", types: ["creature"], sub: [], token: false, ctrl: "opp" } }); }],
  ["R6", "Essence Scatter cannot answer a noncreature spell", "no",
    function () { return fitDemand(ability("Essence Scatter", "counter").do[0].target, { zone: STACK, obj: { card: "dummy", types: ["sorcery"], sub: [], token: false, ctrl: "opp" } }); }],
  ["R7", "Get Lost cannot answer an artifact", "no",
    function () { return fitDemand(ability("Get Lost", "destroy").do[0].target, { zone: BF, obj: { card: "dummy", types: ["artifact"], sub: [], token: false, ctrl: "opp" } }); }],
  ["R8", "Bite Down needs your own creature as the source", "match",
    function () { return fitDemand(ability("Bite Down", "bite").do[0].target, { zone: BF, obj: selfObj("Mossborn Hydra") }); }]
];

function runTests() {
  var pass = 0, fail = [], rows = [];
  TESTS.forEach(function (t) {
    var res = t[3]();
    var got = res.r === "near" ? "near:" + res.why : res.r;
    var ok = t[2] === got;
    rows.push({ id: t[0], claim: t[1], want: t[2], got: got, ok: ok });
    if (ok) pass++; else fail.push(t[0] + " want " + t[2] + " got " + got + " (" + res.why + ")");
  });
  return { total: TESTS.length, pass: pass, fail: fail, rows: rows };
}

/* ================================================================== */
/* 6. buildGraph(): AUTOMATIC EDGE DISCOVERY                           */
/* ================================================================== */
// Walks every compiled card and tests every emitter against every listener,
// every supply against every demand and every modifier against every ability.
// Nothing is hand-wired. An edge is kept when the result is match, cond or near.

function costItems(a) {
  var out = [];
  (a.cost || []).forEach(function (c) { (c.oneOf || [c]).forEach(function (x) { out.push(x); }); });
  return out;
}
function isCheckableDemand(d) {
  if (!d || !d.obj) return false;
  if (d.zone !== BF && d.zone !== GY && d.zone !== STACK) return false;
  return Object.keys(d.obj).length > 0 && !d.obj.self;
}

function collect(reg) {
  var names = Object.keys(reg), C = { listeners: [], emitters: [], supplies: [], demands: [], repeats: [], scales: [], abilities: [] };
  names.forEach(function (name) {
    var c = reg[name], me = selfObj(name, reg), perm = isPermanentCard(c), creature = c.types.indexOf("creature") >= 0;
    if (c.types.indexOf("land") < 0) C.emitters.push({ card: name, ab: "(cast)", via: "intrinsic", ev: move(HAND, STACK, me, "cast", { by: "you" }) });
    if (perm) {
      C.emitters.push({ card: name, ab: "(enters)", via: "intrinsic", ev: move(c.types.indexOf("land") >= 0 ? HAND : STACK, BF, me, c.types.indexOf("land") >= 0 ? "play" : "cast") });
      C.supplies.push({ card: name, what: name, zone: BF, obj: me });
    }
    if (creature) {
      C.emitters.push({ card: name, ab: "(dies)", via: "latent", ev: move(BF, GY, me, "lethal") });
      C.supplies.push({ card: name, what: name + " (in graveyard)", zone: GY, obj: me, latent: true });
    }
    c.ab.forEach(function (a) {
      if (a.kind === "modifier" && a.mode === "repeat") C.repeats.push({ card: name, ab: a.id, mod: a });
      else if (a.kind === "replacement" && a.mode === "scale") C.scales.push({ card: name, ab: a.id, mod: a });
      else if (a.on && a.kind === "trigger") C.listeners.push({ card: name, ab: a.id, on: a.on });
      if (a.on && (a.kind === "trigger" || a.kind === "replacement") && a.mode !== "scale") C.abilities.push({ card: name, ab: a.id, ability: a });
      costItems(a).forEach(function (x) {
        if (isCheckableDemand(x.demand)) C.demands.push({ card: name, ab: a.id, role: "cost", demand: x.demand, optional: !!x.optional });
        if (x.emits) C.emitters.push({ card: name, ab: a.id, via: "cost", ev: x.emits, demand: x.demand });
      });
      var lastTarget = null;
      (a.do || []).forEach(function (d) {
        if (d.target) lastTarget = d.target;
        if (isCheckableDemand(d.target)) C.demands.push({ card: name, ab: a.id, role: "target", demand: d.target });
        if (d.emits) C.emitters.push({ card: name, ab: a.id, via: "effect", ev: d.emits, demand: d.target || (d.emits.obj === "$target" ? lastTarget : undefined), targetOf: a });
        if (d.delta && d.delta.cur === "token") {
          var polarity = firstTargetPolarity(a);
          var tok = bind({ obj: d.delta.obj }, { $controllerOfTarget: polarity }).obj;
          C.supplies.push({ card: name, what: tok.card + " from " + name, zone: BF, obj: tok });
          if (tok.types.indexOf("creature") >= 0)
            C.emitters.push({ card: name, ab: a.id, via: "latent", ev: move(BF, GY, tok, "lethal"), label: tok.card + " dies" });
        }
      });
    });
  });
  return C;
}
function firstTargetPolarity(a) {
  var p = null;
  (a.do || []).forEach(function (d) { if (p === null && d.target && d.target.defaultCtrl) p = d.target.defaultCtrl; });
  return p || "opp";
}

function buildGraph(reg) {
  reg = reg || CARDS;
  var C = collect(reg), edges = [], seen = {};
  function add(e) {
    var key = [e.kind, e.from, e.fromAb, e.to, e.toAb, e.r, e.why].join("|");
    if (seen[key]) { if (e.using && seen[key].using.indexOf(e.using) < 0) seen[key].using.push(e.using); return; }
    e.using = e.using ? [e.using] : [];
    seen[key] = e; edges.push(e);
  }
  // 1. supply -> demand
  C.demands.forEach(function (D) {
    var polarity = D.demand.defaultCtrl, wantsOpp = D.demand.obj.ctrl === "opp" || (D.demand.obj.ctrl === undefined && polarity === "opp");
    C.supplies.forEach(function (S) {
      if (S.card === D.card && !S.obj.token) return;
      if (wantsOpp && S.obj.ctrl === "you") return;          // default polarity: do not aim removal at your own board
      var r = fitDemand(D.demand, S, { owner: D.card });
      if (r.r === "no") return;
      add({ kind: "supply", from: S.card, fromAb: S.what, to: D.card, toAb: D.ab, r: r.r, why: r.why, via: S.latent ? "latent" : D.role,
            wantsToken: D.demand.obj.token === true || !!(D.demand.obj.anyOf && D.demand.obj.anyOf.some(function (x) { return x.token === true; })) });
    });
  });
  // instantiate an emitter's event: bind placeholders to every object that can fill them
  function instances(E) {
    var ev = E.ev, out = [];
    if (typeof ev.obj === "string") {
      if (ev.obj === "$self") return [{ ev: bind(ev, { $self: selfObj(E.card, reg) }), using: null }];
      if (ev.obj === "$eachCreature") {
        C.supplies.forEach(function (S) { if (S.zone === BF && !S.latent && S.obj.types.indexOf("creature") >= 0) out.push({ ev: bind(ev, { $eachCreature: S.obj }), using: S.what }); });
        return out;
      }
      if (E.demand && E.demand.zone !== HAND) {
        var wantsOpp = E.demand.obj.ctrl === "opp" || (E.demand.obj.ctrl === undefined && E.demand.defaultCtrl === "opp");
        if (wantsOpp) return [];                               // the object belongs to the opponent
        C.supplies.forEach(function (S) {
          if (S.card === E.card && !S.obj.token && E.demand.obj.other) return;
          if (fitDemand(E.demand, S, { owner: E.card }).r !== "match") return;
          var b = {}; b[ev.obj] = S.obj;
          out.push({ ev: bind(ev, b), using: S.what });
        });
        return out;
      }
      if (E.demand && E.demand.zone === HAND) {                // any card in hand: try each card as the one discarded
        Object.keys(reg).forEach(function (n) { var b = {}; b[ev.obj] = selfObj(n, reg); out.push({ ev: bind(ev, b), using: n }); });
        return out;
      }
      return [{ ev: bind(ev, {}), using: null }];
    }
    if (ev.obj && typeof ev.obj.ctrl === "string" && ev.obj.ctrl.charAt(0) === "$")
      return [{ ev: bind(ev, { $controllerOfTarget: firstTargetPolarity(E.targetOf || {}) }), using: null }];
    return [{ ev: ev, using: null }];
  }
  // 2. event -> listener, and 4. scale replacement -> event
  C.emitters.forEach(function (E) {
    instances(E).forEach(function (inst) {
      C.listeners.forEach(function (Lr) {
        if (Lr.card === E.card && !(inst.ev.obj && inst.ev.obj.token)) return;
        var r = fit(Lr.on, inst.ev, { owner: Lr.card });
        if (r.r === "no") return;
        add({ kind: "event", from: E.card, fromAb: E.label || E.ab, to: Lr.card, toAb: Lr.ab, r: r.r, why: r.why, via: E.via, using: inst.using });
      });
      if (E.via === "latent" || E.via === "intrinsic") return;
      C.scales.forEach(function (Sc) {
        if (Sc.card === E.card) return;
        var r = fit(Sc.mod.on, inst.ev, { owner: Sc.card });
        if (r.r === "no") return;
        add({ kind: "scale", from: Sc.card, fromAb: Sc.ab, to: E.card, toAb: E.ab, r: r.r, why: r.why, via: E.via, using: inst.using });
      });
    });
  });
  // 3. repeat modifier -> ability
  C.repeats.forEach(function (R) {
    C.abilities.forEach(function (A) {
      if (A.card === R.card) return;
      var r = modifierApplies(R.mod, A.ability, { owner: R.card, abilityOwner: A.card });
      if (r.r === "no") return;
      add({ kind: "repeat", from: R.card, fromAb: R.ab, to: A.card, toAb: A.ab, r: r.r, why: r.why, via: "modifier" });
    });
  });
  // A supply edge is "generic" when most cards could fill the same demand ("any creature will do").
  var fill = {};
  edges.forEach(function (e) { if (e.kind === "supply" && e.r === "match" && e.via !== "latent") { var k = e.to + "|" + e.toAb; fill[k] = fill[k] || {}; fill[k][e.from] = true; } });
  edges.forEach(function (e) { if (e.kind === "supply") e.generic = Object.keys(fill[e.to + "|" + e.toAb] || {}).length >= 8; });
  var counts = { match: 0, cond: 0, near: 0 }, byKind = {};
  edges.forEach(function (e) { counts[e.r]++; byKind[e.kind + ":" + e.r] = (byKind[e.kind + ":" + e.r] || 0) + 1; });
  return { edges: edges, counts: counts, byKind: byKind,
           sizes: { listeners: C.listeners.length, emitters: C.emitters.length, supplies: C.supplies.length,
                    demands: C.demands.length, repeats: C.repeats.length, scales: C.scales.length } };
}
function hasEdge(g, from, to, r, whyPart) {
  return g.edges.some(function (e) {
    return e.from === from && e.to === to && e.r === r && (!whyPart || e.why.indexOf(whyPart) >= 0);
  });
}
// The hand-wired v0.1 expectations, restated as "the graph must have found this by itself".
var GRAPH_EXPECT = [
  ["Infestation Sage", "Vampire Gourmand", "match"], ["Vampire Gourmand", "Vengeful Bloodwitch", "match"],
  ["Vampire Gourmand", "Infestation Sage", "match"], ["Healer's Hawk", "Ajani's Pridemate", "match"],
  ["Healer's Hawk", "Marauding Blight-Priest", "match"], ["Vengeful Bloodwitch", "Marauding Blight-Priest", "match"],
  ["Vengeful Bloodwitch", "Ajani's Pridemate", "match"], ["Traveling Chocobo", "Mossborn Hydra", "match"],
  ["Evolving Wilds", "Mossborn Hydra", "match"], ["Doubling Season", "Mossborn Hydra", "match"],
  ["Doubling Season", "Drake Hatcher", "match"], ["Giant Growth", "Drake Hatcher", "match"],
  ["Snakeskin Veil", "Drake Hatcher", "match"], ["Thrill of Possibility", "Magmakin Artillerist", "match"],
  ["Bitter Triumph", "Magmakin Artillerist", "match"], ["Burglar Rat", "Nurturing Pixie", "match"],
  ["Resolute Reinforcements", "Torch the Tower", "match"], ["Fanatical Offering", "Torch the Tower", "match"],
  ["Resolute Reinforcements", "Fanatical Offering", "match"], ["Doubling Season", "Resolute Reinforcements", "match"],
  ["Day of Judgment", "Vengeful Bloodwitch", "match"], ["Doubling Season", "Snakeskin Veil", "match"],
  ["Infestation Sage", "Midnight Reaper", "near", "obj.token"], ["Resolute Reinforcements", "Midnight Reaper", "near", "obj.token"],
  ["Zombify", "Geological Appraiser", "near", "cause"], ["Splash Portal", "Geological Appraiser", "near", "cause"],
  ["Get Lost", "Torch the Tower", "near", "obj.ctrl"], ["Doubling Season", "Get Lost", "near", "obj.ctrl"],
  ["Infestation Sage", "Torch the Tower", "near", "obj.token"]
];
var GRAPH_FORBID = [["Traveling Chocobo", "Burglar Rat"], ["Burglar Rat", "Drake Hatcher"], ["Evolving Wilds", "Nurturing Pixie"]];

/* ================================================================== */
/* 7. simulate(): DETERMINISTIC MICRO-SANDBOX                          */
/* ================================================================== */
// Goldfish shell: you make a land drop every turn, the opponent has 20 life
// and no board. One copy of each test card starts in hand, with two spare
// lands as discard fodder. Triggers are dispatched through fit(), so the
// sandbox and the graph share one rules engine. No randomness: expected
// values only.
// Out (mana-equivalents) = sum over turns of discount^(turn-1) times
//   combat damage x combat price + other damage x burn price (both stop at lethal)
//   + cards x price of a card + life x price of a life point
//   + opposing cards discarded + free spells from discover,
// plus a speed bonus of turnValue for every turn the kill comes before the horizon.
// The combat price is calibrated so that a plain two-drop earns back exactly the
// pool price of its power in the goldfish; a burn point keeps the pool's burn price.
// turnValue = 20 x burn price / turns: finishing one turn sooner is worth one
// eighth of a 20-point kill at the pool's burn price. The kill turn is
// fractional, so the bonus fades to zero at the horizon with no cliff.
// opt.skipOptional declines every "you may" cost or effect; opt.holdSpells
// never casts an instant or sorcery. bestRun() keeps the best of the three
// policies, as a player would.
// opt.isolate switches off every interaction BETWEEN different cards while
// keeping the same hand and the same mana. Lift is measured against that run.

var SIM = { turns: 8, discount: 0.9, spareLands: 2 };
// v0.3: both constants are now expressions of the pool in force, so they
// move on their own in Artisan, set-limited and mood sub-pools.
//   v_combat_dmg = w_power / expectedActiveTurns(mv = 2)
//   v_turn       = (20 / T_baseline_clock) * w_direct_damage
// T_baseline_clock is the turn on which the pool's median creature at each
// mana value, cast on curve and never blocked, has dealt 20.
function expectedActiveTurns(mv, g, T) { var a = 0; for (var t = mv + 1; t <= T; t++) a += Math.pow(g, t - 1); return a; }
function baselineClock(bodyCurve) {
  var dealt = 0, power = 0, t;
  for (t = 1; t <= 20; t++) {
    if (dealt + power >= 20) return t - 1 + (20 - dealt) / power;   // attackers on the table swing before this turn's creature can
    dealt += power;
    power += bodyCurve[Math.min(6, t)].p50[0];
  }
  return 20;
}
function turnValue(P, T) { return 20 * P.damage / (P.clock || T); }
function combatPrice(P, g, T) { return P.power / expectedActiveTurns(2, g, T); }

function simulate(names, opt) {
  opt = opt || {};
  var reg = opt.reg || CARDS, P = opt.prices || PRICE, T = opt.turns || SIM.turns, g = opt.discount || SIM.discount;
  var S = { t: 0, oppLife: 20, life: 20, lands: 0, mana: 0, hand: names.slice(), bf: [], gy: [], spare: SIM.spareLands,
            out: 0, value: 0, parts: { combat: 0, damage: 0, cards: 0, life: 0, oppDiscard: 0, freeSpell: 0 }, killTurn: null, kt: null,
            log: [], depth: 0, uid: 0, actor: null, turnRaw: 0, lifeAtStart: 20 };
  var iso = !!opt.isolate, cPrice = combatPrice(P, g, T);
  function etbFires(name, from, cause) {            // would this card's own enter trigger fire if it entered this way?
    return reg[name].ab.some(function (a) { return selfEtb(a) && fit(a.on, move(from, BF, selfObj(name, reg), cause), { owner: name }).r === "match"; });
  }
  function note(s) { if (opt.log) S.log.push("T" + S.t + " " + s); }
  function add(cur, n) {
    if (n === 0) return;
    if (cur === "damage" || cur === "combat") { S.turnRaw += n; n = Math.min(n, Math.max(0, S.oppLife)); S.oppLife -= n; if (n <= 0) return; }
    var price = cur === "combat" ? cPrice : cur === "damage" ? P.damage : cur === "cards" ? P.card : cur === "life" ? P.life : cur === "oppDiscard" ? P.oppDiscard : P.freeSpell;
    S.parts[cur] += n;
    S.out += Math.pow(g, S.t - 1) * price * n;
    if (cur !== "combat") S.value += Math.pow(g, S.t - 1) * price * n;
  }
  function def(p) { return p.name && reg[p.name] ? reg[p.name] : null; }
  function gearOn(p, i) { var s = 0; S.bf.forEach(function (g) { if (g.attachedTo === p && g.gear) s += g.gear.pt[i]; }); return s; }   // v0.6.1 (3): Equipment and Auras attached to p
  function power(p) { return p.base[0] + (p.counters["+1/+1"] || 0) + p.eot[0] + gearOn(p, 0); }
  function toughness(p) { return p.base[1] + (p.counters["+1/+1"] || 0) + p.eot[1] + gearOn(p, 1); }
  function isCreature(p) { return p.obj.types.indexOf("creature") >= 0; }
  function hasKw(p, k) { return (p.obj.kw || []).indexOf(k) >= 0 || S.bf.some(function (g) { return g.attachedTo === p && g.gear && g.gear.kw.indexOf(k) >= 0; }); }
  function onBf(p) { return S.bf.indexOf(p) >= 0; }
  function selfEtb(a) { return a.kind === "trigger" && a.on.e === "move" && a.on.to === BF && a.on.obj && a.on.obj.self; }
  function selfDies(a) { return a.kind === "trigger" && a.on.e === "move" && a.on.to === GY && a.on.obj && a.on.obj.self; }
  function hasSelfEtb(name) { return reg[name] && reg[name].ab.some(selfEtb); }
  function ongoing(p) {
    var d = def(p);
    return !!d && d.ab.some(function (a) { return !selfEtb(a) && !selfDies(a); });
  }
  function objFits(pat, obj, owner) {
    var o = { hard: false, miss: [], unk: [] };
    fitObj(pat, obj, { owner: owner }, o);
    return !o.hard && o.miss.length === 0 && o.unk.length === 0;
  }
  function scaleFactor(ev) {
    var f = 1;
    S.bf.forEach(function (p) {
      var d = def(p);
      if (iso && p.origin !== S.actor) return;
      if (d) d.ab.forEach(function (a) { if (a.kind === "replacement" && a.mode === "scale" && fit(a.on, ev, { owner: p.name }).r === "match") f *= a.factor; });
    });
    return f;
  }
  function repeatExtra(ev, hearer) {
    var x = 0;
    S.bf.forEach(function (p) {
      var d = def(p);
      if (iso && p.origin !== hearer.origin) return;
      if (d) d.ab.forEach(function (a) { if (a.kind === "modifier" && a.mode === "repeat" && fit(a.on, ev, { owner: p.name }).r === "match") x += a.extra; });
    });
    return x;
  }
  function emit(ev, extra) {
    if (++S.depth > 400) return;
    if (ev.src === undefined) ev.src = S.actor;
    var hearers = S.bf.slice();
    if (extra && hearers.indexOf(extra) < 0) hearers.push(extra);
    hearers.forEach(function (p) {
      var d = def(p);
      if (!d) return;
      if (iso && ev.src && p.origin !== ev.src) return;
      d.ab.forEach(function (a) {
        if (a.kind !== "trigger" || !a.on || a.zone) return;
        if (fit(a.on, ev, { owner: p.name }).r !== "match") return;
        if (a.on.obj && a.on.obj.self && ev.obj && ev.obj.uid !== undefined && ev.obj.uid !== p.uid) return;
        if (a.limit && a.limit.total) { p.firedTotal = p.firedTotal || {}; if ((p.firedTotal[a.id] || 0) >= a.limit.total) return; p.firedTotal[a.id] = (p.firedTotal[a.id] || 0) + 1; }   // v0.6.1: a lifetime limit
        if (a.limit && a.limit.perTurn) {                         // v0.3.1: "once each turn" is enforced
          p.fired = p.fired || {};
          if (p.fired[a.id] === S.t) return;
          p.fired[a.id] = S.t;
        }
        var times = 1 + repeatExtra(ev, p);
        for (var i = 0; i < times; i++) resolve(p, a, { ev: ev });
      });
    });
  }
  function addCounters(p, kind, n, asCost) {
    var ev = { e: "counter", dir: "add", kind: kind, obj: p.obj };
    if (asCost) ev.cost = true;
    n = n * scaleFactor(ev);
    p.counters[kind] = (p.counters[kind] || 0) + n;
  }
  function enter(obj, name, from, cause) {
    var p = { uid: ++S.uid, name: name, origin: name || S.actor, obj: {}, base: [obj.power || 0, obj.toughness || 0], counters: {}, eot: [0, 0], sick: true };
    for (var k in obj) p.obj[k] = obj[k];
    p.obj.uid = p.uid; p.obj.ctrl = "you";
    S.bf.push(p);
    var d = def(p);
    if (d) d.ab.forEach(function (a) {
      if (a.kind === "replacement" && a.mode !== "scale" && a.on.obj && a.on.obj.self)
        (a.do || []).forEach(function (x) { if (x.delta && x.delta.cur === "counters") addCounters(p, x.delta.kind, x.delta.n); });
    });
    note(obj.card + " enters (" + cause + ")");
    emit(move(from, BF, p.obj, cause));
    checkState();
    return p;
  }
  function die(p, cause, asCost) {
    var i = S.bf.indexOf(p);
    if (i < 0) return;
    S.bf.splice(i, 1);
    if (!p.obj.token) S.gy.push({ name: p.name, obj: selfObj(p.name, reg) });
    note(p.obj.card + " dies (" + cause + ")");
    var ev = move(BF, GY, p.obj, cause);
    if (asCost) ev.cost = true;
    emit(ev, p);
  }
  function checkState() {
    S.bf.slice().forEach(function (p) {
      if (!(isCreature(p) && toughness(p) <= 0 && onBf(p))) return;
      var prev = S.actor; S.actor = p.origin; die(p, "lethal"); S.actor = prev;
    });
  }
  function gainLife(n) { if (n <= 0) return; S.life += n; add("life", n); emit({ e: "life", dir: "gain", who: "you" }); }
  function landEnters(cause, from) {
    emit(move(from, BF, { card: "land", types: ["land"], sub: [], token: false, ctrl: "you", mv: 0 }, cause));
  }
  function val(n, ctx) {
    if (typeof n === "number") return n;
    if (n && n.ref === "damage_dealt") return ctx.ev && ctx.ev.n || 0;
    if (n && n.ref === "cards_discarded") return 1;
    if (n && n.ref === "topdeck_hit_prob") return P.landRatio;
    return 0;
  }
  // ----- choices (fixed policies) -----
  function fodder(demand, owner) {
    var mine = owner ? (owner.origin || owner.spellName) : null;
    var c = S.bf.filter(function (p) { return p !== owner && objFits(demand.obj, p.obj, owner ? owner.name : null) && !ongoing(p) && (!iso || p.origin === mine); });
    c.sort(function (a, b) { return (a.obj.token ? 0 : 1) - (b.obj.token ? 0 : 1) || bodyValue(P, power(a), toughness(a)) - bodyValue(P, power(b), toughness(b)); });
    return c[0] || null;
  }
  function chooseDiscard(exclude) {
    var reanimator = S.hand.some(function (n) { return reg[n].ab.some(function (a) { return (a.do || []).some(function (d) { return d.target && d.target.zone === GY; }); }); });
    var creatures = S.hand.filter(function (n) { return n !== exclude && reg[n].types.indexOf("creature") >= 0 && reg[n].mv >= 4; });
    if (!iso && reanimator && creatures.length) return { name: creatures.sort(function (a, b) { return reg[b].mv - reg[a].mv; })[0] };
    if (S.spare > 0) return { spare: true };
    if (iso) return null;
    var rest = S.hand.filter(function (n) { return n !== exclude; }).sort(function (a, b) { return reg[a].mv - reg[b].mv; });
    return rest.length ? { name: rest[0] } : null;
  }
  function doDiscard(choice) {
    var obj;
    if (choice.spare) { S.spare--; obj = { card: "land", types: ["land"], sub: [], token: false, ctrl: "you", mv: 0 }; }
    else { S.hand.splice(S.hand.indexOf(choice.name), 1); obj = selfObj(choice.name, reg); S.gy.push({ name: choice.name, obj: obj }); }
    add("cards", -1);
    note("discard " + obj.card);
    emit(move(HAND, GY, obj, "discard", { cost: true, by: "you" }));
  }
  function effectKind(d) {
    var e = d.emits, c = d.delta && d.delta.cur;
    if (c === "token") return "token";
    if (e && e.e === "move") {
      if (e.from === GY && e.to === BF) return "reanimate";
      if (e.from === BF && e.to === HAND) return "bounce";
      if (e.from === BF && e.to === EXILE) return "blinkOut";
      if (e.from === EXILE && e.to === BF) return "blinkIn";
      if (e.from === LIB && e.to === BF) return e.obj && e.obj.ctrl === "opp" ? "none" : "fetch";
      if (e.from === HAND && e.to === GY && c === "cards") return "discard";
      if (e.from === BF && e.to === GY && c === "sacrificeOwn") return "sacrificeOwn";
    }
    return c || "none";
  }
  function pickTarget(d, src, ab) {
    var kind = effectKind(d), t = d.target, list;
    var who = src ? src.origin : S.actor;
    if (t.zone === GY) {
      list = S.gy.filter(function (x) { return objFits(t.obj, x.obj, null) && (!iso || x.name === who); }).sort(function (a, b) { return b.obj.mv - a.obj.mv; });
      return list[0] || null;
    }
    if (t.zone !== BF) return null;
    if (t.obj.ctrl === "opp" || (t.obj.ctrl === undefined && t.defaultCtrl === "opp")) return null;   // goldfish: nothing to aim at
    list = S.bf.filter(function (p) { return p !== src && objFits(t.obj, p.obj, src ? src.name : null) && (!iso || p.origin === who); });
    if (kind === "bounce") list = list.filter(function (p) { return !p.obj.token && etbFires(p.name, STACK, "cast"); });
    else if (kind === "blinkOut") {
      var subs = [];
      ab.do.forEach(function (x) { if (x.if && x.if.sub) subs = x.if.sub; });
      list = list.filter(function (p) { return (!p.obj.token && etbFires(p.name, EXILE, "put")) || subs.some(function (s) { return p.obj.sub.indexOf(s) >= 0; }); });
      list.sort(function (a, b) { return (!b.obj.token && etbFires(b.name, EXILE, "put") ? 1 : 0) - (!a.obj.token && etbFires(a.name, EXILE, "put") ? 1 : 0); });
    } else if (kind === "attach") {
      list = list.filter(function (p) { return isCreature(p); });
      list.sort(function (a, b) { return (a.sick ? 1 : 0) - (b.sick ? 1 : 0) || power(b) - power(a); });
    } else if (kind === "pt") {
      list = list.filter(function (p) { return isCreature(p) && !p.sick; });
      list.sort(function (a, b) { return (hasKw(b, "double strike") ? 2 : 1) - (hasKw(a, "double strike") ? 2 : 1) || power(b) - power(a); });
    } else if (kind === "counters") {
      list.sort(function (a, b) {
        var ma = def(a) && def(a).ab.some(function (x) { return (x.do || []).some(function (y) { return y.delta && y.delta.op === "mul"; }); }) ? 1 : 0;
        var mb = def(b) && def(b).ab.some(function (x) { return (x.do || []).some(function (y) { return y.delta && y.delta.op === "mul"; }); }) ? 1 : 0;
        return mb - ma || power(b) - power(a);
      });
    }
    return list[0] || null;
  }
  function runEffect(src, ab, d, ctx) {
    if (d.if) {
      if (d.if === "returned") { if (!ctx.returned) return; }
      else if (d.if.sub) { if (!ctx.target || !d.if.sub.some(function (s) { return ctx.target.obj.sub.indexOf(s) >= 0; })) return; }
    }
    if (d.target) {
      if (d.optional && opt.skipOptional) return;
      var t = pickTarget(d, src, ab);
      if (!t) return;
      ctx.target = t;
    }
    var kind = effectKind(d), dl = d.delta || {}, n, i, tgt;
    if (kind === "token") {
      n = dl.n * scaleFactor(d.emits);
      for (i = 0; i < n; i++) enter(dl.obj, null, NOWHERE, "put");
    } else if (kind === "cards") {
      n = val(dl.n, ctx);
      if (dl.who === "opp") add("oppDiscard", n); else add("cards", n);
    } else if (kind === "damage") { add("damage", val(dl.n, ctx)); emit({ e: "life", dir: "lose", who: "opp" }); }
    else if (kind === "life") { n = val(dl.n, ctx); if (n > 0) gainLife(n); else { S.life += n; add("life", n); } }
    else if (kind === "counters") {
      tgt = dl.on === "self" ? src : ctx.target;
      if (!tgt || !onBf(tgt)) return;
      n = val(dl.n, ctx);
      if (dl.op === "mul") addCounters(tgt, dl.kind, (n - 1) * (tgt.counters[dl.kind] || 0));
      else addCounters(tgt, dl.kind, n);
    } else if (kind === "pt") {
      tgt = dl.on === "self" ? src : ctx.target;
      if (tgt) { tgt.eot[0] += dl.n[0]; tgt.eot[1] += dl.n[1]; }
    } else if (kind === "attach") {                              // v0.6.1 (3)
      if (src && ctx.target) {
        if (!src.gear) { src.gear = { pt: [0, 0], kw: [] }; var gd = def(src); if (gd) gd.ab.forEach(function (a) { if (a.attached) (a.do || []).forEach(function (x) { if (x.delta.cur === "pt") { src.gear.pt[0] += x.delta.n[0]; src.gear.pt[1] += x.delta.n[1]; } else if (x.delta.cur === "grant") src.gear.kw.push(x.delta.kw); }); }); }
        src.attachedTo = ctx.target; note("attach " + src.obj.card + " to " + ctx.target.obj.card);
      }
    } else if (kind === "freeSpell") add("freeSpell", 1);
    else if (kind === "reanimate") {
      S.gy.splice(S.gy.indexOf(ctx.target), 1);
      enter(selfObj(ctx.target.name, reg), ctx.target.name, GY, "put");
    } else if (kind === "bounce") {
      S.bf.splice(S.bf.indexOf(ctx.target), 1);
      if (!ctx.target.obj.token) S.hand.push(ctx.target.name);
      ctx.returned = true;
      note("return " + ctx.target.obj.card + " to hand");
    } else if (kind === "blinkOut") { S.bf.splice(S.bf.indexOf(ctx.target), 1); }
    else if (kind === "blinkIn") {
      if (ctx.target && !ctx.target.obj.token) ctx.target = enter(selfObj(ctx.target.name, reg), ctx.target.name, EXILE, "put");
    } else if (kind === "fetch") { S.lands++; landEnters("put", LIB); }
    // ---- v0.3.1: discard, graveyard stocking and sacrifice as effects ----
    else if (kind === "discard") {
      n = Math.abs(val(dl.n, ctx)) || 1;
      for (i = 0; i < n; i++) { var dc = chooseDiscard(src ? null : S.actor); if (dc) doDiscard(dc); }
    } else if (kind === "mill" || kind === "surveil") stock(val(dl.n, ctx) || 1);
    else if (kind === "selfSacrifice") { if (src && onBf(src)) die(src, "sacrifice"); }
    else if (kind === "sacrificeOwn") { var sf = fodder({ obj: { types: ["creature"], ctrl: "you" } }, src); if (sf) die(sf, "sacrifice"); }
  }
  // Self-mill and surveil: each card that goes to the graveyard is a copy of the test's biggest
  // creature with probability 4/53 (a playset in the rest of a 60-card deck). Expected copies
  // accumulate; a whole copy lands in the graveyard each time the total passes 1.
  function stock(n) {
    if (iso) return;
    var fat = names.filter(function (x) { return reg[x].types.indexOf("creature") >= 0 && reg[x].mv >= 4; }).sort(function (a, b) { return reg[b].mv - reg[a].mv; })[0];
    if (!fat) return;
    S.stock = (S.stock || 0) + n * 4 / 53;
    while (S.stock >= 1) { S.stock -= 1; S.gy.push({ name: fat, obj: selfObj(fat, reg) }); note("milled a copy of " + fat); }
  }
  function payCosts(src, ab, dry) {
    var plan = [], ok = true;
    (ab.cost || []).forEach(function (c) {
      if (!ok) return;
      var item = c.oneOf ? c.oneOf[c.oneOf.length - 1] : c;            // policy: take the last alternative (pay life before discarding)
      if (item.mana) return;
      if (item.optional && opt.skipOptional) { ok = false; return; }
      if (!item.demand) return;
      if (item.demand.zone === BF) {
        var f = fodder(item.demand, src);
        if (!f) { ok = false; return; }
        plan.push(function () { die(f, "sacrifice", true); });
      } else if (item.demand.zone === HAND) {
        var ch = chooseDiscard(src && src.spellName);
        if (!ch) { ok = false; return; }
        plan.push(function () { doDiscard(ch); });
      } else if (item.demand.zone === "life") {
        plan.push(function () { S.life -= item.demand.n; add("life", -item.demand.n); });
      } else if (item.demand.zone === "counters") {
        if ((src.counters[item.demand.obj.kind] || 0) < item.demand.n) { ok = false; return; }
        plan.push(function () { src.counters[item.demand.obj.kind] -= item.demand.n; });
      }
    });
    if (ok && !dry) plan.forEach(function (f) { f(); });
    return ok;
  }
  function resolve(p, ab, ctx) {
    var prev = S.actor;
    S.actor = p.origin;
    // v0.3.1: do not pay a cost when no effect can do anything (in a goldfish there is nothing opposing to aim at)
    var usable = !ab.cost || !(ab.do || []).length || (ab.do || []).some(function (d) { return !d.target || pickTarget(d, p, ab); });
    if (usable && (!ab.cost || payCosts(p, ab, false))) (ab.do || []).forEach(function (d) { runEffect(p, ab, d, ctx); });
    S.actor = prev;
    checkState();
  }
  // ----- casting -----
  function spellWanted(name, phase) {
    var c = reg[name], ab = c.ab[0], ok = true, prev = S.actor;
    S.actor = name;
    if (ab.cost && !payCosts({ spellName: name, counters: {} }, ab, true)) { S.actor = prev; return false; }
    (ab.do || []).forEach(function (d, i) {
      if (!ok) return;
      var kind = effectKind(d);
      if (d.emits && d.emits.obj === "$eachCreature") { ok = false; return; }
      if (d.target) {
        if (d.target.zone === STACK) { ok = false; return; }
        if (!pickTarget(d, null, ab)) { if (!d.optional) ok = false; return; }
      }
      if (kind === "pt" && phase !== "combat") ok = false;
    });
    S.actor = prev;
    return ok;
  }
  function holdForTarget(name) {
    var c = reg[name], hold = false;
    c.ab.forEach(function (a) {
      if (!selfEtb(a)) return;
      (a.do || []).forEach(function (d) {
        if (!d.target || d.target.zone !== BF) return;
        if (d.target.obj.ctrl === "opp" || (d.target.obj.ctrl === undefined && d.target.defaultCtrl === "opp")) return;   // v0.3.1: never wait for a target the opponent would have to supply
        if (iso) return;
        var now = S.bf.some(function (p) { return !p.obj.token && hasSelfEtb(p.name) && objFits(d.target.obj, p.obj, name); });
        var later = S.hand.some(function (n) { return n !== name && hasSelfEtb(n) && isPermanentCard(reg[n]) && objFits(d.target.obj, selfObj(n, reg), name); });
        if (!now && later) hold = true;
      });
    });
    return hold;
  }
  function holdForListener(name) {
    if (iso) return false;
    var evs = [];
    reg[name].ab.forEach(function (a) {
      costItems(a).forEach(function (x) { if (x.emits) evs.push(x.emits); });
      (a.do || []).forEach(function (d) { if (d.emits && d.emits.e !== "move") evs.push(d.emits); });
    });
    return S.hand.some(function (n) {
      if (n === name || !isPermanentCard(reg[n])) return false;
      return reg[n].ab.some(function (a) {
        if (a.kind !== "trigger" || !a.on || (a.on.obj && a.on.obj.self)) return false;
        return evs.some(function (ev) { var r = fit(a.on, bind(ev, {}), { owner: n }).r; return r === "match" || r === "cond"; });
      });
    });
  }
  function castable(name, phase) {
    var c = reg[name];
    if (c.types.indexOf("land") >= 0) return false;
    if (isPermanentCard(c)) return phase !== "combat" && !holdForTarget(name);
    if (opt.holdSpells) return false;
    return spellWanted(name, phase) && !holdForListener(name);
  }
  function priority(a, b) {
    function rank(n) { return reg[n].ab.some(function (x) { return (x.do || []).some(function (y) { return y.delta && y.delta.op === "mul"; }); }) ? 0 : 1; }
    return reg[b].mv - reg[a].mv || rank(a) - rank(b);
  }
  function plan(mana, phase) {
    var out = [], left = mana;
    S.hand.slice().sort(priority).forEach(function (n) { if (reg[n].mv <= left && castable(n, phase)) { out.push(n); left -= reg[n].mv; } });
    return out;
  }
  function cast(name) {
    var c = reg[name], obj = selfObj(name, reg);
    S.hand.splice(S.hand.indexOf(name), 1);
    S.mana -= c.mv;
    note("cast " + name);
    var prev = S.actor;
    S.actor = name;
    emit(move(HAND, STACK, obj, "cast", { by: "you" }));
    if (isPermanentCard(c)) { enter(obj, name, STACK, "cast"); S.actor = prev; return; }
    var ab = c.ab[0], ctx = {}, src = { spellName: name, name: name, counters: {} };
    if (ab.cost) payCosts(src, ab, false);
    (ab.do || []).forEach(function (d) { runEffect(null, ab, d, ctx); });
    S.gy.push({ name: name, obj: obj });
    S.actor = prev;
    checkState();
  }
  function castAll(phase, cap) {
    var guard = 0, budget = cap === undefined ? S.mana : Math.min(cap, S.mana);
    while (guard++ < 20) {
      var p = plan(budget, phase);
      if (!p.length) break;
      budget -= reg[p[0]].mv;
      cast(p[0]);
    }
  }
  // ----- turn loop -----
  for (S.t = 1; S.t <= T; S.t++) {
    S.depth = 0; S.actor = null; S.turnRaw = 0; S.lifeAtStart = S.oppLife;
    S.mana = S.lands;
    S.bf.forEach(function (p) { p.sick = false; });
    S.bf.forEach(function (p) {                                   // v0.3.1: mana abilities on permanents
      var d = def(p);
      if (d && d.ab.some(function (a) { return a.kind === "activated" && (a.do || []).some(function (x) { return x.delta && x.delta.cur === "mana"; }); })) S.mana += 1;
    });
    if (S.oppLife > 0) S.bf.forEach(function (p) {
      var d = def(p);
      if (d) d.ab.forEach(function (a) { (a.do || []).forEach(function (x) { if (a.kind === "static" && x.delta && x.delta.per === "turn") add(x.delta.cur, val(x.delta.n, {})); }); });
    });
    // spells this turn's full mana would pay for anyway are cast before the land drop, so land triggers see them
    var full = plan(S.lands + 1, "main"), pre = S.mana;
    full.forEach(function (n) { if (reg[n].mv <= pre && S.hand.indexOf(n) >= 0 && castable(n, "main")) { pre -= reg[n].mv; cast(n); } });
    var landListener = S.bf.some(function (p) { var d = def(p); return d && d.ab.some(function (a) { return a.kind === "trigger" && a.on.e === "move" && a.on.to === BF && a.on.obj && a.on.obj.types && a.on.obj.types.indexOf("land") >= 0; }); });
    if (!iso && S.hand.indexOf("Evolving Wilds") >= 0 && landListener) {
      S.hand.splice(S.hand.indexOf("Evolving Wilds"), 1);
      S.actor = "Evolving Wilds";
      var w = enter(selfObj("Evolving Wilds", reg), "Evolving Wilds", HAND, "play");
      die(w, "sacrifice", true);
      runEffect(null, reg["Evolving Wilds"].ab[0], reg["Evolving Wilds"].ab[0].do[0], {});
      S.actor = null;
    } else { S.lands++; S.mana++; landEnters("play", HAND); }
    castAll("main");
    // v0.6.1 (3): sorcery-speed equip and hand-discard outlets are used in the main phase, before combat
    var discardProbe = move(HAND, GY, { card: "land", types: ["land"], sub: [], token: false, ctrl: "you", mv: 0 }, "discard", { cost: true, by: "you" });
    var discardPays = function () { return S.bf.some(function (q) { var dq = def(q); return !!dq && dq.ab.some(function (a) { return a.kind === "trigger" && a.on && !a.zone && fit(a.on, discardProbe, { owner: q.name }).r === "match" && !(a.limit && a.limit.total && q.firedTotal && (q.firedTotal[a.id] || 0) >= a.limit.total); }); }); };
    S.bf.slice().forEach(function (p) {
      var d = def(p);
      if (d) d.ab.forEach(function (a) {
        if (a.kind !== "activated" || a.zone || a.loyalty) return;
        var isAttach = (a.do || []).some(function (x) { return x.delta && x.delta.cur === "attach"; });
        var handOutlet = (a.cost || []).some(function (c) { return c.demand && c.demand.zone === HAND && !(c.demand.obj && c.demand.obj.self); });
        if (!isAttach && !handOutlet) return;
        var mv = 0, taps = false; (a.cost || []).forEach(function (c) { if (c.mv) mv += c.mv; if (c.tap) taps = true; });
        var guard = 0, max = taps ? 1 : 2;
        p.usedAt = p.usedAt || {};
        while (guard++ < max && onBf(p) && S.mana >= mv && !(taps && p.sick && isCreature(p)) && payCosts(p, a, true)) {
          var attached = p.attachedTo && onBf(p.attachedTo);
          if (isAttach && attached && !(handOutlet && discardPays())) break;      // already on a creature and nothing profits from paying again
          if (isAttach && !S.bf.some(function (q) { return q !== p && isCreature(q); })) break;
          if (!isAttach && !discardPays() && guard > 1) break;
          S.mana -= mv; resolve(p, a, {}); p.usedAt[a.id] = S.t;
        }
      });
    });
    // combat
    var attackers = S.bf.filter(function (p) { return isCreature(p) && (!p.sick || hasKw(p, "haste")) && power(p) > 0; });
    if (attackers.length) castAll("combat");
    attackers = S.bf.filter(function (p) { return isCreature(p) && (!p.sick || hasKw(p, "haste")) && power(p) > 0; });
    attackers.forEach(function (p) { if (onBf(p)) { S.actor = p.origin; emit({ e: "attack", obj: p.obj }); } });
    attackers.forEach(function (p) {
      if (!onBf(p)) return;
      S.actor = p.origin;
      var strikes = hasKw(p, "double strike") ? 2 : 1;
      for (var s = 0; s < strikes; s++) {
        var dmg = power(p);
        if (dmg <= 0) continue;
        var before = S.oppLife;
        add("combat", dmg);
        emit({ e: "damage", obj: p.obj, to: "player", combat: true, n: dmg });
        if (hasKw(p, "lifelink")) gainLife(dmg);
        if (before > 0 && S.oppLife <= 0) note("lethal");
      }
    });
    S.actor = null;
    // activated abilities paid with counters, and (v0.3.1) sacrifice / discard outlets
    S.bf.slice().forEach(function (p) {
      var d = def(p);
      if (d) d.ab.forEach(function (a) {
        if (a.kind !== "activated" || a.zone || a.loyalty) return;
        var counters = (a.cost || []).some(function (c) { return c.demand && c.demand.zone === "counters"; });
        var outlet = (a.cost || []).some(function (c) { return c.demand && (c.demand.zone === BF || c.demand.zone === HAND) && !(c.demand.obj && c.demand.obj.self); });
        if (!counters && !outlet) return;
        if (p.usedAt && p.usedAt[a.id] === S.t) return;                  // v0.6.1: already used before combat this turn
        var mv = 0, taps = false;
        (a.cost || []).forEach(function (c) { if (c.mv) mv += c.mv; if (c.tap) taps = true; });
        var guard = 0, max = counters ? 10 : taps ? 1 : 2;
        while (guard++ < max && onBf(p) && S.mana >= mv && !(taps && p.sick && isCreature(p)) && payCosts(p, a, true)) { S.mana -= mv; resolve(p, a, {}); }
      });
    });
    castAll("main");
    S.bf.forEach(function (p) { p.eot = [0, 0]; });
    S.lastRaw = S.turnRaw;
    if (S.oppLife <= 0 && S.killTurn === null) {
      S.killTurn = S.t;
      S.kt = S.t - 1 + S.lifeAtStart / Math.max(S.turnRaw, S.lifeAtStart);     // fractional kill turn
      break;
    }
  }
  if (S.kt !== null) S.out += turnValue(P, T) * Math.max(0, T - S.kt);
  return { out: S.out, value: S.value, killTurn: S.killTurn, kt: S.kt, parts: S.parts, log: S.log,
           board: S.bf.map(function (p) { return p.obj.card + (isCreature(p) ? " " + power(p) + "/" + toughness(p) : ""); }) };
}

function bestRun(names, opt) {
  var best = null;
  [{}, { skipOptional: true }, { holdSpells: true }].forEach(function (policy, idx) {
    var o = {}, k;
    for (k in (opt || {})) o[k] = opt[k];
    for (k in policy) o[k] = policy[k];
    var r = simulate(names, o);
    r.policy = idx;
    if (best === null || r.out > best.out + 1e-9) best = r;
  });
  return best;
}

/* ================================================================== */
/* 8. scoreQuality(): INTRINSIC QUALITY                                */
/* ================================================================== */
// All figures are mana-equivalents at pool prices. quality = value - baseline.
//   Creature:  value    = body price (power, toughness, keywords)
//                         + sandbox output of the card alone
//                         - sandbox output of a blank creature with the same body
//              baseline = body price of the pool-median creature at that mana value.
//              Zero means "a median body for the cost with an empty text box".
//   Other proactive card: value = its sandbox output alone (with one plain 2/2
//              "shell bear" on your side if it needs a creature of yours);
//              baseline = its mana value.
//   Reactive card: value = average over three dummy opposing curves of the mana
//              value of what it answers, cast the turn after it first could be;
//              baseline = its mana value.

function dummyBody(snap, mv, q) { var c = snap.bodyCurve[Math.max(1, Math.min(6, mv))][q]; return { mv: mv, power: c[0], toughness: c[1] }; }
function dummies(snap) {
  var wide = [], tall = [], dis = [], t;
  for (t = 1; t <= 8; t++) {
    wide.push(t <= 3 ? [dummyBody(snap, t, "p50")] : [dummyBody(snap, 1, "p50"), dummyBody(snap, 1, "p50")]);
    tall.push(t >= 2 && t <= 6 ? [dummyBody(snap, t, "p75")] : []);
    dis.push(t % 2 === 0 && t <= 6 ? [dummyBody(snap, t, "p50")] : []);
  }
  return [{ name: "Wide", plays: wide, removalTurns: [] }, { name: "Tall", plays: tall, removalTurns: [] },
          { name: "Disruptive", plays: dis, removalTurns: [3, 5] }];
}
function reactiveMode(c) {
  var m = null;
  c.ab.forEach(function (a) { (a.do || []).forEach(function (d) { if (d.delta && d.delta.cur === "removal") m = d.delta; else if (d.delta && d.delta.cur === "protection" && !m) m = { mode: "protect" }; }); });
  return m;
}
function reactiveValue(c, snap, P) {
  var mode = reactiveMode(c), g = SIM.discount, perDummy = [], te = c.mv + 1;
  var mine = dummyBody(snap, Math.max(1, Math.min(te - 1, 3)), "p50");       // your own typical creature by then
  dummies(snap).forEach(function (D) {
    var board = [], t, v = 0;
    for (t = 1; t <= te; t++) board = board.concat(D.plays[t - 1]);
    if (mode.mode === "sweep") board.forEach(function (b) { v += b.mv; });
    else if (mode.mode === "counter") {
      for (t = te; t <= 8 && v === 0; t++) D.plays[t - 1].forEach(function (b) { v = Math.max(v, Math.pow(g, t - te) * b.mv); });
    } else if (mode.mode === "protect") {
      v = P.plusCounter + (D.removalTurns.length ? mine.mv : 0);
    } else board.forEach(function (b) {
      var legal = mode.mode === "destroy" || (mode.mode === "damage" && b.toughness <= mode.n.base) || (mode.mode === "fight" && b.toughness <= mine.power);
      if (legal) v = Math.max(v, b.mv);
    });
    perDummy.push({ dummy: D.name, value: v });
  });
  var avg = perDummy.reduce(function (a, x) { return a + x.value; }, 0) / perDummy.length, notes = [];
  costItems(c.ab[0]).forEach(function (x) {
    if (x.demand && x.demand.zone === "life") { avg -= P.life * x.demand.n; notes.push("pays " + x.demand.n + " life"); }
  });
  c.ab[0].do.forEach(function (d) { if (d.delta && d.delta.cur === "token" && d.delta.obj.ctrl === "$controllerOfTarget") notes.push("opponent gets " + d.delta.n + " tokens, not priced"); });
  if (mode.mode === "sweep") notes.push("assumes you have no creatures");
  return { value: avg, perDummy: perDummy, notes: notes };
}
function needsOwnCreature(c) {
  var need = false;
  c.ab.forEach(function (a) {
    costItems(a).forEach(function (x) { if (x.demand && x.demand.zone === BF && x.demand.obj.types && x.demand.obj.types.indexOf("creature") >= 0) need = true; });
    (a.do || []).forEach(function (d) {
      if (d.target && d.target.zone === BF && d.target.obj.types && d.target.obj.types.indexOf("creature") >= 0 &&
          (d.target.obj.ctrl === "you" || d.target.defaultCtrl === "you")) need = true;
    });
  });
  return need;
}

function scoreQuality(reg, snap, P) {
  reg = reg || CARDS; snap = snap || SNAP; P = P || PRICE;
  var rows = [];
  function probeReg(extra) { var r = {}, k; for (k in reg) r[k] = reg[k]; for (k in extra) r[k] = extra[k]; return r; }
  Object.keys(reg).forEach(function (name) {
    var c = reg[name], row = { name: name, mv: c.mv, kind: "proactive", notes: [] };
    if (c.types.indexOf("land") >= 0) return;
    var creature = c.types.indexOf("creature") >= 0;
    if (reactiveMode(c)) {
      var rv = reactiveValue(c, snap, P);
      row.kind = "reactive"; row.body = 0; row.engine = rv.value; row.baseline = c.mv; row.notes = rv.notes;
      row.detail = rv.perDummy.map(function (d) { return d.dummy + " " + d.value.toFixed(1); }).join(", ");
    } else if (creature) {
      var med = dummyBody(snap, c.mv, "p50");
      var solo = bestRun([name], { reg: reg, prices: P });
      var twin = simulate(["twin"], { reg: { twin: { name: "twin", mv: c.mv, types: ["creature"], sub: [], pt: c.pt, kw: c.kw, ab: [] } }, prices: P });
      row.body = bodyValue(P, c.pt[0], c.pt[1], c.kw);
      row.engine = solo.out - twin.out;
      row.baseline = bodyValue(P, med.power, med.toughness);
      row.detail = "alone " + solo.out.toFixed(1) + ", blank twin " + twin.out.toFixed(1) + (solo.killTurn ? ", kills turn " + solo.killTurn : "");
      if (row.engine === 0 && c.ab.some(function (a) { return a.kind === "trigger" || a.kind === "modifier"; })) row.notes.push("does nothing extra alone");
    } else {
      var bear = { "Shell Bear": { name: "Shell Bear", mv: 2, types: ["creature"], sub: ["Bear"], pt: [2, 2], ab: [] } };
      var r3 = probeReg(bear), withBear = needsOwnCreature(c);
      var a1 = bestRun(withBear ? [name, "Shell Bear"] : [name], { reg: r3, prices: P });
      var a0 = withBear ? simulate(["Shell Bear"], { reg: r3, prices: P }) : { out: 0 };
      row.body = 0; row.engine = a1.out - a0.out; row.baseline = c.mv;
      row.detail = withBear ? "with a plain 2/2: " + a1.out.toFixed(1) + " vs " + a0.out.toFixed(1) : "alone " + a1.out.toFixed(1);
      if (row.engine === 0) row.notes.push("does nothing alone");
    }
    row.value = row.body + row.engine;
    row.quality = row.value - row.baseline;
    rows.push(row);
  });
  // two reference rows so the scale is readable
  [["(vanilla 2/2 for 2)", 2, [2, 2]], ["(vanilla 1/1 for 2)", 2, [1, 1]]].forEach(function (v) {
    var med = dummyBody(snap, v[1], "p50");
    rows.push({ name: v[0], mv: v[1], kind: "reference", body: bodyValue(P, v[2][0], v[2][1]), engine: 0,
                baseline: bodyValue(P, med.power, med.toughness), value: bodyValue(P, v[2][0], v[2][1]),
                quality: bodyValue(P, v[2][0], v[2][1]) - bodyValue(P, med.power, med.toughness), detail: "", notes: [] });
  });
  rows.sort(function (a, b) { return b.quality - a.quality; });
  return rows;
}

/* ================================================================== */
/* 9. measureLift(): PAIR AND 3-CARD SYNERGY LIFT                      */
/* ================================================================== */
// Lift(A, B) = Out(A + B) - Out(A and B with the interaction switched off).
// Both runs hold the same cards and spend the same mana, so shared mana and
// the 20-life cap cancel out and unrelated cards score exactly zero.
// (The handoff's Out(A+B) - Out(A) - Out(B) double-counts the life cap and
// ignores shared mana: it scored Chocobo + Hydra below zero. The solo figures
// are still reported as "turns saved versus the best card alone".)

function measureLift(graph, reg, P) {
  reg = reg || CARDS; P = P || PRICE;
  var pairs = {}, rows = [], runs = 0;
  function measure(names) {
    var use = simulate(names, { reg: reg, prices: P }), on = bestRun(names, { reg: reg, prices: P });
    var off = simulate(names, { reg: reg, prices: P, isolate: true }), T = SIM.turns;
    runs += 5;
    function k(r) { return r.kt === null ? T : r.kt; }
    return { cards: names, out: on.out, lift: on.out - off.out, declines: on.policy !== 0,
             valueLift: use.value - off.value, turnsFaster: k(off) - k(use),          // the two lenses, when every ability is used
             killTurn: use.killTurn, kt: use.kt, ktOff: off.kt, parts: use.parts };
  }
  graph.edges.forEach(function (e) {
    if (e.r === "near" || e.via === "latent" || e.from === e.to) return;
    var s = [e.from, e.to].sort(), key = s.join(" + ");
    if (!pairs[key]) pairs[key] = { a: s[0], b: s[1], edges: [] };
    pairs[key].edges.push(e);
  });
  Object.keys(pairs).forEach(function (key) {
    var p = pairs[key], m = measure([p.a, p.b]);
    m.edges = p.edges;
    rows.push(m);
  });
  rows.sort(function (x, y) { return y.lift - x.lift; });
  var pos = rows.filter(function (r) { return r.lift > 0.05 || r.valueLift > 1; }), triples = {}, trows = [];
  pos.forEach(function (r1) {
    pos.forEach(function (r2) {
      if (r1 === r2) return;
      var set = {};
      r1.cards.concat(r2.cards).forEach(function (n) { set[n] = true; });
      var names = Object.keys(set).sort();
      if (names.length === 3) triples[names.join(" + ")] = names;
    });
  });
  Object.keys(triples).forEach(function (key) {
    var n = triples[key], m = measure(n), bestPair = 0;
    rows.forEach(function (x) { if (n.indexOf(x.cards[0]) >= 0 && n.indexOf(x.cards[1]) >= 0) bestPair = Math.max(bestPair, x.lift); });
    m.overBestPair = m.lift - bestPair;
    trows.push(m);
  });
  trows.sort(function (x, y) { return y.lift - x.lift; });
  return { pairs: rows, triples: trows, runs: runs };
}
function findCluster(lift, names) {
  var key = names.slice().sort().join(" + ");
  return lift.pairs.concat(lift.triples).filter(function (r) { return r.cards.slice().sort().join(" + ") === key; })[0] || null;
}

// Mana-slot collision check: the same conversion with the fodder costing 1 or 2.
function collisionCheck(P) {
  var reg = {}, k;
  for (k in CARDS) reg[k] = CARDS[k];
  var slow = JSON.parse(JSON.stringify(CARDS["Infestation Sage"]));
  slow.name = "Sage costing 2 (probe)"; slow.mv = 2; slow.cost = "{1}{B}";
  reg[slow.name] = slow;
  function run(a, b) {
    var on = simulate([a, b], { reg: reg, prices: P }), off = simulate([a, b], { reg: reg, prices: P, isolate: true });
    return { valueLift: on.value - off.value, value: on.value, cards: on.parts.cards, drain: on.parts.damage };
  }
  return { oneDrop: run("Infestation Sage", "Vampire Gourmand"), twoDrop: run(slow.name, "Vampire Gourmand") };
}

/* ================================================================== */
/* 10. formatUX(): TRICK NAMES, PICK BLURBS, TRAP WARNINGS             */
/* ================================================================== */

function hasSelfEnter(name) {
  return CARDS[name].ab.some(function (a) { return a.kind === "trigger" && a.on.e === "move" && a.on.to === BF && a.on.obj && a.on.obj.self; });
}
function edgeVerb(e) {
  var from = CARDS[e.from], to = CARDS[e.to];
  if (e.kind === "repeat") return "repeat";
  if (e.kind === "scale") return "scale";
  if (e.kind === "supply") {
    var tab = to.ab.filter(function (a) { return a.id === e.toAb; })[0];
    var c = tab && costItems(tab).filter(function (x) { return x.demand && x.demand.zone === BF; })[0];
    if (c && c.emits && c.emits.cause === "sacrifice" && e.via === "cost") return "sacrifice";
    var d = tab && (tab.do || []).filter(function (x) { return x.target; })[0];
    if (d && d.emits && d.emits.e === "move" && (d.emits.to === HAND || d.emits.to === EXILE)) return hasSelfEnter(e.from) ? "replay" : "target";
    if (d && d.emits && d.emits.e === "move" && d.emits.from === GY) return "reanimate";
    if (d && d.delta && (d.delta.cur === "pt" || d.delta.cur === "counters")) return "pump";
    return "target";
  }
  if (e.fromAb === "(cast)") return "castSpell";
  var toOn = (to.ab.filter(function (a) { return a.id === e.toAb; })[0] || {}).on || {};
  if (toOn.e === "life") return "lifegain";
  if (toOn.e === "move" && toOn.to === GY && toOn.from === HAND) return "discard";
  if (toOn.e === "move" && toOn.to === GY) return "sacrifice";
  if (toOn.e === "move" && toOn.to === BF && toOn.obj && toOn.obj.types && toOn.obj.types.indexOf("land") >= 0) return "land";
  if (toOn.e === "move" && toOn.to === BF) return "replay";
  if (toOn.e === "move" && toOn.to === STACK) return "castSpell";
  return "other";
}
var VERB_PHRASE = {
  sacrifice: "Sacrifice small creatures", lifegain: "Gain life", land: "Play lands", castSpell: "Cast cheap spells",
  discard: "Discard cards", replay: "Replay creatures to repeat their enter effects", repeat: "Double your triggers",
  scale: "Double your counters and tokens", pump: "Boost one creature", reanimate: "Bring creatures back",
  target: "Target your own creatures", other: "Combine effects"
};
var VERB_ORDER = ["sacrifice", "lifegain", "land", "discard", "replay", "castSpell", "repeat", "scale", "pump", "reanimate", "target", "other"];
function outputsPhrase(cluster) {
  var out = [], names = cluster.cards, p = cluster.parts;
  function any(test) { return names.some(function (n) { return CARDS[n].ab.some(function (a) { return (a.do || []).some(function (d) { return d.delta && test(d.delta, a); }); }); }); }
  if (p.cards >= 1.5) out.push("draw cards");
  if (p.damage >= 1 && any(function (d, a) { return d.cur === "damage" && a.kind === "trigger"; })) out.push("drain life");
  if (any(function (d) { return d.cur === "counters" && d.kind === "+1/+1" && (d.op === "mul" || d.on === "self"); })) out.push("grow a creature");
  if (p.oppDiscard >= 2) out.push("empty the opponent's hand");
  if (any(function (d) { return d.cur === "token" && d.obj.types.indexOf("creature") >= 0; }) && out.length < 2) out.push("make extra creatures");
  if (!out.length) out.push("hit harder");
  return out.slice(0, 2).join(" & ");
}
function leadVerb(edges) {
  var verbs = {};
  edges.forEach(function (e) { verbs[edgeVerb(e)] = true; });
  return VERB_ORDER.filter(function (x) { return verbs[x]; })[0] || "other";
}
function bestEdge(edges) {
  function rank(e) { return e.kind === "repeat" || e.kind === "scale" ? 0 : e.kind === "event" && e.via !== "intrinsic" ? 1 : e.kind === "supply" && e.via === "cost" ? 2 : e.kind === "event" ? 3 : e.kind === "supply" && !e.generic ? 4 : 5; }
  return edges.slice().sort(function (a, b) { return rank(a) - rank(b); })[0];
}
function edgeSentence(e) {
  var v = edgeVerb(e);
  if (e.kind === "repeat") return e.from + " makes " + e.to + "'s trigger happen twice";
  if (e.kind === "scale") return e.from + " doubles the counters or tokens " + e.to + " makes";
  if (e.kind === "supply") {
    if (v === "sacrifice") return (/token/.test(e.fromAb) ? "the " + e.fromAb : e.from) + " is cheap fodder for " + e.to + " to sacrifice";
    if (v === "replay") return e.to + " picks " + e.from + " back up so its enter effect happens again";
    if (v === "reanimate") return e.to + " can bring " + e.from + " back";
    return e.from + " is a creature " + e.to + " can boost";
  }
  if (v === "land") return "every land " + e.from + " puts onto the battlefield triggers " + e.to;
  if (v === "lifegain") return "the life " + e.from + " gains triggers " + e.to;
  if (v === "castSpell") return "casting " + e.from + " triggers " + e.to;
  if (v === "discard") return "the card " + e.from + " discards triggers " + e.to;
  if (v === "sacrifice") return "each creature " + e.from + " sends to the graveyard triggers " + e.to;
  if (v === "replay") return e.from + " puts " + e.to + " back onto the battlefield, so its enter effect happens again";
  return e.from + " triggers " + e.to;
}
function liftTail(c) {
  var bits = [];
  if (c.parts.cards >= 1 && c.valueLift >= 0.5) bits.push(c.parts.cards.toFixed(0) + " extra card" + (c.parts.cards >= 2 ? "s" : ""));
  if (c.parts.damage >= 1 && c.valueLift >= 0.5) bits.push(c.parts.damage + " life drained");
  if (c.parts.oppDiscard >= 2) bits.push(c.parts.oppDiscard + " cards stripped from the opponent");
  if (c.turnsFaster >= 0.25) {
    var first = c.ktOff === null ? "; together they win on turn " + c.killTurn + ", which they do not manage within 8 turns otherwise"
                                 : "; together they win about " + c.turnsFaster.toFixed(1) + " turns sooner (turn " + c.killTurn + ")";
    return first + (bits.length ? ", with " + bits.join(" and ") : "");
  }
  if (bits.length) return "; over 8 turns that is " + bits.join(" and ") + (c.turnsFaster <= -0.25 ? ", at the cost of a slower clock" : "");
  return "; together that is worth about " + c.lift.toFixed(1) + " mana over 8 turns";
}
var TRAP_TEXT = {
  "event:obj.token": function (e, thing) { return e.to + " only counts nontoken creatures, so " + thing + " dying does not trigger it."; },
  "event:cause": function (e) { return e.to + " only triggers if you cast it; " + e.from + " puts it onto the battlefield without casting."; },
  "supply:obj.ctrl": function (e) { return e.from + " gives its tokens to your opponent, so they cannot pay for " + e.to + "."; },
  "scale:obj.ctrl": function (e) { return e.from + " only doubles tokens you create; " + e.to + " gives its tokens to your opponent."; },
  "scale:cost": function (e) { return e.from + " only changes effects; " + e.to + " adds its counters as a cost."; },
  "repeat:kind": function (e) { return e.from + " repeats triggered abilities; " + e.to + "'s ability is not a trigger."; },
  "supply:obj.powerMax": function (e) { return e.from + " has too much power for " + e.to + "."; },
  "supply:obj.mvMax": function (e) { return e.from + " costs too much for " + e.to + "."; }
};

function formatUX(graph, lift) {
  var tricks = [], blurbs = [], traps = [], seen = {}, hidden = 0;
  function clusterEdges(names, specificOnly) {
    return graph.edges.filter(function (e) {
      return names.indexOf(e.from) >= 0 && names.indexOf(e.to) >= 0 && e.from !== e.to && e.r !== "near" && e.via !== "latent" && (!specificOnly || !e.generic);
    });
  }
  function connected(names) {                     // every card has a specific (non-generic) edge inside the cluster
    var es = clusterEdges(names, true);
    return names.every(function (n) { return es.some(function (e) { return e.from === n || e.to === n; }); });
  }
  var cand = lift.triples.filter(function (t) { return t.overBestPair > 0.3 && connected(t.cards); })
    .concat(lift.pairs.filter(function (p) { return p.lift > 0.5 || p.valueLift >= 1.5; }));
  cand.forEach(function (c) { c.score = Math.max(c.lift, c.valueLift); });
  cand.sort(function (a, b) { return b.score - a.score; });
  cand.forEach(function (c) {
    var specific = clusterEdges(c.cards, true), edges = specific.length ? specific : clusterEdges(c.cards, false);
    var verb = leadVerb(edges);
    if (seen["v" + verb] || tricks.length >= 8) return;
    seen["v" + verb] = true;
    tricks.push({ name: verb === "replay" ? VERB_PHRASE[verb] : VERB_PHRASE[verb] + " to " + outputsPhrase(c), cards: c.cards, lift: c.lift, valueLift: c.valueLift,
                  turnsFaster: c.turnsFaster, killTurn: c.killTurn, declines: c.declines });
  });
  lift.pairs.filter(function (p) { var b = bestEdge(p.edges); return (p.lift > 0.3 || p.valueLift >= 1) && (!b.generic || b.via === "cost"); })
    .sort(function (a, b) { return Math.max(b.lift, b.valueLift) - Math.max(a.lift, a.valueLift); }).forEach(function (p) {
      var b = bestEdge(p.edges);
      if (blurbs.length >= 14) return;
      if (b.generic) { if (seen["g" + b.to]) return; seen["g" + b.to] = true; }   // one "any creature will do" line per card
      var t = edgeSentence(b) + liftTail(p) + ".";
      blurbs.push({ cards: p.cards, lift: p.lift, text: t.charAt(0).toUpperCase() + t.slice(1) });
    });
  graph.edges.filter(function (e) { return e.r === "near"; }).forEach(function (e) {
    if (e.kind === "supply" && e.why === "obj.token" && e.wantsToken) { hidden++; return; }   // "a creature is not a token": true, not a trap
    if (e.kind === "supply" && e.why === "obj.ctrl" && e.via !== "cost") { hidden++; return; }
    var f = TRAP_TEXT[e.kind + ":" + e.why];
    if (!f) { hidden++; return; }
    var thing = /token/.test(e.fromAb) ? "the " + e.fromAb.replace(/ (dies|from).*/, "") : (e.using[0] ? "the " + e.using[0].replace(/ from.*/, "") : "a token");
    var text = f(e, thing);
    if (seen[text]) return;
    seen[text] = true;
    traps.push({ from: e.from, to: e.to, field: e.why, text: text });
  });
  return { tricks: tricks, blurbs: blurbs, traps: traps, hiddenNearMisses: hidden };
}


/* ================================================================== */
/* 11. compilePool(): FULL-POOL COMPILER (spec v0.3)                   */
/* ================================================================== */
// Stage 1 is the workbook's own grammar splitter: one Card_Abilities row per
// ability (Kind, When, If, costs, Does, Atoms). Stage 2, here, turns each row
// into Event Ledger JSON. An ability counts as compiled only when EVERY atom
// on its row has a handler and every quantity it needs was read from the
// text; otherwise it becomes { kind: "opaque", atoms, text } and is ignored
// by the graph, the sandbox and the price fit.
// Input: the two tables exactly as Sheets returns them (header row + rows).
// Reads card physics only. USD is carried along solely for the optional
// maxPrice budget filter and is never used to judge a card.

var NUMW = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
function numWord(s) { s = String(s).toLowerCase(); return NUMW[s] !== undefined ? NUMW[s] : (/^\d+$/.test(s) ? parseInt(s, 10) : null); }
var NW = "(a|an|one|two|three|four|five|six|seven|eight|nine|ten|x|\\d+)";
var EVERGREEN = ["flying", "trample", "lifelink", "haste", "vigilance", "deathtouch", "first strike", "double strike",
  "flash", "reach", "menace", "ward", "hexproof", "defender", "prowess", "indestructible"];
var CARD_TYPES = ["creature", "artifact", "enchantment", "land", "planeswalker", "battle", "instant", "sorcery", "kindred"];

function tableRows(values) {
  var H = values[0], out = [], i, j;
  for (i = 1; i < values.length; i++) { var o = {}; for (j = 0; j < H.length; j++) o[H[j]] = values[i][j] || ""; out.push(o); }
  return out;
}
function parseTypeLine(t) {
  var parts = String(t).split("—"), left = parts[0].toLowerCase().split(/\s+/).filter(Boolean);
  return { types: left.filter(function (w) { return CARD_TYPES.indexOf(w) >= 0; }),
           legendary: left.indexOf("legendary") >= 0, basic: left.indexOf("basic") >= 0,
           sub: parts[1] ? parts[1].trim().split(/\s+/).filter(Boolean) : [] };
}
function pipCount(cost) {
  var p = { W: 0, U: 0, B: 0, R: 0, G: 0 }, m, re = /\{([^}]+)\}/g;
  while ((m = re.exec(cost))) m[1].split("/").forEach(function (s) { if (p[s] !== undefined) p[s] += 1; });
  return p;
}
var RARITY_RANK = { common: 0, uncommon: 1, rare: 2, mythic: 3 };

// ----- listeners -----
function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
function listenerFor(base, qual, row) {
  var when = row["When (Trigger)"].toLowerCase(), other = /\banother\b/.test(when), o;
  function castOf(obj) { return move("any", STACK, obj, "cast", { by: "you" }); }
  switch (base) {
    case "self_etb": return /you cast it/.test(row["If (Condition)"].toLowerCase()) ? move("any", BF, { self: true }, "cast") : move("any", BF, { self: true });
    case "self_attacks": return { e: "attack", obj: { self: true } };
    case "self_dies": return move(BF, GY, { self: true });
    case "self_leaves_battlefield": return move(BF, "any", { self: true });
    case "end_step": return { e: "step", step: "end" };
    case "upkeep": return { e: "step", step: "upkeep" };
    case "draw_step": return { e: "step", step: "upkeep" };
    case "beginning_of_combat": return { e: "step", step: "combat" };
    case "main_phase": return { e: "step", step: "main" };
    case "cast_any_spell": o = {}; if (/^mv_ge_(\d+)$/.test(qual)) o.mvMin = parseInt(RegExp.$1, 10); else if (qual) return null; return castOf(o);
    case "cast_noncreature": return qual ? null : castOf({ notTypes: ["creature"] });
    case "cast_instant_sorcery": return qual ? null : castOf({ types: ["instant", "sorcery"] });
    case "cast_creature": return qual ? null : castOf({ types: ["creature"] });
    case "cast_artifact": return qual ? null : castOf({ types: ["artifact"] });
    case "cast_enchantment": return qual ? null : castOf({ types: ["enchantment"] });
    case "other_creature_etb":
      if (/^has_([a-z_]+)_req$/.test(qual)) { return move("any", BF, { types: ["creature"], ctrl: "you", other: true, kw: [RegExp.$1.replace(/_/g, " ")] }); }   // v0.4
      o = { types: ["creature"], ctrl: "you", other: true };
      if (qual === "power_le_2") o.powerMax = 2; else if (qual === "nontoken_only") o.token = false; else if (qual) return null;
      return move("any", BF, o);
    case "land_enters": return qual ? null : move("any", BF, { types: ["land"], ctrl: "you" });
    case "artifact_etb": o = { types: ["artifact"], ctrl: "you" }; if (qual === "nontoken_only") o.token = false; else if (qual) return null; return move("any", BF, o);
    case "enchantment_etb": return qual ? null : move("any", BF, { types: ["enchantment"], ctrl: "you" });
    case "token_etb": return qual ? null : move("any", BF, { token: true, ctrl: "you" });
    case "subtype_etb": return qual ? move("any", BF, { sub: [cap(qual)], ctrl: "you", other: true }) : null;
    case "combat_damage_to_player": return qual === "self" ? { e: "damage", obj: { self: true }, to: "player" } : (qual ? null : { e: "damage", obj: { types: ["creature"], ctrl: "you" }, to: "player" });
    case "you_attack": return qual ? null : { e: "attack", obj: { types: ["creature"], ctrl: "you" }, oncePerTurn: true };
    case "own_creature_attacks": return qual ? null : { e: "attack", obj: { types: ["creature"], ctrl: "you" } };
    case "life_gained": return qual ? null : { e: "life", dir: "gain", who: "you" };
    case "own_creature_dies": o = { types: ["creature"], ctrl: "you" }; if (other) o.other = true; return qual ? null : move(BF, GY, o);
    case "any_creature_dies": return qual ? null : move(BF, GY, { types: ["creature"] });
    case "nontoken_creature_dies": o = { types: ["creature"], ctrl: "you", token: false }; if (other) o.other = true; return move(BF, GY, o);
    case "opp_creature_dies": return qual ? null : move(BF, GY, { types: ["creature"], ctrl: "opp" });
    case "you_discard": return qual ? null : move(HAND, GY, {}, "discard", { by: "you" });
    case "draw_card": return qual ? null : move(LIB, HAND, {}, "draw", { by: "you" });
    case "player_sacrifices_permanent": return qual ? null : move(BF, GY, { ctrl: "you" }, "sacrifice");
    case "any_to_gy_from_battlefield": if (/^this /.test(when)) return move(BF, GY, { self: true });   // v0.5: "this enchantment is put into a graveyard from the battlefield"
      return qual ? null : move(BF, GY, { ctrl: "you" });
    case "card_leaves_your_gy": return qual ? null : move(GY, "any", {});
    case "counter_placed": return qual ? null : { e: "counter", dir: "add" };
    case "self_becomes_tapped": return { e: "tap", obj: { self: true } };
    case "self_targeted": return { e: "target", obj: { self: true } };
    case "perm_card_to_gy_anywhere": return qual ? null : move("any", GY, { types: PERMANENT_TYPES, token: false, ctrl: "you" });   // v0.5 D1: discard, mill, surveil, sacrifice, death, fetchlands
    case "second_spell_turn": return qual ? null : { e: "move", from: "any", to: STACK, obj: {}, cause: "cast", by: "you", nth: 2, oncePerTurn: true };   // v0.5: flurry
    case "you_cycle": return { e: "cycle" };
  }
  return null;
}

// Fallback for trigger rows that carry no "on:" atom: read the trigger phrase.
function whenListener(when) {
  var w = String(when).toLowerCase().trim(), m, o;
  // v0.4: keyword-qualified triggers
  if ((m = /^(a|another) creature you control with (flying|deathtouch|trample|lifelink|haste|vigilance|first strike|double strike|flash|reach|menace) (enters|attacks|dies)$/.exec(w))) {
    o = { types: ["creature"], ctrl: "you", kw: [m[2]] }; if (m[1] === "another") o.other = true;
    return m[3] === "enters" ? move("any", BF, o) : m[3] === "dies" ? move(BF, GY, o) : { e: "attack", obj: o };
  }
  if ((m = /^you cast a creature spell with (flying|deathtouch|trample|lifelink|haste|vigilance|first strike|double strike|flash|reach|menace)$/.exec(w))) return move("any", STACK, { types: ["creature"], kw: [m[1]] }, "cast", { by: "you" });
  if ((m = /^one or more creatures you control with (flying|deathtouch|trample|lifelink|haste|vigilance|first strike|double strike|flash|reach|menace) (attack|deal combat damage to a player)$/.exec(w))) return m[2] === "attack" ? { e: "attack", obj: { types: ["creature"], ctrl: "you", kw: [m[1]] }, oncePerTurn: true } : { e: "damage", obj: { types: ["creature"], ctrl: "you", kw: [m[1]] }, to: "player" };
  var selfish = !/^(a|an|another|one or more|each|you|the|an opponent|enchanted|equipped)\b/.test(w) && !/you control|or another/.test(w);
  if (selfish && /\benters$/.test(w)) return move("any", BF, { self: true });
  if (selfish && /\battacks$/.test(w)) return { e: "attack", obj: { self: true } };
  if (selfish && /\bdies$/.test(w)) return move(BF, GY, { self: true });
  if (selfish && /deals combat damage to a player$/.test(w)) return { e: "damage", obj: { self: true }, to: "player" };
  if (selfish && /becomes tapped$/.test(w)) return { e: "tap", obj: { self: true } };
  if (selfish && /leaves the battlefield$/.test(w)) return move(BF, "any", { self: true });
  if (/^the beginning of your end step$/.test(w)) return { e: "step", step: "end" };
  if (/^the beginning of your upkeep$/.test(w)) return { e: "step", step: "upkeep" };
  if (/^the beginning of combat on your turn$/.test(w)) return { e: "step", step: "combat" };
  if (/^the beginning of your (first |precombat |second |postcombat )?main phase$/.test(w)) return { e: "step", step: "main" };
  if (/^you tap a creature for mana$/.test(w)) return { e: "tap", obj: { types: ["creature"], ctrl: "you" }, forMana: true };   // v0.5 D2: mana multiplication
  if (/^you gain life$/.test(w)) return { e: "life", dir: "gain", who: "you" };
  if (/^you draw a card$/.test(w)) return move(LIB, HAND, {}, "draw", { by: "you" });
  if (/^you discard (a|one or more) cards?$/.test(w)) return move(HAND, GY, {}, "discard", { by: "you" });
  if (/^you attack$/.test(w)) return { e: "attack", obj: { types: ["creature"], ctrl: "you" }, oncePerTurn: true };
  if (/^you sacrifice (a|another|one or more) (permanents?|creatures?|artifacts?)$/.test(w)) return move(BF, GY, { ctrl: "you" }, "sacrifice");
  if ((m = /^you cast an? (noncreature |creature |artifact |enchantment |instant or sorcery )?spell$/.exec(w))) {
    o = {}; var k = (m[1] || "").trim();
    if (k === "noncreature") o.notTypes = ["creature"]; else if (k === "instant or sorcery") o.types = ["instant", "sorcery"]; else if (k) o.types = [k];
    return move("any", STACK, o, "cast", { by: "you" });
  }
  if ((m = /^(a|another|one or more) (other )?(nontoken )?(creature|artifact|enchantment|land|token|permanent)s? you control (enters?|dies|die|attacks?|deals? combat damage to a player)$/.exec(w))) {
    o = { ctrl: "you" }; if (m[4] !== "token" && m[4] !== "permanent") o.types = [m[4]]; if (m[4] === "token") o.token = true;
    if (m[3]) o.token = false; if (m[1] === "another" || m[2]) o.other = true;
    if (/^enter/.test(m[5])) return move("any", BF, o);
    if (/^die/.test(m[5])) return move(BF, GY, o);
    if (/^attack/.test(m[5])) return { e: "attack", obj: o };
    return { e: "damage", obj: o, to: "player" };
  }
  if ((m = /^(?:this creature or another|a|an|another|one or more) (nontoken )?([a-z]+?)s? you control (enters?|dies|die|attacks?)$/.exec(w))) {
    o = { sub: [cap(m[2])], ctrl: "you" }; if (m[1]) o.token = false; if (/^another/.test(w)) o.other = true;
    if (/^enter/.test(m[3])) return move("any", BF, o);
    if (/^die/.test(m[3])) return move(BF, GY, o);
    return { e: "attack", obj: o };
  }
  if (/^equipped creature attacks$|^enchanted creature attacks$/.test(w)) return { e: "attack", obj: { types: ["creature"], ctrl: "you", attached: true } };
  if (/^a creature dies$|^one or more creatures die$/.test(w)) return move(BF, GY, { types: ["creature"] });
  if (/^one or more \+1\/\+1 counters are put on/.test(w)) return { e: "counter", dir: "add", kind: "+1/+1" };
  return null;
}
var MANA_SYM = { w: "W", u: "U", b: "B", r: "R", g: "G", c: "C" };
// Effects readable from the text alone, used when a row has no effect atom.
function textEffects(t, atoms, kind) {
  var out = [], m, k;
  if (/^add /.test(t) || / add \{/.test(t) || /add (one|two|three|x) mana/.test(t)) {
    var cols = [], re = /\{([wubrgc])\}/g; while ((m = re.exec(t))) if (cols.indexOf(MANA_SYM[m[1]]) < 0) cols.push(MANA_SYM[m[1]]);
    if (/mana of any (one )?(color|type)|any color/.test(t)) cols = ["W", "U", "B", "R", "G"];
    if (cols.length) return [{ delta: { cur: "mana", n: 1, colors: cols, restricted: /spend this mana only/.test(t) } }];
  }
  if ((m = /deals? (\d+) damage to/.exec(t))) { var d = EMIT.damage(t, atoms); if (d) out = out.concat(d); }
  EVERGREEN.forEach(function (kw) { if (new RegExp("(gains?|has|have) [a-z, ]*" + kw).test(t)) out.push({ delta: { cur: "grant", kw: kw, until: /until end of turn/.test(t) ? "eot" : undefined } }); });
  if (/can't be blocked/.test(t)) out.push({ delta: { cur: "evasion", mode: "unblockable" } });
  if ((m = /gets? \+(\d+)\/\+(\d+)/.exec(t))) out.push({ delta: { cur: "pt", n: [parseInt(m[1], 10), parseInt(m[2], 10)], on: /^(equipped|enchanted)/.test(t) ? "attached" : /creatures you control/.test(t) ? "team" : "self", until: /until end of turn/.test(t) ? "eot" : undefined } });
  if ((m = new RegExp("put " + NW + " ([a-z]+) counters? on (this|it|~|[a-z]+\\b)").exec(t)) && m[2] !== "+1/+1") out.push({ emits: { e: "counter", dir: "add", kind: m[2], obj: "$self" }, delta: { cur: "counters", op: "add", n: numWord(m[1]) || 1, kind: m[2], on: "self" } });
  if ((m = new RegExp("remove " + NW + " -1/-1 counters? from (this|it)\\b").exec(t))) out.push({ emits: { e: "counter", dir: "remove", kind: "-1/-1", obj: "$self" }, delta: { cur: "counters", op: "add", n: numWord(m[1]) || 1, kind: "+1/+1", on: "self", shrinkUndo: true } });   // v0.5 D1
  if ((m = /put (that many|a|one|two) \+1\/\+1 counters? on (this creature|it)\b/.exec(t))) out.push({ emits: { e: "counter", dir: "add", kind: "+1/+1", obj: "$self" }, delta: { cur: "counters", op: "add", n: m[1] === "two" ? 2 : 1, kind: "+1/+1", on: "self" } });   // v0.5: rows with a trigger atom but no effect atom
  if (/^untap (this|it|target|all)/.test(t)) out.push({ delta: { cur: "untap", n: 1 } });
  if (/^sacrifice (this|it)\b/.test(t)) out.push({ delta: { cur: "selfSacrifice", n: 1 } });
  if (/look at the top [a-z]+ cards of your library.*put (it|that card|one of them|them) into your hand/.test(t)) out.push({ emits: DRAW(), delta: { cur: "cards", n: 1, selection: true } });
  if (/^(it|she|he|they|this creature) connives?/.test(t)) out.push({ emits: DRAW(), delta: { cur: "connive", n: 1 } });
  if (/explores?\b/.test(t)) out.push({ delta: { cur: "explore", n: 1 } });
  if (/exile (up to (one|two) )?target cards? from (a|an opponent's|a single) graveyard|exile target player's graveyard/.test(t)) out.push({ delta: { cur: "gyHate", n: 1 } });
  return out;
}

// ----- effects -----
// Each handler reads the "Does" text and returns a list of effect items, or
// null when the quantity or the target could not be read.
function targetTypes(text, verb) {
  var m = new RegExp(verb + " (?:up to (?:one|two|three) )?(?:another |other )?target ([^.]*)").exec(text);
  if (!m) return null;
  var clause = m[1].split(/ and (?=[a-z]+ target)| unless | if | then /)[0], excluded = [], types = [], re = /non(creature|land|artifact|enchantment|planeswalker)/g, x;
  while ((x = re.exec(clause))) excluded.push(x[1]);
  var bare = clause.replace(/non[a-z]+/g, " ");
  if (/permanent|spell or permanent/.test(bare)) types = ["creature", "artifact", "enchantment", "planeswalker"].filter(function (t) { return excluded.indexOf(t) < 0; });
  else ["creature", "artifact", "enchantment", "planeswalker", "land", "vehicle", "battle"].forEach(function (t) { if (new RegExp("\\b" + t).test(bare)) types.push(t === "vehicle" ? "artifact" : t); });
  return types.length ? types : null;
}
function polarity(atoms, fallback, text) {
  var tm = text ? /target ([^.,;]*)/.exec(text) : null;
  if (tm && /\byou control\b/.test(tm[1]) && !/don't control/.test(tm[1])) return { ctrl: "you" };   // v0.3.1: "target creature you control" is never opposing removal
  if (atoms.indexOf("pol:opp_only") >= 0) return { ctrl: "opp" };
  if (atoms.indexOf("pol:own_only") >= 0) return { ctrl: "you" };
  return { defaultCtrl: fallback };
}
function withPol(obj, pol) { var t = { zone: BF, obj: obj }; if (pol.ctrl) t.obj.ctrl = pol.ctrl; else t.defaultCtrl = pol.defaultCtrl; return t; }

var EMIT = {
  draw: function (t) {
    var m = new RegExp("draws? " + NW + " (?:additional )?cards?").exec(t), n = m ? numWord(m[1]) : null;
    if (m && m[1] === "x") return [{ emits: DRAW(), delta: { cur: "cards", n: 2, variable: true } }];
    return n === null ? null : [{ emits: DRAW(), delta: { cur: "cards", n: n } }];
  },
  damage: function (t, atoms) {
    if (/deals? damage equal to (its|their) power to/.test(t)) return [{ target: { zone: BF, obj: { types: ["creature"], ctrl: "you" } } }, { target: { zone: BF, obj: { types: ["creature", "planeswalker"], ctrl: "opp" } }, delta: { cur: "removal", mode: "fight", oneWay: true, n: { ref: "target1.power" } } }];
    var m = /deals? (\d+|x) damage to ([^.]*)/.exec(t);
    if (!m) return null;
    var n = m[1] === "x" ? 3 : parseInt(m[1], 10), to = m[2], variable = m[1] === "x";
    if (/^each creature|^each other creature|all creatures/.test(to)) return [{ emits: move(BF, GY, "$eachCreature", "lethal"), delta: { cur: "removal", mode: "sweepDamage", n: { base: n } } }];
    if (/any target|each opponent|target opponent|target player|that player|each player|any other target|any one target/.test(to) || atoms.indexOf("emit:noncombat_damage_opp") >= 0 && !/target creature/.test(to))
      return [{ emits: { e: "life", dir: "lose", who: "opp" }, delta: { cur: "damage", n: n, variable: variable, anyTarget: /any target|any other target|any one target/.test(to) } }];
    if (/target (attacking |blocking |tapped )?(creature|planeswalker|permanent|battle)|creature or|that creature|it\b/.test(to))
      return [{ target: withPol({ types: ["creature", "planeswalker"] }, polarity(atoms, "opp", t)), emits: { e: "damage", obj: "$self", to: "$target" }, delta: { cur: "removal", mode: "damage", n: { base: n }, variable: variable } }];
    return null;
  },
  opp_life_loss: function (t) { var m = /loses? (\d+) life/.exec(t); return m ? [{ emits: { e: "life", dir: "lose", who: "opp" }, delta: { cur: "damage", n: parseInt(m[1], 10) } }] : null; },
  life_gain: function (t) {
    var m = /gains? (\d+) life/.exec(t);
    if (m) return [{ emits: { e: "life", dir: "gain", who: "you" }, delta: { cur: "life", n: parseInt(m[1], 10) } }];
    return /gains? (that much|x) life|gain life equal/.test(t) ? [{ emits: { e: "life", dir: "gain", who: "you" }, delta: { cur: "life", n: 2, variable: true } }] : null;
  },
  life_loss_self: function (t) { var m = /you lose (\d+) life|loses? (\d+) life|deals (\d+) damage to you/.exec(t); return m ? [{ emits: { e: "life", dir: "lose", who: "you" }, delta: { cur: "life", n: -parseInt(m[1] || m[2] || m[3], 10) } }] : null; },
  token_creature: function (t) {
    var re = new RegExp("creates? " + NW + " (?:tapped )?(?:legendary )?(\\d+)/(\\d+) ([^.]*?)creature tokens?([^.]*)", "g"), m, out = [];
    while ((m = re.exec(t))) {
      var n = m[1] === "x" ? 2 : numWord(m[1]), words = m[4].replace(/\b(white|blue|black|red|green|colorless|and|artifact|enchantment|legendary|tapped)\b/g, "").trim().split(/\s+/).filter(Boolean);
      var kw = EVERGREEN.filter(function (k) { return new RegExp("with [^.]*" + k).test(m[5]); });
      var obj = token((words.map(cap).join(" ") || "Creature") + " token", /artifact/.test(m[4]) ? ["creature", "artifact"] : ["creature"], words.map(cap), "you", [parseInt(m[2], 10), parseInt(m[3], 10)], kw);
      out.push({ emits: move(NOWHERE, BF, obj, "put"), delta: { cur: "token", n: n, obj: obj, variable: m[1] === "x" } });
    }
    return out.length ? out : null;
  },
  p1p1_counter_placed: function (t, atoms) {
    var m = new RegExp(NW + " \\+1/\\+1 counters? on ([^.,]*)").exec(t);
    if (!m) return null;
    var n = m[1] === "x" ? 2 : numWord(m[1]), where = m[2], on;
    if (/each (other )?creature you control|each of|creatures you control/.test(where)) on = "team";
    else if (/^(this|it\b|that creature|~)/.test(where) || /this (creature|artifact|permanent|vehicle|land)/.test(where)) on = "self";
    else if (/target|up to/.test(where)) on = "target";
    else on = "self";
    var item = { emits: { e: "counter", dir: "add", kind: "+1/+1", obj: on === "self" ? "$self" : "$target" }, delta: { cur: "counters", op: "add", n: n, kind: "+1/+1", on: on, variable: m[1] === "x" } };
    if (on === "target") item.target = withPol({ types: ["creature"] }, polarity(atoms, "you", t));
    return [item];
  },
  token_role: function (t) {                                     // v0.5: Role tokens are game rules, not card names
    var m = /creates? an? (monster|royal|sorcerer|wicked) role token attached to (it|that creature|target creature you control)/.exec(t);
    if (!m) return null;
    var obj = token(cap(m[1]) + " Role token", ["enchantment"], ["Aura", "Role"], "you");
    var out = [{ target: { zone: BF, obj: { types: ["creature"], ctrl: "you" } }, emits: move(NOWHERE, BF, obj, "put"), delta: { cur: "counters", op: "add", n: 1, kind: "+1/+1", on: "target", role: m[1] } }];
    if (m[1] === "monster") out.push({ delta: { cur: "grant", kw: "trample" } });
    if (m[1] === "royal") out.push({ delta: { cur: "grant", kw: "ward" } });
    return out;
  },
  p1p1_team: function () { return []; },
  pump: function (t, atoms) {
    var m = /gets? \+(\d+|x)\/\+(\d+|x)/.exec(t);
    if (!m) return /gets? \+\d+\/-\d+|gets? -\d+\/\+\d+/.test(t) ? [] : null;
    var p = m[1] === "x" ? 2 : parseInt(m[1], 10), q = m[2] === "x" ? 2 : parseInt(m[2], 10);
    if (/^(equipped|enchanted) creature gets/.test(t)) return [{ delta: { cur: "pt", n: [p, q], on: "attached" } }];   // v0.5
    if (/creatures you control get|each creature you control gets|other creatures you control get/.test(t)) return [{ delta: { cur: "pt", n: [p, q], on: "team", until: "eot" } }];
    if (/target creature|target [a-z]+ creature|up to (one|two) target/.test(t)) return [{ target: withPol({ types: ["creature"] }, polarity(atoms, "you", t)), emits: { e: "target", obj: "$target", by: "you" }, delta: { cur: "pt", n: [p, q], on: "target", until: "eot" } }];
    return [{ delta: { cur: "pt", n: [p, q], on: "self", until: "eot" } }];
  },
  minus_pt: function (t, atoms) {
    var m = /gets? -(\d+|x)\/-(\d+|x)/.exec(t);
    if (!m) return null;
    var n = m[2] === "x" ? 3 : parseInt(m[2], 10);
    if (/creatures your opponents control get|each creature gets|all creatures get|each other creature/.test(t)) return [{ emits: move(BF, GY, "$eachCreature", "lethal"), delta: { cur: "removal", mode: "sweepDamage", n: { base: n } } }];
    return [{ target: withPol({ types: ["creature"] }, polarity(atoms, "opp", t)), delta: { cur: "removal", mode: "damage", n: { base: n } } }];
  },
  destroy: function (t, atoms) {
    var types = targetTypes(t, "destroy");
    return types ? [{ target: withPol({ types: types }, polarity(atoms, "opp", t)), emits: move(BF, GY, "$target", "destroy"), delta: { cur: "removal", mode: "destroy" } }] : null;
  },
  exile_target: function (t, atoms) {
    var types = targetTypes(t, "exile");
    return types ? [{ target: withPol({ types: types }, polarity(atoms, "opp", t)), emits: move(BF, EXILE, "$target", "exile"), delta: { cur: "removal", mode: "destroy", exile: true } }] : null;
  },
  exile_until_leaves: function (t, atoms) {
    var types = targetTypes(t, "exile");
    return types ? [{ target: withPol({ types: types }, polarity(atoms, "opp", t)), emits: move(BF, EXILE, "$target", "exile"), delta: { cur: "removal", mode: "destroy", exile: true, untilLeaves: true } }] : null;
  },
  sweeper: function (t, atoms) {
    var dm = /deals? (\d+) damage to each/.exec(t) || /creatures? [a-z' ]*gets? -\d+\/-(\d+)/.exec(t);
    if (dm) return [{ emits: move(BF, GY, "$eachCreature", "lethal"), delta: { cur: "removal", mode: "sweepDamage", n: { base: parseInt(dm[1], 10) }, oneSided: atoms.indexOf("pol:opp_only") >= 0 || /your opponents control|you don't control/.test(t) } }];
    return [{ emits: move(BF, GY, "$eachCreature", "destroy"), delta: { cur: "removal", mode: "sweep", oneSided: atoms.indexOf("pol:opp_only") >= 0 || /your opponents control|you don't control/.test(t) } }];
  },
  counterspell: function (t) {
    var m = /counter target ([a-z ,]*?)spell/.exec(t);
    if (!m) return null;
    var obj = {};
    if (/noncreature/.test(m[1])) obj.notTypes = ["creature"]; else if (/creature/.test(m[1])) obj.types = ["creature"]; else if (/instant|sorcery/.test(m[1])) obj.types = ["instant", "sorcery"];
    return [{ target: { zone: STACK, obj: obj, defaultCtrl: "opp" }, emits: move(STACK, GY, "$target", "counter"), delta: (function () { var dl = { cur: "removal", mode: "counter", narrow: Object.keys(obj).length > 0 }, um = /unless its controller pays \{(\d+)\}/.exec(t); if (um) dl.window = Math.min(0.85, 0.45 + 0.12 * parseInt(um[1], 10)); return dl; })() }];   // v0.6.2 (a3)
  },
  bounce: function (t, atoms) {
    var types = targetTypes(t, "return");
    return types ? [{ target: withPol({ types: types }, polarity(atoms, "opp", t)), emits: move(BF, HAND, "$target", "bounce"), delta: { cur: "removal", mode: "bounce" } }] : null;
  },
  bounce_own: function () { return []; },
  fight: function (t, atoms) { return [{ target: { zone: BF, obj: { types: ["creature"], ctrl: "you" } } }, { target: { zone: BF, obj: { types: ["creature"], ctrl: "opp" } }, delta: { cur: "removal", mode: "fight", n: { ref: "target1.power" } } }]; },
  tap_down: function () { return [{ delta: { cur: "tapDown", n: 1 } }]; },
  opp_discard: function (t) { var m = new RegExp("discards? " + NW + " cards?").exec(t), n = m ? numWord(m[1]) : (/discards? (their|your) hand/.test(t) ? 3 : null); return n === null ? null : [{ emits: move(HAND, GY, { types: "?", ctrl: "opp" }, "discard", { by: "opp" }), delta: { cur: "cards", n: n, who: "opp" } }]; },
  opp_edict: function () { return [{ emits: move(BF, GY, { types: ["creature"], ctrl: "opp" }, "sacrifice"), delta: { cur: "removal", mode: "edict" } }]; },
  discard_self: function (t) { var m = new RegExp("discards? " + NW + " cards?").exec(t), n = m ? numWord(m[1]) : null; return n === null ? null : [{ emits: move(HAND, GY, { types: "?", token: false, ctrl: "you" }, "discard", { by: "you" }), delta: { cur: "cards", n: -n } }]; },
  scry: function (t) { var m = /scry (\d+|x)/.exec(t); return m ? [{ emits: { e: "scry" }, delta: { cur: "scry", n: m[1] === "x" ? 2 : parseInt(m[1], 10) } }] : null; },
  surveil: function (t) { var m = /surveil (\d+|x)/.exec(t); return m ? [{ emits: move(LIB, GY, { types: "?", token: false, ctrl: "you" }, "surveil"), delta: { cur: "surveil", n: m[1] === "x" ? 2 : parseInt(m[1], 10) } }] : null; },
  mill_self: function (t) { var m = new RegExp("mills? " + NW + " cards?").exec(t), n = m ? (m[1] === "x" ? 3 : numWord(m[1])) : null; return n === null ? null : [{ emits: move(LIB, GY, { types: "?", token: false, ctrl: "you" }, "mill"), delta: { cur: "mill", n: n } }]; },
  mill_opp: function (t) { var m = new RegExp("mills? " + NW + " cards?").exec(t); return m ? [{ delta: { cur: "millOpp", n: m[1] === "x" ? 3 : numWord(m[1]) } }] : null; },
  reanimate: function (t) {
    var o = { types: ["creature"], token: false, ctrl: "you" }, m = /mana value (\d+) or less/.exec(t);
    var tm = /return (?:up to (?:one|two) )?target ([a-z, -]+?) cards? (?:with [^.]*?)?from your graveyard to the battlefield/.exec(t);   // v0.5 D2: which card types can come back
    if (tm) {
      var words = tm[1].replace(/non-aura /g, ""), ty = ["creature", "artifact", "enchantment", "planeswalker", "land"].filter(function (x) { return new RegExp("(^|[^a-z])" + x).test(words); });
      if (/(^|[^a-z])permanent/.test(words)) ty = PERMANENT_TYPES;
      if (ty.length) o.types = ty;
      if (/non-aura/.test(tm[1])) o.notSub = ["Aura"];
    } else if (!/creature/.test(t)) o.types = PERMANENT_TYPES;
    if (m) o.mvMax = parseInt(m[1], 10);
    return [{ target: { zone: GY, obj: o }, emits: move(GY, BF, "$target", "put"), delta: { cur: "reanimate", n: 1 } }];
  },
  blink: function () { return [{ target: { zone: BF, obj: { types: ["creature"], ctrl: "you" } }, emits: move(BF, EXILE, "$target", "exile") }, { emits: move(EXILE, BF, "$target", "put"), delta: { cur: "blink", n: 1 } }]; },
  land_to_battlefield: function (t, atoms) {
    var theirs = atoms.indexOf("pol:opponent_gains_resource") >= 0 || /(its|their) (controller|owner) (may )?search/.test(t);   // the land goes to the opponent
    return [{ emits: move(LIB, BF, { card: "land", types: ["land"], sub: [], token: false, ctrl: theirs ? "opp" : "you", mv: 0 }, "put"), delta: theirs ? { cur: "info", oppLand: true } : { cur: "ramp", n: 1 } }];
  },
  anthem: function (t) { var m = /get \+(\d+)\/\+(\d+)/.exec(t); return m ? [{ delta: { cur: "anthem", n: [parseInt(m[1], 10), parseInt(m[2], 10)] } }] : null; },
  cost_reduction: function (t) {                                  // v0.4: what gets cheaper, and by how much
    var m = /(?:(noncreature|creature|artifact|enchantment|instant and sorcery|instant|sorcery) )?spells?(?: with (flying|deathtouch|trample|lifelink|haste|vigilance|first strike|double strike|flash|reach|menace))? you cast[^.]*?costs? \{(\d+)\} less/.exec(t), d = { cur: "costReduction", n: m ? parseInt(m[3], 10) : 1, filter: {} };
    if (m && m[1]) { if (m[1] === "noncreature") d.filter.notTypes = ["creature"]; else if (m[1] === "instant and sorcery") d.filter.types = ["instant", "sorcery"]; else d.filter.types = [m[1]]; }
    if (m && m[2]) d.filter.kw = [m[2]];
    if (/the first /.test(t)) d.firstEachTurn = true;
    var cm = /this spell costs \{(\d+)\} less to cast if it targets an? [a-z ]*?you control/.exec(t);   // v0.5 D2
    if (cm) { d.n = parseInt(cm[1], 10); d.selfOnly = true; d.cond = "targetsOwn"; }
    if (!m && !/spells? you cast/.test(t)) d.selfOnly = true;
    return [{ delta: d }];
  },
  mana_accel_nonland: function () { return [{ delta: { cur: "ramp", n: 1, perTurn: true } }]; }
};
// atoms that add information for the graph but no effect of their own
var EMIT_INFO = ["damage_to_player", "noncombat_damage_opp", "token_flier", "token_artifact", "mana", "mana_any_color", "land_drop",
  "card_leaves_gy", "creature_etb_noncast", "etb_reset", "enchantment_etb", "perm_card_to_gy_possible", "mill_self_optional", "p1p1_team"];
function artifactToken(kind) {
  return function (t) {
    var m = new RegExp("creates? " + NW + " (?:tapped )?" + kind + " tokens?", "i").exec(t);
    if (!m) return null;
    var obj = token(cap(kind) + " token", ["artifact"], [cap(kind)], "you");
    return [{ emits: move(NOWHERE, BF, obj, "put"), delta: { cur: "token", n: m[1] === "x" ? 2 : numWord(m[1]), obj: obj } }];
  };
}
["treasure", "clue", "food", "map", "lander"].forEach(function (k) { EMIT["token_" + k] = artifactToken(k); });

// ----- costs -----
function costsFor(row, atoms) {
  var out = [], oc = row["Other Cost"].toLowerCase(), does = row.Does.toLowerCase(), ok = true, m;
  if (row["Mana Cost"]) out.push({ mana: row["Mana Cost"], mv: manaValue(row["Mana Cost"]) });
  atoms.forEach(function (a) {
    if (a.indexOf("cost:") !== 0) return;
    var c = a.slice(5).replace(/^addl_/, ""), src = oc || does;
    if (c === "tap_self") out.push({ tap: true });
    else if (c === "mana_sink") { if (!row["Mana Cost"]) out.push({ mana: "?", mv: 2 }); }
    else if (c === "x_mana") out.push({ mana: "{X}", mv: 2 });
    else if (c === "sac_creature") {
      if (/sacrifice this/.test(src) && !/another/.test(src)) out.push({ demand: { zone: BF, n: 1, obj: { self: true } }, emits: move(BF, GY, "$self", "sacrifice", { cost: true }), selfSac: true });
      else out.push({ demand: { zone: BF, n: 1, obj: /another/.test(src) ? { types: ["creature"], ctrl: "you", other: true } : { types: ["creature"], ctrl: "you" } }, emits: move(BF, GY, "$paid", "sacrifice", { cost: true }) });
    } else if (c === "sac_artifact_or_token") {
      if (/sacrifice this/.test(src)) out.push({ demand: { zone: BF, n: 1, obj: { self: true } }, emits: move(BF, GY, "$self", "sacrifice", { cost: true }), selfSac: true });
      else out.push({ demand: { zone: BF, n: 1, obj: { ctrl: "you", anyOf: /creature/.test(src) ? [{ types: ["artifact"] }, { types: ["creature"] }] : [{ types: ["artifact"] }, { token: true }] } }, emits: move(BF, GY, "$paid", "sacrifice", { cost: true }) });
    } else if (c === "sac_land" || c === "sac_enchantment") out.push({ demand: { zone: BF, n: 1, obj: { self: true } }, emits: move(BF, GY, "$self", "sacrifice", { cost: true }), selfSac: true });
    else if (c === "discard_card") {
      if (/discard this card/.test(src)) out.push({ demand: { zone: HAND, n: 1, obj: { self: true } }, emits: move(HAND, GY, "$self", "discard", { cost: true, by: "you" }), fromHand: true });
      else out.push({ demand: { zone: HAND, n: 1, obj: {} }, emits: move(HAND, GY, "$paid", "discard", { cost: true, by: "you" }) });
    } else if (c === "pay_life") { m = /pay (\d+) life/.exec(src); if (m) out.push({ demand: { zone: "life", n: parseInt(m[1], 10), obj: {} }, emits: { e: "life", dir: "lose", who: "you", cost: true } }); else ok = false; }
    else if (c === "exile_self_from_gy") out.push({ demand: { zone: GY, n: 1, obj: { self: true } }, emits: move(GY, EXILE, "$self", "exile", { cost: true }), fromGraveyard: true });
    else if (c === "exile_from_gy") out.push({ demand: { zone: GY, n: 1, obj: { token: false } }, emits: move(GY, EXILE, "$paid", "exile", { cost: true }) });
    else if (c === "remove_counter") { m = new RegExp("remove " + NW + " ([a-z+/1]+) counters?").exec(src); out.push({ demand: { zone: "counters", n: m ? (numWord(m[1]) || 1) : 1, obj: { kind: m ? m[2] : "any", self: true } }, emits: { e: "counter", dir: "remove", kind: m ? m[2] : "any", obj: "$self", cost: true } }); }
    else if (c === "tap_other_untapped") out.push({ demand: { zone: BF, n: 1, obj: { types: ["creature"], ctrl: "you" } }, emits: { e: "tap", obj: "$paid", cost: true } });
    else if (c === "loyalty_plus" || c === "loyalty_minus") { m = /loyalty ([+-]?\d+)/.exec(oc); out.push({ loyalty: m ? parseInt(m[1], 10) : 0 }); }
    else ok = false;
  });
  return ok ? out : null;
}
function manaValue(cost) {
  var mv = 0, m, re = /\{([^}]+)\}/g;
  while ((m = re.exec(cost))) { if (/^\d+$/.test(m[1])) mv += parseInt(m[1], 10); else if (m[1] !== "X") mv += 1; }
  return mv;
}

// atoms that never block compilation
function benign(a) {
  return /^(pol|rst|sub|inh):/.test(a) || a === "rule:self_target_compensation" || /^rule:exile_replacement/.test(a) ||
         /^gate:(your_turn|if_cast)$/.test(a) || a === "zone:look_top_library" || /^ent:(enters_tapped|enters_tapped_conditional)$/.test(a);
}

// v0.4: text that grows with your board or graveyard
function scaleOf(t) {
  if (/for each (other )?creature you control|number of (other )?creatures you control|for each (other )?creature token/.test(t)) return "creatures";
  if (/for each artifact you control|number of artifacts you control/.test(t)) return "artifacts";
  if (/for each enchantment you control|number of enchantments you control/.test(t)) return "enchantments";
  if (/for each land you control|number of lands you control/.test(t)) return "lands";
  if (/(for each|number of) (creature |instant and sorcery |instant or sorcery |land |permanent )?cards? in your graveyard/.test(t)) return "graveyard";
  if (/where x is (this creature's|its|that creature's) power|equal to (this creature's|its) power/.test(t)) return "power";
  return null;
}
function numOf3(n) { return typeof n === "number" ? n : (n && typeof n.base === "number" ? n.base : 1); }
// v0.3.1: flashback / harmonize (cast again from the graveyard) and plot / warp (cast from exile later)
var ALTCAST = { flashback: GY, harmonize: GY, plot: EXILE, warp: EXILE };
function compileAbility(cardName, row) {
  if (row.Kind === "Alt cast") {
    var am = /\((flashback|harmonize|plot|warp)\)/.exec(row.Does.toLowerCase());
    if (am) return { ab: { id: "a" + row["#"], kind: "altcast", mode: am[1], from: ALTCAST[am[1]], cost: [{ mana: row["Mana Cost"], mv: manaValue(row["Mana Cost"]) }], mv: manaValue(row["Mana Cost"]), text: row.Does }, full: true, unhandled: [] };
  }
  var atoms = row.Atoms.split(",").map(function (s) { return s.trim(); }).filter(Boolean);
  var kind = row.Kind, text = row.Does.toLowerCase(), unhandled = [], ab = { id: "a" + row["#"], text: row.Does }, doList = [], m;
  function opaque() { var o = { id: ab.id, kind: "opaque", atoms: atoms, text: row.Does }, sc = scaleOf(text); if (sc) o.scales = sc; if (ab.on) o.on = ab.on; return { ab: o, full: false, unhandled: unhandled }; }
  if (kind === "Keyword") {
    var k = text.replace(/\s*[\d{].*$/, "").replace(/\s+—.*$/, "").trim();
    if (EVERGREEN.indexOf(k) >= 0) return { keyword: k, full: true, unhandled: [] };
    if (k === "bargain" || atoms.indexOf("kw:bargain") >= 0) return { ab: null, bargain: true, full: true, unhandled: [] };
    if (/^ward/.test(k)) return { keyword: "ward", full: true, unhandled: [] };
    if (/^enchant /.test(k)) return { flag: { enchant: k.slice(8) }, full: true, unhandled: [] };
    if (k === "changeling" || k === "convoke" || k === "improvise") return { flag: (function () { var f = {}; f[k] = true; return f; })(), full: true, unhandled: [] };
    unhandled.push("kw:" + k); return opaque();
  }
  if (kind === "Extra cost" && atoms.indexOf("kw:bargain") >= 0) return { ab: null, bargain: true, full: true, unhandled: [] };
  ab.kind = { Triggered: "trigger", Chapter: "trigger", Activated: "activated", Loyalty: "activated", Static: "static", Spell: "spell", Mode: "spell" }[kind];
  if (!ab.kind) { unhandled.push("kind:" + kind); return opaque(); }
  if (kind === "Mode") ab.mode = row["If (Condition)"];
  if (kind === "Chapter") { ab.on = move("any", BF, { self: true }); ab.chapter = true; }
  if (kind === "Loyalty") ab.loyalty = true;
  if (row["Works From"] === "graveyard") ab.zone = GY; else if (row["Works From"] === "hand") ab.zone = HAND;
  if (/once per turn/.test(row.Limits) || atoms.indexOf("rst:once_per_turn") >= 0 || atoms.indexOf("rst:trigger_once_per_turn") >= 0) ab.limit = { perTurn: 1 };
  if (/once \(exhaust\)/.test(row.Limits)) ab.limit = { once: true };
  var cond = row["If (Condition)"] && kind !== "Mode" && !/you cast it/.test(row["If (Condition)"]);
  if (cond) ab.gated = row["If (Condition)"];
  // listeners
  var ons = atoms.filter(function (a) { return a.indexOf("on:") === 0; });
  if (ab.kind === "trigger" && kind !== "Chapter") {
    var lns = [], bad = null;
    ons.forEach(function (o) {
      var mm = /^on:([a-z0-9_]+)(?:\(([^)]*)\))?$/.exec(o), l = mm ? listenerFor(mm[1], mm[2] || "", row) : null;
      if (l) lns.push(l); else bad = bad || o;
    });
    if (!ons.length) { var wl = whenListener(row["When (Trigger)"]); if (wl) lns.push(wl); else bad = "on:none"; }
    if (bad) { unhandled.push(ons.length > 1 ? "on:multiple" : bad); return opaque(); }
    lns.forEach(function (l) { if (l.oncePerTurn) { delete l.oncePerTurn; ab.limit = { perTurn: 1 }; } });
    ab.on = lns[0];
    if (lns.length > 1) ab.onAlso = lns.slice(1);
  }
  // special atoms
  var skip = {};
  atoms.forEach(function (a) {
    if (skip[a]) return;
    if ((m = /^ent:enters_with_m1m1_(\d+)$/.exec(a))) { ab.kind = "replacement"; ab.on = move("any", BF, { self: true }); doList.push({ emits: { e: "counter", dir: "add", kind: "-1/-1", obj: "$self" }, delta: { cur: "counters", op: "add", n: parseInt(m[1], 10), kind: "-1/-1", on: "self" } }); skip[a] = true; return; }   // v0.5 D1
    if (a === "emit:land_animated" && (m = /earthbend (\d+|x)/.exec(text))) {   // v0.5 D2: a land becomes an N/N haste creature that still taps for mana
      var en = m[1] === "x" ? 2 : parseInt(m[1], 10), lc = { card: "Earthbent land", types: ["land", "creature"], sub: [], token: false, ctrl: "you", power: en, toughness: en, mv: 0, kw: ["haste"] };
      doList.push({ emits: { e: "counter", dir: "add", kind: "+1/+1", obj: lc }, delta: { cur: "earthbend", n: en, obj: lc } });
      ["emit:land_animated", "emit:p1p1_counter_placed", "emit:delayed_return_on_die_or_exile", "grant:haste", "rule:animate", "rule:counter_animated_0_0"].forEach(function (x) { skip[x] = true; });
      return;
    }
    if (a === "mult:counter_double_now") { doList.push({ emits: { e: "counter", dir: "add", kind: "+1/+1", obj: "$self" }, delta: { cur: "counters", op: "mul", n: 2, kind: "+1/+1", on: "self" } }); skip[a] = true; }
    else if ((m = /^ent:enters_with_p1p1_(\d+)$/.exec(a))) { ab.kind = "replacement"; ab.on = move("any", BF, { self: true }); doList.push({ emits: { e: "counter", dir: "add", kind: "+1/+1", obj: "$self" }, delta: { cur: "counters", op: "add", n: parseInt(m[1], 10), kind: "+1/+1", on: "self" } }); skip[a] = true; }
    else if (a === "mult:trigger_additional_time(land_or_bird_etb)") { ab.kind = "modifier"; ab.mode = "repeat"; ab.extra = 1; ab.appliesTo = "trigger"; ab.on = move("any", BF, { anyOf: [{ types: ["land"] }, { sub: ["Bird"] }], ctrl: "you" }); delete ab.gated; skip[a] = true; }
    else if (a === "mult:token_double" || a === "mult:counter_double") { ab.kind = "replacement"; ab.mode = "scale"; ab.factor = 2; ab.on = a === "mult:token_double" ? move(NOWHERE, BF, { token: true, ctrl: "you" }) : { e: "counter", dir: "add", obj: { types: PERMANENT_TYPES, ctrl: "you" }, cost: false }; delete ab.gated; skip[a] = true; }
    else if (a === "kw:equip") { ab.kind = "activated"; ab.sorcery = true; doList.push({ target: { zone: BF, obj: { types: ["creature"], ctrl: "you" } }, delta: { cur: "attach", n: 1 } }); skip[a] = true; }
    else if (a === "kw:crew") { ab.kind = "activated"; var cw = /crew (\d+)/.exec(text); doList.push({ delta: { cur: "animate", n: 1, crew: cw ? parseInt(cw[1], 10) : 1 } }); skip[a] = true; }
    else if (a === "kw:cycling") { ab.kind = "activated"; ab.zone = HAND; doList.push({ emits: DRAW(), delta: { cur: "cards", n: 1, cycling: true } }); skip[a] = true; }
    else if (a === "ent:enters_tapped") { doList.push({ delta: { cur: "entersTapped", conditional: atoms.indexOf("ent:enters_tapped_conditional") >= 0 } }); }
    else if (/^grant:/.test(a)) { doList.push({ delta: { cur: "grant", kw: a.slice(6).replace(/_/g, " ") } }); skip[a] = true; }
    else if (a === "zone:return_to_hand(from_gy)") { doList.push({ target: { zone: GY, obj: { token: false, ctrl: "you" } }, emits: move(GY, HAND, "$target", "return"), delta: { cur: "cards", n: 1, regrowth: true } }); skip[a] = true; }
    else if (a === "zone:tutor_to_hand") { doList.push({ delta: { cur: "cards", n: 1, tutor: true } }); skip[a] = true; }
    else if (a === "zone:put_onto_battlefield(from_gy)" && atoms.indexOf("emit:reanimate") >= 0) skip[a] = true;
    else if (/^zone:put_onto_battlefield\(from_library/.test(a) && atoms.indexOf("emit:land_to_battlefield") >= 0) skip[a] = true;
  });
  // ----- v0.5 clause compilers (text + atoms, never card names) -----
  if (/where x is the (amount|number) of [^.]*(this turn|you gained)/.test(text) && /-x\/-x|x damage/.test(text)) { ab.gated = ab.gated || "variable X this turn"; ab.gatedX = true; }   // v0.6.1 (1): a size that depends on what happened this turn
  if (/^destroy (that creature|it|this creature)\b/.test(text) && /you control|you cast/.test((String(row["When (Trigger)"]) + " " + String(row["If (Condition)"])).toLowerCase()) && atoms.indexOf("pol:opp_only") < 0) { doList.push({ delta: { cur: "sacrificeOwn", n: 1 } }); ab.selfKill = true; }   // v0.6 (A3): it destroys your own creature
  var altEquip = null;
  if (kind === "Activated" && /^equip\b/.test(text) && atoms.indexOf("kw:equip") < 0) {   // D2: "Equip\u2014Pay {N} or discard a card"
    ab.sorcery = true; doList.push({ target: { zone: BF, obj: { types: ["creature"], ctrl: "you" } }, delta: { cur: "attach", n: 1 } });
    var pm = /^P((?:\{[^}]+\})+)$/.exec(row["Mana Cost"]);
    if (pm && atoms.indexOf("emit:discard_self") >= 0) { altEquip = manaValue(pm[1]); skip["emit:discard_self"] = true; }
  }
  if (/becomes a copy of target creature card in your graveyard/.test(text)) {   // D1: a copy takes the printed card, not its enters-with counters
    doList.push({ target: { zone: GY, obj: { types: ["creature"], token: false, ctrl: "you" } }, delta: { cur: "copy", from: GY, xMv: /mana value x/.test(text) } }); ab.copyAbility = true;
  }
  if (kind === "Static" && /^you may cast spells from your hand without paying their mana costs/.test(text)) { doList.push({ delta: { cur: "freeCast", from: HAND } }); skip["zone:cast_without_paying"] = true; }   // D2
  if (/search your library for a creature card[^.]*put (it|that card) onto the battlefield/.test(text) && atoms.some(function (x) { return /^zone:put_onto_battlefield\(from_library/.test(x); })) {
    doList.push({ emits: move(LIB, BF, { card: "?", types: ["creature"], sub: "?", token: false, ctrl: "you" }, "put"), delta: { cur: "fetchPut", n: 1, x: /mana value x or less/.test(text) } });
    atoms.forEach(function (x) { if (/^zone:put_onto_battlefield\(from_library/.test(x)) skip[x] = true; });
  }
  if (/return (this card|it) from your graveyard to the battlefield/.test(text) && atoms.indexOf("zone:put_onto_battlefield(from_gy)") >= 0 && atoms.indexOf("emit:reanimate") < 0) {   // a card that brings itself back
    ab.zone = GY; doList.push({ emits: move(GY, BF, "$self", "put"), delta: { cur: "selfRecur", n: 1 } }); skip["zone:put_onto_battlefield(from_gy)"] = true;
  }
  if (atoms.indexOf("emit:bounce") >= 0 && atoms.indexOf("emit:bounce_own") < 0 && atoms.indexOf("pol:can_target_own") >= 0 && /up to two target/.test(text))   // one target can be your own permanent
    doList.push({ target: { zone: BF, obj: { ctrl: "you" } }, delta: { cur: "blink", n: 1, toHand: true, second: true } });
  if (/twice that many/.test(text) && /tokens?/.test(text)) { ab.kind = "replacement"; ab.mode = "scale"; ab.factor = 2; ab.on = move(NOWHERE, BF, { token: true, ctrl: "you" }); delete ab.gated; atoms.forEach(function (a) { skip[a] = true; }); }
  else if (/twice that many/.test(text) && /counters?/.test(text)) { ab.kind = "replacement"; ab.mode = "scale"; ab.factor = 2; ab.on = { e: "counter", dir: "add", obj: { types: PERMANENT_TYPES, ctrl: "you" }, cost: false }; delete ab.gated; atoms.forEach(function (a) { skip[a] = true; }); }
  if (atoms.indexOf("emit:exile_until_leaves") >= 0) skip["emit:exile_target"] = true;
  if (atoms.indexOf("emit:blink") >= 0) { skip["emit:exile_target"] = true; skip["emit:exile_until_leaves"] = true; }   // v0.3.1: self-blink
  else if (atoms.indexOf("emit:exile_target") >= 0 && /exile [^.]*\. return (it|that card|them|those cards) to the battlefield/.test(text)) {   // a flicker written without the blink atom
    skip["emit:exile_target"] = true;
    doList.push({ target: { zone: BF, obj: { types: ["creature"], ctrl: "you" } }, emits: move(BF, EXILE, "$target", "exile") }, { emits: move(EXILE, BF, "$target", "put"), delta: { cur: "blink", n: 1 } });
  }
  var payMore = /you may pay ((?:\{[^}]+\})+)\. (?:when|if) you do/.exec(text);
  if (payMore) ab.payMv = manaValue(payMore[1].toUpperCase());
  if (atoms.indexOf("emit:bounce_own") >= 0) { skip["emit:bounce"] = true; doList.push({ target: { zone: BF, obj: { ctrl: "you", other: true } }, delta: { cur: "blink", n: 1, toHand: true } }); }
  if (atoms.indexOf("emit:sweeper") >= 0) { skip["emit:minus_pt"] = true; skip["emit:opp_life_loss"] = false; }
  var spree = /^\+ ((?:\{[^}]+\})+) \u2014/.exec(row.Does);
  if (spree) ab.spreeCost = manaValue(spree[1]);
  if (atoms.indexOf("emit:sweeper") >= 0) { skip["emit:destroy"] = true; skip["emit:exile_target"] = true; skip["emit:damage"] = /each creature|all creatures/.test(text); }
  if (atoms.length === 1 && atoms[0] === "zone:look_top_library" && kind === "Static") doList.push({ delta: { cur: "info" } });
  if (atoms.length && atoms.every(function (a) { return /^rule:exile_replacement/.test(a) || /^(pol|rst):/.test(a); }) && atoms.some(function (a) { return /^rule:exile_replacement/.test(a); })) doList.push({ delta: { cur: "info", exileInstead: true } });
  // "you may sacrifice X. If you do, ..." is a cost written as an effect
  var costs = costsFor(row, atoms);
  if (costs === null) { unhandled.push("cost:unread"); return opaque(); }
  if (altEquip !== null) costs = [{ mana: "", mv: 0, altMana: altEquip }, { demand: { zone: HAND, n: 1, obj: {} }, emits: move(HAND, GY, "$paid", "discard", { cost: true, by: "you" }), altOf: altEquip }];   // v0.5 D2: the 0-mana route
  if (ab.copyAbility) costs = costs.filter(function (x) { return !(x.mana === "{X}" && x.mv === 2); });
  if (atoms.indexOf("emit:player_sacrifices_permanent") >= 0) {
    var sac = /(you may )?sacrifice (another |an? |an? other )?(creature|artifact|artifact or creature|permanent|land|enchantment|token|food|treasure)/.exec(text);
    if (/sacrifice (it|this|that token|them)\b/.test(text)) { doList.push({ delta: { cur: "selfSacrifice", n: 1 } }); skip["emit:player_sacrifices_permanent"] = true; }
    else if (atoms.some(function (a) { return /^cost:(addl_)?sac_/.test(a); })) skip["emit:player_sacrifices_permanent"] = true;
    else if (sac && !sac[1] && !/if you do|:\s/.test(text) && atoms.indexOf("emit:opp_edict") < 0) {
      // v0.3.1: "sacrifice a creature" with no "you may ... if you do" is something the card does TO you
      var sn = new RegExp("sacrifice " + NW + " ").exec(text);
      doList.push({ emits: move(BF, GY, { types: [sac[3] === "artifact" ? "artifact" : "creature"], ctrl: "you" }, "sacrifice"), delta: { cur: "sacrificeOwn", n: sn && numWord(sn[1]) ? numWord(sn[1]) : 1 } });
      skip["emit:player_sacrifices_permanent"] = true;
    }
    else if (sac && atoms.indexOf("emit:opp_edict") < 0) {
      var want = sac[3] === "creature" ? { types: ["creature"] } : sac[3] === "artifact" ? { types: ["artifact"] } : sac[3] === "artifact or creature" ? { types: ["artifact", "creature"] } :
                 sac[3] === "token" ? { token: true } : (sac[3] === "food" || sac[3] === "treasure") ? { sub: [cap(sac[3])] } : { types: PERMANENT_TYPES };
      want.ctrl = "you"; if (/another|other/.test(sac[2] || "")) want.other = true;
      costs.push({ optional: !!sac[1], demand: { zone: BF, n: 1, obj: want }, emits: move(BF, GY, "$paid", "sacrifice", { cost: true }) });
      skip["emit:player_sacrifices_permanent"] = true;
    } else if (atoms.indexOf("emit:opp_edict") >= 0) skip["emit:player_sacrifices_permanent"] = true;
  }
  // effects
  atoms.forEach(function (a) {
    if (skip[a] || benign(a) || a.indexOf("on:") === 0 || a.indexOf("cost:") === 0) return;
    if (a.indexOf("emit:") === 0) {
      var name = a.slice(5);
      if (EMIT_INFO.indexOf(name) >= 0) return;
      if (atoms.indexOf("emit:explore") >= 0 && (name === "p1p1_counter_placed" || name === "mill_self")) return;
      if (/^it connives|^she connives|^he connives/.test(text) && (name === "p1p1_counter_placed" || name === "discard_self" || name === "draw")) return;
      if (name === "damage" || !EMIT[name]) { if (name !== "damage") { unhandled.push(a); return; } }
      var items = EMIT[name](text, atoms);
      if (items === null && name === "exile_target" && /graveyard/.test(text)) items = [{ delta: { cur: "gyHate", n: 1 } }];
      if (items === null) { unhandled.push(a + "(unread)"); return; }
      doList = doList.concat(items);
      return;
    }
    if (a === "emit:explore" || a === "emit:land_to_hand_possible") return;
    if (/^kw:/.test(a) && EVERGREEN.indexOf(a.slice(3).replace(/_/g, " ")) >= 0) return;
    unhandled.push(a);
  });
  if (atoms.indexOf("emit:token_artifact") >= 0 && !atoms.some(function (a) { return /^emit:token_(treasure|clue|food|map|lander)$/.test(a); })) {
    var ta = new RegExp("creates? " + NW + " (?:tapped )?[^.]*?artifact (?:creature )?tokens?").exec(text);
    if (ta && atoms.indexOf("emit:token_creature") < 0) { var tobj = token("Artifact token", ["artifact"], [], "you"); doList.push({ emits: move(NOWHERE, BF, tobj, "put"), delta: { cur: "token", n: numWord(ta[1]) || 1, obj: tobj } }); }
    else if (!ta && atoms.indexOf("emit:token_creature") < 0) unhandled.push("emit:token_artifact(unread)");
  }
  if (atoms.indexOf("pol:opponent_gains_resource") >= 0) {
    var gift = /(?:its|their|that (?:creature|permanent|player)'s) (?:controller|owner)s? (?:may )?(?:creates?|draws?|gains?|search)/.test(text) || /controller (?:may )?(?:creates?|draws?|gains?|search)/.test(text);
    doList.forEach(function (d) { if (gift && d.delta && d.delta.cur === "token") { d.delta.obj = JSON.parse(JSON.stringify(d.delta.obj)); d.delta.obj.ctrl = "$controllerOfTarget"; d.emits = move(NOWHERE, BF, d.delta.obj, "put"); } });
    doList.forEach(function (d) {
      if (!d.delta) return;
      if (d.delta.cur === "cards" && numOf3(d.delta.n) > 0 && d.delta.who !== "opp" && /(its|their|that (creature|permanent|spell)'s) (controller|owner)s? (may )?draws?|that player draws/.test(text)) { d.delta.gift = true; delete d.emits; }
      if (d.delta.cur === "life" && numOf3(d.delta.n) > 0 && /(its|their) (controller|owner)s? gains?/.test(text)) { d.delta.gift = true; delete d.emits; }
      if (d.delta.cur === "info" && d.delta.oppLand) { d.delta = { cur: "ramp", n: 1, gift: true }; }
    });
    ab.oppGift = true;
  }
  var ll = /\byou (?:discard [a-z ]+, )?lose (\d+) life|, lose (\d+) life/.exec(text);
  if (ll && !doList.some(function (d) { return d.delta && d.delta.cur === "life" && numOf3(d.delta.n) < 0; })) doList.push({ emits: { e: "life", dir: "lose", who: "you" }, delta: { cur: "life", n: -parseInt(ll[1] || ll[2], 10) } });
  if (unhandled.length) return opaque();
  if (doList.length && (ab.kind === "spell" || ab.kind === "trigger" || ab.kind === "activated")) ["hexproof", "indestructible"].forEach(function (kw) {
    if (new RegExp("gains? [a-z, ]*" + kw + "[a-z, ]* until end of turn").test(text) && !doList.some(function (d) { return d.delta && d.delta.cur === "grant" && d.delta.kw === kw; })) doList.push({ delta: { cur: "grant", kw: kw, until: "eot" } });
  });
  // v0.3.1: target restrictions on removal
  var rMv = /mana value (\d+) or less/.exec(text), rPl = /power (\d+) or less/.exec(text), rPg = /power (\d+) or greater/.exec(text), rTl = /toughness (\d+) or less/.exec(text),
      rSt = /target (tapped|attacking|blocking|attacking or blocking) /.exec(text);
  doList.forEach(function (d) {
    if (!d.delta || d.delta.cur !== "removal") return;
    if (rMv) d.delta.mvMax = parseInt(rMv[1], 10);
    if (rPl) d.delta.powerMax = parseInt(rPl[1], 10);
    if (rPg) d.delta.powerMin = parseInt(rPg[1], 10);
    if (rTl) d.delta.toughnessMax = parseInt(rTl[1], 10);
    if (rSt) d.delta.window = 0.6;
    if (/target [^.]*(creature|permanent)[^.]* that (was|is|attacked|blocked|dealt)|target [^.]*creature with (flying|reach|defender)/.test(text)) d.delta.window = Math.min(d.delta.window || 1, 0.5);   // conditional target
  });
  if (/if (this spell|it) was bargained/.test(text)) { var bi = text.indexOf("bargained"); doList.forEach(function (d, i) { if (i > 0 && d.delta) d.delta.ifPaid = true; }); }
  if (ab.kind === "static") doList.forEach(function (d) {          // v0.4 lords
    if (!d.delta) return;
    if (d.delta.cur === "pt" && d.delta.on === "team" && !d.delta.until) d.delta = { cur: "anthem", n: d.delta.n };
    if (d.delta.cur !== "anthem") return;
    var f = {}, km = /creatures you control with (flying|deathtouch|trample|lifelink|haste|vigilance|first strike|double strike|flash|reach|menace) (get|have)/.exec(text), sm = /^(?:other |each other )?(?:non[a-z]+ )?([a-z]+?)s?(?: creatures)? you control (?:get|have)/.exec(text.trim());
    if (km) f.kw = [km[1]];
    else if (sm && ["creature", "token", "permanent", "attacking", "tapped", "untapped", "equipped", "enchanted", "legendary", "nontoken"].indexOf(sm[1]) < 0) f.sub = [cap(sm[1] === "elve" ? "elf" : sm[1] === "dwarve" ? "dwarf" : sm[1] === "wolve" ? "wolf" : sm[1])];
    if (/^(other|each other) /.test(text.trim())) f.other = true;
    if (/tokens? you control/.test(text)) f.token = true;
    d.delta.filter = f;
  });
  var scl = scaleOf(text); if (scl) ab.scales = scl;
  if (/^choose [^.]*\u2014\s*$/.test(text.trim())) { ab.modal = true; ab.header = true; if (costs.length) ab.cost = costs; return { ab: ab, full: true, unhandled: [] }; }
  if (!doList.some(function (d) { return d.delta && d.delta.cur !== "entersTapped" && d.delta.cur !== "selfSacrifice"; }) || !doList.length) doList = doList.concat(textEffects(text, atoms, kind));
  if ((ab.kind === "spell" || ab.kind === "static") && !doList.length && costs.length && /^as an additional cost/.test(text)) { ab.costOnly = true; ab.cost = costs; return { ab: ab, full: true, unhandled: [] }; }
  if (!doList.length && ab.kind !== "modifier" && !(ab.kind === "replacement" && ab.mode === "scale")) {
    if (ab.kind === "static" || ab.kind === "spell") { unhandled.push("no-effect-read"); return opaque(); }
    unhandled.push("no-effect-read"); return opaque();
  }
  if (costs.length) ab.cost = costs;
  if (/(sacrifice|exile) (it|them|that token|those tokens) at (the beginning of )?(the )?(next )?end (step|of turn)/.test(text)) doList.forEach(function (d) { if (d.delta && d.delta.cur === "token") d.delta.ephemeral = true; });   // v0.6.1 (1): tokens that are gone by end of turn
  // v0.6.2 (a3, a5): a bonus that only happens on a condition the caster does not control is counted at 30%
  var cm = /\bif they do\b/.test(text) && /unless its controller pays/.test(text) ? /\bif they do\b/.exec(text) : /\bif the sacrificed (permanent|creature|artifact) was\b/.exec(text) || /\bwhen that creature dies this turn\b/.exec(text);
  if (cm) { var tail = text.slice(cm.index), CW = { cards: /draw/, token: /create/, surveil: /surveil/, mill: /mill/, scry: /scry/, life: /gain/, counters: /counter on/ };
    doList.forEach(function (d) { if (d.delta && CW[d.delta.cur] && CW[d.delta.cur].test(tail)) d.delta.ifPaid = true; }); }
  // v0.6.2 (a4): hand to library, then draw, is card selection, not a card
  if (/put a card from your hand on the (bottom|top) of your library[^.]*?\.? ?(if you do, )?draw a card/.test(text) || /shuffle a card from your hand into your library[^.]*?\.? ?(if you do, )?draw a card/.test(text))
    doList.forEach(function (d, i) { if (d.delta && d.delta.cur === "cards") doList[i] = { emits: { e: "scry" }, delta: { cur: "scry", n: 1 } }; });
  // v0.6.2 (a6): the opponent picks which of two creatures is hit
  if (/choose two target creatures controlled by the same opponent[^.]*\.? ?that player chooses|that player chooses one of/.test(text)) doList.forEach(function (d) { if (d.delta && d.delta.cur === "removal") d.delta.edictChoice = true; });
  if (doList.length) ab.do = doList;
  return { ab: ab, full: true, unhandled: [] };
}

function compilePool(cardValues, abilityValues, now) {
  now = now || function () { return 0; };
  var t0 = now(), cardRows = tableRows(cardValues), abilRows = tableRows(abilityValues), byName = {}, order = [], abil = {};
  cardRows.forEach(function (r) {
    var n = r["Full Card Name"];
    if (!byName[n]) { byName[n] = { rows: [] }; order.push(n); }
    byName[n].rows.push(r);
  });
  abilRows.forEach(function (r) { (abil[r.Card] = abil[r.Card] || []).push(r); });
  var pool = [], stats = { cards: 0, abilities: 0, compiled: 0, opaque: 0, keywordRows: 0, keywordCompiled: 0, cardsFullyCompiled: 0, cardsNoAbilities: 0, adventureRows: 0, adventureCompiled: 0, altcast: 0, byKind: {}, unhandled: {} };
  order.forEach(function (name) {
    var rows = byName[name].rows, front = rows.filter(function (r) { return r.Face !== "Back"; })[0] || rows[0];
    var tl = parseTypeLine(front["Type Line"]), pt = (front["P/T"] || "").split("/"), p = parseFloat(pt[0]), tgh = parseFloat(pt[1]);
    var c = { name: name, face: front["Card Name"], sets: [], rarity: "mythic", cost: front["Mana Cost"], mv: parseFloat(front["MV"]) || 0,
              colors: front["Colors"], pips: pipCount(front["Mana Cost"]), types: tl.types, sub: tl.sub, legendary: tl.legendary, basic: tl.basic,
              kw: [], ab: [], standard: false, usd: Infinity, owned: 0, oracle: front["Oracle Text"], dfc: rows.some(function (r) { return r.Face === "Back"; }) };
    if (tl.types.indexOf("creature") >= 0) { c.pt = [isNaN(p) ? 0 : p, isNaN(tgh) ? 0 : tgh]; if (isNaN(p) || isNaN(tgh)) c.starPT = true; }
    rows.forEach(function (r) {
      if (c.sets.indexOf(r.Set) < 0) c.sets.push(r.Set);
      if (RARITY_RANK[r.Rarity] < RARITY_RANK[c.rarity]) c.rarity = r.Rarity;
      var u = parseFloat(r.USD); if (!isNaN(u) && u < c.usd) c.usd = u;
      c.owned = Math.max(c.owned, parseInt(r.Owned, 10) || 0);
      if (/^(legal|true|yes)$/i.test(String(r["Standard Legal"]))) c.standard = true;
    });
    var spell = null, allFull = true, nAb = 0, byId = {}, level = 0, adv = null;
    var advRow = rows.filter(function (r) { return r.Face === "Back" && /(Instant|Sorcery) \u2014 (Adventure|Omen)/.test(r["Type Line"]); })[0] || null;
    (abil[name] || []).forEach(function (r) {
      if (r.Kind === "Card") return;
      if (r.Face === "Back") {
        if (!advRow || r.Kind !== "Spell") return;                // v0.3.1: only Adventure / Omen spell backs are compiled
        stats.abilities++; nAb++; stats.adventureRows++;
        stats.byKind.Adventure = stats.byKind.Adventure || { n: 0, compiled: 0 }; stats.byKind.Adventure.n++;
        var rb = compileAbility(name, r);
        if (!adv) { adv = { id: "adventure", kind: "adventure", omen: /Omen/.test(advRow["Type Line"]), spellTypes: [/Instant/.test(advRow["Type Line"]) ? "instant" : "sorcery"], name: advRow["Card Name"],
                            cost: [{ mana: advRow["Mana Cost"], mv: manaValue(advRow["Mana Cost"]) }], mv: manaValue(advRow["Mana Cost"]), do: [], text: "" }; c.ab.push(adv); }
        adv.text += (adv.text ? " " : "") + r.Does;
        if (rb.full && rb.ab && rb.ab.kind === "spell") { adv.do = adv.do.concat(rb.ab.do || []); stats.compiled++; stats.byKind.Adventure.compiled++; stats.adventureCompiled++; if (rb.ab.oppGift) adv.oppGift = true; }
        else { adv.unread = true; stats.opaque++; allFull = false; c.advUnread = true; }
        return;
      }
      if (/^Level (\d)/.test(r.Does)) { level = parseInt(RegExp.$1, 10); }
      stats.abilities++; nAb++;
      stats.byKind[r.Kind] = stats.byKind[r.Kind] || { n: 0, compiled: 0 };
      stats.byKind[r.Kind].n++;
      var optionalCost = /as an additional cost to cast this spell, you may|\bor pay\b|\}\s+or\b/i.test(r.Does);   // optional, or a choice between two costs: not a fixed surcharge
      var wb = optionalCost ? null : /as an additional cost to cast this spell[^.]*?waterbend \{(\d+)\}/i.exec(r.Does), ap = wb || optionalCost ? null : /as an additional cost to cast this spell[^.]*?pay ((?:\{[^}]+\})+)/i.exec(r.Does);
      if (wb || ap) {                                            // v0.6.2 (a1): a mandatory mana additional cost is part of the price of the card
        c.extraMv = (c.extraMv || 0) + (wb ? Math.round(0.7 * parseInt(wb[1], 10)) : manaValue(ap[1])); if (wb) c.waterbend = true;
        stats.compiled++; stats.byKind[r.Kind].compiled++; return;
      }
      var res = compileAbility(name, r);
      if (r.Kind === "Keyword") stats.keywordRows++;
      if (res.full) { stats.compiled++; stats.byKind[r.Kind].compiled++; if (r.Kind === "Keyword") stats.keywordCompiled++; }
      else { stats.opaque++; allFull = false; res.unhandled.forEach(function (u) { stats.unhandled[u] = (stats.unhandled[u] || 0) + 1; }); }
      if (res.keyword) { if (c.kw.indexOf(res.keyword) < 0) c.kw.push(res.keyword); return; }
      if (res.ab && res.ab.costOnly && !(c.types.indexOf("instant") + c.types.indexOf("sorcery") > -2)) { c.addlCost = (c.addlCost || []).concat(res.ab.cost); return; }   // v0.3.1: additional cost on a permanent
      if (res.ab && res.ab.kind === "altcast") { stats.altcast++; c.altcast = res.ab; c.ab.push(res.ab); return; }
      if (res.bargain) { c.bargain = true; return; }
      if (res.flag) { for (var fk in res.flag) c[fk] = res.flag[fk]; return; }
      if (res.ab && r.Kind === "Mode") {
        var pm = /mode of #(\d+)/.exec(r["If (Condition)"]), parent = pm ? byId["a" + pm[1]] : null;
        // v0.6 (A4): a mode with its own price ("Cura \u2014 {1} \u2014 ...", "+ {2} \u2014 ..."): only the first priced mode is kept, and its price is paid
        var mc = /^(?:[^\u2014{]*\u2014 |\+ )?((?:\{[^}]+\})+) \u2014 /.exec(String(r.Does)), mKey = "m" + (pm ? pm[1] : "?");
        if (mc || (r["Mana Cost"] && !parent)) {
          c._modes = c._modes || {};
          if (c._modes[mKey]) { if (res.ab.kind !== "opaque") c.pricedModes = (c.pricedModes || 1) + 1; return; }
          c._modes[mKey] = true; c.extraMv = (c.extraMv || 0) + manaValue(mc ? mc[1] : r["Mana Cost"]);
        }
        if (parent && parent.kind !== "opaque") {
          if (res.ab.kind === "opaque") { parent.opaqueModes = (parent.opaqueModes || 0) + 1; return; }
          if (!parent.do || !parent.do.length) { parent.do = res.ab.do || []; if (res.ab.cost) parent.cost = (parent.cost || []).concat(res.ab.cost); parent.text += " " + res.ab.text; if (res.ab.oppGift) parent.oppGift = true; }
          else parent.modes = (parent.modes || 1) + 1;
          return;
        }
      }
      if (res.ab) byId[res.ab.id] = res.ab;
      if (res.ab && level > 1 && !/^Level/.test(r.Does)) res.ab.level = level;
      if (!res.ab) return;
      if (res.ab.kind === "spell" && c.types.indexOf("instant") + c.types.indexOf("sorcery") > -2) {
        // all Spell rows of an instant or sorcery are one spell; for modal spells keep the first mode of each kind
        if (!spell) { spell = { id: "spell", kind: "spell", cost: [], do: [], text: "" }; c.ab.unshift(spell); }
        byId[res.ab.id] = spell;
        if (res.ab.header) { spell.modal = true; return; }
        if (res.ab.spreeCost !== undefined) {                     // spree: only the cheapest listed mode is compiled, and its cost is added to the card
          if (c.extraMv !== undefined) { spell.modes = (spell.modes || 1) + 1; return; }
          c.extraMv = res.ab.spreeCost;
        }
        spell.cost = spell.cost.concat(res.ab.cost || []); spell.do = spell.do.concat(res.ab.do || []);
        spell.text += (spell.text ? " " : "") + res.ab.text;
        if (res.ab.oppGift) spell.oppGift = true;
        if (res.ab.gated) spell.gated = res.ab.gated;
      } else c.ab.push(res.ab);
    });
    if (spell) { if (!spell.cost.length) delete spell.cost; }
    c.ab = c.ab.filter(function (a) { return !(a.header && (!a.do || !a.do.length) && a.kind !== "trigger"); });
    if (c.bargain && spell) { spell.cost = (spell.cost || []).concat([{ optional: true, keyword: "bargain", demand: { zone: BF, n: 1, obj: { ctrl: "you", anyOf: [{ types: ["artifact"] }, { types: ["enchantment"] }, { token: true }] } }, emits: move(BF, GY, "$paid", "sacrifice", { cost: true }) }]); }
    c.ab.forEach(function (a) { (a.do || []).forEach(function (d) {   // v0.5 D1: enters with -1/-1 counters -> effective body, printed body kept for copies
      if (a.kind === "replacement" && d.delta && d.delta.cur === "counters" && d.delta.kind === "-1/-1" && c.pt && !c.entersMinus) { c.ptPrinted = c.pt.slice(); c.entersMinus = d.delta.n; c.pt = [Math.max(0, c.pt[0] - d.delta.n), Math.max(0, c.pt[1] - d.delta.n)]; }
    }); });
    // v0.5.1 (6.5.2): a trigger on an Equipment or Aura that attaches it without paying the equip cost
    if (c.sub.indexOf("Equipment") >= 0 || c.enchant) {
      var eqMv = null, apt = [0, 0], akw = 0;
      c.ab.forEach(function (a) { (a.do || []).forEach(function (d) { if (!d.delta) return;
        if (a.kind === "activated" && d.delta.cur === "attach") { var m0 = 0; (a.cost || []).forEach(function (x) { m0 += x.altMana !== undefined ? x.altMana : (x.mv || 0); }); eqMv = eqMv === null ? m0 : Math.min(eqMv, m0); }
        if (a.kind === "static" && d.delta.cur === "pt" && d.delta.on === "attached") apt = d.delta.n;
        if (a.kind === "static" && d.delta.cur === "grant") akw++; }); });
      c.equipMv = eqMv;
      c.ab.forEach(function (a) { if (a.kind === "trigger" && a.do && /attach (this equipment|this aura|it) to/.test(String(a.text).toLowerCase())) a.do.push({ delta: { cur: "freeAttach", n: eqMv === null ? 1 : eqMv, pt: apt, kws: akw } }); });
    }
    if (c.entersMinus) c.ab.forEach(function (a) { if ((a.do || []).some(function (d) { return d.delta && d.delta.shrinkUndo; })) a.limit = { total: c.entersMinus }; });
    c.full = allFull; c.opaqueCount = c.ab.filter(function (a) { return a.kind === "opaque"; }).length + (c.advUnread ? 1 : 0);
    c.opaqueSoft = c.ab.filter(function (a) { return a.kind === "opaque" && (a.atoms || []).some(function (x) { return /^(on|cost|emit):/.test(x); }); }).length;   // v0.4
    if (adv) c.adventure = adv;
    stats.cards++;
    if (allFull) stats.cardsFullyCompiled++;
    if (nAb === 0) stats.cardsNoAbilities++;
    pool.push(c);
  });
  stats.ms = now() - t0;
  stats.jsonBytes = JSON.stringify(pool.map(function (c) { var o = {}, k; for (k in c) if (k !== "oracle") o[k] = c[k]; return o; })).length;
  return { pool: pool, stats: stats };
}

/* ================================================================== */
/* 12. POOL PRICES ON THE COMPILED POOL (spec v0.3)                    */
/* ================================================================== */
// mana value ~ type intercept + body + one-shot effects + recurring text.
// One row per fully compiled nonland card. Rows are sparse, so a refit on a
// filtered sub-pool only touches the handful of features each card has.
// Sub-pool fits are pulled toward the full-pool prices (ridge prior), which
// keeps thin samples sane and lets well-sampled prices move.

var TOKEN_PRIOR = { treasure: 0.65, lander: 0.55, clue: 0.50, map: 0.45, food: 0.25 };   // from the v0.3.1 handoff
var TOKEN_MIN_SUPPORT = 15;
var F_INTERCEPT = ["b_creature", "b_spell", "b_perm"];
var F_NUISANCE = ["rare", "mythic", "legendary"];              // allowed physics; soak up "rares get more", never credited to a card
var F_BODY = ["power", "toughness"].concat(EVERGREEN.map(function (k) { return "kw_" + k; }));
var F_EFFECT = ["draw", "faceDamage", "destroy", "exile", "burnCreature", "sweeper", "counter", "counterNarrow", "bounce", "fight", "edict",
  "oppDiscard", "life", "scry", "surveil", "mill", "tokenBody", "tokenFlying", "treasure", "clue", "food", "map", "lander", "artifactToken",
  "plusCounter", "pump", "reanimate", "ramp", "blink", "misc"];
var F_COST = ["lifeLoss", "selfDiscard", "addlSac"];
var F_TEXT = ["recur", "recurDep", "act", "nStatic"];
// Effects are priced twice: as riders on permanents (creature enters-the-
// battlefield text and the like, on top of a type intercept) and, with the
// "s_" prefix, as instants and sorceries, which are fitted through the origin
// so that a spell's price is the all-in price of what it does.
var FEATS = F_INTERCEPT.concat(F_NUISANCE, F_BODY, F_EFFECT, F_COST, F_TEXT, F_EFFECT.concat(F_COST).map(function (f) { return "s_" + f; }));
var ZERO_FEATS = ["b_spell"];
function isSpellCard(c) { return c.types.indexOf("instant") >= 0 || c.types.indexOf("sorcery") >= 0; }
var FI = {}; FEATS.forEach(function (f, i) { FI[f] = i; });

function addU(u, k, n) { if (n) u[k] = (u[k] || 0) + n; }
function numOf(n) { return typeof n === "number" ? n : (n && typeof n.base === "number" ? n.base : 1); }
function deltaUnits(d, u) {
  var n = numOf(d.n), k;
  if (d.ifPaid) {                                               // only with an optional extra cost paid: counted at 30%
    var tmp = {}, copy = {}; for (k in d) if (k !== "ifPaid") copy[k] = d[k];
    deltaUnits(copy, tmp); for (k in tmp) addU(u, k, 0.3 * tmp[k]); return;
  }
  if (d.gift) { addU(u, "gift_" + d.cur, n); return; }             // goes to the opponent: never credited to you
  switch (d.cur) {
    case "sacrificeOwn": addU(u, "addlSac", n); break;
    case "cards": if (d.who === "opp") addU(u, "oppDiscard", n); else if (n < 0) addU(u, "selfDiscard", -n); else addU(u, "draw", (d.selection || d.tutor || d.regrowth || d.cycling) ? 0.8 : n); break;
    case "damage": addU(u, "faceDamage", n); break;
    case "life": if (n >= 0) addU(u, "life", n); else addU(u, "lifeLoss", -n); break;
    case "removal":
      if (d.mode === "destroy") addU(u, d.exile ? "exile" : "destroy", 1);
      else if (d.mode === "damage") addU(u, "burnCreature", Math.min(6, n));
      else if (d.mode === "sweep" || d.mode === "sweepDamage") addU(u, "sweeper", 1);
      else if (d.mode === "counter") addU(u, d.narrow ? "counterNarrow" : "counter", 1);
      else addU(u, d.mode, 1);                                   // bounce, fight, edict
      break;
    case "token":
      if (d.obj.ctrl === "$controllerOfTarget") { addU(u, "gift_" + tokenKind(d.obj), n); break; }
      if (d.obj.types.indexOf("creature") >= 0) { addU(u, "tokenBody", (d.ephemeral ? 0.35 : 1) * n * (d.obj.power + d.obj.toughness)); if ((d.obj.kw || []).indexOf("flying") >= 0) addU(u, "tokenFlying", n); }
      else addU(u, tokenKind(d.obj), n);
      break;
    case "counters": if (d.kind === "-1/-1") break; if (d.kind === "+1/+1") addU(u, "plusCounter", d.op === "mul" ? 2 : n * (d.on === "team" ? 2.5 : 1)); else addU(u, "misc", 1); break;
    case "pt": addU(u, "pump", (d.n[0] + d.n[1]) * (d.on === "team" ? 2.5 : 1)); break;
    case "scry": case "surveil": case "mill": addU(u, d.cur, n); break;
    case "reanimate": case "ramp": case "blink": addU(u, d.cur, 1); break;
    case "mana": addU(u, "ramp", 1); break;
    case "connive": case "explore": addU(u, "draw", 0.5); addU(u, "plusCounter", 0.5); break;
    case "entersTapped": case "selfSacrifice": case "info": case "freeCast": break;
    case "earthbend": addU(u, "tokenBody", 2 * n * 0.75); break;
    case "freeAttach": addU(u, "pump", d.pt[0] + d.pt[1] + 0.5 * d.kws); break;   // v0.5.1: the attached bonus lands on the new body for free   // v0.5: an N/N haste body grown out of a land
    case "fetchPut": addU(u, "draw", 0.8); break;                 // v0.5: a tutor that also puts the card into play

    case "costReduction": addU(u, "ramp", d.selfOnly ? 0.3 : 0.5 * (d.n || 1)); break;   // v0.4
    case "anthem": addU(u, "pump", (d.n[0] + d.n[1]) * 2); break;
    default: addU(u, "misc", 1);
  }
}
function tokenKind(obj) { var k = (obj.sub[0] || "").toLowerCase(); return ["treasure", "clue", "food", "map", "lander"].indexOf(k) >= 0 ? k : "artifactToken"; }
function abilityUnits(a) {
  var u = {}, variable = false;
  (a.do || []).forEach(function (d) { if (d.delta) { deltaUnits(d.delta, u); if (d.delta.variable) variable = true; } });
  costItems(a).forEach(function (x) {
    if (!x.demand || x.optional) return;
    if (x.demand.zone === "life") addU(u, "lifeLoss", x.demand.n);
    else if (x.demand.zone === BF && !x.demand.obj.self && x.emits && x.emits.cause === "sacrifice") addU(u, "addlSac", 1);
    else if (x.demand.zone === HAND && !x.demand.obj.self) addU(u, "selfDiscard", 1);
  });
  if (variable) u.variable = 1;
  return u;
}
function activationMv(a) { var m = 0; costItems(a).forEach(function (x) { if (x.mv) m += x.mv; }); return m; }
function isSelfEtb(a) { return (a.kind === "trigger" || a.kind === "replacement") && a.on && a.on.e === "move" && a.on.to === BF && a.on.obj && a.on.obj.self; }
function isSelfDies(a) { return a.kind === "trigger" && a.on && a.on.e === "move" && a.on.from === BF && a.on.obj && a.on.obj.self; }

// How often a recurring trigger is assumed to fire in a game when nothing in
// particular feeds it. These are model assumptions, not pool data; the pool
// then decides what such text is worth through the fitted "recur" rate.
function soloFires(a, kw) {
  kw = kw || [];
  var on = a.on, f = 1, o = on.obj || {};
  if (on.e === "step") f = 3;
  else if (on.e === "attack") f = (o.self ? 2 : 2.5) + (o.self && kw.indexOf("haste") >= 0 ? 0.5 : 0);                                   // E: haste opens the window a turn early
  else if (on.e === "damage") f = o.self ? (kw.indexOf("flying") >= 0 || kw.indexOf("menace") >= 0 ? 2.2 : 1.2) + (kw.indexOf("haste") >= 0 ? 0.4 : 0) : 1.5;   // D: saboteurs need evasion to connect
  else if (on.e === "life") f = 1;
  else if (on.e === "counter") f = 1;
  else if (on.e === "tap") f = 2;
  else if (on.e === "move") {
    if (on.to === BF) f = o.types && o.types.indexOf("land") >= 0 ? 3 : o.sub ? 1 : o.token ? 1 : o.types && o.types.indexOf("creature") >= 0 ? 2 : 1;
    else if (on.to === STACK) f = o.notTypes || (o.types && o.types.indexOf("instant") >= 0) ? 1.5 : o.types ? 2 : 3;
    else if (on.cause === "draw") f = 3;
    else if (on.cause === "discard" || on.cause === "sacrifice") f = 0.5;
    else if (on.to === GY) f = o.ctrl === "you" ? 1 : 1.5;
  }
  if (a.limit && a.limit.perTurn) f = Math.min(f, 3);
  if (a.limit && a.limit.once) f = 1;
  if (a.limit && a.limit.total) f = Math.min(f, a.limit.total);
  if (a.gated) f *= 0.6;
  return f;
}
// true when the trigger needs other cards of yours to do anything
function dependentListener(a) {
  var on = a.on, o = on.obj || {};
  if (o.self || on.e === "step") return false;
  if (on.e === "move" && on.to === BF && o.types && o.types.indexOf("land") >= 0 && !o.sub) return false;   // every deck has lands
  return true;
}

function cardFeatureParts(c) {
  var one = {}, rec = [], act = [], nStatic = 0, variable = !!c.starPT, body = {};
  function merge(u, f) { for (var k in u) if (k !== "variable") addU(one, k, u[k] * f); if (u.variable) variable = true; }
  if (c.types.indexOf("creature") >= 0) { body.power = c.pt[0]; body.toughness = c.pt[1]; }
  c.kw.forEach(function (k) { body["kw_" + k] = 1; });
  c.ab.forEach(function (a) {
    if (a.kind === "opaque") return;
    var u = abilityUnits(a), gate = (a.gated ? 0.6 : 1) * (a.level ? 0.5 : 1);
    if (a.level && a.kind === "static") return;
    if (a.kind === "spell") merge(u, gate);
    else if (a.chapter) merge(u, 0.8);
    else if (isSelfEtb(a)) merge(u, gate);
    else if (isSelfDies(a)) merge(u, 0.5 * gate);
    else if (a.kind === "trigger") {
      var fires = soloFires(a, c.kw);
      // a doubling trigger compounds: after k firings one counter has become 2^k
      if ((a.do || []).some(function (d) { return d.delta && d.delta.cur === "counters" && d.delta.op === "mul"; })) u.plusCounter = (Math.pow(2, fires) - 1) / fires;
      rec.push({ a: a, u: u, fires: fires, dep: dependentListener(a) }); if (u.variable) variable = true;
    }
    else if (a.kind === "activated") { if (!(u.ramp && Object.keys(u).length === 1)) act.push({ a: a, u: u, mv: activationMv(a) }); else merge(u, 1); if (u.variable) variable = true; }
    else if (a.kind === "static") nStatic++;                      // modifiers and scale replacements do nothing alone: no solo credit
  });
  return { one: one, rec: rec, act: act, nStatic: nStatic, body: body, variable: variable };
}
function unitsValue(W, u, sp) {
  var v = 0, k;
  for (k in u) {
    var idx = FI[(sp && FI["s_" + k] !== undefined ? "s_" : "") + k];
    if (idx === undefined) continue;
    var w = W[idx];
    v += (F_COST.indexOf(k) >= 0 ? Math.min(0, w) : Math.max(0, w)) * u[k];
  }
  return v;
}
function sparseRow(c, parts, W1) {
  var row = [], k, t = c.types, sp = isSpellCard(c);
  function put(f, v) { if (v) row.push(FI[f], v); }
  put(t.indexOf("creature") >= 0 ? "b_creature" : (t.indexOf("instant") >= 0 || t.indexOf("sorcery") >= 0) ? "b_spell" : "b_perm", 1);
  put("rare", c.rarity === "rare" ? 1 : 0); put("mythic", c.rarity === "mythic" ? 1 : 0); put("legendary", c.legendary ? 1 : 0);
  for (k in parts.body) put(k, parts.body[k]);
  for (k in parts.one) if (FI[k] !== undefined) put((sp ? "s_" : "") + k, parts.one[k]);
  if (W1) {
    var r = 0, rd = 0, a = 0;
    parts.rec.forEach(function (x) { var v = Math.max(0, unitsValue(W1, x.u)) * x.fires; if (x.dep) rd += v; else r += v; });
    parts.act.forEach(function (x) { a += Math.max(0, unitsValue(W1, x.u) - 0.5 * x.mv) * 1.5; });
    put("recur", r); put("recurDep", rd); put("act", a);
  } else { put("recur", parts.rec.filter(function (x) { return !x.dep; }).length); put("recurDep", parts.rec.filter(function (x) { return x.dep; }).length); put("act", parts.act.length); }
  put("nStatic", parts.nStatic);
  return row;
}
// Ridge least squares by normal equations. rows: sparse [index, value, ...]; y: mana values.
function fitPrices(rows, y, lambda, prior, zero) {
  var n = FEATS.length, A = new Float64Array(n * n), b = new Float64Array(n), i, j, k, r, m = rows.length;
  for (r = 0; r < m; r++) {
    var row = rows[r], yr = y[r];
    for (i = 0; i < row.length; i += 2) {
      b[row[i]] += row[i + 1] * yr;
      for (j = 0; j < row.length; j += 2) A[row[i] * n + row[j]] += row[i + 1] * row[j + 1];
    }
  }
  for (i = 0; i < n; i++) { A[i * n + i] += lambda; if (prior) b[i] += lambda * prior[i]; }
  (zero || []).forEach(function (f) { A[FI[f] * n + FI[f]] += 1e9; b[FI[f]] = 0; });
  for (i = 0; i < n; i++) {                                    // Gaussian elimination with partial pivoting
    var p = i;
    for (k = i + 1; k < n; k++) if (Math.abs(A[k * n + i]) > Math.abs(A[p * n + i])) p = k;
    if (p !== i) { for (j = 0; j < n; j++) { var t = A[i * n + j]; A[i * n + j] = A[p * n + j]; A[p * n + j] = t; } var tb = b[i]; b[i] = b[p]; b[p] = tb; }
    var d = A[i * n + i] || 1e-12;
    for (k = i + 1; k < n; k++) { var f = A[k * n + i] / d; if (!f) continue; for (j = i; j < n; j++) A[k * n + j] -= f * A[i * n + j]; b[k] -= f * b[i]; }
  }
  var w = new Float64Array(n);
  for (i = n - 1; i >= 0; i--) { var s = b[i]; for (j = i + 1; j < n; j++) s -= A[i * n + j] * w[j]; w[i] = s / (A[i * n + i] || 1e-12); }
  var sse = 0, sst = 0, mean = 0;
  for (r = 0; r < m; r++) mean += y[r]; mean /= Math.max(1, m);
  for (r = 0; r < m; r++) { var pr = 0; for (i = 0; i < rows[r].length; i += 2) pr += w[rows[r][i]] * rows[r][i + 1]; sse += (y[r] - pr) * (y[r] - pr); sst += (y[r] - mean) * (y[r] - mean); }
  return { w: w, r2: sst ? 1 - sse / sst : 0, n: m };
}
function percentile(sorted, q) { if (!sorted.length) return 0; var i = (sorted.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i); return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo); }

// Full-pool preparation: done once per pool load.
function preparePool(pool, now) {
  now = now || function () { return 0; };
  var t0 = now();
  pool.forEach(function (c) { c.parts = cardFeatureParts(c); c.fitOk = c.full && !c.parts.variable && c.extraMv === undefined && !c.adventure && !c.altcast && c.types.indexOf("land") < 0 && c.mv >= 1 && c.mv <= 8; });
  var full = fitContext(pool, null, now);
  full.prepMs = now() - t0;
  return full;
}
// Prices, body curve and derived constants for one (sub-)pool.
function fitContext(cards, prior, now) {
  now = now || function () { return 0; };
  var t0 = now(), fitCards = cards.filter(function (c) { return c.fitOk; }), y = fitCards.map(function (c) { return c.mv; });
  var pass1, pass2, rows2;
  if (!prior) {                                                  // full pool: two passes, and each card's feature row is cached
    var rows1 = fitCards.map(function (c) { return sparseRow(c, c.parts, null); });
    pass1 = fitPrices(rows1, y, 1, null, ZERO_FEATS);
    fitCards.forEach(function (c) { c.row = sparseRow(c, c.parts, pass1.w); });
    rows2 = fitCards.map(function (c) { return c.row; });
    pass2 = fitPrices(rows2, y, 1, null, ZERO_FEATS);
  } else {                                                       // sub-pool: one ridge solve over cached rows, pulled toward the full-pool prices
    rows2 = fitCards.map(function (c) { return c.row; });
    pass1 = { w: new Float64Array(prior.w1), r2: prior.r2pass1 };
    pass2 = fitPrices(rows2, y, 8, prior.wRaw, ZERO_FEATS);
  }
  var fitMs = now() - t0;
  // creature-only and spell-only R2, reported separately
  function r2of(pred) {
    var idx = [], i; fitCards.forEach(function (c, k) { if (pred(c)) idx.push(k); });
    var mean = 0, sse = 0, sst = 0, s0 = 0; idx.forEach(function (k) { mean += y[k]; }); mean /= Math.max(1, idx.length);
    idx.forEach(function (k) { var pr = 0; for (i = 0; i < rows2[k].length; i += 2) pr += pass2.w[rows2[k][i]] * rows2[k][i + 1]; sse += (y[k] - pr) * (y[k] - pr); sst += (y[k] - mean) * (y[k] - mean); s0 += y[k] * y[k]; });
    // r2: against the mean. r2origin: against zero, the usual figure for a fit through the origin.
    return { n: idx.length, r2: sst ? 1 - sse / sst : 0, r2origin: s0 ? 1 - sse / s0 : 0, rmse: Math.sqrt(sse / Math.max(1, idx.length)) };
  }
  var support = {}; FEATS.forEach(function (f) { support[f] = 0; });
  rows2.forEach(function (r) { for (var i = 0; i < r.length; i += 2) support[FEATS[r[i]]]++; });
  var curve = {}, mv;
  for (mv = 1; mv <= 6; mv++) {
    var ps = [], ts = [];
    cards.forEach(function (c) { if (c.pt && !c.starPT && (mv < 6 ? c.mv === mv : c.mv >= 6)) { ps.push(c.pt[0]); ts.push(c.pt[1]); } });
    ps.sort(function (a, b) { return a - b; }); ts.sort(function (a, b) { return a - b; });
    curve[mv] = { p50: [percentile(ps, 0.5) || mv, percentile(ts, 0.5) || mv], p75: [percentile(ps, 0.75) || mv, percentile(ts, 0.75) || mv], n: ps.length };
  }
  var W = pass2.w, wRaw = new Float64Array(pass2.w), kw = {};
  EVERGREEN.forEach(function (k) { kw[k] = k === "defender" ? W[FI["kw_" + k]] : Math.max(0, W[FI["kw_" + k]]); });
  var P = { w0: W[FI.b_creature], power: Math.max(0.05, W[FI.power]), toughness: Math.max(0.05, W[FI.toughness]), kw: kw,
            card: Math.max(0.1, W[FI.s_draw]), damage: Math.max(0.05, W[FI.s_faceDamage]), destroy: Math.max(0, W[FI.s_destroy]), counter: Math.max(0, W[FI.s_counter]),
            counterNarrow: Math.max(0, W[FI.s_counterNarrow]), sweeper: Math.max(0, W[FI.s_sweeper]), pumpStat: Math.max(0, W[FI.s_pump]),
            life: Math.min(Math.max(0, W[FI.s_life]), 0.5 * Math.max(0.05, W[FI.s_faceDamage])), oppDiscard: Math.max(0, W[FI.s_oppDiscard]), landRatio: 24 / 60 };
  var cheap = cards.filter(function (c) { return c.types.indexOf("land") < 0 && c.mv <= 3; });
  P.freeSpell = cheap.length ? cheap.reduce(function (a, c) { return a + c.mv; }, 0) / cheap.length : 2.25;   // discover 3: an average card of mana value 3 or less
  P.plusCounter = P.power + P.toughness;
  P.clock = baselineClock(curve);
  // Modelling rule: a point of life is never priced above half a point of damage. The raw fitted rates are kept for the report.
  // v0.3.1 intrinsic rules prior: a utility token priced on fewer than 15 cards takes the handoff's
  // rules-conversion figure instead of the thin fitted rate (both the spell and the rider price).
  var tokenPrior = [];
  Object.keys(TOKEN_PRIOR).forEach(function (k) {
    ["s_", ""].forEach(function (pre) {
      if (support[pre + k] < TOKEN_MIN_SUPPORT) { tokenPrior.push(pre + k + " " + W[FI[pre + k]].toFixed(2) + " -> " + TOKEN_PRIOR[k].toFixed(2) + " (n=" + support[pre + k] + ")"); W[FI[pre + k]] = TOKEN_PRIOR[k]; pass1.w[FI[pre + k]] = TOKEN_PRIOR[k]; }
    });
  });
  var rawLife = { rider: W[FI.life], spell: W[FI.s_life] };
  W[FI.life] = Math.min(W[FI.life], 0.5 * Math.max(0.05, W[FI.faceDamage])); W[FI.s_life] = Math.min(W[FI.s_life], 0.5 * Math.max(0.05, W[FI.s_faceDamage]));
  pass1.w[FI.life] = Math.min(pass1.w[FI.life], W[FI.life]); pass1.w[FI.s_life] = Math.min(pass1.w[FI.s_life], W[FI.s_life]);
  // v0.3.1: a drawback is never priced as a benefit. Floors: losing a life costs what gaining one is worth,
  // a discard costs 70% of a card, a forced sacrifice costs 1.5 points of body.
  [["", pass1.w], ["", W], ["s_", pass1.w], ["s_", W]].forEach(function (x) {
    var V = x[1], pre = x[0];
    V[FI[pre + "lifeLoss"]] = Math.min(V[FI[pre + "lifeLoss"]], -Math.max(0.05, W[FI[pre + "life"]]));
    V[FI[pre + "selfDiscard"]] = Math.min(V[FI[pre + "selfDiscard"]], -0.7 * Math.max(0.1, W[FI[pre + "draw"]]));
    V[FI[pre + "addlSac"]] = Math.min(V[FI[pre + "addlSac"]], -1.5 * (Math.max(0.05, W[FI.power]) + Math.max(0.05, W[FI.toughness])));
  });
  var ctx = { cards: cards, tokenPrior: tokenPrior, rawLife: rawLife, wRaw: wRaw, w: W, w1: pass1.w, r2: pass2.r2, r2pass1: pass1.r2, n: pass2.n, fitMs: fitMs, support: support,
              r2Creatures: r2of(function (c) { return c.types.indexOf("creature") >= 0; }),
              r2Spells: r2of(function (c) { return c.types.indexOf("instant") >= 0 || c.types.indexOf("sorcery") >= 0; }),
              bodyCurve: curve, P: P, clock: P.clock, vTurn: turnValue(P, SIM.turns), vCombat: combatPrice(P, SIM.discount, SIM.turns),
              activeTurns2: expectedActiveTurns(2, SIM.discount, SIM.turns) };
  ctx.boards = dummyBoards(ctx);
  return ctx;
}
function dummyBoards(ctx) {
  var snap = { bodyCurve: ctx.bodyCurve }, D = dummies(snap), out = [], te, own = [];
  for (te = 1; te <= 8; te++) {
    out[te] = D.map(function (d) { var b = []; for (var t = 1; t <= te; t++) b = b.concat(d.plays[t - 1]); return { name: d.name, board: b, later: d.plays.slice(te - 1), removal: d.removalTurns.length > 0 }; });
  }
  out.ownBody = function (te) { return dummyBody(snap, Math.max(1, Math.min(te - 1, 3)), "p50"); };
  out.ownCurveMv = function (te) { var s = 0; for (var t = 1; t < te && t <= 6; t++) s += t; return s; };
  return out;
}

/* ================================================================== */
/* 13. INTRINSIC QUALITY ON THE COMPILED POOL, WITH v0.3 CALIBRATIONS  */
/* ================================================================== */
// quality = (what the pool charges for this card's body and text) - mana value.
// Removal, sweepers, counterspells, combat tricks and protection are not
// taken from the regression: they are scored against the three dummy
// opposing curves built from this (sub-)pool's own median and 75th-percentile
// bodies, cast the turn after they first could be.
/* v0.4 Pillar 1: keywords as two-player operators.
   The goldfish regression cannot see blockers, removal or racing, so it prices these keywords near zero.
   Each operator below is valued on the same pool-derived dummy boards as removal (turns max(mv+1,3)..6), scaled by
   the 0.55 window factor, and a creature is credited with the larger of the fitted rate and the operator value. */
function avgBoard(ctx, mv, fn, dummySet) {
  var lo = Math.min(TE_CAP, Math.max(mv + 1, 3)), s = 0, k = 0, t;
  for (t = lo; t <= TE_CAP; t++) ctx.boards[t].forEach(function (D) { if (dummySet && dummySet.indexOf(D.name) < 0) return; var best = 0; D.board.forEach(function (b) { best = Math.max(best, fn(b, D)); }); s += best; k++; });
  return k ? s / k : 0;
}
function keywordOperators(c, ctx, dummySet) {
  var out = [], p = c.pt[0], t = c.pt[1], kw = c.kw, W = ctx.w, removalShare = ctx.boards[3].filter(function (D) { return D.removal; }).length / ctx.boards[3].length;
  function has(k) { return kw.indexOf(k) >= 0; }
  function add(k, label, v) { var fitted = Math.max(0, W[FI["kw_" + k]] || 0); if (v > fitted + 0.02) out.push({ label: label, v: v - fitted }); }
  if (has("deathtouch")) add("deathtouch", "deathtouch trades with anything: an opposing creature worth about " + avgBoard(ctx, c.mv, function (b) { return b.mv; }, dummySet).toFixed(1) + " mana", WINDOW * Math.max(0, avgBoard(ctx, c.mv, function (b) { return b.mv; }, dummySet) - c.mv));
  if (has("first strike") || has("double strike")) {
    var hit = has("double strike") ? 2 * p : p, k = has("double strike") ? "double strike" : "first strike";
    add(k, k + " wins combats that would have been trades", WINDOW * 0.5 * avgBoard(ctx, c.mv, function (b) { return hit >= b.toughness && b.power >= t ? b.mv : 0; }, dummySet) + (has("double strike") ? ctx.vCombat * p * expectedActiveTurns(Math.min(6, c.mv), SIM.discount, SIM.turns) : 0));
  }
  if (has("trample")) add("trample", "trample pushes damage past chump blockers", ctx.vCombat * Math.max(0, p - 2) * 2);
  if (has("lifelink")) add("lifelink", "lifelink swings a race by " + p + " each hit", WINDOW * ctx.P.life * p * 2);
  if (has("vigilance")) add("vigilance", "vigilance attacks and still blocks", WINDOW * ctx.vCombat * p + 0.05 * t);
  if (has("haste")) add("haste", "haste attacks a turn early", ctx.vCombat * p / SIM.discount);
  if (has("ward") || has("hexproof")) add(has("ward") ? "ward" : "hexproof", "resists cheap spot removal", removalShare * WINDOW * c.mv + 0.15);
  if (has("indestructible")) add("indestructible", "survives removal and sweepers", (removalShare + 0.25) * WINDOW * c.mv);
  if (has("flash")) add("flash", "flash: an ambush blocker or an end-step threat", 0.25 + WINDOW * 0.25 * avgBoard(ctx, c.mv, function (b) { return p >= b.toughness && t > b.power ? b.mv : 0; }, dummySet));
  if (has("reach")) add("reach", "reach holds off fliers", 0.2);
  return out;
}
var OWN_BOARD_SHARE = 0.40;                                      // v0.3.1: neutral friendly board a sweeper is charged for
// v0.3.1: single-target removal is judged on the average of turns max(mv + 1, 3) .. TE_CAP
function avgAnswer(ctx, item, mv, dummySet) {
  if (item.delta.mode === "counter") return answerValue(ctx, item, Math.min(TE_CAP, mv + 1), dummySet);
  var lo = Math.min(TE_CAP, Math.max(mv + 1, 3)), s = 0, k = 0, t;
  for (t = lo; t <= TE_CAP; t++) { s += answerValue(ctx, item, t, dummySet); k++; }
  return s / k;
}
var TE_CAP = 6;                                                 // answers are judged on a board no later than turn 6: unanswered dummy curves past that are not realistic
var WINDOW = 0.55;                                              // calibration (c): how often the trick's window is open
function targetsCreatures(d) { return !d.target || !d.target.obj || !d.target.obj.types || d.target.obj.types.indexOf("creature") >= 0; }
function oppFacing(d) { return !d.target || d.target.zone === STACK || d.target.obj.ctrl === "opp" || (!d.target.obj.ctrl && d.target.defaultCtrl !== "you"); }
function answerValue(ctx, item, te, dummySet) {
  var d = item.delta, B = ctx.boards[Math.max(1, Math.min(8, te))], own = ctx.boards.ownBody(te), tot = 0, cnt = 0, n = numOf(d.n);
  if (d.mode !== "sweep" && d.mode !== "sweepDamage" && d.mode !== "counter" && !targetsCreatures(item)) return 0;
  function allowed(b) {                                         // v0.3.1: "mana value 2 or less", "power 4 or greater" and the like
    return !(d.mvMax !== undefined && b.mv > d.mvMax) && !(d.powerMax !== undefined && b.power > d.powerMax) &&
           !(d.powerMin !== undefined && b.power < d.powerMin) && !(d.toughnessMax !== undefined && b.toughness > d.toughnessMax);
  }
  B.forEach(function (D) {
    if (dummySet && dummySet.indexOf(D.name) < 0) return;
    var v = 0, g = SIM.discount;
    if (d.mode === "sweep") D.board.forEach(function (b) { if (allowed(b)) v += b.mv; });
    else if (d.mode === "sweepDamage") D.board.forEach(function (b) { if (allowed(b) && b.toughness <= n) v += b.mv; });
    else if (d.mode === "counter") { if (!(item.target && item.target.obj && item.target.obj.notTypes)) D.later.forEach(function (plays, k) { if (v === 0) plays.forEach(function (b) { v = Math.max(v, Math.pow(g, k) * b.mv); }); }); }
    else if (d.mode === "edict") { v = D.board.length ? D.board.reduce(function (m, b) { return Math.min(m, b.mv); }, 99) : 0; }
    else { var second = 0; D.board.forEach(function (b) {
      var legal = allowed(b) && (d.mode === "destroy" || d.mode === "bounce" || (d.mode === "damage" && b.toughness <= n) || (d.mode === "fight" && b.toughness <= own.power));
      if (legal) { var bv = b.mv * (d.mode === "bounce" ? 0.5 : d.mode === "fight" && !d.oneWay ? 0.8 : 1); if (bv > v) { second = v; v = bv; } else if (bv > second) second = bv; }
    });
      if (d.edictChoice) v = D.board.length >= 2 ? second : 0; }   // v0.6.2 (a6): two targets, the opponent keeps the better one
    tot += v; cnt++;
  });
  return (cnt ? tot / cnt : 0) * (d.window || 1);
}
function trickValue(ctx, pump, te, dummySet) {                  // one combat on the opposing curve, your median creature plus the pump
  var B = ctx.boards[Math.max(1, Math.min(8, te))], own = ctx.boards.ownBody(te), tot = 0, cnt = 0;
  B.forEach(function (D) {
    if (dummySet && dummySet.indexOf(D.name) < 0) return;
    var v = 0;
    D.board.forEach(function (b) {
      var winsWith = own.power + pump[0] >= b.toughness && own.toughness + pump[1] > b.power, winsWithout = own.power >= b.toughness && own.toughness > b.power;
      if (winsWith && !winsWithout) v = Math.max(v, b.mv);
    });
    tot += v; cnt++;
  });
  return cnt ? tot / cnt : 0;
}
function effectPhrase(u) {
  var best = null, k, names = { draw: "draws you a card", faceDamage: "burns the opponent", destroy: "destroys a permanent", exile: "exiles a permanent", burnCreature: "shoots a creature",
    sweeper: "clears the board", counter: "counters a spell", counterNarrow: "counters a spell", bounce: "bounces a permanent", fight: "has your creature fight theirs", edict: "makes them sacrifice",
    oppDiscard: "strips a card from their hand", life: "gains you life", scry: "smooths your draws", surveil: "smooths your draws and fills your graveyard", mill: "fills your graveyard",
    tokenBody: "makes a creature token", treasure: "makes a Treasure", clue: "makes a Clue", food: "makes a Food", map: "makes a Map", lander: "makes a Lander", artifactToken: "makes an artifact token",
    plusCounter: "grows with +1/+1 counters", pump: "pumps a creature", reanimate: "returns a creature from your graveyard", ramp: "makes extra mana", blink: "re-uses an enters ability", misc: "does its thing" };
  for (k in u) if (names[k] && (best === null || u[k] > u[best] || best === "misc")) best = k;
  return best ? names[best] : "does its thing";
}
function scoreCard(c, ctx, opt) {
  opt = opt || {};
  if (c.types.indexOf("land") >= 0) return { q: 0, parts: [], role: "land", notes: [], reactive: 0 };
  var W = ctx.w, parts = [], notes = [], t = c.types, creature = t.indexOf("creature") >= 0, value = 0, reactive = 0, flow = 0, te = Math.min(TE_CAP, c.mv + 1), sp = isSpellCard(c), trick = false, sweepOwn = 0, etbValue = 0;
  var intercept = W[FI[creature ? "b_creature" : (t.indexOf("instant") >= 0 || t.indexOf("sorcery") >= 0) ? "b_spell" : "b_perm"]];
  if (!creature && !sp) intercept *= Math.min(1, c.mv / 3);          // v0.5.1 (6.5.4): a 1- or 2-mana trinket gets a third or two thirds of the other-permanent base
  function part(label, v) { if (Math.abs(v) > 0.005) { parts.push({ label: label, v: v }); value += v; } }
  // v0.6 (A2): 'exile until this leaves' gives the threat back when the host dies; an Aura or a 2-toughness body is the easiest host to kill
  // v0.6.1 (1): removal stapled to a creature's enters / dies trigger is a rider at sorcery timing, not an all-in spell
  function rider(a) { return creature && (isSelfEtb(a) || isSelfDies(a)) ? 0.58 : 1; }
  function detention(d) { return !d.untilLeaves ? 1 : (c.enchant || (creature && c.pt[1] <= 2)) ? 0.62 : 0.72; }
  if (creature) {
    var bv = unitsValue(W, c.parts.body);
    if (c.opaqueCount) {                                         // an oversized body with unread text usually hides a drawback: cap it
      var p75 = ctx.bodyCurve[Math.max(1, Math.min(6, Math.round(c.mv)))].p75, capV = unitsValue(W, { power: p75[0], toughness: p75[1] }) + 1;
      if (c.mv <= 2) capV = Math.min(capV, c.mv + 0.6);           // v0.3.1: tighter on cheap creatures
      if (bv > capV) { bv = capV; notes.push("body capped: unread text may be a drawback"); }
    }
    part("body " + c.pt[0] + "/" + c.pt[1] + (c.kw.length ? " " + c.kw.join(", ") : ""), bv);
    // v0.5 (Task 6.1): the flat two-player keyword credits of v0.4 are gone. Keywords are priced once, by the pool regression, and earn more only through clause handshakes.
  }
  else if (c.kw.length) part(c.kw.join(", "), unitsValue(W, c.parts.body));
  var instantSpeed = t.indexOf("instant") >= 0 || c.kw.indexOf("flash") >= 0;
  c.ab.forEach(function (a) {
    if (a.kind === "opaque") return;
    var oneShot = a.kind === "spell" || a.chapter || isSelfEtb(a), dies = isSelfDies(a), f = (a.gatedX ? 0.45 : a.gated ? (c.mv <= 3 && !sp && /(five|six|seven) or more[^.]*lands/.test(String(a.gated) + " " + String(a.text || "").toLowerCase()) ? 0.25 : 0.6) : 1) * (a.chapter ? 0.8 : 1) * (dies ? 0.5 : 1);   // v0.6.2 (a5)
    if (!(oneShot || dies)) return;
    var partsAt = parts.length, trickV = 0, saveV = 0;
    var plain = {}, gifts = 0, needMine = needsOwnCreature({ ab: [a] }) && !creature, bestSingle = -1, saved = false, swept = false;
    (a.do || []).forEach(function (item) {                       // a spell answers one thing: only its best single-target mode counts
      var d = item.delta;
      if (d && d.cur === "removal" && oppFacing(item) && d.mode !== "sweep" && d.mode !== "sweepDamage") bestSingle = Math.max(bestSingle, (t.indexOf("sorcery") >= 0 ? 0.88 : 1) * rider(a) * detention(d) * avgAnswer(ctx, item, c.mv, opt.dummySet));   // v0.6.2 (a6): sorcery timing
    });
    (a.do || []).forEach(function (item) {
      var d = item.delta; if (!d) return;
      if (d.cur === "removal" && oppFacing(item) && d.mode !== "sweep" && d.mode !== "sweepDamage") {
        if (bestSingle < 0) return;
        part(d.mode === "counter" ? "counters a play worth about " + bestSingle.toFixed(1) + " mana" : "answers a creature worth about " + bestSingle.toFixed(1) + " mana", bestSingle * f);
        reactive += bestSingle * f; bestSingle = -1;
      } else if (d.cur === "removal" && !oppFacing(item) && d.mode !== "sweep" && d.mode !== "sweepDamage") {
        return;                                                  // removal that can only hit your own permanents is not credited
      } else if (d.cur === "removal") {
        if (swept) return; swept = true;
        var av = rider(a) * detention(d) * answerValue(ctx, item, te, opt.dummySet);
        if (d.mode === "sweep" || d.mode === "sweepDamage") {
          var ownLoss = d.oneSided ? 0 : (opt.ownBoardShare === undefined ? OWN_BOARD_SHARE : opt.ownBoardShare) * ctx.boards.ownCurveMv(te);
          part("sweeps about " + av.toFixed(1) + " mana of an opposing board", av * f);
          if (ownLoss) { part("and about " + ownLoss.toFixed(1) + " mana of your own", -ownLoss * f); sweepOwn += ownLoss * f; }
        } else part(d.mode === "counter" ? "counters a play worth about " + av.toFixed(1) + " mana" : "answers a creature worth about " + av.toFixed(1) + " mana", av * f);
        reactive += av * f;
      } else if (d.cur === "damage" && d.anyTarget) {
        var asBurn = avgAnswer(ctx, { delta: { mode: "damage", n: d.n } }, c.mv, opt.dummySet), face = unitsValue(W, { faceDamage: numOf(d.n) }, sp);
        part(asBurn > face ? "shoots a creature worth about " + asBurn.toFixed(1) + " mana (or goes face)" : numOf(d.n) + " damage anywhere", Math.max(asBurn, face) * f);
        if (asBurn > face) reactive += asBurn * f;
      } else if (d.cur === "pt" && d.on === "target" && a.kind === "spell" && instantSpeed) {
        var tv = WINDOW * trickValue(ctx, d.n, Math.min(TE_CAP, Math.max(te, 3)), opt.dummySet); trickV += tv;
        part("wins a combat worth about " + (tv / WINDOW).toFixed(1) + " mana, " + Math.round(WINDOW * 100) + "% of the time", tv);
        needMine = false; trick = true;
      } else if (d.cur === "grant" && a.kind === "spell" && (d.kw === "hexproof" || d.kw === "indestructible")) {
        if (saved) return; saved = true;
        var own = ctx.boards.ownBody(Math.min(TE_CAP, Math.max(te, 3))); part("saves your creature from one removal spell, " + Math.round(WINDOW * 100) + "% of the time", WINDOW * own.mv); saveV += WINDOW * own.mv;
        needMine = false; trick = true;
      } else if (d.gift) {
        var gu = {}, gc = {}, gk0; for (gk0 in d) if (gk0 !== "gift") gc[gk0] = d[gk0];
        deltaUnits(gc, gu); gifts += unitsValue(W, gu, sp);
      } else if (d.cur === "token" && d.obj.ctrl === "$controllerOfTarget") {
        var gk = {}; gk[tokenKind(d.obj)] = numOf(d.n); gifts += unitsValue(W, gk, sp);
      } else deltaUnits(d, plain);
    });
    if (trickV > 0 && saveV > 0) part("one cast wins a combat or beats a removal spell, not both", -0.75 * Math.min(trickV, saveV));   // v0.6.2 (a2)
    var cu = {}; costItems(a).forEach(function (x) { if (x.demand && !x.optional) { if (x.demand.zone === "life") addU(cu, "lifeLoss", x.demand.n); else if (x.demand.zone === BF && !x.demand.obj.self && x.emits && x.emits.cause === "sacrifice") addU(cu, "addlSac", 1); else if (x.demand.zone === HAND && !x.demand.obj.self) addU(cu, "selfDiscard", 1); } });
    var pv = unitsValue(W, plain, sp) * f * (needMine ? 0.5 : 1);
    if (plain.reanimate) { pv -= unitsValue(W, { reanimate: plain.reanimate }, sp) * f; notes.push("needs a creature in your graveyard: scored as doing nothing alone"); }
    if (pv) part((dies ? "when it dies, " : "") + effectPhrase(plain) + (needMine ? " (needs a creature of yours)" : ""), pv);
    if (gifts) part("hands the opponent cards, lands or tokens worth", -gifts * f);
    if (a.payMv) { var got = 0, pi; for (pi = partsAt; pi < parts.length; pi++) got += parts[pi].v; if (got > 0) part("costs " + a.payMv + " more mana to use", -Math.min(got, a.payMv)); }
    if (isSelfEtb(a)) etbValue += Math.max(0, pv);
    var cv = unitsValue(W, cu, sp); if (cv) part("extra cost", cv);
    flow += ((plain.draw || 0) + 0.4 * (plain.scry || 0) + 0.5 * (plain.surveil || 0) + 0.6 * (plain.treasure || 0) + (plain.ramp || 0)) * f;
  });
  var kr = Math.max(0, W[FI.recur]), kd = Math.max(0, W[FI.recurDep]), ka = Math.max(0, W[FI.act]);
  c.parts.rec.forEach(function (x) {
    var raw = unitsValue(ctx.w1, x.u);
    if (raw < 0) { part("drawback each time it triggers", raw * Math.min(3, x.fires)); return; }   // v0.3.1: charged in full, no need emitted
    part("repeatable: " + effectPhrase(x.u), raw * x.fires * (x.dep ? kd : kr));
    flow += (x.u.draw || 0) * 0.5;
  });
  c.parts.act.forEach(function (x) { part("activated: " + effectPhrase(x.u), Math.max(0, unitsValue(ctx.w1, x.u) - 0.5 * x.mv) * 1.5 * ka); });
  if (c.parts.nStatic) part("static text", Math.max(0, W[FI.nStatic]) * c.parts.nStatic);
  if (c.addlCost) {                                              // v0.3.1: "as an additional cost to cast this spell" on a permanent
    var acu = {};
    c.addlCost.forEach(function (x) { if (!x.demand || x.optional) return; if (x.demand.zone === "life") addU(acu, "lifeLoss", x.demand.n); else if (x.demand.zone === BF) addU(acu, "addlSac", 1); else if (x.demand.zone === HAND) addU(acu, "selfDiscard", 1); });
    part("additional cost to cast", unitsValue(W, acu, sp));
  }
  // v0.3.1: Adventure / Omen side: a second castable spell on the same card
  if (c.adventure) {
    var adv = c.adventure, av2 = 0, au = {}, ab2 = -1;
    adv.do.forEach(function (item) {
      var d = item.delta; if (!d) return;
      if (d.cur === "removal" && oppFacing(item)) ab2 = Math.max(ab2, d.mode === "sweep" || d.mode === "sweepDamage" ? answerValue(ctx, item, Math.min(TE_CAP, adv.mv + 1), opt.dummySet) * (1 - OWN_BOARD_SHARE) : avgAnswer(ctx, item, adv.mv, opt.dummySet));
      else if (d.cur !== "removal") deltaUnits(d, au);
    });
    av2 = unitsValue(W, au, true) + Math.max(0, ab2);
    var half = 0.5 * Math.max(0.1, W[FI.s_draw]);
    part((adv.omen ? "Omen" : "Adventure") + " side " + adv.name + (adv.unread ? " (effect unread)" : ""), (adv.unread ? 0 : Math.max(0, av2 - adv.mv)) + half);
    if (ab2 > 0.5) reactive += ab2 * 0.5;
    flow += ((au.draw || 0) + 0.4 * (au.scry || 0)) * 0.5;
  }
  if (c.altcast) {
    var ac = c.altcast;
    if (ac.from === GY && sp) part(ac.mode + ": cast again from the graveyard for " + ac.mv, 0.7 * Math.max(0, value - ac.mv));
    else if (ac.mode === "plot") part("plot: pay early, cast free later", 0.3);
    else if (ac.mode === "warp") part("warp: an early extra use of its enters ability", 0.3 + 0.5 * etbValue);
  }
  if (c.opaqueCount) notes.push(c.opaqueCount + " ability" + (c.opaqueCount > 1 ? "ies" : "y") + " not modelled");
  if (sp) intercept = 0;                                         // spells are priced through the origin: a spell that does nothing is worth nothing
  else if (!creature && value <= 0) intercept = 0;
  // v0.4: an unread ability that still carries trigger / cost / effect atoms feeds the deck graph, so its uncertainty charge is 0.15, not 0.40
  var soft = Math.min(c.opaqueSoft || 0, c.opaqueCount);
  if (!creature && !sp && value > 0) intercept *= Math.max(0, 1 - reactive / value);
  if (creature && value > 0 && reactive > 0) intercept *= Math.max(0, 1 - reactive / value);   // v0.6.1 (1): and the creature base shrinks by the removal share too   // v0.6 (A2): a removal enchantment is priced like a removal spell, which gets no permanent base
  var q = value + intercept - c.mv - (c.extraMv || 0) - 0.4 * (c.opaqueCount - soft) - 0.15 * soft;
  var role = reactive > 0.5 ? "interaction" : trick ? "trick" : (flow >= 1 && !creature) || (flow >= 1.5) ? "flow" : "threat";
  return { q: q, value: value, intercept: intercept, parts: parts, role: role, notes: notes, reactive: reactive, flow: flow, sweepOwn: sweepOwn };
}

/* ================================================================== */
/* 14. NEEDS AND SUPPLIES: THE FAST DECK-LEVEL GRAPH                   */
/* ================================================================== */
// Every card is reduced once to (a) the events it emits and the objects it
// supplies, and (b) its "needs": listeners that want other cards' events,
// costs and targets that want other cards' objects, and modifiers that want
// other cards' abilities. Deck building then only ever asks the v0.2 unifier
// "does this card feed that need?" for one new deck card against each
// candidate, so the graph is never rebuilt.
function meObj(c) {
  return { card: c.name, types: c.types, sub: c.changeling ? "?" : c.sub, token: false, ctrl: "you",
           power: c.pt ? c.pt[0] : 0, toughness: c.pt ? c.pt[1] : 0, mv: c.mv, kw: c.kw };
}
function repObj(pat, ctrl, zone) {                                    // a representative object for "$paid" / "$target"
  var o = { card: "?", types: pat && pat.types ? pat.types : "?", sub: pat && pat.sub ? pat.sub : "?", token: pat && pat.token !== undefined ? pat.token : "?", ctrl: ctrl || (pat && pat.ctrl) || "?" };
  if (zone === HAND || zone === LIB) o.token = false;   // v0.5: whatever leaves a hand or a library is a card
  return o;
}
function needVerb(n) {
  var on = n.on, o = (on && on.obj) || (n.demand && n.demand.obj) || {};
  if (n.kind === "gy") return "graveyard";
  if (n.kind === "kw") return "kw";
  if (n.kind === "rebuy" || n.kind === "copy" || n.kind === "fetch") return "other";
  if (n.kind === "lord") return n.demand.obj.sub ? "tribe" : "lord";
  if (n.kind === "mod") return n.mode === "scale" ? "doubling" : "repeat";
  if (n.kind === "cost") return n.cause === "sacrifice" ? "sacrifice" : n.cause === "discard" ? "discard" : "other";
  if (n.kind === "target") return "pump";
  if (o.sub && !o.anyOf) return "tribe";
  if (on.e === "life") return "lifegain";
  if (on.e === "counter") return "counters";
  if (on.e === "attack" || on.e === "damage") return "attack";
  if (on.e === "move") {
    if (on.cause === "sacrifice") return "sacrifice";
    if (on.cause === "discard") return "discard";
    if (on.cause === "draw") return "draw";
    if (on.to === STACK) return o.types && o.types.indexOf("creature") >= 0 && o.types.length === 1 ? "creatureSpells" : (o.notTypes || o.types) ? "spells" : "anySpell";
    if (on.to === GY && on.from === "any") return "permToGy";   // v0.6.1 (4): a card reaching the graveyard from anywhere is not a death trigger
    if (on.to === GY || on.from === BF) return "death";
    if (on.from === GY) return "graveyard";
    if (on.to === BF) return o.token ? "tokens" : o.types && o.types.indexOf("land") >= 0 ? "landfall" : o.types && o.types.indexOf("artifact") >= 0 ? "artifacts" : o.types && o.types.indexOf("enchantment") >= 0 ? "enchantments" : "etb";
  }
  return "other";
}
var VERB_TEXT = {
  permToGy: ["Graveyard fuel", "a permanent card goes to your graveyard", "Discarding, milling and sacrificing your own permanent cards all count, so cheap ways to bin cards become an engine."],
  lifegain: ["Gain life, get paid", "you gain life", "Cards that gain you life switch on creatures and enchantments that reward every bit of it."],
  landfall: ["Lands matter", "a land enters on your side", "Just playing your land each turn sets off bonus effects."],
  sacrifice: ["Sacrifice for value", "you sacrifice something", "Cheap bodies and tokens are fed to cards that turn each sacrifice into cards, damage or counters."],
  death: ["Creatures dying pays you", "a creature of yours dies", "Your creatures trade or get sacrificed, and each death drains, draws or grows something."],
  tokens: ["Go wide with tokens", "a token enters on your side", "Token makers feed cards that count every token."],
  counters: ["+1/+1 counters", "a +1/+1 counter is put on a creature", "Counters go on, and other cards reward or multiply them."],
  etb: ["Creatures entering", "another creature enters on your side", "Every creature you play sets off a small bonus."],
  spells: ["Spells matter", "you cast a noncreature spell", "Cheap instants and sorceries grow your creatures or trigger extra effects."],
  anySpell: ["Cast lots of spells", "you cast a spell", "Each spell you cast triggers a bonus."],
  creatureSpells: ["Creature spells matter", "you cast a creature spell", "Casting creatures triggers a bonus."],
  discard: ["Discard for value", "you discard a card", "Looting and discard costs set off payoffs."],
  draw: ["Card draw matters", "you draw a card", "Drawing extra cards triggers bonuses."],
  graveyard: ["Graveyard loop", "a creature card is in your graveyard", "Fill your graveyard, then bring the best creature back."],
  attack: ["Attack triggers", "your creatures attack", "Turning creatures sideways sets off bonuses."],
  artifacts: ["Artifacts matter", "an artifact enters on your side", "Artifacts and artifact tokens trigger bonuses."],
  enchantments: ["Enchantments matter", "an enchantment enters on your side", "Each enchantment you play triggers a bonus."],
  pump: ["Suit up a creature", "you have a creature to target", "Auras, Equipment and pump make one creature bigger."],
  repeat: ["Trigger twice", "a matching ability triggers", "A card that makes your triggers happen again."],
  doubling: ["Doubling", "tokens or counters are made", "A card that doubles what your other cards make."],
  tribe: ["Tribe", "a creature of the tribe enters or is in play", "Creatures of one type that reward each other."]
};
var SIMPLE_TRICKS = ["lifegain", "landfall", "tokens", "counters", "sacrifice", "death", "etb", "spells"];

/* v0.4: an ability the compiler could not read still names its trigger, cost and effect in atoms.
   Those are turned into light-weight sockets so build-around creatures take part in the deck graph. */
var ATOM_TOKEN = { token_creature: ["creature"], token_treasure: ["artifact"], token_food: ["artifact"], token_clue: ["artifact"], token_map: ["artifact"], token_artifact: ["artifact"], token_lander: ["artifact"] };
function atomSockets(c, a, P, ev, ctx) {
  var atoms = a.atoms || [], me = P.me, on = null, emits = 0;
  atoms.forEach(function (x) {
    var m = /^on:([a-z0-9_]+)(?:\(([^)]*)\))?$/.exec(x);
    if (m && !on) on = listenerFor(m[1], m[2] || "", { "When (Trigger)": "", "If (Condition)": "" });
  });
  var recurring = !!on && !(on.obj && on.obj.self && on.e === "move" && on.to === BF), rate = on ? (recurring ? 1.5 : 1) : 1;
  atoms.forEach(function (x) {
    var m = /^emit:([a-z0-9_]+)/.exec(x); if (!m) return;
    var k = m[1];
    if (ATOM_TOKEN[k]) { var tok = { card: "token", types: ATOM_TOKEN[k], sub: k === "token_creature" ? "?" : [cap(k.replace("token_", ""))], token: true, ctrl: "you", power: 1, toughness: 1, mv: 0, kw: [] }; P.supplies.push({ zone: BF, obj: tok, n: 1 }); ev(move(NOWHERE, BF, tok, "put"), rate, "effect"); emits++; }
    else if (k === "life_gain") { ev({ e: "life", dir: "gain", who: "you" }, rate, "effect"); emits++; }
    else if (k === "p1p1_counter_placed") { ev({ e: "counter", dir: "add", kind: "+1/+1", obj: me }, rate, "effect"); emits++; }
    else if (k === "draw") { ev(DRAW(), rate, "effect"); emits++; }
    else if (k === "mill_self" || k === "surveil" || k === "discard_self") { P.enabler += 1; if (k === "discard_self") ev(move(HAND, GY, { card: "?", types: "?", sub: "?", token: false, ctrl: "you" }, "discard", { by: "you" }), rate, "effect"); emits++; }
    else if (k === "player_sacrifices_permanent") { ev(move(BF, GY, { card: "?", types: ["creature"], sub: "?", token: "?", ctrl: "you" }, "sacrifice"), rate, "effect"); emits++; }
    else if (k === "land_to_battlefield") { ev(move(LIB, BF, { card: "land", types: ["land"], sub: [], token: false, ctrl: "you", mv: 0 }, "put"), rate, "effect"); emits++; }
    else emits++;
  });
  if (on && emits && dependentListener({ on: on })) P.needs.push({ kind: "listen", card: c.name, on: on, v: 0.6, fires: soloFires({ on: on }, c.kw), ab: a, u: { misc: 1 }, scale: Math.max(0.2, ctx.w[FI.recurDep]), soft: true });
  if (atoms.indexOf("cost:sac_creature") >= 0 && emits && !/sacrifice (this|it)\b/.test(String(a.text || "").toLowerCase()))
    P.needs.push({ kind: "cost", card: c.name, demand: { zone: BF, n: 1, obj: { types: ["creature"], ctrl: "you", other: true } }, cause: "sacrifice", v: 0.6, ab: a, u: { misc: 1 }, soft: true });
  if (a.scales) scaleNeed(c, a, 0.6, { misc: 1 }, P);
}
// "for each creature you control", "cards in your graveyard", "where X is its power"
function scaleNeed(c, a, v, u, P) {
  var sc = a.scales; if (!sc || sc === "lands") return;
  if (sc === "graveyard") P.needs.push({ kind: "kw", want: "gyfuel", card: c.name, v: v, k: 0.7, ab: a, u: u, style: "graveyard" });
  else if (sc === "power") P.needs.push({ kind: "kw", want: "pump", card: c.name, v: v, k: 0.7, ab: a, u: u, style: "suitup" });
  else P.needs.push({ kind: "target", card: c.name, demand: { zone: BF, n: 1, obj: { types: [sc === "creatures" ? "creature" : sc === "artifacts" ? "artifact" : "enchantment"], ctrl: "you" } }, v: v, ab: a, u: u, scaling: true });
}
/* v0.4 Pillar 1 A-E: what each card is, and what partner each keyword asks for. Flags are supplies; "kw" needs are demands. */
var KW_WANT_TEXT = {
  deathtouch: "a deathtouch creature, so its bite kills anything", bite: "fight or bite spells, so one point of deathtouch damage kills anything", pump: "pump, counters or Equipment to multiply",
  bigPump: "big power boosts to trample through", shield: "a warded host or a cheap protection spell against removal", evasionGrant: "a way to get past blockers", attackTrigger: "attack rewards to trigger a turn early",
  ambush: "flash threats to cast when the opponent plays around your answers", answer: "instant answers to hold up beside it", tapper: "creatures to tap for it", gyfuel: "ways to fill your graveyard", cheapSpell: "cheap spells to trigger it"
};
function keywordSockets(c, P, ctx) {
  var F = P.flags = {}, kw = c.kw, creature = c.types.indexOf("creature") >= 0, perm = isPermanentCard(c), instant = c.types.indexOf("instant") >= 0 || kw.indexOf("flash") >= 0, reactive = false, drawsOrMakes = false;
  function has(k) { return kw.indexOf(k) >= 0; }
  function need(want, v, style, k) { P.needs.push({ kind: "kw", want: want, card: c.name, v: v, k: k || 0.7, u: {}, style: style }); }
  var aura = !!c.enchant, equip = c.sub.indexOf("Equipment") >= 0, compounding = false, protect = false, single = false;
  c.ab.concat(c.adventure ? [c.adventure] : []).forEach(function (a) {
    (a.do || []).forEach(function (d) {
      var dl = d.delta; if (!dl) return;
      if (dl.cur === "removal" && oppFacing(d)) { reactive = true; if (dl.mode === "fight") F.bite = 1; }
      if ((dl.cur === "cards" && numOf(dl.n) > 0 && !dl.gift && dl.who !== "opp") || (dl.cur === "token" && dl.obj.ctrl !== "$controllerOfTarget")) drawsOrMakes = true;
      if (dl.cur === "pt" && (dl.on === "target" || dl.on === "attached")) { F.pump = 1; if (dl.n[0] >= 3) F.bigPump = 1; if (dl.on === "target" && !creature) single = true; }
      if (dl.cur === "counters" && dl.kind === "+1/+1" && (dl.on === "target" || dl.op === "mul")) { F.pump = 1; if (dl.op === "mul" || numOf(dl.n) >= 2) F.bigPump = 1; if (dl.op === "mul") compounding = true; if (dl.on === "target" && !creature) single = true; }
      if (dl.cur === "attach") F.pump = 1;
      if (dl.cur === "grant" && (dl.kw === "hexproof" || dl.kw === "indestructible")) protect = true;
      if (dl.cur === "evasion" || (dl.cur === "grant" && (dl.kw === "flying" || dl.kw === "menace")) || dl.cur === "tapDown") F.evasionGrant = 1;
      if (dl.cur === "animate") F.tapCost = 1;
    });
    if (a.kind === "trigger" && a.on && (a.on.e === "attack" || a.on.e === "damage")) { F.attackTrigger = 1; if (a.on.e === "damage" && a.on.obj && a.on.obj.self) F.saboteur = 1; }
    if (a.kind === "opaque" && (a.atoms || []).some(function (x) { return /^on:(self_attacks|you_attack|combat_damage_to_player)/.test(x); })) { F.attackTrigger = 1; if ((a.atoms || []).some(function (x) { return /^on:combat_damage_to_player/.test(x); })) F.saboteur = 1; }
  });
  if (c.convoke || c.waterbend) F.tapCost = 1;
  if (creature) { F.creature = 1; F.tapper = has("vigilance") ? 1.5 : 1; if (has("deathtouch")) F.deathtouch = 1; if (has("trample")) F.trample = 1; if (has("double strike")) F.doubleStrike = 1;
    if (has("flying")) F.flying = 1; if (has("flying") || has("menace")) F.evasive = 1; if (has("haste")) F.haste = 1; if (has("ward") || has("hexproof") || has("indestructible")) F.shield = 1; }
  if (has("prowess") || P.needs.some(function (n) { return n.kind === "listen" && n.on.e === "move" && n.on.to === STACK && n.on.obj && (n.on.obj.notTypes || (n.on.obj.types && n.on.obj.types.indexOf("instant") >= 0)); })) F.prowess = 1;
  if (protect && c.mv <= 2 && instant && !perm) { F.shield = 1; F.protectSpell = 1; }
  if (instant && reactive) F.answer = 1;
  if ((creature && has("flash")) || (instant && !perm && !reactive && drawsOrMakes)) F.ambush = 1;
  if (!perm && c.mv <= 2) F.cheapSpell = 1;
  // v0.5 flags
  if (P.tokenKw) { if (P.tokenKw.indexOf("flying") >= 0) { F.flying = 1; F.evasive = 1; } if (P.tokenKw.indexOf("prowess") >= 0) F.prowess = 1; if (P.tokenKw.indexOf("deathtouch") >= 0) F.deathtouch = 1; }   // v0.5.1
  if (creature && (c.pt[0] >= 4 || c.ab.some(function (a) { return a.scales === "power" && (a.do || []).some(function (d) { return d.delta && d.delta.cur === "counters"; }); }))) F.bigPower = 1;
  if (c.types.indexOf("land") < 0 && c.mv >= 5) F.bigSpell = Math.min(1.5, (c.mv - 3) / 3);
  if (P.recursive || P.gyCastable || P.needs.some(function (n) { return n.kind === "listen" && n.on.e === "move" && n.on.cause === "discard"; })) F.fodder = 1;   // discarding it is not a cost
  if (P.enabler > 0) F.gyfuel = Math.min(1.5, P.enabler);
  if (P.needs.some(function (n) { return (n.on && n.on.obj && n.on.obj.kw && n.on.obj.kw.indexOf("flying") >= 0) || (n.demand && n.demand.obj.kw && n.demand.obj.kw.indexOf("flying") >= 0); })) F.fliersMatter = 1;
  F.investment = aura || equip || single || (creature && c.mv >= 3 && !F.shield && (compounding || P.needs.some(function (n) { return n.kind === "listen" || n.kind === "mod"; }))) ? 1 : 0;
  // A. temporal option value: answers and flash threats need each other
  if (F.answer) need("ambush", 0.7, "flash"); if (F.ambush) need("answer", 0.7, "flash");
  // B. combat payoff asymmetry
  if (F.bite) need("deathtouch", Math.max(0.6, ctx.w[FI.s_destroy] - ctx.w[FI.s_fight]), "venom", 0.6);
  if (F.deathtouch) need("bite", 0.8, "venom");
  if (F.trample) need("bigPump", 0.6, "suitup");
  if (F.doubleStrike) need("pump", 1.2, "suitup", 0.6);                // every point of pump counts twice
  // C. blowout insurance
  if (F.investment) need("shield", 1.0, "suitup", 0.6);
  // D. saboteur delivery
  if (F.saboteur && !F.evasive) need("evasionGrant", 0.8, "skies");
  // E. initiative and dual-phase economy
  if (F.haste && !F.attackTrigger) need("attackTrigger", 0.4, "blitz");
  if (F.tapCost) need("tapper", 0.5, "suitup", 0.85);
  if (creature && has("lifelink")) need("pump", 0.4, "suitup");
}
function prepCard(c, ctx) {
  if (c.prep && c.prepCtx === ctx) return c.prep;
  var me = meObj(c), perm = isPermanentCard(c), creature = c.types.indexOf("creature") >= 0, land = c.types.indexOf("land") >= 0;
  var P = { me: me, events: [], supplies: [], needs: [], trigAbs: [], enabler: 0, fat: creature && c.mv >= 5, valueTrigger: false };
  function ev(e, rate, via, free) { P.events.push({ ev: e, rate: rate, via: via, free: !!free }); }
  P.etbV = 0; P.cheats = []; P.printedBodyV = 0;
  if (!land) ev(move(HAND, STACK, me, "cast", { by: "you" }), 1, "cast");
  if (perm) { ev(move(land ? HAND : STACK, BF, me, land ? "play" : "cast"), 1, "enters"); P.supplies.push({ zone: BF, obj: me }); }
  if (creature) { ev(move(BF, GY, me, "lethal"), 0.3, "dies"); P.supplies.push({ zone: GY, obj: me }); ev({ e: "attack", obj: me }, 1, "attack"); }
  if (c.kw.indexOf("lifelink") >= 0) ev({ e: "life", dir: "gain", who: "you" }, 2, "lifelink");
  c.ab.forEach(function (a) {
    if (a.kind === "opaque") { atomSockets(c, a, P, ev, ctx); return; }
    var u = abilityUnits(a), v = Math.max(0.3, unitsValue(ctx.w, u, isSpellCard(c) || a.kind === "adventure")), oneShot = a.kind === "spell" || a.kind === "adventure" || a.chapter || isSelfEtb(a);
    var benefit = {}, bk; for (bk in u) if (F_COST.indexOf(bk) < 0 && bk.indexOf("gift_") !== 0) benefit[bk] = u[bk];
    var positive = unitsValue(ctx.w, benefit, isSpellCard(c)) > 0 || a.kind === "modifier" || (a.kind === "replacement" && a.mode === "scale");   // v0.3.1 drawback guard
    if (creature && positive && (isSelfEtb(a) || isSelfDies(a))) P.valueTrigger = true;
    if (a.kind === "adventure") ev(move(HAND, STACK, { card: a.name, types: a.spellTypes, sub: [], token: false, ctrl: "you", mv: a.mv }, "cast", { by: "you" }), 1, "cast");
    if (a.kind === "altcast") {
      if (a.mode === "harmonize") P.needs.push({ kind: "kw", want: "bigPower", card: c.name, v: 2.0, k: 0.7, u: {}, style: "cheat", ab: a });   // v0.5 D2: tap a creature, pay its power less
      if (a.from === GY) { ev(move(GY, STACK, me, "cast", { by: "you" }), 0.7, "cast"); ev(move(HAND, STACK, me, "cast", { by: "you" }), 0.7, "cast"); P.gyCastable = true; }
      else if (a.mode === "warp" && perm) ev(move(STACK, BF, me, "cast"), 0.7, "enters");
      return;
    }
    var ceil = a.kind === "activated" ? actCeiling(a) : null;       // v0.5 D3
    var rate = oneShot ? 1 : a.kind === "trigger" ? soloFires(a, c.kw) : ceil ? ceil.rate : 1;
    if (perm && positive && isSelfEtb(a) && a.kind === "trigger") P.etbV += v;
    if (creature && a.kind === "activated" && costItems(a).some(function (x) { return x.tap; }) && (a.do || []).some(function (d) { return d.delta && (d.delta.cur === "ramp" || d.delta.cur === "mana"); })) { ev({ e: "tap", obj: me, forMana: true }, 1, "mana"); P.manaDork = true; }
    if (a.limit && a.limit.once) P.exhaust = true;
    if (a.kind === "trigger" && a.on) P.trigAbs.push({ a: a, v: v, fires: rate });
    var lastTarget = null;
    costItems(a).forEach(function (x) {
      if (x.emits) ev(bind(x.emits, { $self: me, $paid: repObj(x.demand && x.demand.obj, "you", x.demand && x.demand.zone) }), rate, "cost", ceil && ceil.cls === "free");
      if (x.altMana) P.cheats.push({ kind: "altCost", n: x.altMana, ab: a });
      if (ceil && ceil.cls === "free" && x.demand && x.demand.zone === HAND && !x.demand.obj.self) P.needs.push({ kind: "kw", want: "fodder", card: c.name, v: 0.8, k: 0.7, u: {}, style: "outlet", ab: a });
      if (positive && x.demand && x.demand.zone === BF && !x.demand.obj.self && Object.keys(x.demand.obj).length)
        P.needs.push({ kind: "cost", card: c.name, demand: x.demand, cause: x.emits && x.emits.cause, v: v * rate, optional: !!x.optional, ab: a, u: u });
      if (x.demand && x.demand.zone === HAND && !x.demand.obj.self) P.enabler += 0.5;
    });
    (a.do || []).forEach(function (d) {
      if (d.target) lastTarget = d.target;
      var tctrl = lastTarget ? (lastTarget.obj.ctrl || lastTarget.defaultCtrl || "opp") : "opp";
      if (d.emits) ev(bind(d.emits, { $self: me, $target: repObj(lastTarget && lastTarget.obj, tctrl), $controllerOfTarget: tctrl, $eachCreature: { card: "?", types: ["creature"], sub: "?", token: "?", ctrl: "?" } }), rate, "effect");
      var dl = d.delta; if (!dl) return;
      if (dl.cur === "freeAttach") P.cheats.push({ kind: "freeAttach", n: dl.n, ab: a });
      if (dl.cur === "token" && dl.obj.ctrl !== "$controllerOfTarget") {
        P.supplies.push({ zone: BF, obj: dl.obj, n: numOf(dl.n) });
        if (dl.obj.types.indexOf("creature") >= 0 && dl.obj.kw && dl.obj.kw.length) {   // v0.5.1 (6.5.2): tokens carry their keywords into the graph
          P.tokenKw = (P.tokenKw || []).concat(dl.obj.kw);
          if (dl.obj.kw.indexOf("prowess") >= 0) P.needs.push({ kind: "listen", card: c.name, on: move("any", STACK, { notTypes: ["creature"] }, "cast", { by: "you" }), v: Math.max(0.3, 2 * ctx.w[FI.pump]) * numOf(dl.n), fires: 1.5, ab: a, u: { pump: 2 }, scale: Math.max(0.2, ctx.w[FI.recurDep]), tokenKw: "prowess" });
        }
        if (dl.obj.types.indexOf("creature") >= 0) { ev(move(BF, GY, dl.obj, "lethal"), 0.3 * rate, "dies"); ev({ e: "attack", obj: dl.obj }, rate, "attack"); }
      }
      if (dl.cur === "life" && numOf(dl.n) > 0 && !d.emits) ev({ e: "life", dir: "gain", who: "you" }, rate, "effect");
      if (dl.cur === "mill" || dl.cur === "surveil" || (dl.cur === "cards" && numOf(dl.n) < 0) || dl.cur === "connive") P.enabler += 1;
      if (dl.gift) return;
      if (dl.cur === "anthem" && dl.filter) {                    // v0.4 lord: wants bodies that match its filter
        var lp = { types: ["creature"], ctrl: "you" }; if (dl.filter.sub) lp.sub = dl.filter.sub; if (dl.filter.kw) lp.kw = dl.filter.kw; if (dl.filter.token) lp.token = true; if (dl.filter.other) lp.other = true;
        P.needs.push({ kind: "lord", card: c.name, demand: { zone: BF, n: 1, obj: lp }, v: (dl.n[0] + dl.n[1]) * Math.max(0.05, ctx.w[FI.power]), filtered: !!(dl.filter.sub || dl.filter.kw || dl.filter.token), ab: a, u: u });
      }
      if (dl.cur === "costReduction" && !dl.selfOnly) {           // v0.4 cost reducer: wants the spells it discounts
        var cp = {}; if (dl.filter.types) cp.types = dl.filter.types; if (dl.filter.notTypes) cp.notTypes = dl.filter.notTypes; if (dl.filter.kw) cp.kw = dl.filter.kw;
        P.needs.push({ kind: "listen", card: c.name, on: move("any", STACK, cp, "cast", { by: "you" }), v: dl.n, fires: dl.firstEachTurn ? 2 : 3, scale: 0.5, ab: a, u: { ramp: 1 }, discount: true });
      }
      if (dl.cur === "reanimate") P.needs.push({ kind: "gy", card: c.name, v: 5.5, mvMax: d.target && d.target.obj.mvMax, types: d.target && d.target.obj.types, notSub: d.target && d.target.obj.notSub, castMv: c.mv, ab: a, u: u });   // v: mana value of a typical 5+ drop brought back
      // ----- v0.5 sockets -----
      if (dl.cur === "earthbend") { P.supplies.push({ zone: BF, obj: dl.obj, n: 1 }); ev({ e: "tap", obj: dl.obj, forMana: true }, 1, "mana"); ev({ e: "attack", obj: dl.obj }, rate, "attack"); P.manaDork = true; }
      if (dl.cur === "blink") {                                  // D1: re-buy a cheap enters ability, or reset a once-only ability
        var disc = 0; (a.do || []).forEach(function (z) { if (z.delta && z.delta.cur === "costReduction" && z.delta.cond === "targetsOwn") disc = z.delta.n; });
        P.needs.push({ kind: "rebuy", card: c.name, v: 1 + 0.8 * disc, discount: disc, toHand: !!dl.toHand, ab: a, u: u });
        if (disc) P.cheats.push({ kind: "condDiscount", n: disc, ab: a });
      }
      if (dl.cur === "copy") P.needs.push({ kind: "copy", card: c.name, v: 3, xMv: !!dl.xMv, ab: a, u: u });
      if (dl.cur === "fetchPut") P.needs.push({ kind: "fetch", card: c.name, v: 2, ab: a, u: u });
      if (dl.cur === "freeCast") { P.needs.push({ kind: "kw", want: "bigSpell", card: c.name, v: 1.5, k: 0.7, u: {}, style: "cheat", ab: a }); P.freeCast = true; }
      if (dl.cur === "selfRecur") P.recursive = true;
      if ((dl.cur === "ramp" || dl.cur === "mana") && !dl.gift && (a.kind === "activated" || dl.perTurn)) P.cheats.push({ kind: "ramp", n: 1, ab: a, trigger: a.kind === "trigger" });
      if (dl.cur === "costReduction" && !dl.selfOnly) P.cheats.push({ kind: "reducer", n: dl.n, ab: a });
      if (positive && d.target && d.target.zone === BF && d.target.obj.ctrl === "you" && !isSelfEtb(a) && (dl.cur === "pt" || dl.cur === "counters" || dl.cur === "attach") && !creature)
        P.needs.push({ kind: "target", card: c.name, demand: d.target, v: v, ab: a, u: u });
    });
    if (!positive) return;
    scaleNeed(c, a, v, u, P);
    if (a.scales !== "creatures" && (a.do || []).some(function (d) { return d.delta && d.delta.on === "team" && (d.delta.cur === "counters" || d.delta.cur === "pt"); }))   // v0.5: a team-wide boost wants bodies
      P.needs.push({ kind: "target", card: c.name, demand: { zone: BF, n: 1, obj: { types: ["creature"], ctrl: "you", other: true } }, v: 0.5 * v * (a.kind === "trigger" ? Math.min(2, soloFires(a, c.kw)) : 1), ab: a, u: u, scaling: true });
    if (a.kind === "trigger" && a.on && dependentListener(a)) {
      [a.on].concat(a.onAlso || []).forEach(function (on) { var manaTap = on.e === "tap" && on.forMana && (a.do || []).filter(function (d) { return d.delta && (d.delta.cur === "ramp" || d.delta.cur === "mana"); }).length;   // v0.5.1 (6.5.3): one full mana per firing
        var strip = c.entersMinus && (a.do || []).some(function (d) { return d.delta && d.delta.shrinkUndo; });   // v0.6 (A7): each counter taken off is a full +1/+1
        P.needs.push({ kind: "listen", card: c.name, on: on, v: manaTap ? 1.0 * manaTap : strip ? Math.max(v, unitsValue(ctx.w, { power: 1, toughness: 1 })) : v, fires: manaTap ? 3.5 : strip ? Math.min(3, c.entersMinus) : soloFires(a, c.kw), firesMax: a.limit && a.limit.total, ab: a, u: u, scale: manaTap ? 0.75 : Math.max(0.2, ctx.w[FI.recurDep]), manaTap: !!manaTap }); });
    } else if (a.kind === "trigger" && a.on && a.on.e === "move" && a.on.to === BF && a.on.obj && a.on.obj.types && a.on.obj.types.indexOf("land") >= 0) {
      // landfall fires on ordinary land drops already; extra land drops are the lift
      var mul = (a.do || []).some(function (d) { return d.delta && d.delta.cur === "counters" && d.delta.op === "mul"; });
      P.needs.push({ kind: "listen", baseline: true, card: c.name, on: a.on, v: mul ? v * 2 : v, fires: soloFires(a, c.kw), ab: a, u: u, scale: Math.max(0.2, ctx.w[FI.recur]) });
    }
    if (a.kind === "modifier" && a.mode === "repeat") P.needs.push({ kind: "mod", mode: "repeat", card: c.name, mod: a, v: a.level ? 0.4 : 1, ab: a, u: u });
    if (a.kind === "replacement" && a.mode === "scale") P.needs.push({ kind: "mod", mode: "scale", card: c.name, mod: a, v: a.level ? 0.4 : 1, ab: a, u: u });
  });
  if (creature) { var pp = c.ptPrinted || c.pt, pb = { power: pp[0], toughness: pp[1] }; c.kw.forEach(function (k) { pb["kw_" + k] = 1; }); P.printedBodyV = unitsValue(ctx.w, pb); }
  keywordSockets(c, P, ctx);
  if (c.ab.some(function (a) { return a.selfKill; })) { P.selfKill = true; P.needs.forEach(function (n) { n.selfKill = true; }); }   // v0.6 (A3)
  P.needs.forEach(function (n) { if (n.kind === "copy") n.selfFuel = P.enabler > 0; });
  P.sockets = P.needs.length;
  P.needs.forEach(function (n) { n.verb = needVerb(n); });
  c.prep = P; c.prepCtx = ctx;
  return P;
}
// How strongly does `src` feed need `n`? Returns { s: strength, near: field or null }.
function feeds(n, src, sp) {
  var s = 0, near = null, i, r, fuel = 0;
  if (src.name === n.card && n.kind !== "listen") return { s: 0, fuel: 0, near: null };
  if (n.selfKill && src.types.indexOf("creature") >= 0) return { s: 0, fuel: 0, near: null };   // v0.6 (A3): no creature wants to plug into a card that destroys it
  if (n.kind === "listen") {
    for (i = 0; i < sp.events.length; i++) {
      var E = sp.events[i];
      if (E.ev.e !== n.on.e) continue;
      r = fit(n.on, E.ev, { owner: n.card });
      if (n.discount === true && r.r === "match") {             // v0.6.1 (5): a generic discount saves nothing on a spell with no generic mana in its cost (rule 118.7a)
        var gm = /^\{(\d+)\}/.exec(src.cost || ""), gen = gm ? parseInt(gm[1], 10) : 0;
        if (gen === 0) continue;
        s = Math.max(s, Math.min(1.5, E.rate) * (gen >= 2 ? 1.35 : 1.0)); continue;
      }
      var capS = E.free ? 3 : 1.5;                               // v0.5 D3: a free outlet fires as often as it has fodder
      if (n.on.nth === 2) { if (r.r === "match" && E.via === "cast") s = Math.max(s, src.mv <= 1 ? 1.5 : src.mv === 2 ? 1 : src.mv === 3 ? 0.3 : 0); continue; }   // v0.5: "second spell each turn" wants cheap spells
      if (r.r === "match" || (r.r === "cond" && src.changeling)) s = Math.max(s, Math.min(capS, E.rate) * (E.via === "dies" ? 0.5 : 1));
      else if (r.r === "cond" && r.why === "depends on obj.types" && n.on.to === GY && n.on.obj && n.on.obj.types && n.on.obj.types.length >= 4) { s = Math.max(s, PERM_DENSITY * Math.min(capS, E.rate)); }   // v0.5 D1: an unnamed card is a permanent card that often
      else if (r.r === "near" && E.via !== "dies") near = r.why;
    }
  } else if (n.kind === "cost" || n.kind === "target") {
    for (i = 0; i < sp.supplies.length; i++) {
      var S = sp.supplies[i];
      if (S.zone !== n.demand.zone) continue;
      r = fitDemand(n.demand, S, { owner: n.card });
      if (r.r === "match") {
        var sv = S.obj.token ? Math.min(1.5, 0.75 * (S.n || 1) + 0.25) : 1;
        if (n.kind === "cost" && n.cause === "sacrifice") {       // v0.3.1: how expendable is this as sacrifice fodder?
          if (S.obj.token) sv = 1.2;
          else if (src.mv <= 2) sv = sp.valueTrigger ? 1.0 : 0.5;
          else if (src.mv === 3) sv = 0.15;
          else sv = 0;
        }
        s = Math.max(s, sv);
      } else if (r.r === "near") near = r.why;
    }
  } else if (n.kind === "kw") {
    s = (sp.flags && sp.flags[n.want]) || 0;
  } else if (n.kind === "lord") {
    for (i = 0; i < sp.supplies.length; i++) {
      if (sp.supplies[i].zone !== BF) continue;
      r = fitDemand(n.demand, sp.supplies[i], { owner: n.card });
      if (r.r === "match" || (r.r === "cond" && src.changeling)) s = Math.max(s, Math.min(1.5, sp.supplies[i].n || 1));
      else if (r.r === "near") near = r.why;
    }
  } else if (n.kind === "gy") {
    // v0.3.1: two channels. s = a body worth bringing back; fuel = a way to get cards into the graveyard.
    if (n.types && n.types.indexOf("creature") < 0) {              // v0.5 D2: cheating a noncreature permanent into play
      var okType = n.types.some(function (t) { return src.types.indexOf(t) >= 0; }) && !(n.notSub && n.notSub.some(function (x) { return src.sub.indexOf(x) >= 0; })), cheat = src.mv - (n.castMv || 0);
      if (okType && cheat >= 2) s = Math.min(1.5, cheat / 4);
    } else
    if (src.types.indexOf("creature") >= 0 && (n.mvMax !== undefined ? src.mv <= n.mvMax && src.mv >= Math.min(3, n.mvMax) : sp.fat)) s = 1;
    if (sp.enabler > 0) fuel = Math.min(1.5, sp.enabler);
  } else if (n.kind === "rebuy") {                               // v0.5 D1
    if (isPermanentCard(src) && src.types.indexOf("land") < 0) {
      var cheap = src.mv <= 2 ? 1 : src.mv === 3 ? 0.7 : 0.4;
      if (sp.etbV > 0) s = Math.max(0.3, Math.min(1.5, sp.etbV / 1.5)) * cheap;
      if (sp.exhaust) s = Math.max(s, 0.8 * cheap);
    }
  } else if (n.kind === "copy") {                                // v0.5 D1: printed body, enters-with counters skipped
    if (src.types.indexOf("creature") >= 0) { var gain = sp.printedBodyV - (n.xMv ? src.mv : 0) - 1; if (gain > 0) s = Math.min(1.5, gain / 3); }
    if (sp.enabler > 0) fuel = Math.min(1.5, sp.enabler);
  } else if (n.kind === "fetch") {
    if (src.types.indexOf("creature") >= 0 && src.mv >= 5) s = Math.min(1.5, (src.mv - 3) / 3);
  } else if (n.kind === "mod" && n.mode === "repeat") {
    sp.trigAbs.forEach(function (t) {
      var asAb = { on: t.a.on, kind: "trigger" }, asEvent = {}, k;
      for (k in t.a.on) asEvent[k] = t.a.on[k];
      if (t.a.on.obj && t.a.on.obj.self) asEvent.obj = sp.me;
      r = fit(n.mod.on, asEvent, { owner: n.card, overlap: true });
      var compounding = (t.a.do || []).some(function (d) { return d.delta && d.delta.op === "mul"; });
      if (r.r === "match") s = Math.max(s, Math.min(1.5, t.v * t.fires / 2) * (compounding ? 2.5 : 1));   // v0.3.1: repeating a doubling trigger compounds
      else if (r.r === "near") near = r.why;
    });
  } else if (n.kind === "mod") {
    for (i = 0; i < sp.events.length; i++) {
      if (sp.events[i].via !== "effect" || sp.events[i].ev.e !== n.mod.on.e) continue;
      r = fit(n.mod.on, sp.events[i].ev, { owner: n.card });
      if (r.r === "match") s = Math.max(s, Math.min(1.5, sp.events[i].rate));
      else if (r.r === "near") near = r.why;
    }
  }
  return { s: s, fuel: fuel, near: s > 0 || fuel > 0 ? null : near };
}
// Fulfilment curves. n counts feeders in four-copy units.
function sat(n, k) { return 1 - Math.pow(k, n); }
function needValue(n, cnt, fuel) {
  if (n.kind === "kw") return n.v * sat(cnt, n.k || 0.7);
  if (n.kind === "rebuy") return n.v * 2 * sat(cnt, 0.7);
  if (n.kind === "copy") return n.v * sat(cnt, 0.6) * (0.3 + 0.7 * sat((fuel || 0) + (n.selfFuel ? 1 : 0), 0.7));
  if (n.kind === "fetch") return n.v * sat(cnt, 0.6);
  if (n.kind === "lord") return n.v * 3 * sat(cnt, 0.75);
  if (n.kind === "listen" && n.baseline) return n.scale * n.v * n.fires * (1 + 0.8 * sat(cnt, 0.7));
  if (n.kind === "listen") { var fMax = Math.max(n.fires, n.firesMax || 0), fed = sat(cnt, 0.8); return n.v * (0.4 * n.scale * n.fires * (1 - fed) + (n.fires + (fMax - n.fires) * fed) * fed); }
  if (n.kind === "cost") return n.v * (0.2 + 0.8 * sat(cnt, 0.7));
  if (n.kind === "target") return n.v * (0.2 + 0.8 * sat(cnt, 0.7));
  if (n.kind === "gy") return n.v * sat(cnt, 0.6) * (0.1 + 0.9 * sat(fuel || 0, 0.7));   // v0.3.1: an unstocked graveyard is worth 10%, not 40%
  return n.v * Math.min(6, 1.2 * cnt);                           // modifiers: each feeder adds, capped
}
function needSolo(n) {                                          // what scoreCard already assumed for this need
  if (n.kind === "kw" || n.kind === "rebuy" || n.kind === "copy" || n.kind === "fetch") return 0;
  if (n.kind === "lord") return n.filtered ? 0 : n.v * 3 * sat(2, 0.75);
  if (n.kind === "listen" && n.baseline) return n.scale * n.v * n.fires;
  if (n.kind === "listen") return n.scale * n.v * n.fires;       // scoreCard's solo assumption: the pool's price for dependent triggers
  if (n.kind === "cost" || n.kind === "target") return n.v * 0.5;
  return 0;
}
var NEAR_TEXT = {
  "obj.kw": function (n) { var o = (n.on && n.on.obj) || (n.demand && n.demand.obj) || {}; return "it lacks " + (o.kw ? o.kw.join(" and ") : "the keyword") + ", which the card asks for"; },
  "obj.token": function (n) { return n.on && n.on.obj && n.on.obj.token === false || n.demand && n.demand.obj.token === false ? "it only counts nontoken permanents, and this makes tokens" : "it only counts tokens, and this is a real card"; },
  "obj.ctrl": function () { return "the permanent involved is on the wrong side of the table"; },
  cause: function (n) { return "the card gets there the wrong way" + (n.on && n.on.cause ? " (it has to be by " + n.on.cause + ")" : ""); },
  by: function () { return "the wrong player is doing it"; },
  who: function () { return "it happens to the wrong player"; },
  cost: function () { return "paying it as a cost does not count"; },
  kind: function () { return "it is not a triggered ability, so nothing is repeated"; },
  "obj.powerMax": function (n) { return "its power is too high for the limit"; },
  "obj.powerMin": function () { return "its power is too low for the limit"; },
  "obj.mvMax": function () { return "its mana value is over the limit"; },
  "obj.mvMin": function () { return "its mana value is under the limit"; },
  "obj.toughnessMax": function () { return "its toughness is over the limit"; },
  "obj.ptSumMax": function () { return "its power plus toughness is over the limit"; }
};

/* ================================================================== */
/* 15. MOOD PACKS AND THE INTENSITY DIAL (data only; UI is Milestone 4)*/
/* ================================================================== */
// Set codes as written in the handoff. bindMoodPacks() keeps only the codes
// that really occur in the Standard_Cards tab and reports the rest.
var MOOD_PACKS = {
  cozy_hearth:     { label: "Cozy Hearth",     sets: ["BLB", "WOE", "HOB"], standardOnly: false },
  gothic_folklore: { label: "Gothic Folklore", sets: ["DSK", "WOE", "ECL"], standardOnly: false },
  clockwork:       { label: "Clockwork",       sets: ["DFT", "LCI", "FIN"], standardOnly: false },
  cyberpunk:       { label: "Cyberpunk",       sets: ["DFT", "EOE", "SPM", "OM1", "MSH"], standardOnly: false },
  solarpunk:       { label: "Solarpunk",       sets: ["BLB", "TLA", "TDM", "ECL"], standardOnly: false },
  cosmic:          { label: "Cosmic",          sets: ["EOE", "TRK", "FRA"], standardOnly: false }
};
function bindMoodPacks(pool) {
  var present = {}, out = {}, missing = {};
  pool.forEach(function (c) { c.sets.forEach(function (s) { present[s] = (present[s] || 0) + 1; }); });
  Object.keys(MOOD_PACKS).forEach(function (k) {
    var m = MOOD_PACKS[k];
    out[k] = { label: m.label, standardOnly: m.standardOnly, sets: m.sets.filter(function (s) { return present[s]; }), cards: 0 };
    missing[k] = m.sets.filter(function (s) { return !present[s]; });
    out[k].cards = pool.filter(function (c) { return c.sets.some(function (s) { return out[k].sets.indexOf(s) >= 0; }); }).length;
  });
  return { packs: out, missing: missing };
}
var INTENSITY = {
  cozy:         { maxMv: 8, lands: 24, interaction: 4,  flow: 6, curveWeight: 0.5, liftWeight: 1.3, soloFloor: -5,   allow3: true,  cheapAnswerBonus: 0,   slowPenalty: 0,   dummySet: null,
                  curve: { 1: 0.14, 2: 0.26, 3: 0.25, 4: 0.18, 5: 0.17 } },
  balanced:     { maxMv: 6, lands: 24, interaction: 8,  flow: 6, curveWeight: 1,   liftWeight: 1,   soloFloor: -2.5, allow3: true,  cheapAnswerBonus: 0,   slowPenalty: 0,   dummySet: null,
                  curve: { 1: 0.15, 2: 0.28, 3: 0.25, 4: 0.17, 5: 0.15 } },
  giant_killer: { maxMv: 5, lands: 23, interaction: 12, flow: 4, curveWeight: 1.5, liftWeight: 0.8, soloFloor: -1.5, allow3: false, cheapAnswerBonus: 1.0, slowPenalty: 1.5, dummySet: ["Wide", "Tall"],
                  curve: { 1: 0.24, 2: 0.33, 3: 0.23, 4: 0.14, 5: 0.06 } }
};

/* ================================================================== */
/* 16. buildLedgerDeck(): THE 60-CARD PROTOTYPE BUILDER                */
/* ================================================================== */
var PARTNER_MIN = 1.0;                                          // a co-seed must be worth at least this much lift beside the hero
var VERIFY_TOP = 12, VERIFY_WEIGHT = 0.5, VERIFY_CAP = 4;        // sandbox-verified partners get 0.5 x their measured lift, capped
var SEED_GRAVITY = 2;                                           // links to the card the player chose count double
var BASIC_FOR = { W: "Plains", U: "Island", B: "Swamp", R: "Mountain", G: "Forest" };
var BASIC_TYPE_COLOR = { Plains: "W", Island: "U", Swamp: "B", Mountain: "R", Forest: "G" };
function landColors(c) {
  var cols = [];
  c.sub.forEach(function (s) { if (BASIC_TYPE_COLOR[s] && cols.indexOf(BASIC_TYPE_COLOR[s]) < 0) cols.push(BASIC_TYPE_COLOR[s]); });
  c.ab.forEach(function (a) { (a.do || []).forEach(function (d) { if (d.delta && d.delta.cur === "mana" && !d.delta.restricted) d.delta.colors.forEach(function (x) { if (x !== "C" && cols.indexOf(x) < 0) cols.push(x); }); }); });
  return cols;
}
function landTempo(c) {                                         // 2 untapped, 1 sometimes tapped, 0 always tapped
  var t = 2;
  c.ab.forEach(function (a) { (a.do || []).forEach(function (d) { if (d.delta && d.delta.cur === "entersTapped") t = Math.min(t, d.delta.conditional ? 1 : 0); }); });
  if (/enters tapped/.test(c.oracle || "") && t === 2) t = /unless|you may pay|if you don't/.test(c.oracle) ? 1 : 0;
  return t;
}
function passesFilter(c, f) {
  if (!f) return true;
  if (f.rarity && f.rarity.indexOf(c.rarity) < 0) return false;
  if (f.sets && !c.sets.some(function (s) { return f.sets.indexOf(s) >= 0; })) return false;
  if (f.standardOnly && !c.standard) return false;
  if (f.owned && !(c.owned > 0)) return false;
  if (f.maxPrice !== undefined && !(c.usd <= f.maxPrice)) return false;   // budget filter only; price never enters a score
  return true;
}
function inColors(c, colors) { for (var i = 0; i < c.colors.length; i++) if (colors.indexOf(c.colors.charAt(i)) < 0) return false; return true; }

// v0.4: lift between exactly two cards, from the same need/supply graph the builder uses
/* ---------------- v0.5: clause handshakes, activation ceilings, cheats, vulnerabilities ---------------- */
var PERM_DENSITY = 0.6;                                         // how often an unnamed discarded or milled card is a permanent card; evaluateDeckPhysics passes the deck's real share
function setEnv(o) { if (o && typeof o.permDensity === "number") PERM_DENSITY = o.permDensity; }
var HANDSHAKE_TOP = 2, HANDSHAKE_EXP = 0.20;                    // D4 anti-wall-of-text guardrail: top 2 handshakes per pair, scaled by 1 / sockets^0.20
// D3: how often can an activated ability be used in a turn?
function actCeiling(a) {
  var items = costItems(a), mv = activationMv(a);
  if (a.loyalty || (a.limit && (a.limit.perTurn || a.limit.once)) || items.some(function (x) { return x.tap || x.selfSac || x.fromHand || x.fromGraveyard; })) return { cls: "capped", rate: 1 };
  if (mv === 0) return { cls: "free", rate: 2.5 };              // no mana, no tap, no limit: fires as often as there is fodder
  return { cls: "sink", rate: 1.5 };                            // limited by spare mana
}
// every socket of `b` that `a` plugs into. env.fuel = graveyard fuel the rest of the deck already supplies.
function handshakeList(a, b, ctx, env) {
  var pa = prepCard(a, ctx), pb = prepCard(b, ctx), out = [], base = (env && env.fuel) || 0;
  pb.needs.forEach(function (n) {
    var f = feeds(n, a, pa); if (!(f.s || f.fuel)) return;
    // v0.5.1 (6.5.1): a pure graveyard filler (fuel, no target) is judged beside the targets the deck already holds (1.0 when a pair is looked at alone)
    var tg = f.s > 0 ? 0 : (env && env.targetsFor ? env.targetsFor(n) : env && typeof env.targets === "number" ? env.targets : 1.0);
    var v = f.s > 0 ? needValue(n, f.s, f.fuel + base) - needValue(n, 0, base) : needValue(n, tg, f.fuel + base) - needValue(n, tg, base);
    if (v > 0.005) out.push({ from: a.name, to: b.name, need: n, s: f.s, v: v });
  });
  return out;
}
function topScaled(list, pa, pb) {
  list.sort(function (x, y) { return y.v - x.v; });
  var top = list.slice(0, HANDSHAKE_TOP), raw = 0, scale = 1 / Math.pow(Math.max(1, pa.sockets + pb.sockets), HANDSHAKE_EXP);
  top.forEach(function (h) { raw += h.v; });
  return { v: raw * scale, raw: raw, scale: scale, top: top, all: list.length };
}
function pairHandshake(a, b, ctx, env) {
  return topScaled(handshakeList(a, b, ctx, env).concat(a === b ? [] : handshakeList(b, a, ctx, env)), prepCard(a, ctx), prepCard(b, ctx));
}
function directedLift(a, b, ctx, env) { return topScaled(handshakeList(a, b, ctx, env), prepCard(a, ctx), prepCard(b, ctx)); }   // a plugs into b
function graphPairLift(a, b, ctx) { return pairHandshake(a, b, ctx).v; }
function cheatSources(c, ctx) { return prepCard(c, ctx).cheats; }
// D5: light, card-level tempo and blowout risks. Returned as positive mana of drag.
function vulnerability(c, ctx) {
  var P = prepCard(c, ctx), F = P.flags || {}, parts = [], creature = c.types.indexOf("creature") >= 0;
  if (c.types.indexOf("land") >= 0) return { v: 0, blowout: 0, parts: parts };
  function has(k) { return c.kw.indexOf(k) >= 0; }
  var engine = P.needs.some(function (n) { return n.kind === "listen" || n.kind === "mod" || n.kind === "lord" || n.kind === "cost"; }) || c.ab.some(function (a) { return a.kind === "static" && a.do && a.do.length; });
  var instant = c.types.indexOf("instant") >= 0 || has("flash"), blowout = 0, v = 0;
  function add(label, x, isBlowout) { parts.push({ label: label, v: x }); v += x; if (isBlowout) blowout += x; }
  if (creature && c.mv >= 3 && engine && !P.valueTrigger && !(has("ward") || has("hexproof") || has("indestructible")) && c.pt[1] <= 3) add("fragile engine: dies to cheap removal before it pays back", Math.min(0.35, 0.15 + 0.05 * (c.mv - 3) + 0.05 * (3 - c.pt[1])));
  if (!instant && c.mv >= 5) add("sorcery-speed tap-out", c.mv >= 7 ? 0.25 : 0.15);
  if (c.ab.some(function (a) { return (a.do || []).some(function (d) { return d.delta && d.delta.cur === "entersTapped"; }); })) add("enters tapped", 0.15);
  if (c.enchant) add("Aura: lost with its creature", 0.30, true);
  else if (c.sub.indexOf("Equipment") >= 0) add("Equipment needs a body", 0.15, true);
  else if (!isPermanentCard(c) && F.pump && !F.protectSpell) add("single-target trick", 0.15, true);
  return { v: v, blowout: blowout, parts: parts };
}

// joint coalition power = q(A) + q(B) + graphPairLift(A, B)
function bestCoalition(hero, pool, ctx) {
  var best = { partner: null, lift: 0, power: -1e9 };
  pool.forEach(function (c) {
    if (c === hero || c.mv > 5) return;
    var l = graphPairLift(hero, c, ctx), pw = hero.score.q + c.score.q + l;
    if (l > 0.05 && pw > best.power) best = { partner: c, lift: l, power: pw };
  });
  if (!best.partner) best = { partner: pool.filter(function (c) { return c !== hero; })[0] || hero, lift: 0, power: hero.score.q };
  return best;
}
var COALITION_POOL = 160;                                       // partners tried per hero: the best cards of the pool or of the playstyle's partner list
var PLAYSTYLES = {
  flash:  { title: "Flash & Open-Mana Ambush", plain: "Keep mana open for instant answers. If they play safe, ambush with a Flash threat on their end step.", partnerType: "instant answers", minHosts: 4, minPartners: 6,
            host: function (F, c) { return F.ambush && F.creature; }, partner: function (F) { return F.answer || (F.ambush && !F.creature); } },
  skies:  { title: "Skies & Saboteurs", plain: "Fly over stalled ground boards to land combat-damage rewards and race in the air.", partnerType: "flyer rewards", minHosts: 8, minPartners: 3,
            host: function (F) { return F.flying; }, partner: function (F) { return F.fliersMatter || F.saboteur || F.evasionGrant; } },
  venom:  { title: "Venom & Bite", plain: "Pair deathtouch creatures with bite, fight and trample effects so 1 damage slays any giant.", partnerType: "bite and fight spells", minHosts: 4, minPartners: 3,
            host: function (F) { return F.deathtouch; }, partner: function (F) { return F.bite; } },
  suitup: { title: "Suit Up & Shield", plain: "Stack power onto a warded, double-striking or trampling threat while holding 1-mana protection against blowouts.", partnerType: "pump and protection", minHosts: 6, minPartners: 6,
            host: function (F) { return F.creature && (F.doubleStrike || F.shield || F.trample); }, partner: function (F) { return (F.pump && !F.creature) || F.protectSpell; } },
  blitz:  { title: "Swift Raid Blitz", plain: "Strike a turn early with Haste to trigger attack bonuses before opposing shields go up.", partnerType: "attack rewards", minHosts: 6, minPartners: 6,
            host: function (F) { return F.haste; }, partner: function (F) { return F.attackTrigger; } },
  flurry: { title: "Spell-Flurry Tempo", plain: "Every cheap trick, cantrip and answer turns Prowess creatures into sudden lethal attackers.", partnerType: "cheap spells", minHosts: 4, minPartners: 10,
            host: function (F) { return F.prowess && F.creature; }, partner: function (F) { return F.cheapSpell; } }
};
// Top tribes and beginner tricks among the cards of the chosen colours.
function discover(cands, ctx) {
  var tribes = {}, verbs = {};
  cands.forEach(function (c) {
    var p = prepCard(c, ctx);
    if (c.types.indexOf("creature") >= 0) c.sub.forEach(function (s) { (tribes[s] = tribes[s] || { name: s, members: [], payoffs: [] }).members.push(c); });
    p.needs.forEach(function (n) {
      if (n.verb === "tribe") {
        var subs = (n.on && n.on.obj && n.on.obj.sub) || (n.demand && n.demand.obj.sub) || [];
        subs.forEach(function (s) { var T = tribes[s] = tribes[s] || { name: s, members: [], payoffs: [] }; if (T.payoffs.indexOf(c) < 0) T.payoffs.push(c); });
      } else if (n.verb !== "other" && n.verb !== "pump" && VERB_TEXT[n.verb] && !n.soft && !n.discount) {
        var V = verbs[n.verb] = verbs[n.verb] || { verb: n.verb, payoffs: [], enablers: 0, val: {} };
        var val = Math.min(3, n.v) * (n.fires || 1) + Math.max(0, c.score.q);
        if (V.val[c.name] === undefined) V.payoffs.push(c);
        V.val[c.name] = Math.max(V.val[c.name] || 0, val);
      }
    });
  });
  // payoffs named in rules text (lords and the like), read from Oracle text
  Object.keys(tribes).forEach(function (s) {
    var T = tribes[s], re = new RegExp("\\b" + s + "s?\\b");
    if (T.members.length < 8) return;
    cands.forEach(function (c) { if (T.payoffs.indexOf(c) < 0 && re.test(String(c.oracle).replace(c.name, ""))) T.payoffs.push(c); });
  });
  var tribeList = Object.keys(tribes).map(function (s) { return tribes[s]; }).filter(function (T) { return T.members.length >= 8 && T.payoffs.length >= 2; });
  tribeList.forEach(function (T) {
    T.score = T.payoffs.length * sat(T.members.length / 4, 0.8);
    T.hero = T.payoffs.slice().sort(function (a, b) { return (b.score.q + (b.sub.indexOf(T.name) >= 0 ? 0.5 : 0)) - (a.score.q + (a.sub.indexOf(T.name) >= 0 ? 0.5 : 0)); })[0];
  });
  tribeList.sort(function (a, b) { return b.score - a.score; });
  var verbList = Object.keys(verbs).map(function (k) { return verbs[k]; });
  verbList.forEach(function (V) {
    var probe = V.payoffs[0] ? prepCard(V.payoffs[0], ctx).needs.filter(function (n) { return n.verb === V.verb; })[0] : null;
    if (probe) cands.forEach(function (c) { if (feeds(probe, c, prepCard(c, ctx)).s > 0) V.enablers++; });
    V.payoffs.sort(function (a, b) { return V.val[b.name] - V.val[a.name]; });
    var top = 0; V.payoffs.slice(0, 6).forEach(function (c) { top += V.val[c.name]; });
    if (V.verb === "graveyard") V.enablers = cands.filter(function (c) { return prepCard(c, ctx).enabler >= 1; }).length;   // a graveyard plan needs ways to fill the graveyard
    V.generic = V.enablers > 0.5 * cands.length;                 // v0.2 rule: a need nearly every card fills is not a trick
    V.score = top * sat(V.enablers / 8, 0.8) * (V.payoffs.length >= 3 ? 1 : 0.4) * (V.generic ? 0.3 : 1);
    V.hero = V.payoffs.filter(function (c) { return isPermanentCard(c); })[0] || V.payoffs[0]; V.simple = SIMPLE_TRICKS.indexOf(V.verb) >= 0;
    V.title = VERB_TEXT[V.verb][0]; V.plain = VERB_TEXT[V.verb][2];
  });
  verbList.sort(function (a, b) { return (b.score * (b.simple ? 1.25 : 1)) - (a.score * (a.simple ? 1.25 : 1)); });
  // v0.4 Pillar 3: keyword playstyles that this colour pool can really support
  var styles = [];
  Object.keys(PLAYSTYLES).forEach(function (key) {
    var S = PLAYSTYLES[key], hosts = [], partners = [];
    cands.forEach(function (c) { var F = prepCard(c, ctx).flags || {}; if (S.host(F, c)) hosts.push(c); if (S.partner(F, c)) partners.push(c); });
    if (hosts.length < S.minHosts || partners.length < S.minPartners) return;
    hosts = hosts.filter(function (c) { return c.mv <= 5; }).sort(function (a, b) { return b.score.q - a.score.q; });
    if (hosts.length < S.minHosts) return;
    var top = 0; hosts.slice(0, 5).forEach(function (c) { top += Math.max(0, c.score.q) + 1; });
    styles.push({ type: "playstyle", key: key, title: S.title, plain: S.plain, partnerType: S.partnerType, payoffs: hosts, partners: partners, hero: hosts[0], enablers: partners.length,
                  score: top * sat(hosts.length / 8, 0.8) * sat(partners.length / 8, 0.8) });
  });
  styles.sort(function (a, b) { return b.score - a.score; });
  // v0.4 Pillar 2: rank the heroes of every offered cluster by their best two-card coalition, not by solo quality
  var offered = verbList.slice(0, 4).concat(tribeList.slice(0, 3), styles.slice(0, 4));
  var strong = cands.slice().sort(function (a, b) { return b.score.q - a.score.q; }).slice(0, COALITION_POOL);
  offered.forEach(function (cl) {
    var heroes = cl.payoffs.filter(function (c) { return isPermanentCard(c) && c.mv <= 5; }).slice(0, 4), best = null;
    if (!heroes.length) heroes = cl.payoffs.filter(function (c) { return isPermanentCard(c); }).slice(0, 1);
    var cpool = cl.partners && cl.partners.length ? cl.partners.slice().sort(function (a, b) { return b.score.q - a.score.q; }).slice(0, COALITION_POOL) : strong;
    heroes.forEach(function (h) {
      var co = bestCoalition(h, cpool, ctx);
      h.coalition = h.coalition || {}; h.coalition[cl.key || cl.verb || cl.name] = co;
      if (!best || co.power > best.co.power) best = { h: h, co: co };
    });
    if (best) {
      var v = coreLift([best.h, best.co.partner], ctx); best.co.sandbox = v.pairs[0] ? v.pairs[0].lift : 0;
      cl.hero = best.h; cl.partner = best.co.partner; cl.coalition = best.co;
      cl.payoffs = heroes.slice().sort(function (a, b) { var k = cl.key || cl.verb || cl.name; return b.coalition[k].power - a.coalition[k].power; }).concat(cl.payoffs.filter(function (c) { return heroes.indexOf(c) < 0; }));
    }
  });
  return { tribes: tribeList.slice(0, 3), tricks: verbList.slice(0, 4), playstyles: styles.slice(0, 4), allTribes: tribeList, allTricks: verbList, allPlaystyles: styles };
}

// Pips decide the land split. Also called by the UI after a swap (well under 1 ms).
function allocateLands(deck, sub, landCount, intensity) {
  var pips = { W: 0, U: 0, B: 0, R: 0, G: 0 }, totalPips = 0;
  deck.forEach(function (d) { for (var x in d.card.pips) { pips[x] += d.card.pips[x] * d.copies; totalPips += d.card.pips[x] * d.copies; } });
  var deckColors = Object.keys(pips).filter(function (x) { return pips[x] > 0; }), lands = [], placed = 0, sources = {};
  deckColors.forEach(function (x) { sources[x] = 0; });
  if (deckColors.length >= 2) {
    var duals = sub.filter(function (c) {
      if (c.types.indexOf("land") < 0 || c.basic) return false;
      var lc = landColors(c); c.landCols = lc; c.tempo = landTempo(c);
      c.anyColor = false; if (lc.length > 2 && deckColors.length === 2 && deckColors.every(function (x) { return lc.indexOf(x) >= 0; })) { c.landCols = deckColors.slice(); c.anyColor = true; return !(intensity === "giant_killer" && c.tempo === 0); }   // v0.6: a land that makes any colour fixes a two-colour deck
      return lc.length === 2 && deckColors.indexOf(lc[0]) >= 0 && deckColors.indexOf(lc[1]) >= 0 && !(intensity === "giant_killer" && c.tempo === 0);
    });
    if (duals.filter(function (c) { return !c.anyColor; }).length >= 2) duals = duals.filter(function (c) { return !c.anyColor; });   // any-colour lands are a fallback only
    duals.forEach(function (c) { c.landScore = c.tempo * 2 + (pips[c.landCols[0]] + pips[c.landCols[1]]) / Math.max(1, totalPips) - (c.anyColor ? 0.5 : 0); });   // v0.6 (A6): unread upside on a dual land is never worse than a basic
    duals.sort(function (a, b) { return b.landScore - a.landScore || (a.name < b.name ? -1 : 1); });
    if (deckColors.length >= 3) {                                // v0.6: with three colours, spread the dual lands over the colour pairs instead of stacking one pair
      var picked = [], pairN = {}, pool2 = duals.slice();
      while (pool2.length && picked.length < 4) {
        pool2.sort(function (a, b) { return (b.landScore - 1.5 * (pairN[b.landCols.join("")] || 0)) - (a.landScore - 1.5 * (pairN[a.landCols.join("")] || 0)) || (a.name < b.name ? -1 : 1); });
        var pk = pool2.shift(); picked.push(pk); pairN[pk.landCols.join("")] = (pairN[pk.landCols.join("")] || 0) + 1;
      }
      duals = picked;
    }
    var maxDual = deckColors.length === 2 ? 12 : 16, oldCap = deckColors.length === 2 ? 8 : 12;   // v0.5.1 (6.5.4): was 8 / 12
    duals.slice(0, Math.ceil(maxDual / 4)).forEach(function (c) {
      if (placed >= oldCap && c.tempo < 1) return;                 // the extra playset must be an untapped or conditional dual
      var n = Math.min(4, maxDual - placed, landCount - placed); if (n <= 0) return;
      lands.push({ card: c, copies: n, why: "Dual land for " + c.landCols.join("/") + (c.tempo === 2 ? ", enters untapped" : c.tempo === 1 ? ", usually untapped" : ", enters tapped") + "." });
      placed += n; c.landCols.forEach(function (x) { sources[x] += n; });
    });
  }
  var rest = landCount - placed, given = 0, order = deckColors.slice().sort(function (a, b) { return pips[b] - pips[a]; });
  order.forEach(function (x, idx) {
    var n = idx === order.length - 1 ? rest - given : Math.max(1, Math.round(rest * pips[x] / Math.max(1, totalPips)));
    n = Math.max(0, Math.min(n, rest - given)); given += n;
    if (n > 0) { lands.push({ basic: BASIC_FOR[x], copies: n, why: BASIC_FOR[x] + ": " + pips[x] + " of the deck's " + totalPips + " coloured mana symbols are " + x + "." }); sources[x] += n; }
  });
  if (!deckColors.length) lands.push({ basic: "Wastes", copies: landCount, why: "Colourless deck." });
  return { lands: lands, colors: deckColors, sources: sources, pips: pips };
}

/* v0.4 Pillar 4: counterfactual regret check. Three pool-derived opposing profiles; the worst gap is named in plain
   English with one swap from the candidate pool that narrows it. */
function matchupCheck(D) {
  var n = { cheapBody: 0, cheapAnswer: 0, sweep: 0, air: 0, instantAnswer: 0, invest: 0, shield: 0, flow: 0, sticky: 0, creatures: 0, nonland: 0 }, I = INTENSITY[D.intensity], ctx = D.ctx;
  D.deck.forEach(function (d) {
    var c = d.card, F = c.prep.flags || {}, k = d.copies, cr = c.types.indexOf("creature") >= 0;
    n.nonland += k; if (cr) n.creatures += k;
    if (cr && c.mv <= 2) n.cheapBody += k;
    if (c.score.role === "interaction" && c.mv <= 2) n.cheapAnswer += k;
    if (c.score.sweepOwn > 0) n.sweep += k;
    if (cr && (c.kw.indexOf("flying") >= 0 || c.kw.indexOf("reach") >= 0)) n.air += k;
    if (F.answer) n.instantAnswer += k;
    if (F.investment) n.invest += k;
    if (F.shield) n.shield += k;
    if (c.score.role === "flow") n.flow += k;
    if (F.haste || F.ambush || F.shield || !cr && isPermanentCard(c)) n.sticky += k;
  });
  // what the pool's dummy curves put on the table decides how much is "enough"
  var wideBodies = ctx.boards[3].filter(function (b) { return b.name === "Wide"; })[0].board.length, needEarly = 4 * wideBodies;
  var profiles = [
    { key: "aggro", name: "Fast Wide Aggro", have: n.cheapBody + 1.5 * n.cheapAnswer + 2 * n.sweep, need: needEarly,
      text: "Slow start: only " + n.cheapBody + " creatures and " + n.cheapAnswer + " answers cost 2 or less, against an opponent with " + wideBodies + " creatures out by turn 3.",
      fix: function (c) { return c.mv <= 2 && (c.score.role === "interaction" || c.types.indexOf("creature") >= 0) && c.score.q > 0; }, fixText: "a cheap early play" },
    { key: "removal", name: "2-Mana Spot-Removal Midrange", have: 2 * n.shield, need: n.invest,
      text: "Blowout risk: " + n.invest + " cards put their value onto a single creature, with " + n.shield + " warded hosts or protection spells against cheap removal.",
      fix: function (c) { return (c.prep.flags || {}).shield && c.mv <= 2; }, fixText: "cheap protection" },
    { key: "control", name: "Sweeper / Counter Control", have: n.flow + n.sticky + 0.4 * (n.nonland - n.creatures), need: 0.45 * n.creatures,
      text: "Over-extension risk: " + n.creatures + " of " + n.nonland + " spells are creatures, with " + n.flow + " card-flow cards and " + n.sticky + " threats that dodge a sweeper or a counterspell.",
      fix: function (c) { return c.score.role === "flow" || ((c.prep.flags || {}).ambush && c.types.indexOf("creature") >= 0); }, fixText: "card flow or a flash threat" },
    { key: "air", name: "Evasive threats", have: n.air + n.instantAnswer, need: 6,
      text: "Air gap: " + n.air + " flying or reach blockers and " + n.instantAnswer + " instant answers against evasive threats.",
      fix: function (c) { return (c.types.indexOf("creature") >= 0 && (c.kw.indexOf("flying") >= 0 || c.kw.indexOf("reach") >= 0) && c.score.q > 0) || (c.prep.flags || {}).answer; }, fixText: "a flier, a reach blocker or an instant answer" }
  ];
  profiles.forEach(function (p) { p.regret = p.need > 0 ? Math.max(0, (p.need - p.have) / p.need) : 0; });
  var worst = profiles.slice().sort(function (a, b) { return b.regret - a.regret; })[0], out = { counts: n, profiles: profiles.map(function (p) { return { key: p.key, name: p.name, regret: p.regret, have: p.have, need: p.need }; }), worst: null, swap: null };
  if (worst.regret < 0.2) { out.text = "No glaring hole against fast creatures, cheap removal, sweepers or fliers."; return out; }
  out.worst = worst.key; out.text = worst.text + " (weakest against: " + worst.name + ")";
  var inDeck = {}; D.deck.forEach(function (d) { inDeck[d.card.name] = true; });
  var fix = (D.cands || []).filter(function (c) { return !inDeck[c.name] && c.mv <= I.maxMv && c.prep && c.score && worst.fix(c); }).sort(function (a, b) { return b.score.q - a.score.q; })[0];
  var drop = D.deck.filter(function (d) { return !d.why.seed && !worst.fix(d.card); }).sort(function (a, b) { return (a.why.score || 0) - (b.why.score || 0); })[0];
  if (fix && drop) out.swap = { out: drop.card.name, in: fix.name, card: fix, text: "Swap " + drop.card.name + " for " + fix.name + " (" + worst.fixText + ")." };
  return out;
}

/* ====================== v0.6: textbook archetype recipes, viability, magnets ====================== */
var SOLO_CEILING = 2.0;                                         // the builder trusts no solo estimate above +2.0: beyond that the price model is mostly reading a drawback it missed
// the lane's curveProfile sets the share of nonland cards at each mana value (1, 2, 3, 4, 5+)
var CURVE_PROFILES = { aggro: { 1: 0.28, 2: 0.34, 3: 0.22, 4: 0.11, 5: 0.05 }, tempo: { 1: 0.22, 2: 0.34, 3: 0.24, 4: 0.13, 5: 0.07 }, midrange: null,
                       ramp: { 1: 0.14, 2: 0.24, 3: 0.20, 4: 0.20, 5: 0.22 }, combo: { 1: 0.18, 2: 0.30, 3: 0.22, 4: 0.18, 5: 0.12 }, control: { 1: 0.10, 2: 0.28, 3: 0.26, 4: 0.18, 5: 0.18 } };
var MAGNET_PULL = 1.2, SECONDARY_PULL = 0.55, QUOTA_SHARE = 0.80, MOMENTUM_ON = 0.38, AUTO_COLOR_MARGIN = 0.35, PAYOFF_SEAT = 1.0;
// Plain facts about one card that the recipes ask about. Computed once per card and price context; no card names.
function archTags(c, ctx) {
  if (c.atags && c.atagsCtx === ctx) return c.atags;
  var P = prepCard(c, ctx), F = P.flags || {}, t = c.types, creature = t.indexOf("creature") >= 0, perm = isPermanentCard(c), instant = t.indexOf("instant") >= 0 || c.kw.indexOf("flash") >= 0;
  var sc = c.score && c.scoreCtx === ctx ? c.score : scoreCard(c, ctx), T = {};
  function kw(k) { return c.kw.indexOf(k) >= 0; }
  function anyDelta(f) { return c.ab.some(function (a) { return (a.do || []).some(function (d) { return d.delta && f(d.delta, a, d); }); }); }
  function anyNeed(f) { return P.needs.some(f); }
  function listens(verbs) { return anyNeed(function (n) { return n.kind === "listen" && !n.soft && verbs.indexOf(n.verb) >= 0; }); }
  var discardCost = c.ab.some(function (a) { return (a.cost || []).some(function (x) { return x.demand && x.demand.zone === HAND && !(x.demand.obj && x.demand.obj.self); }); });
  var tokenMaker = anyDelta(function (d) { return d.cur === "token" && !d.ephemeral && d.obj && d.obj.types.indexOf("creature") >= 0 && d.obj.ctrl !== "$controllerOfTarget"; });
  T.enabler = P.enabler > 0 || discardCost;
  T.discardOutlet = c.mv <= 2 && (discardCost || P.enabler > 0 || P.cheats.some(function (x) { return x.kind === "altCost"; }));   // cheap or free ways to bin your own cards
  T.gySpell = anyNeed(function (n) { return n.kind === "gy" || n.kind === "copy"; });
  T.bigTarget = (creature && c.mv >= 5) || (perm && !creature && c.mv >= 6);
  T.tokenMaker = tokenMaker;
  T.multiToken = anyDelta(function (d, a) { return d.cur === "token" && !d.ephemeral && d.obj && d.obj.types.indexOf("creature") >= 0 && (numOf(d.n) >= 2 || (a.kind === "trigger" && !isSelfEtb(a)) || a.kind === "activated"); }) || (tokenMaker && creature);
  T.fodder = (creature && c.mv <= 2 && (P.valueTrigger || P.recursive || P.etbV > 0)) || tokenMaker || !!F.fodder;
  T.sacOutlet = anyNeed(function (n) { return n.kind === "cost" && n.cause === "sacrifice"; });
  T.deathPayoff = listens(["death", "sacrifice"]);
  T.cheapEtb = perm && t.indexOf("land") < 0 && c.mv <= 2 && (P.etbV > 0 || c.ab.some(function (a) { return a.kind === "trigger" && a.on && a.on.e === "move" && a.on.from === BF && a.on.obj && a.on.obj.self; }));
  T.rebuy = anyNeed(function (n) { return n.kind === "rebuy"; });
  T.spellPayoff = listens(["spells", "anySpell"]) || !!F.prowess || kw("prowess") || P.cheats.some(function (x) { return x.kind === "freeAttach"; });
  T.cheapSpell = !perm && c.mv <= 2;
  T.rampPiece = !!P.manaDork || P.cheats.some(function (x) { return x.kind === "ramp" || x.kind === "reducer"; });
  T.haymaker = c.mv >= 4 && c.mv <= 7 && ((creature && (c.pt[0] >= 4 || c.ab.some(function (a) { return a.scales; }))) || anyNeed(function (n) { return n.kind === "fetch"; }));
  T.anthem = anyDelta(function (d) { return d.cur === "anthem" || ((d.cur === "pt" || d.cur === "counters") && d.on === "team"); }) || anyNeed(function (n) { return n.kind === "lord"; }) || c.ab.some(function (a) { return a.scales === "creatures"; });
  T.counterMaker = anyDelta(function (d) { return d.cur === "counters" && d.kind === "+1/+1" && d.op !== "mul" && !d.shrinkUndo; });   // v0.6.1 (4, 5)
  T.counterPayoff = anyNeed(function (n) { return n.kind === "mod"; }) || listens(["counters"]) || anyDelta(function (d) { return d.cur === "counters" && d.op === "mul"; });
  T.gyPayoff = anyNeed(function (n) { return n.kind === "listen" && n.on.e === "move" && ((n.on.to === GY && n.on.from === "any") || n.on.cause === "discard"); }) || !!P.recursive || !!P.gyCastable || anyNeed(function (n) { return n.kind === "copy"; });
  T.flyer = (creature && kw("flying")) || (!!F.flying && tokenMaker);
  T.flyPayoff = !!F.fliersMatter || !!F.saboteur || !!F.evasionGrant || anyNeed(function (n) { return n.discount === true && n.on && n.on.obj && n.on.obj.kw && n.on.obj.kw.indexOf("flying") >= 0; });
  T.flashThreat = (creature && kw("flash")) || (!!F.ambush && !F.answer);
  T.instantAnswer = instant && (sc.role === "interaction" || sc.role === "flow") && !creature;
  T.landfall = listens(["landfall"]);
  T.landEnabler = anyDelta(function (d) { return d.cur === "ramp" && !d.perTurn; }) && !P.manaDork;
  T.lifeSource = kw("lifelink") || c.ab.some(function (a) { return (a.do || []).some(function (d) { return d.emits && d.emits.e === "life" && d.emits.dir === "gain" && d.emits.who === "you"; }); });
  T.lifePayoff = listens(["lifegain"]);
  T.artifactCheap = (t.indexOf("artifact") >= 0 && c.mv <= 2) || anyDelta(function (d) { return d.cur === "token" && d.obj && d.obj.types.indexOf("artifact") >= 0 && d.obj.ctrl !== "$controllerOfTarget"; });
  T.artifactPayoff = listens(["artifacts"]) || anyNeed(function (n) { return n.kind === "cost" && n.demand && n.demand.obj && n.demand.obj.types && n.demand.obj.types.indexOf("artifact") >= 0 && n.demand.obj.types.length === 1; });
  T.enchCheap = (t.indexOf("enchantment") >= 0 && c.mv <= 3) || anyDelta(function (d) { return !!d.role; });
  T.enchPayoff = listens(["enchantments"]);
  var selfTargetListener = anyNeed(function (n) { return n.kind === "listen" && n.on && n.on.e === "target"; });
  T.suitHost = creature && c.mv <= 4 && (kw("double strike") || kw("ward") || kw("hexproof") || (kw("trample") && c.pt[0] >= 2) || selfTargetListener);   // v0.6.1 (5)
  T.gear = c.sub.indexOf("Equipment") >= 0 || (!!c.enchant && !(sc.role === "interaction")) || (!!F.pump && !creature);
  T.protect = (!!F.protectSpell || (!!F.shield && !creature)) && c.mv <= 2;
  T.deathtouch = creature && (kw("deathtouch") || !!F.deathtouch);
  T.bite = !!F.bite || (!creature && anyDelta(function (d) { return d.cur === "grant" && d.kw === "trample"; }));
  T.fast = creature && c.mv <= 2 && (kw("haste") || c.pt[0] >= 2);
  T.burnAttack = !!F.attackTrigger || anyDelta(function (d) { return d.cur === "damage" && (d.anyTarget || d.face); });
  T.sweeper = sc.sweepOwn > 0 || anyDelta(function (d) { return d.cur === "removal" && (d.mode === "sweep" || d.mode === "sweepDamage"); });
  T.cheapAnswer = sc.role === "interaction" && c.mv <= 3 && !T.sweeper;
  T.flowFinisher = sc.role === "flow" || (c.mv >= 5 && sc.q > 0);
  T.creature = creature; T.role = sc.role;
  c.atags = T; c.atagsCtx = ctx; return T;
}
function bk(role, label, tag, minPool, targetSlots, payoff) { return { role: role, label: label, tag: tag, minPool: minPool, targetSlots: targetSlots, payoff: !!payoff, match: typeof tag === "function" ? tag : function (c, T) { return !!T[tag]; } }; }
// One registry replaces the trick list and the keyword playstyles. Titles and hooks are written for a new player.
var ARCHETYPES = [
  { id: "reanimator", title: "Back from the Graveyard", hook: "Throw your biggest card into the graveyard early, then bring it back for a fraction of its cost.", curveProfile: "combo",
    buckets: [bk("fillers", "cards that fill your graveyard", "enabler", 6, 9), bk("returners", "spells that bring a card back", "gySpell", 2, 6, true), bk("targets", "huge cards worth bringing back", "bigTarget", 4, 6)] },
  { id: "aristocrats", title: "Sacrifice for Value", hook: "Cheap creatures are worth more dead than alive: feed them to cards that pay you every time one dies.", curveProfile: "midrange",
    buckets: [bk("fodder", "cheap bodies and tokens to give up", "fodder", 8, 11), bk("outlets", "cards that sacrifice a creature", "sacOutlet", 3, 6), bk("payoffs", "cards that pay you when a creature dies", "deathPayoff", 3, 6, true)] },
  { id: "self_bounce", title: "Pick Up and Replay", hook: "Play a cheap card with an 'enters' bonus, return it to your hand, and play it again for the bonus twice.", curveProfile: "tempo",
    buckets: [bk("etb", "cheap permanents with an enters bonus", "cheapEtb", 8, 12), bk("bouncers", "cards that return your own permanent", "rebuy", 3, 8, true)] },
  { id: "spellslinger", title: "Spells Matter", hook: "Every cheap instant and sorcery you cast makes your creatures bigger or makes new ones.", curveProfile: "tempo",
    buckets: [bk("payoffs", "creatures and gear that reward each spell", "spellPayoff", 5, 12, true), bk("spells", "one- and two-mana spells", "cheapSpell", 10, 14)] },
  { id: "ramp_stompy", title: "Big Mana, Big Monsters", hook: "Spend the first turns making extra mana, then land threats a turn or two before anyone is ready.", curveProfile: "ramp",
    buckets: [bk("ramp", "mana makers and cost reducers", "rampPiece", 5, 10), bk("haymakers", "four- to seven-mana threats", "haymaker", 6, 10, true)] },
  { id: "tokens_wide", title: "Go Wide", hook: "Fill the board with small creatures, then make all of them bigger at once.", curveProfile: "aggro",
    buckets: [bk("makers", "cards that make several creatures", "multiToken", 8, 12), bk("anthems", "cards that boost your whole team", "anthem", 3, 8, true)] },
  { id: "counters_scale", title: "+1/+1 Counters", hook: "Put counters on your creatures and let cards that add or double them snowball.", curveProfile: "midrange",
    buckets: [bk("makers", "cards that put +1/+1 counters on creatures", "counterMaker", 8, 12), bk("multipliers", "cards that add to or reward counters", "counterPayoff", 3, 6, true)] },
  { id: "graveyard_leaves", title: "Discard Is a Bonus", hook: "Discarding and milling your own cards is free fuel here: some cards grow, return, or copy what lands in the graveyard.", curveProfile: "tempo", minPermShare: 0.80,
    buckets: [bk("outlets", "cheap ways to discard or mill your own cards", "discardOutlet", 4, 10), bk("payoffs", "cards that reward what hits your graveyard", "gyPayoff", 4, 10, true)] },
  { id: "skies_tempo", title: "Take to the Skies", hook: "Flying creatures attack over the ground while a few helpers make them cheaper or harder to stop.", curveProfile: "tempo",
    buckets: [bk("fliers", "flying creatures at every cost", "flyer", 10, 20), bk("helpers", "cards that reward or discount fliers", "flyPayoff", 2, 6, true)] },
  { id: "flash_ambush", title: "Play on Their Turn", hook: "Keep your mana open: answer what they play, or drop a surprise creature when they play around it.", curveProfile: "tempo",
    buckets: [bk("ambushers", "creatures and tokens at instant speed", "flashThreat", 5, 10, true), bk("answers", "instant removal, counters and card draw", "instantAnswer", 8, 12)] },
  { id: "landfall", title: "Lands Matter", hook: "Each land you play sets off a bonus, so extra land drops mean extra bonuses.", curveProfile: "midrange",
    buckets: [bk("payoffs", "cards that trigger when a land enters", "landfall", 5, 10, true), bk("enablers", "cards that put extra lands into play", "landEnabler", 3, 8)] },
  { id: "lifegain", title: "Gain Life, Get Paid", hook: "Small bits of life gain switch on creatures that grow or draw cards every time.", curveProfile: "midrange",
    buckets: [bk("sources", "repeatable life gain", "lifeSource", 8, 12), bk("payoffs", "cards that reward gaining life", "lifePayoff", 3, 8, true)] },
  { id: "artifacts_craft", title: "Artifacts and Trinkets", hook: "Cheap artifacts and Treasure-style tokens power up cards that count them or use them up.", curveProfile: "midrange",
    buckets: [bk("artifacts", "cheap artifacts and artifact-token makers", "artifactCheap", 8, 14), bk("payoffs", "cards that reward artifacts", "artifactPayoff", 3, 8, true)] },
  { id: "enchantments", title: "Enchantments Matter", hook: "Every enchantment you play sets off a small bonus that adds up fast.", curveProfile: "midrange",
    buckets: [bk("enchantments", "cheap enchantments, Classes and Roles", "enchCheap", 8, 12), bk("payoffs", "cards that reward enchantments entering", "enchPayoff", 3, 6, true)] },
  { id: "suitup_heroic", title: "Suit Up One Hero", hook: "Stack Equipment and Auras on one hard-to-kill creature and protect it with one-mana tricks.", curveProfile: "aggro",
    buckets: [bk("hosts", "creatures worth suiting up", "suitHost", 6, 10), bk("gear", "Equipment, Auras and pump spells", "gear", 5, 8, true), bk("protection", "cheap protection spells", "protect", 1, 4)] },
  { id: "venom_fight", title: "Venom and Bite", hook: "A deathtouch creature kills anything it damages, so fight and bite spells become one-mana kill spells.", curveProfile: "midrange",
    buckets: [bk("deathtouch", "deathtouch creatures", "deathtouch", 5, 12, true), bk("bite", "fight, bite and trample cards", "bite", 3, 8)] },
  { id: "raid_burn", title: "Fast Raid and Burn", hook: "Attack from turn one, then finish with damage spells aimed at the face.", curveProfile: "aggro",
    buckets: [bk("raiders", "one- and two-mana attackers", "fast", 8, 14), bk("reach", "attack bonuses and direct damage", "burnAttack", 6, 10, true)] },
  { id: "control_sweep", title: "Answer Everything", hook: "Trade one-for-one early, wipe the board when you fall behind, and win late with card advantage.", curveProfile: "control",
    buckets: [bk("answers", "cheap removal and counters", "cheapAnswer", 8, 12), bk("sweepers", "board wipes", "sweeper", 2, 4, true), bk("flow", "card draw and late finishers", "flowFinisher", 6, 10)] }
];
function tribalRecipes(cands, ctx) {
  var tribes = {};
  cands.forEach(function (c) {
    if (c.types.indexOf("creature") >= 0) c.sub.forEach(function (s) { (tribes[s] = tribes[s] || { m: 0, p: {} }).m++; });
    prepCard(c, ctx).needs.forEach(function (n) { if (n.verb !== "tribe") return; ((n.on && n.on.obj && n.on.obj.sub) || (n.demand && n.demand.obj.sub) || (n.filter && n.filter.sub) || []).forEach(function (s) { (tribes[s] = tribes[s] || { m: 0, p: {} }).p[c.name] = true; }); });
  });
  return Object.keys(tribes).filter(function (s) { return tribes[s].m >= 10 && Object.keys(tribes[s].p).length >= 2; }).map(function (s) {
    var pay = tribes[s].p;
    return { id: "tribal:" + s, title: s + " Tribe", hook: "Fill the deck with " + s + " creatures and the few cards that make every " + s + " better.", curveProfile: "midrange", tribe: s,
      buckets: [bk("members", s + " creatures", function (c) { return c.types.indexOf("creature") >= 0 && (c.sub.indexOf(s) >= 0 || !!c.changeling); }, 10, 18), bk("payoffs", "cards that reward " + s + "s", function (c) { return !!pay[c.name]; }, 2, 6, true)] };
  });
}
// Which recipes can this colour pool actually support, and how well?  opt.seed: rank by how well the lane holds that card.
function discoverArchetypes(cands, ctx, opt) {
  opt = opt || {};
  var seed = opt.seed || null, lanes = [], rejected = [];
  var tags = cands.map(function (c) { return archTags(c, ctx); }), seedT = seed ? archTags(seed, ctx) : null;
  function q(c) { return c.score ? c.score.q : 0; }
  if (seed && !(seed._hs && seed._hsCtx === ctx)) { seed._hs = {}; seed._hsCtx = ctx; }
  function seedShake(c) { var m = seed._hs; if (m[c.name] === undefined) m[c.name] = pairHandshake(seed, c, ctx).v; return m[c.name]; }
  ARCHETYPES.concat(tribalRecipes(cands, ctx)).forEach(function (R) {
    function heroOk(c) { return isPermanentCard(c) && (R.id === "control_sweep" || !(c.score && c.score.role === "interaction")); }
    var buckets = R.buckets.map(function (b) {
      var cards = []; cands.forEach(function (c, i) { if (b.match(c, tags[i])) cards.push(c); });
      cards.sort(function (x, y) { return q(y) - q(x) || (x.name < y.name ? -1 : 1); });
      return { role: b.role, label: b.label, payoff: b.payoff, target: b.targetSlots, minPool: b.minPool, cards: cards, pool: cards.length, def: b };
    });
    var thin = buckets.filter(function (b) { return b.pool < b.minPool; });
    if (thin.length) { rejected.push({ id: R.id, why: thin.map(function (b) { return b.label + ": " + b.pool + " of " + b.minPool; }).join("; ") }); return; }
    var bal = 1; buckets.forEach(function (b) { var k = Math.max(2, Math.ceil(b.target / 4)), s = 0, top = b.cards.slice(0, k); top.forEach(function (c) { s += Math.max(0.1, Math.min(4, q(c) + 1)); }); b.strength = s / top.length; bal *= b.strength; });
    bal = Math.pow(bal, 1 / buckets.length);
    var best = null, seat = null;
    if (seed) {
      buckets.forEach(function (b) { if (b.def.match(seed, seedT) && (!seat || b.payoff)) seat = b; });
      if (!seat) return;                                          // the seed has no seat in this lane
      var seen = {}, hsList = [];
      buckets.forEach(function (b) { b.cards.forEach(function (c) { if (c === seed || seen[c.name]) return; seen[c.name] = true; var h = seedShake(c); if (h > 0.05) hsList.push(h); if (!best || h > best.h) best = { a: seed, b: c, h: h }; }); });
      hsList.sort(function (x, y) { return y - x; });
      best.top3 = (hsList[0] || 0) + (hsList[1] || 0) + (hsList[2] || 0);
    } else {
      var tops = buckets.map(function (b) { return b.cards.slice(0, 4); }), i, j;
      for (i = 0; i < tops.length; i++) for (j = i + 1; j < tops.length; j++) tops[i].forEach(function (a) { tops[j].forEach(function (c) { if (a === c || (i === j && a.name > c.name)) return;
        var h = pairHandshake(a, c, ctx).v, pw = h + 0.25 * (q(a) + q(c)), first = buckets[i].payoff || !buckets[j].payoff ? a : c, second = first === a ? c : a;
        // v0.6.1 (1): the hero is a permanent you build around, not a removal spell or a pump instant
        if (!heroOk(first) && heroOk(second)) { var sw = first; first = second; second = sw; }
        var okH = heroOk(first) ? 1 : 0; if (!best || okH > best.okH || (okH === best.okH && pw > best.pw)) best = { a: first, b: second, h: h, pw: pw, okH: okH }; }); });
    }
    var hs = best ? best.h : 0;
    // without a seed: bucket balance + the best verified pair. With a seed: mostly how hard the lane's own cards shake hands with it.
    lanes.push({ id: R.id, title: R.title, hook: R.hook, curveProfile: R.curveProfile, minPermShare: R.minPermShare || 0, tribe: R.tribe || null, score: seed ? 0.3 * bal + best.top3 + (seat.payoff ? PAYOFF_SEAT : 0) : bal + hs, balance: bal, handshake: hs,
                 hero: best ? best.a : buckets[buckets.length - 1].cards[0], partner: best ? best.b : null, seat: seat ? seat.role : null, buckets: buckets });
  });
  lanes.sort(function (a, b) { return b.score - a.score || (a.id < b.id ? -1 : 1); });
  lanes.rejected = rejected;
  return lanes;
}
var LEGACY_LANE = { spells: "spellslinger", anySpell: "spellslinger", sacrifice: "aristocrats", death: "aristocrats", tokens: "tokens_wide", counters: "counters_scale", landfall: "landfall", lifegain: "lifegain", artifacts: "artifacts_craft",
                    enchantments: "enchantments", discard: "graveyard_leaves", graveyard: "reanimator", attack: "raid_burn", etb: "self_bounce", pump: "suitup_heroic", flash: "flash_ambush", skies: "skies_tempo", venom: "venom_fight", suitup: "suitup_heroic", blitz: "raid_burn" };
function laneMembers(lane) { return lane.buckets.map(function (b) { var m = {}; b.cards.forEach(function (c) { m[c.name] = true; }); return m; }); }

// One-off per pool, like compiling and pricing it: score and prepare every card so the first build of a session is as fast as the rest.
function warmLibrary(lib) {
  var ctx = lib.full, n = 0;
  lib.pool.forEach(function (c) { if (c.types.indexOf("land") >= 0) return; if (!(c.score && c.scoreCtx === ctx && c.scoreSet === null)) { c.score = scoreCard(c, ctx, { dummySet: null }); c.scoreCtx = ctx; c.scoreSet = null; } prepCard(c, ctx); archTags(c, ctx); n++; });
  return n;
}

// v0.6 (A5): a card whose activated ability needs mana of a colour the deck does not have
function offColorActivated(c, cols) {
  return c.ab.some(function (a) { return (a.kind === "activated" && (a.cost || []).some(function (x) {
    return offSyms(x.mana, cols); })) || (a.kind === "activated" && offSyms(a.text, cols)); });   // costs, and mana the ability adds that this deck cannot use
}
function offSyms(str, cols) {
  var syms = String(str || "").match(/\{[^}]+\}/g) || [];
  return syms.some(function (s) { var cs = s.replace(/[{}]/g, "").split("/").filter(function (y) { return /^[WUBRG]$/.test(y); }); return cs.length > 0 && !cs.some(function (y) { return cols.indexOf(y) >= 0; }); });
}
function buildLedgerDeck(lib, opts, now) {
  now = now || function () { return 0; };
  var t0 = now(), tm = {}, I = INTENSITY[opts.intensity || "balanced"], warnings = [];
  var filter = {}, k;
  for (k in (opts.filters || {})) filter[k] = opts.filters[k];
  if (opts.mood) { var mp = bindMoodPacks(lib.pool).packs[opts.mood]; filter.sets = mp.sets; filter.standardOnly = mp.standardOnly; }
  // v0.6.1: Standard by default. The sheet's Standard Legal column decides; nothing is filtered by name or set here.
  else if (filter.standardOnly === undefined) { if (lib.pool.some(function (c) { return !c.standard; })) filter.standardOnly = true; }
  if (filter.standardOnly === false) delete filter.standardOnly;
  // 1. sub-pool and its prices
  var filtered = Object.keys(filter).length > 0, sub = filtered ? lib.pool.filter(function (c) { return passesFilter(c, filter); }) : lib.pool;
  var ctx = filtered ? fitContext(sub, lib.full, now) : lib.full;
  tm.refitMs = ctx.fitMs; tm.contextMs = now() - t0;
  var byName = {}; sub.forEach(function (c) { byName[c.name] = c; });
  // 2. seeds and colours
  var seeds = (opts.seed || []).map(function (n) { var c = byName[n] || sub.filter(function (x) { return x.face === n; })[0]; if (!c) warnings.push("Seed \"" + n + "\" is not in this filtered pool."); return c; }).filter(Boolean);
  var colors = (opts.colors || []).slice();
  seeds.forEach(function (c) { c.colors.split("").forEach(function (x) { if (colors.indexOf(x) < 0) colors.push(x); }); });
  var sopt = { dummySet: I.dummySet };
  function candidatesFor(cols) {
    return sub.filter(function (c) { return c.types.indexOf("land") < 0 && c.mv >= 1 && inColors(c, cols) && !offColorActivated(c, cols) && (c.cost.indexOf("{X}") < 0 || c.ab.some(function (a) { return (a.do || []).some(function (d) { return d.delta && (d.delta.cur === "reanimate" || d.delta.cur === "fetchPut"); }); })) && c.cost !== "" && !c.starPT && !(c.types.length === 1 && c.types[0] === "battle") && !(c.ab.length > 0 && c.opaqueCount === c.ab.length && c.types.indexOf("creature") < 0); });
  }
  function scoreAll(list) { list.forEach(function (c) { if (!(c.score && c.scoreCtx === ctx && c.scoreSet === sopt.dummySet)) { c.score = scoreCard(c, ctx, sopt); c.scoreCtx = ctx; c.scoreSet = sopt.dummySet; } }); }
  if (colors.length === 0) {                                     // no colours given: take the two-colour pair with the best top end
    var best = null, CL = ["W", "U", "B", "R", "G"], all = candidatesFor(CL); scoreAll(all);
    for (var i = 0; i < 5; i++) for (var j = i + 1; j < 5; j++) {
      var qs = all.filter(function (c) { return c.colors.length > 0 && inColors(c, [CL[i], CL[j]]); }).map(function (c) { return c.score.q; }).sort(function (a, b) { return b - a; }).slice(0, 30);
      var s = qs.reduce(function (a, b) { return a + b; }, 0);
      if (best === null || s > best.s) best = { s: s, c: [CL[i], CL[j]] };
    }
    colors = best.c;
  }
  // v0.6: an open-colour, single-colour seed may take one partner colour when that unlocks a clearly better lane for it
  var autoColor = null;
  if (seeds.length === 1 && !(opts.colors && opts.colors.length) && seeds[0].colors.length === 1 && !opts.lockSeedColors) {
    scoreAll(seeds);
    var affinity = function (cols) { var cs = candidatesFor(cols); scoreAll(cs); if (cs.indexOf(seeds[0]) < 0) cs = cs.concat(seeds); var ls = discoverArchetypes(cs, ctx, { seed: seeds[0] }); return ls.length ? { s: ls[0].score, lane: ls[0].id, partner: ls[0].partner && ls[0].partner.name } : { s: 0 }; };
    var mono = affinity(colors), bestX = null, tried = [];
    ["W", "U", "B", "R", "G"].forEach(function (x) { if (colors.indexOf(x) >= 0) return; var a = affinity(colors.concat([x])); tried.push({ color: x, score: a.s, lane: a.lane, partner: a.partner }); if (!bestX || a.s > bestX.a.s) bestX = { x: x, a: a }; });
    autoColor = { mono: mono.s, monoLane: mono.lane, tried: tried, added: null };
    if (bestX && bestX.a.s > mono.s + AUTO_COLOR_MARGIN) { colors = colors.concat([bestX.x]); autoColor.added = bestX.x; }
  }
  var cands = candidatesFor(colors); scoreAll(cands);
  seeds.forEach(function (c) { if (!c.score || c.prepCtx !== ctx) c.score = scoreCard(c, ctx, sopt); });
  cands.forEach(function (c) { prepCard(c, ctx); });
  seeds.forEach(function (c) { prepCard(c, ctx); });
  tm.scoreMs = now() - t0 - tm.contextMs;
  // 3. tribes, tricks, hero
  var legacy = !!(opts.cluster && opts.cluster.type !== "archetype"), found = legacy ? discover(cands, ctx) : { tribes: [], tricks: [], playstyles: [], allTribes: [], allTricks: [], allPlaystyles: [] }, cluster = null;
  if (opts.cluster && opts.cluster.type !== "archetype") {
    if (opts.cluster.type === "playstyle") cluster = found.allPlaystyles.filter(function (P) { return P.key === opts.cluster.key; })[0] || null;
    else if (opts.cluster.type === "tribe") cluster = found.allTribes.filter(function (T) { return T.name === opts.cluster.key; })[0] || null;
    else cluster = found.allTricks.filter(function (V) { return V.verb === opts.cluster.key; })[0] || null;
    if (cluster) cluster.type = opts.cluster.type; else warnings.push("Cluster " + opts.cluster.key + " was not found in these colours and filters; the top trick was used.");
  }
  // v0.6: one ranked list of viable archetype lanes; the primary lane is the deck's magnet
  var userSeed = seeds.length > 0, lanePool = cands.slice(); seeds.forEach(function (c) { if (lanePool.indexOf(c) < 0) lanePool.push(c); });
  var allLanes = discoverArchetypes(lanePool, ctx), seedLanes = userSeed ? discoverArchetypes(lanePool, ctx, { seed: seeds[0] }) : null, primary = null, secondary = null;
  function laneById(id) { return allLanes.filter(function (l) { return l.id === id; })[0] || null; }
  if (opts.cluster) {
    var wantId = opts.cluster.type === "archetype" ? opts.cluster.key : opts.cluster.type === "tribe" ? "tribal:" + opts.cluster.key : LEGACY_LANE[opts.cluster.key];
    primary = wantId ? laneById(wantId) : null;
    if (!primary && opts.cluster.type === "archetype") warnings.push("The " + opts.cluster.key + " plan is not viable in these colours and filters" + ((allLanes.rejected.filter(function (r) { return r.id === opts.cluster.key; })[0] || {}).why ? " (" + allLanes.rejected.filter(function (r) { return r.id === opts.cluster.key; })[0].why + ")" : "") + "; the best viable plan was used.");
  }
  if (!primary && userSeed && seedLanes.length) primary = laneById(seedLanes[0].id);
  if (!cluster && !seeds.length && !primary && found.tricks.length && !opts.cluster) { cluster = found.tricks[0]; cluster.type = "trick"; primary = laneById(LEGACY_LANE[cluster.verb]) || null; }
  if (!primary && allLanes.length) primary = allLanes[0];
  var hero = seeds[0] || (cluster && cluster.hero) || (primary && primary.hero) || null;
  if (!seeds.length && hero) seeds = [hero];
  tm.discoverMs = now() - t0 - tm.contextMs - tm.scoreMs;
  // 4. greedy assembly
  var nonlandTarget = 60 - I.lands, deck = [], inDeck = {}, count = 0, roles = { threat: 0, interaction: 0, flow: 0, trick: 0 }, curve = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  var state = {};                                               // per card: counts feeding each of its needs, and whom it feeds
  cands.concat(seeds).forEach(function (c) { state[c.name] = { cnt: c.prep.needs.map(function () { return 0; }), en: c.prep.needs.map(function () { return 0; }), gives: [], near: [] }; });
  var traps = [], creatureCopies = 0, deathPay = 0, simLift = {}, sweeperCopies = 0;
  function bucket(c) { return Math.max(1, Math.min(5, Math.round(c.mv))); }
  function liftOf(c) {
    var st = state[c.name], own = 0, give = 0;
    c.prep.needs.forEach(function (n, i) { own += needValue(n, st.cnt[i], st.en[i]) - needSolo(n); });
    st.gives.forEach(function (g) {
      var ds = state[g.to.name];
      // v0.3.1 fix: seed gravity multiplies the MARGINAL value (after - before), not "after" alone
      give += (g.to.isSeed ? SEED_GRAVITY : 1) * (needValue(g.need, ds.cnt[g.idx] + g.s, ds.en[g.idx] + g.fuel) - needValue(g.need, ds.cnt[g.idx], ds.en[g.idx]));
    });
    return { own: own, give: give };
  }
  function addCard(c, copies, why) {
    var w = copies / 4, sp = c.prep;
    deck.push({ card: c, copies: copies, why: why, lift: liftOf(c), pickScore: why.score });
    if (c.types.indexOf("creature") >= 0 && c.mv <= 4) creatureCopies += copies;
    if (c.score.sweepOwn > 0) sweeperCopies += copies;
    inDeck[c.name] = true; count += copies; roles[c.score.role] += copies; curve[bucket(c)] += copies;
    state[c.name].gives.forEach(function (g) { state[g.to.name].cnt[g.idx] += g.s * w; state[g.to.name].en[g.idx] += g.fuel * w; });
    sp.needs.forEach(function (n) { if (n.verb === "death" || n.verb === "sacrifice") deathPay += n.v * w; });
    cands.forEach(function (x) {
      if (inDeck[x.name]) return;                                  // v0.3.1 fix: deck cards were already credited through their recorded gives (this used to count twice)
      var xs = state[x.name], xp = x.prep, grav = why.seed ? SEED_GRAVITY : 1;
      xp.needs.forEach(function (n, i) { var f = feeds(n, c, sp); if (f.s) xs.cnt[i] += f.s * w * grav; if (f.fuel) xs.en[i] += f.fuel * w * grav; });
      sp.needs.forEach(function (n, i) {
        var f = feeds(n, x, xp);
        if (f.s || f.fuel) xs.gives.push({ to: c, need: n, idx: i, s: f.s, fuel: f.fuel });
        else if (f.near) traps.push({ card: x, target: c, need: n, why: f.near, pri: why.seed ? 2 : (verb && n.verb === verb) || (tribe && n.verb === "tribe") ? 1 : 0 });
      });
    });
  }
  // the gives recorded for cards already in the deck were applied when they joined; avoid double counting
  function addCardSafe(c, copies, why) {
    var pre = state[c.name].gives.slice();
    addCard(c, copies, why);
    // undo the "already in deck" branch for needs that were fed through recorded gives
    pre.forEach(function (g) { /* recorded gives point from c to deck cards; the in-deck branch above handles deck cards feeding c's needs only */ });
  }
  function copiesFor(c, seed) { var n = c.legendary ? (seed ? 3 : 2) : c.mv >= 5 ? 2 : c.mv === 4 ? 3 : 4; return Math.min(n, nonlandTarget - count); }
  var tribe = cluster && cluster.type === "tribe" ? cluster.name : null, verb = cluster && cluster.type === "trick" ? cluster.verb : null, style = cluster && cluster.type === "playstyle" ? PLAYSTYLES[cluster.key] : null;
  seeds.forEach(function (c) { c.isSeed = true; });
  cands.forEach(function (c) { if (seeds.indexOf(c) < 0) c.isSeed = false; });
  seeds.forEach(function (c) { if (!inDeck[c.name]) addCardSafe(c, copiesFor(c, true), { seed: true, score: 99 }); });
  // v0.3.1: the sandbox verifies the best graph partners of the hero / seed before the greedy loop
  var tv0 = now();
  if (hero) {
    cands.filter(function (c) { return !inDeck[c.name] && c.mv <= I.maxMv; })
      .map(function (c) { var L = liftOf(c); return { c: c, l: L.own + L.give }; })
      .filter(function (x) { return x.l > 0.3; }).sort(function (a, b) { return b.l - a.l; }).slice(0, VERIFY_TOP)
      .forEach(function (x) { var r = coreLift([hero, x.c], ctx); if (r.pairs[0]) simLift[x.c.name] = r.pairs[0].lift; });
  }
  // v0.4 Pillar 2: a single hero takes its best verified partner as a co-seed (Draft-Discovery passes pairSeed: false and lets the player choose)
  var partner = null, partnerTop = [];
  if (hero && seeds.length === 1 && opts.pairSeed !== false) {
    var bestP = null;
    partnerTop = [];
    cands.forEach(function (c) {
      if (inDeck[c.name] || c.mv > Math.min(5, I.maxMv)) return;
      var L = liftOf(c), link = L.own + L.give + (simLift[c.name] !== undefined ? Math.max(0, Math.min(VERIFY_CAP, simLift[c.name])) : 0);
      var shake = pairHandshake(hero, c, ctx).v, feedsHero = c.prep.cheats.length > 0 && shake > 0.1;   // v0.6 (A7): a low-solo enabler may be the partner when the handshake is real
      if (shake >= 0.40 || feedsHero) link = Math.max(link, PARTNER_MIN + shake);
      if (link < PARTNER_MIN || (c.score.q < 0.5 && !(simLift[c.name] > 0.5) && !(shake >= 0.40 || feedsHero))) return;
      var pw = Math.min(c.score.q, SOLO_CEILING) + link + (feedsHero ? Math.min(1, 0.25 * c.prep.cheats.reduce(function (s, x) { return s + (x.n || 0); }, 0)) : 0);
      partnerTop.push({ name: c.name, pw: pw, q: c.score.q, link: link, shake: shake, sim: simLift[c.name] });
      if (!bestP || pw > bestP.pw) bestP = { c: c, pw: pw, link: link };
    });
    if (bestP) { partner = bestP.c; partner.isSeed = true; seeds.push(partner); addCardSafe(partner, copiesFor(partner, false), { seed: true, partner: true, score: 98, own: 0, give: bestP.link, q: partner.score.q, sim: simLift[partner.name] }); }
  }
  tm.verifyMs = now() - tv0;
  var need3 = { interaction: I.interaction, flow: I.flow };
  // v0.6 magnets: bucket quotas for the primary lane, and a secondary lane once the deck drifts into one
  var laneMem = {}; allLanes.forEach(function (l) { laneMem[l.id] = laneMembers(l); });
  function fillOf(lane) { var mem = laneMem[lane.id]; return lane.buckets.map(function (b, i) { var f = 0; deck.forEach(function (d) { if (mem[i][d.card.name]) f += d.copies; }); return f; }); }
  function momentum(lane) { var f = fillOf(lane), s = 0; lane.buckets.forEach(function (b, i) { s += Math.min(1, f[i] / b.target); }); return s / lane.buckets.length; }
  function pullOf(lane, fill, c, k) { var mem = laneMem[lane.id], out = { in: false, mag: 0, roles: [] }; lane.buckets.forEach(function (b, i) { if (!mem[i][c.name]) return; out.in = true; out.roles.push(b.role); if (fill[i] < QUOTA_SHARE * b.target) out.mag = Math.max(out.mag, k * MAGNET_PULL * (b.target - fill[i]) / b.target); }); return out; }
  function checkSecondary() {
    if (secondary || !primary) return;
    var best = null; allLanes.forEach(function (l) { if (l.id === primary.id) return; var m = momentum(l); if (m < MOMENTUM_ON || (best && m <= best.m)) return;
      var f = fillOf(l), pay = false, anchored = 0, hostsOk = true;   // v0.6.2 (c)
      l.buckets.forEach(function (b, i) { if (b.payoff && f[i] >= 2) pay = true; if (f[i] >= 2) anchored++; if (l.id === "suitup_heroic" && b.role === "hosts" && f[i] < 4) hostsOk = false; });
      if (pay && anchored >= 2 && hostsOk) best = { l: l, m: m }; });
    if (best) { secondary = best.l; secondary.momentumAtStart = best.m; secondary.startedAt = count; }
  }
  var askedColors = (opts.colors || []).slice();
  var shakeMemo = {};
  function heroShake(c) { if (shakeMemo[c.name] !== undefined) return shakeMemo[c.name]; var h = 0; seeds.forEach(function (s) { if (s !== c) h = Math.max(h, pairHandshake(s, c, ctx).v); }); return (shakeMemo[c.name] = h); }
  var guard = 0, traceLog = [], curveShape = primary && opts.intensity !== "giant_killer" ? CURVE_PROFILES[primary.curveProfile] : null;
  while (count < nonlandTarget && guard++ < 60) {
    var remaining = nonlandTarget - count, deficit = Math.max(0, need3.interaction - roles.interaction) + Math.max(0, need3.flow - roles.flow), forced = deficit >= remaining;
    var bestC = null, bestS = -1e9, bestWhy = null, ranked = [], bestCopies = 0, Lc = {};
    var liftC = function (x) { return Lc[x.name] || (Lc[x.name] = liftOf(x)); };
    checkSecondary();
    var colorCopies = {}; askedColors.forEach(function (x) { colorCopies[x] = 0; }); deck.forEach(function (d) { askedColors.forEach(function (x) { if (d.card.colors.indexOf(x) >= 0) colorCopies[x] += d.copies; }); });
    var planColorCopies = {}; askedColors.forEach(function (x) { planColorCopies[x] = 0; });
    if (askedColors.length >= 2) { var memP = primary ? laneMem[primary.id] : null; deck.forEach(function (d) { var inPlan = d.card.score.role === "threat" || (memP && memP.some(function (m) { return m[d.card.name]; })); if (inPlan) askedColors.forEach(function (x) { if (d.card.colors.indexOf(x) >= 0) planColorCopies[x] += d.copies; }); }); }
    var fillP = primary ? fillOf(primary) : null, fillS = secondary ? fillOf(secondary) : null, quotaOpen = false, quotaNeed = 0;
    if (primary) {                                                // which under-filled buckets still have a playable card to offer?
      var has = primary.buckets.map(function () { return false; }), mem0 = laneMem[primary.id];
      cands.forEach(function (x) { if (inDeck[x.name] || x.mv > I.maxMv) return; primary.buckets.forEach(function (b, i) { if (has[i] || !mem0[i][x.name] || fillP[i] >= QUOTA_SHARE * b.target) return; var lx = liftC(x); if (x.score.q >= -1 || lx.own + lx.give >= 0.4) has[i] = true; }); });
      primary.buckets.forEach(function (b, i) { if (has[i]) { quotaOpen = true; quotaNeed += Math.max(0, Math.ceil(QUOTA_SHARE * b.target) - fillP[i]); } });
    }
    var quotaForced = quotaNeed > 0 && quotaNeed + 3 >= remaining - Math.max(0, need3.interaction - roles.interaction);   // +3: cards arrive as playsets   // the slots left are all owed to the plan
    for (var ci = 0; ci < cands.length; ci++) {
      var c = cands[ci];
      if (inDeck[c.name] || c.mv > (primary && primary.id === "reanimator" && c.mv <= 10 && archTags(c, ctx).bigTarget ? 10 : I.maxMv)) continue;
      var sc = c.score, role = sc.role, L = liftC(c), copies = copiesFor(c, false), b = bucket(c);
      var mp = primary ? pullOf(primary, fillP, c, 1) : { in: false, mag: 0, roles: [] }, ms = secondary ? pullOf(secondary, fillS, c, SECONDARY_PULL) : { in: false, mag: 0, roles: [] };
      if (mp.mag > 0) mp.mag *= 0.75 + 0.60 * Math.min(1.5, heroShake(c));   // v0.6.1 (3): inside a bucket, the cards that shake hands with the hero or seeds come first
      if (sc.q < I.soloFloor && L.own + L.give < 1 && !(mp.mag > 0 && L.own + L.give >= 0.4)) continue;
      if (quotaForced && !(mp.mag > 0 && (sc.q >= -1 || L.own + L.give >= 0.4))) continue;
      if (quotaOpen && !mp.in && role === "threat" && L.own + L.give < 1.5) continue;   // engine slots first: an off-plan threat waits until the buckets are 80% full
      if (role === "trick" && roles.trick >= 4 && !(mp.mag > 0)) continue;
      if (role === "interaction" && roles.interaction >= need3.interaction && L.own + L.give < 1.5 && !(mp.mag > 0)) continue;
      if (forced && !quotaForced && !((role === "interaction" && roles.interaction < need3.interaction) || (role === "flow" && roles.flow < need3.flow))) continue;
      var target = (curveShape || I.curve)[b] * nonlandTarget, over = Math.max(0, curve[b] + copies - target), under = Math.max(0, Math.min(copies, target - curve[b]));
      var curveTerm = I.curveWeight * (0.15 * under - 0.35 * over);
      var roleTerm = 0;
      if (role === "interaction") roleTerm = roles.interaction < need3.interaction ? 1.2 * (need3.interaction - roles.interaction) / need3.interaction : -1.0 * (roles.interaction - need3.interaction + copies) / 4;
      else if (role === "flow") roleTerm = roles.flow < need3.flow ? 0.8 * (need3.flow - roles.flow) / need3.flow : -0.5 * (roles.flow - need3.flow + copies) / 4;
      var liftTerm = I.liftWeight * (L.own + L.give);
      var clusterTerm = 0;
      if (tribe && c.types.indexOf("creature") >= 0 && (c.sub.indexOf(tribe) >= 0 || c.changeling)) clusterTerm = 0.8;
      if (verb && c.prep.needs.some(function (n) { return n.verb === verb; })) clusterTerm = 0.4 * I.liftWeight;
      if (style) { var SF = c.prep.flags || {}; if (style.host(SF, c)) clusterTerm = 1.0 * I.liftWeight; else if (style.partner(SF, c)) clusterTerm = 0.8 * I.liftWeight; }
      var dial = 0;
      if (I.cheapAnswerBonus && role === "interaction" && c.mv <= 2) dial += I.cheapAnswerBonus;
      if (I.slowPenalty && c.mv >= 4 && sc.q < -1) dial -= I.slowPenalty;
      dial -= 0.8 * Math.max(0, c.mv - 5);                        // mana you rarely reach
      if (colors.length >= 2) { var mx = 0; for (var px in c.pips) mx = Math.max(mx, c.pips[px]); if (mx >= 4) continue; dial -= 0.3 * Math.max(0, mx - 2); }   // v0.3.1: no 4+ pips of one colour in a 2+ colour deck
      if (simLift[c.name] !== undefined) dial += VERIFY_WEIGHT * Math.max(0, Math.min(VERIFY_CAP, simLift[c.name]));
      // Milestone 4 Part A: the friendly-board penalty applies from pick 1, with an expected creature-share floor,
      // and a creature-led deck holds at most 2 symmetric sweepers.
      if (sc.sweepOwn > 0) {
        var heroCreature = !!hero && hero.types.indexOf("creature") >= 0;
        if (heroCreature && sweeperCopies >= 2) continue;
        if (heroCreature) copies = Math.min(copies, 2 - sweeperCopies);
        dial -= sc.sweepOwn * (Math.max(creatureCopies / Math.max(1, count), heroCreature ? 0.50 : 0.25) / OWN_BOARD_SHARE - 1);
      }
      if (sc.sweepOwn) dial += Math.min(1.5, 0.3 * deathPay);      // v0.3.1: death-trigger decks may draft sweepers   // calibration (a) inside the deck
      if (primary && primary.minPermShare && !isPermanentCard(c) && role !== "interaction") dial -= 0.6;   // a lane that counts permanent cards wants few spells
      var magnet = mp.mag + ms.mag;
      if (askedColors.length >= 2 && (mp.in || role === "threat")) askedColors.forEach(function (x) { if (c.colors.indexOf(x) >= 0 && planColorCopies[x] < 8) magnet += 0.60 * (8 - planColorCopies[x]) / 8; });   // v0.6.2 (b): every colour the user asked for gets a real share of the plan
      if (askedColors.length >= 2) askedColors.forEach(function (x) { if (c.colors.indexOf(x) >= 0 && colorCopies[x] < 10) magnet += 0.55 * (10 - colorCopies[x]) / 10; });   // v0.6.1 nudge kept: and at least 10 slots overall
      var total = Math.min(sc.q, SOLO_CEILING) + liftTerm + curveTerm + roleTerm + clusterTerm + dial + magnet;
      if (opts.trace === c.name) traceLog.push({ at: count, total: total, q: sc.q, lift: L.own + L.give, liftTerm: liftTerm, curve: curveTerm, role: roleTerm, dial: dial, magnet: magnet });
      ranked.push({ card: c, score: total, q: sc.q, lift: L.own + L.give, role: role });
      if (total > bestS) { bestS = total; bestC = c; bestCopies = copies; bestWhy = { sim: simLift[c.name], score: total, q: sc.q, lift: liftTerm, own: L.own, give: L.give, curve: curveTerm, role: roleTerm, cluster: clusterTerm, dial: dial, core: deck.length < seeds.length + 2 && L.own + L.give > 0.5 }; }
    }
    if (opts.trace && bestC) traceLog.push({ at: count, picked: bestC.name, total: bestS, quotaNeed: quotaNeed, remaining: remaining, forced: forced, quotaForced: quotaForced, role: bestC.score.role, roles: JSON.stringify(roles) });
    if (!bestC) { warnings.push("Ran out of candidates at " + count + " nonland cards; widen the filters."); break; }
    var bp = primary ? pullOf(primary, fillP, bestC, 1) : null, bs = secondary ? pullOf(secondary, fillS, bestC, SECONDARY_PULL) : null;
    if (bp && bp.mag > 0) bp.mag *= 0.75 + 0.60 * Math.min(1.5, heroShake(bestC));
    bestWhy.magnet = (bp ? bp.mag : 0) + (bs ? bs.mag : 0); bestWhy.buckets = bp ? bp.roles : []; bestWhy.bridge = !!(bp && bs && bp.in && bs.in);
    addCardSafe(bestC, Math.min(bestCopies, copiesFor(bestC, false)), bestWhy);
    ranked.sort(function (a, b) { return b.score - a.score; });
    var sameRole = ranked.filter(function (r) { return r.card !== bestC && r.role === bestC.score.role; }).slice(0, 3);
    deck[deck.length - 1].runnerUps = sameRole.concat(ranked.filter(function (r) { return r.card !== bestC && sameRole.indexOf(r) < 0; })).slice(0, 3);
  }
  tm.assembleMs = now() - t0 - tm.contextMs - tm.scoreMs - tm.discoverMs;
  // calibration (a), deck side: a sweeper is charged for the deck's own early creature board, net of death triggers
  var creatureCards = 0, deathPay = 0;
  deck.forEach(function (d) { if (d.card.types.indexOf("creature") >= 0 && d.card.mv <= 4) creatureCards += d.copies; d.card.prep.needs.forEach(function (n) { if (n.verb === "death" || n.verb === "sacrifice") deathPay += n.v * d.copies / 4; }); });
  deck.forEach(function (d) {
    if (d.card.ab.some(function (a) { return (a.do || []).some(function (x) { return x.delta && x.delta.cur === "removal" && (x.delta.mode === "sweep" || x.delta.mode === "sweepDamage") && !x.delta.oneSided; }); })) {
      var share = creatureCards / Math.max(1, count), inDeckScore = scoreCard(d.card, ctx, { dummySet: I.dummySet, ownBoardShare: share });
      d.sweeperInDeck = inDeckScore.q + Math.min(1.5, 0.3 * deathPay);
    }
  });
  // 5. lands: pips decide the split
  var LA = allocateLands(deck, sub, 60 - count, opts.intensity), lands = LA.lands, deckColors = LA.colors, sources = LA.sources, pips = LA.pips;
  tm.landsMs = now() - t0 - tm.contextMs - tm.scoreMs - tm.discoverMs - tm.assembleMs;
  // 6. blurbs
  deck.forEach(function (d) { d.blurb = blurbFor(d, deck, state, ctx, cluster); });
  // 7. traps: tempting near-misses against the seed / first engine cards
  var seenTrap = {}, trapOut = [];
  traps.sort(function (a, b) { return b.pri - a.pri || b.card.score.q - a.card.score.q; });
  traps.forEach(function (t) {
    var tk = t.target.name + "|" + t.why + "|" + t.need.verb;
    if (inDeck[t.card.name] || seenTrap[t.card.name] || seenTrap[tk] || trapOut.length >= 3 || !NEAR_TEXT[t.why]) return;
    seenTrap[t.card.name] = true; seenTrap[tk] = true;
    trapOut.push({ card: t.card.name, target: t.target.name, field: t.why,
      text: "Why this trap fails: " + t.card.name + " looks like it feeds " + t.target.name + " (" + needPhrase(t.need) + "), but " + NEAR_TEXT[t.why](t.need) + "." });
  });
  // v0.6: what the magnets did, for the report and for Milestone 8's single shelf
  var activeMagnets = primary ? [primary.id].concat(secondary ? [secondary.id] : []) : [], bucketFill = null, secondFill = null, bridges = [];
  if (primary) bucketFill = primary.buckets.map(function (b, i) { var f = fillOf(primary)[i]; return { role: b.role, label: b.label, copies: f, target: b.target, pool: b.pool }; });
  if (secondary) secondFill = secondary.buckets.map(function (b, i) { var f = fillOf(secondary)[i]; return { role: b.role, label: b.label, copies: f, target: b.target }; });
  deck.forEach(function (d) {
    var inP = primary ? laneMem[primary.id].some(function (m) { return m[d.card.name]; }) : false, inS = secondary ? laneMem[secondary.id].some(function (m) { return m[d.card.name]; }) : false;
    d.lanes = (inP ? [primary.id] : []).concat(inS ? [secondary.id] : []); d.bridge = inP && inS; if (d.bridge) bridges.push(d.card.name);
  });
  var laneList = allLanes.map(function (l) { return { id: l.id, title: l.title, hook: l.hook, curveProfile: l.curveProfile, score: l.score, balance: l.balance, handshake: l.handshake, hero: l.hero && l.hero.name, partner: l.partner && l.partner.name, buckets: l.buckets.map(function (b) { return { role: b.role, label: b.label, pool: b.pool, target: b.target }; }) }; });
  tm.totalMs = now() - t0;
  partnerTop.sort(function (a, b) { return b.pw - a.pw; });
  return { partnerTop: partnerTop.slice(0, 5), trace: traceLog, lanes: laneList, rejectedLanes: allLanes.rejected, primary: primary ? { id: primary.id, title: primary.title, hook: primary.hook } : null, secondary: secondary ? { id: secondary.id, title: secondary.title, momentum: secondary.momentumAtStart, startedAt: secondary.startedAt } : null,
           activeMagnets: activeMagnets, bucketFill: bucketFill, secondFill: secondFill, bridges: bridges, autoColor: autoColor, partner: partner, sub: sub, cands: cands, state: state, simLift: simLift, deck: deck, lands: lands, colors: deckColors, hero: hero, cluster: cluster, found: found, ctx: ctx, roles: roles, curve: curve, count: count,
           sources: sources, pips: pips, traps: trapOut, warnings: warnings, timing: tm, poolSize: sub.length, candidates: cands.length, intensity: opts.intensity || "balanced", filter: filter };
}
function needPhrase(n) {
  if (n.kind === "kw") return "it wants " + KW_WANT_TEXT[n.want];
  if (n.kind === "lord") return "it boosts " + (n.demand.obj.kw ? "creatures with " + n.demand.obj.kw.join(" and ") : n.demand.obj.sub ? n.demand.obj.sub.join(" or ") + " creatures" : "your creatures");
  if (n.kind === "listen" && n.on.obj && n.on.obj.kw) return "it triggers on creatures with " + n.on.obj.kw.join(" and ");
  var o = (n.on && n.on.obj) || {};
  if (n.verb === "tribe") return "it cares about " + ((n.on && n.on.obj.sub) || n.demand.obj.sub).join(" or ") + " creatures";
  if (n.kind === "cost") return "it needs " + (n.demand.obj.token ? "a token" : n.demand.obj.types ? "a " + n.demand.obj.types.join(" or ") : "a permanent") + " to " + (n.cause || "pay with");
  if (n.kind === "gy") return "it needs a big creature in your graveyard";
  if (n.kind === "target") return "it needs a creature of yours to put it on";
  return "it triggers when " + VERB_TEXT[n.verb === "other" ? "etb" : n.verb][1] + (o.token === false ? " (nontoken only)" : "") + (o.powerMax !== undefined ? " (power " + o.powerMax + " or less)" : "");
}
function blurbFor(d, deck, state, ctx, cluster) {
  var c = d.card, w = d.why, st = state[c.name], sc = c.score, best = null;
  if (w.seed && w.partner) return "Engine partner: locked in beside " + deck[0].card.name + " because the two are worth more together than apart (" + (w.sim > 0.05 ? "sandbox lift " + (w.sim >= 0 ? "+" : "") + w.sim.toFixed(2) : "graph lift +" + (w.give || 0).toFixed(2)) + ").";
  if (w.seed) return (cluster && cluster.hero === c ? "Hero card for \"" + (cluster.title || cluster.name) + "\": " : "Seed card: ") + "the rest of the deck was picked to feed it" + (sc.parts[0] ? " (" + sc.parts[0].label + ")" : "") + ".";
  // strongest link to another deck card
  st.gives.forEach(function (g) {
    if (!deck.some(function (x) { return x.card === g.to; }) || g.need.kind === "target") return;
    var val = g.need.v * (g.need.fires || 1) * Math.max(g.s, g.fuel || 0);
    if (best === null || val > best.val) best = { val: val, g: g };
  });
  var ownBest = null;
  c.prep.needs.forEach(function (n, i) { if (st.cnt[i] >= 1 && (ownBest === null || n.v * (n.fires || 1) > ownBest.v)) ownBest = { n: n, v: n.v * (n.fires || 1), cnt: st.cnt[i] }; });
  var top0 = sc.parts.slice().sort(function (a, b) { return b.v - a.v; })[0];
  if (sc.role === "interaction" && w.give < 1.2 && w.own < 1.5) return "Answer: " + (top0 ? top0.label : "removal") + " for " + c.mv + " mana, priced against this pool's own creature curve.";
  if (best && d.lift && w.give > 0.15 && (!ownBest || w.give >= w.own)) {
    var n = best.g.need;
    if (n.kind === "listen") return "Feeds " + best.g.to.name + ", which " + effectPhrase(n.u) + " whenever " + VERB_TEXT[n.verb === "other" ? "etb" : n.verb][1] + "; this card makes that happen" + (n.baseline ? " more often." : ".");
    if (n.kind === "cost") return "Fuel for " + best.g.to.name + ", which needs something to " + (n.cause || "pay with") + " and then " + effectPhrase(n.u) + ".";
    if (n.kind === "kw") return "Partners with " + best.g.to.name + ", which wants " + KW_WANT_TEXT[n.want] + ".";
    if (n.kind === "lord") return "Gets bigger beside " + best.g.to.name + ", which " + needPhrase(n).replace(/^it /, "") + ".";
    if (n.kind === "listen" && n.discount) return "Costs less beside " + best.g.to.name + ".";
    if (n.kind === "gy" && !best.g.s) return "Fills the graveyard for " + best.g.to.name + ", which then brings a big creature back.";
    if (n.kind === "gy") return "Reanimation target for " + best.g.to.name + ": a " + c.mv + "-mana body brought back for much less.";
    if (n.kind === "mod") return "Works twice with " + best.g.to.name + ", which " + (n.mode === "scale" ? "doubles what this card makes" : "repeats this card's trigger") + ".";
    return "Gives " + best.g.to.name + " a creature to work on.";
  }
  if (ownBest && w.own > 0.15 && ownBest.n.kind === "kw") return "Keyword plan: it wants " + KW_WANT_TEXT[ownBest.n.want] + ", and about " + Math.min(60, Math.round(ownBest.cnt * 4)) + " cards here provide that.";
  if (ownBest && w.own > 0.15 && ownBest.n.kind === "lord") return "A lord: " + needPhrase(ownBest.n).replace("it boosts", "boosts") + ", and about " + Math.min(60, Math.round(ownBest.cnt * 4)) + " cards here qualify.";
  if (ownBest && w.own > 0.15 && ownBest.n.kind === "target") return "Goes on one of your creatures (" + effectPhrase(ownBest.n.u) + "); the deck has plenty to put it on.";
  if (ownBest && w.own > 0.15 && ownBest.n.kind === "cost") return "Turns spare bodies into value: it needs something to " + (ownBest.n.cause || "pay with") + ", then " + effectPhrase(ownBest.n.u) + ", and about " + Math.min(60, Math.round(ownBest.cnt * 4)) + " cards here supply that.";
  if (ownBest && w.own > 0.15 && ownBest.n.kind === "gy") return "Brings back the deck's biggest creatures from the graveyard for less than their cost.";
  if (ownBest && w.own > 0.15 && ownBest.n.kind === "mod") return ownBest.n.mode === "scale" ? "Doubles what the rest of the deck makes." : "Makes the deck's triggers happen a second time.";
  if (ownBest && w.own > 0.15) return "Pays off the deck's plan: each time " + VERB_TEXT[ownBest.n.verb === "other" ? "etb" : ownBest.n.verb === "tribe" ? "tribe" : ownBest.n.verb][1] + ", it " + effectPhrase(ownBest.n.u) + ", and about " + Math.min(60, Math.round(ownBest.cnt * 4)) + " cards here make that happen.";
  var top = sc.parts.slice().sort(function (a, b) { return b.v - a.v; })[0];
  if (sc.role === "interaction") return "Answer: " + (top ? top.label : "removal") + " for " + c.mv + " mana, priced against this pool's own creature curve.";
  if (sc.role === "flow") return "Keeps the cards coming: " + (top ? top.label : "card flow") + ", scored " + (sc.q >= 0 ? "+" : "") + sc.q.toFixed(2) + " mana against this pool's prices.";
  if (w.cluster > 0 && cluster && cluster.type === "tribe") return "A " + cluster.name + " for the tribe: " + (top ? top.label : "body") + " for " + c.mv + " mana.";
  return (sc.q >= 0 ? "Above-rate for its cost: " : "Fills the " + c.mv + "-mana slot: ") + (top ? top.label : "body") + " for " + c.mv + " mana is " + (sc.q >= 0 ? "+" : "") + sc.q.toFixed(2) + " mana against this pool's prices.";
}

/* ================================================================== */
/* 17. SANDBOX LIFT FOR THE DECK'S CORE, AND THE 3RD-CARD RULE         */
/* ================================================================== */
// The fast graph picks the deck; the v0.2 sandbox then measures the core.
// marginal3 = Lift(A,B,C) - max(Lift(A,B), Lift(A,C), Lift(B,C)); a 3-card
// Trick is only promoted over the best pair when marginal3 > 0.25 mana.
var SANDBOX_CURS = { token: 1, cards: 1, damage: 1, life: 1, counters: 1, pt: 1, removal: 1, protection: 1, evasion: 1, freeSpell: 1,
                     ramp: 1, reanimate: 1, mill: 1, surveil: 1, selfSacrifice: 1, sacrificeOwn: 1, mana: 1, info: 1, attach: 1 };   // v0.6.1 (3): attach   // v0.3.1 additions on the second line
function sandboxItemOk(d) {
  var dl = d.delta;
  if (!dl) return true;
  if (!SANDBOX_CURS[dl.cur] || dl.gift) return false;
  if (dl.cur === "counters" && dl.on === "team") return false;
  if (dl.cur === "pt" && dl.on !== "target" && dl.on !== "self") return false;
  if (dl.cur === "ramp" && !d.emits) return false;
  return true;
}
function sandboxCard(c) {
  var ab = [], dropped = 0;
  c.ab.forEach(function (a) {
    var ok = (a.kind === "trigger" || a.kind === "spell" || a.kind === "replacement" || a.kind === "modifier" || a.kind === "activated") && !a.zone && !a.level && !a.loyalty &&
             !costItems(a).some(function (x) { return x.demand && x.demand.zone === GY; });
    var gearStatic = a.kind === "static" && (c.sub.indexOf("Equipment") >= 0 || !!c.enchant) && (a.do || []).some(function (d) { return d.delta && d.delta.cur === "pt" && d.delta.on === "attached"; });   // v0.6.1 (3): keep "equipped creature gets ..."
    if (gearStatic) { var cp = {}, kk; for (kk in a) cp[kk] = a[kk]; cp.do = a.do.filter(function (d) { return d.delta && ((d.delta.cur === "pt" && d.delta.on === "attached") || d.delta.cur === "grant"); }); cp.attached = true; ab.push(cp); return; }
    if (!ok) { dropped++; return; }
    var items = (a.do || []).filter(sandboxItemOk);
    if ((a.do || []).length && !items.length) { dropped++; return; }
    var copy = {}, k; for (k in a) copy[k] = a[k];
    if (a.do) copy.do = items;
    ab.push(copy);
  });
  if (!ab.length && !isPermanentCard(c)) ab = [{ id: "spell", kind: "spell", do: [] }];   // a spell the sandbox cannot execute is cast and does nothing
  if (!isPermanentCard(c) && ab[0].kind !== "spell") ab.unshift({ id: "spell", kind: "spell", do: [] });
  return { name: c.name, set: c.sets[0], cost: c.cost, mv: c.mv, types: c.types, sub: c.sub, pt: c.pt, kw: c.kw, ab: ab, dropped: dropped };
}
var MARGINAL3_MIN = 0.25;
function coreLift(cards, ctx) {
  var reg = {}, out = { pairs: [], triple: null, errors: [], dropped: {} };
  cards.forEach(function (c) { reg[c.name] = sandboxCard(c); out.dropped[c.name] = reg[c.name].dropped; });
  function lift(names) {
    try {
      var on = bestRun(names, { reg: reg, prices: ctx.P }), off = simulate(names, { reg: reg, prices: ctx.P, isolate: true });
      return { cards: names, lift: on.out - off.out, kt: on.kt, ktOff: off.kt };
    } catch (e) { out.errors.push(names.join(" + ") + ": " + e.message); return null; }
  }
  var i, j, best = 0;
  for (i = 0; i < cards.length; i++) for (j = i + 1; j < cards.length; j++) { var r = lift([cards[i].name, cards[j].name]); if (r) { out.pairs.push(r); best = Math.max(best, r.lift); } }
  if (cards.length >= 3) {
    var t = lift(cards.slice(0, 3).map(function (c) { return c.name; }));
    if (t) { t.marginal3 = t.lift - best; t.promote = t.marginal3 > MARGINAL3_MIN; out.triple = t; }
  }
  out.bestPair = out.pairs.slice().sort(function (a, b) { return b.lift - a.lift; })[0] || null;
  return out;
}
// marginal3 on the 30 hand-compiled cards of v0.2 (uses the v0.2 lift table)
function marginal3Table(lift) {
  return lift.triples.map(function (t) {
    return { cards: t.cards, lift: t.lift, marginal3: t.overBestPair, promote: t.overBestPair > MARGINAL3_MIN };
  });
}

/* ================================================================== */
/* 18. MILESTONE 3 VALIDATION RUN                                      */
/* ================================================================== */
// runMilestone3(cardValues, abilityValues, now) -> text of milestone3_results.txt
// cardValues    = Standard_Cards tab as rows (header first)
// abilityValues = Card_Abilities tab as rows (header first)
/* v0.4 unifier tests: keyword qualifiers */
(function () {
  var hawk = { card: "Healer's Hawk", types: ["creature"], sub: ["Bird"], token: false, ctrl: "you", power: 1, toughness: 1, mv: 1, kw: ["flying", "lifelink"] };
  var bear = { card: "Shell Bear", types: ["creature"], sub: ["Bear"], token: false, ctrl: "you", power: 2, toughness: 2, mv: 2, kw: [] };
  var mystery = { card: "?", types: ["creature"], sub: "?", token: "?", ctrl: "you", kw: "?" };
  var flierEnters = move("any", BF, { types: ["creature"], ctrl: "you", other: true, kw: ["flying"] });
  var flierCast = move("any", STACK, { types: ["creature"], kw: ["flying"] }, "cast", { by: "you" });
  function enters(o) { return move(STACK, BF, o, "cast"); }
  TESTS.push(
    ["K1", "A flying creature entering triggers 'another creature you control with flying enters'", "match", function () { return fit(flierEnters, enters(hawk), { owner: "Momo, Friendly Flier" }); }],
    ["K2", "A ground creature is a near-miss on the keyword", "near:obj.kw", function () { return fit(flierEnters, enters(bear), { owner: "Momo, Friendly Flier" }); }],
    ["K3", "Unknown keywords stay conditional", "cond", function () { return fit(flierEnters, enters(mystery), { owner: "Momo, Friendly Flier" }); }],
    ["K4", "A keyword demand is not met by the wrong keyword", "near:obj.kw", function () { return fitDemand({ zone: BF, n: 1, obj: { types: ["creature"], ctrl: "you", kw: ["deathtouch"] } }, { zone: BF, obj: hawk }, { owner: "x" }); }],
    ["K5", "Casting a creature spell with flying matches a flying-spell cost reducer", "match", function () { return fit(flierCast, move(HAND, STACK, hawk, "cast", { by: "you" }), { owner: "Momo, Friendly Flier" }); }],
    ["K6", "Card type still decides first: a land never matches a flying-creature pattern", "no", function () { return fit(flierEnters, move(HAND, BF, { card: "Forest", types: ["land"], sub: ["Forest"], token: false, ctrl: "you", kw: [] }, "play"), { owner: "Momo, Friendly Flier" }); }],
    ["K7", "notKw: 'without flying' rejects a flier as a near-miss", "near:obj.kw", function () { return fitDemand({ zone: BF, n: 1, obj: { types: ["creature"], notKw: ["flying"] } }, { zone: BF, obj: hawk }, { owner: "x" }); }],
    ["K8", "Two keywords both required", "near:obj.kw", function () { return fit(move("any", BF, { types: ["creature"], kw: ["flying", "haste"] }), enters(hawk), { owner: "x" }); }]
  );
})();
/* v0.5 unifier tests: zone transitions from anywhere, mana taps, card-type reanimation */
(function () {
  var permToGy = move("any", GY, { types: PERMANENT_TYPES, token: false, ctrl: "you" });
  var bear = { card: "Shell Bear", types: ["creature"], sub: ["Bear"], token: false, ctrl: "you", power: 2, toughness: 2, mv: 2, kw: [] };
  var forest = { card: "Forest", types: ["land"], sub: ["Forest"], token: false, ctrl: "you", kw: [] };
  var relic = { card: "Relic", types: ["artifact"], sub: [], token: false, ctrl: "you", kw: [] };
  var bolt = { card: "Bolt", types: ["instant"], sub: [], token: false, ctrl: "you", kw: [] };
  var treasure = token("Treasure token", ["artifact"], ["Treasure"], "you");
  var unknownCard = { card: "?", types: "?", sub: "?", token: false, ctrl: "you" };
  var elf = { card: "Mana Elf", types: ["creature"], sub: ["Elf"], token: false, ctrl: "you", power: 1, toughness: 1, mv: 1, kw: [] };
  var bentLand = { card: "Earthbent land", types: ["land", "creature"], sub: [], token: false, ctrl: "you", power: 1, toughness: 1, mv: 0, kw: ["haste"] };
  var tapForMana = { e: "tap", obj: { types: ["creature"], ctrl: "you" }, forMana: true };
  var wake = { zone: GY, n: 1, obj: { types: ["artifact", "enchantment"], notSub: ["Aura"], token: false, ctrl: "you" } };
  TESTS.push(
    ["Z1", "Discarding a creature card is 'a permanent card put into your graveyard from anywhere'", "match", function () { return fit(permToGy, move(HAND, GY, bear, "discard", { by: "you", cost: true }), { owner: "x" }); }],
    ["Z2", "Milling a land card unifies with the same listener", "match", function () { return fit(permToGy, move(LIB, GY, forest, "mill"), { owner: "x" }); }],
    ["Z3", "Sacrificing a nontoken artifact unifies with it too", "match", function () { return fit(permToGy, move(BF, GY, relic, "sacrifice", { cost: true }), { owner: "x" }); }],
    ["Z4", "A token going to the graveyard is a near-miss: a token is not a card", "near:obj.token", function () { return fit(permToGy, move(BF, GY, treasure, "sacrifice"), { owner: "x" }); }],
    ["Z5", "Discarding an instant never matches: not a permanent card", "no", function () { return fit(permToGy, move(HAND, GY, bolt, "discard", { by: "you" }), { owner: "x" }); }],
    ["Z6", "Discarding an unnamed card stays conditional on its type", "cond", function () { return fit(permToGy, move(HAND, GY, unknownCard, "discard", { by: "you" }), { owner: "x" }); }],
    ["Z7", "A creature tapped for mana triggers 'whenever you tap a creature for mana'", "match", function () { return fit(tapForMana, { e: "tap", obj: elf, forMana: true }, { owner: "x" }); }],
    ["Z8", "A land that became a creature and is tapped for mana matches as well", "match", function () { return fit(tapForMana, { e: "tap", obj: bentLand, forMana: true }, { owner: "x" }); }],
    ["Z9", "A plain land tapped for mana does not", "no", function () { return fit(tapForMana, { e: "tap", obj: forest, forMana: true }, { owner: "x" }); }],
    ["Z10", "A creature tapped to pay a cost is not known to be a mana tap", "cond", function () { return fit(tapForMana, { e: "tap", obj: elf, cost: true }, { owner: "x" }); }],
    ["Z11", "A noncreature enchantment card is a legal target for 'artifact or non-Aura enchantment card' reanimation", "match", function () { return fitDemand(wake, { zone: GY, obj: { card: "Big Enchantment", types: ["enchantment"], sub: [], token: false, ctrl: "you", mv: 10 } }, { owner: "x" }); }],
    ["Z12", "An Aura card is not", "no", function () { return fitDemand(wake, { zone: GY, obj: { card: "Some Aura", types: ["enchantment"], sub: ["Aura"], token: false, ctrl: "you", mv: 2 } }, { owner: "x" }); }]
  );
})();

function f2(x) { return (x >= 0 ? "+" : "") + x.toFixed(2); }
function pad(s, n) { s = String(s); while (s.length < n) s += " "; return s; }
function median(a) { var b = a.slice().sort(function (x, y) { return x - y; }); return b[Math.floor(b.length / 2)]; }
var PRICE_ROWS = [["draw", "draw a card"], ["faceDamage", "1 damage to the opponent"], ["destroy", "destroy a permanent"], ["exile", "exile a permanent"], ["burnCreature", "1 damage to a creature"],
  ["sweeper", "sweep the board"], ["counter", "counter a spell"], ["counterNarrow", "counter (restricted)"], ["bounce", "bounce"], ["fight", "fight / bite"], ["edict", "edict"],
  ["oppDiscard", "opponent discards a card"], ["life", "gain 1 life (capped)"], ["scry", "scry 1"], ["surveil", "surveil 1"], ["mill", "mill 1 (self)"],
  ["tokenBody", "token, per point of P+T"], ["treasure", "Treasure"], ["clue", "Clue"], ["food", "Food"], ["map", "Map"], ["lander", "Lander"],
  ["plusCounter", "+1/+1 counter"], ["pump", "+1 stat until end of turn"], ["reanimate", "reanimate"], ["ramp", "ramp / mana"]];
function priceTable(ctx, label, refitMs) {
  var L = [], W = ctx.w;
  L.push(label + ": " + ctx.cards.length + " cards, " + ctx.n + " fully compiled nonland cards in the fit");
  L.push("  R2 all " + ctx.r2.toFixed(3) + " | creatures n=" + ctx.r2Creatures.n + " R2 " + ctx.r2Creatures.r2.toFixed(3) + " rmse " + ctx.r2Creatures.rmse.toFixed(2) +
         " | instants+sorceries n=" + ctx.r2Spells.n + " R2 vs mean " + ctx.r2Spells.r2.toFixed(3) + ", R2 through origin " + ctx.r2Spells.r2origin.toFixed(3) + ", rmse " + ctx.r2Spells.rmse.toFixed(2));
  L.push("  price refit " + refitMs + " | creature base " + W[FI.b_creature].toFixed(2) + ", other-permanent base " + W[FI.b_perm].toFixed(2) + ", rare " + f2(W[FI.rare]) + ", mythic " + f2(W[FI.mythic]));
  L.push("  body: power " + W[FI.power].toFixed(3) + ", toughness " + W[FI.toughness].toFixed(3) + ", " + ["flying", "double strike", "prowess", "ward", "haste", "deathtouch", "lifelink", "reach", "trample", "vigilance", "defender"].map(function (k) { return k + " " + W[FI["kw_" + k]].toFixed(2); }).join(", "));
  L.push("  repeatable text: self-sufficient triggers charged at " + W[FI.recur].toFixed(2) + " of face value, triggers that need other cards " + W[FI.recurDep].toFixed(2) + ", activated " + W[FI.act].toFixed(2) + ", static line " + W[FI.nStatic].toFixed(2));
  L.push("  " + pad("effect", 28) + pad("as a spell (all-in)", 24) + "as a rider on a permanent");
  PRICE_ROWS.forEach(function (r) {
    L.push("  " + pad(r[1], 28) + pad(W[FI["s_" + r[0]]].toFixed(2) + " (n=" + ctx.support["s_" + r[0]] + ")", 24) + W[FI[r[0]]].toFixed(2) + " (n=" + ctx.support[r[0]] + ")");
  });
  L.push("  raw fitted life rate before the cap: spell " + ctx.rawLife.spell.toFixed(2) + ", rider " + ctx.rawLife.rider.toFixed(2));
  L.push("  median body by mana value 1-6: " + [1, 2, 3, 4, 5, 6].map(function (m) { return ctx.bodyCurve[m].p50.join("/"); }).join(", ") + " | 75th percentile: " + [1, 2, 3, 4, 5, 6].map(function (m) { return ctx.bodyCurve[m].p75.join("/"); }).join(", "));
  L.push("  derived: T_baseline_clock " + ctx.clock.toFixed(2) + " turns | expectedActiveTurns(mv=2) " + ctx.activeTurns2.toFixed(3) + " | v_combat_dmg = w_power / that = " + ctx.vCombat.toFixed(3) +
         " | v_turn = 20 / clock x w_direct_damage = " + ctx.vTurn.toFixed(2));
  return L;
}
function deckReport(title, how, D, lib) {
  var L = [], t = D.timing, W = D.ctx.w;
  L.push(""); L.push("-".repeat(100)); L.push(title); L.push(how); L.push("-".repeat(100));
  L.push("Time: " + t.totalMs.toFixed(0) + " ms total (prices " + t.refitMs.toFixed(2) + " ms, sub-pool setup " + t.contextMs.toFixed(0) + ", scoring " + t.scoreMs.toFixed(0) + ", tribes+tricks " + t.discoverMs.toFixed(0) + ", assembly " + t.assembleMs.toFixed(0) + ", lands " + t.landsMs.toFixed(1) + ")  target < 2000 ms: " + (t.totalMs < 2000 ? "PASS" : "FAIL"));
  L.push("Pool after filters: " + D.poolSize + " cards, " + D.candidates + " candidates in " + (D.colors.join("") || "colourless") + " | intensity " + D.intensity + " | prices fitted on " + D.ctx.n + " cards, R2 " + D.ctx.r2.toFixed(3));
  L.push("Learned sub-pool prices: power " + W[FI.power].toFixed(2) + ", toughness " + W[FI.toughness].toFixed(2) + ", flying " + W[FI.kw_flying].toFixed(2) + ", card " + W[FI.s_draw].toFixed(2) + ", damage " + W[FI.s_faceDamage].toFixed(2) + ", destroy " + W[FI.s_destroy].toFixed(2) +
         ", counter " + W[FI.s_counter].toFixed(2) + ", sweeper " + W[FI.s_sweeper].toFixed(2) + ", +1/+1 counter " + W[FI.s_plusCounter].toFixed(2) + " | clock " + D.ctx.clock.toFixed(2) + ", v_turn " + D.ctx.vTurn.toFixed(2) + ", v_combat_dmg " + D.ctx.vCombat.toFixed(3));
  L.push("Tribes offered: " + (D.found.tribes.map(function (T) { return T.name + " (" + T.members.length + " members, " + T.payoffs.length + " payoffs, hero " + T.hero.name + ")"; }).join("; ") || "none with 8+ members and 2+ payoffs"));
  L.push("Tricks offered:");
  D.found.tricks.forEach(function (V) { L.push("  - " + V.title + (V.generic ? " [generic: most cards feed it]" : "") + ": " + V.plain + " Hero: " + V.hero.name + " (" + V.payoffs.length + " payoffs, " + V.enablers + " feeders)"); });
  if (D.found.playstyles && D.found.playstyles.length) { L.push("Keyword playstyles offered:"); D.found.playstyles.forEach(function (P) { L.push("  - " + P.title + ": " + P.payoffs.length + " hosts, " + P.partners.length + " partners (" + P.partnerType + "). Top coalition: " + P.hero.name + " + " + (P.partner ? P.partner.name : "?") + (P.coalition ? ", graph lift " + f2(P.coalition.lift) + ", sandbox " + f2(P.coalition.sandbox || 0) : "")); }); }
  L.push("Coalition: " + (D.partner ? D.hero.name + " + " + D.partner.name + " locked in as co-seeds" + (D.simLift[D.partner.name] !== undefined ? " (sandbox pair lift " + f2(D.simLift[D.partner.name]) + ")" : "") : "no partner cleared the " + PARTNER_MIN + " lift bar; hero only"));
  if (D.cluster && D.cluster.type === "playstyle") { var ST = PLAYSTYLES[D.cluster.key], hc = 0, pc = 0; D.deck.forEach(function (d) { var F = d.card.prep.flags || {}; if (ST.host(F, d.card)) hc += d.copies; else if (ST.partner(F, d.card)) pc += d.copies; }); L.push("Playstyle mix in the deck: " + hc + " host cards, " + pc + " partner cards (" + ST.partnerType + ")."); }
  L.push("Built around: " + (D.hero ? D.hero.name : "nothing") + (D.cluster ? " | cluster: " + (D.cluster.title || D.cluster.name + " tribe") : " | seed card"));
  L.push("");
  L.push("Main deck, " + D.count + " spells + " + (60 - D.count) + " lands  | engine/threats " + (D.roles.threat + D.roles.trick) + ", interaction " + D.roles.interaction + ", card flow " + D.roles.flow + " | curve 1/2/3/4/5+: " + [1, 2, 3, 4, 5].map(function (b) { return D.curve[b]; }).join("/"));
  D.deck.forEach(function (d) {
    L.push("  " + d.copies + "x " + pad(d.card.name + " " + d.card.cost, 46) + " quality " + f2(d.card.score.q) + (d.why.seed ? "" : ", lift " + f2((d.why.own || 0) + (d.why.give || 0))) + (d.card.opaqueCount ? " [" + d.card.opaqueCount + " ability unread]" : ""));
    L.push("       " + d.blurb + (d.sweeperInDeck !== undefined ? " Scored inside this deck (your own early creatures and death triggers counted): " + f2(d.sweeperInDeck) + "." : ""));
  });
  D.lands.forEach(function (l) { L.push("  " + l.copies + "x " + pad(l.basic || l.card.name, 46) + " " + l.why); });
  L.push("  Coloured sources: " + Object.keys(D.sources).map(function (x) { return x + " " + D.sources[x]; }).join(", ") + " for pips " + Object.keys(D.sources).map(function (x) { return x + " " + D.pips[x]; }).join(", "));
  // sandbox on the core
  // v0.3.1: the core is the hero plus the two deck cards with the highest measured sandbox lift beside it
  var heroCard = D.deck[0].card, measured = D.deck.slice(1).map(function (d) { var r = coreLift([heroCard, d.card], D.ctx); return { card: d.card, lift: r.pairs[0] ? r.pairs[0].lift : 0, graph: (d.why.own || 0) + (d.why.give || 0) }; });
  measured.sort(function (a, b) { return b.lift - a.lift || b.graph - a.graph; });
  var core = [heroCard].concat(measured.slice(0, 2).map(function (m) { return m.card; }));
  L.push("Sandbox lift of each deck card beside the hero: " + measured.filter(function (m) { return Math.abs(m.lift) > 0.005; }).map(function (m) { return m.card.name + " " + f2(m.lift); }).join(", ") + (measured.some(function (m) { return Math.abs(m.lift) > 0.005; }) ? "" : "none above zero"));
  if (core.length >= 2) {
    var cl = coreLift(core, D.ctx);
    L.push("Sandbox check on the core (" + core.map(function (c) { return c.name; }).join(" + ") + "):");
    cl.pairs.forEach(function (p) { L.push("  Lift(" + p.cards.join(" + ") + ") = " + f2(p.lift)); });
    if (cl.triple) L.push("  Lift(all three) = " + f2(cl.triple.lift) + " | marginal3 = " + f2(cl.triple.marginal3) + " -> " + (cl.triple.promote ? "3-card Trick (above 0.25)" : "stays a 2-card Trick (not above 0.25)"));
    var dropped = Object.keys(cl.dropped).filter(function (k) { return cl.dropped[k] > 0; });
    if (dropped.length) L.push("  Not simulated: " + dropped.map(function (k) { return cl.dropped[k] + (cl.dropped[k] > 1 ? " abilities of " : " ability of ") + k; }).join(", ") + " (effects the sandbox cannot execute yet).");
    cl.errors.forEach(function (e) { L.push("  Sandbox error: " + e); });
  }
  var t0m = Date.now ? null : null, mt = (typeof performance !== "undefined" ? performance.now() : Date.now()), M = matchupCheck(D); mt = (typeof performance !== "undefined" ? performance.now() : Date.now()) - mt;
  L.push("Matchup & blowout check (" + mt.toFixed(2) + " ms): " + M.text + (M.swap ? " Suggested swap: " + M.swap.text : ""));
  L.push("  regret by profile: " + M.profiles.map(function (p) { return p.name + " " + p.regret.toFixed(2); }).join(" | "));
  L.push(D.traps.length ? "Trap warnings:" : "Trap warnings: none found (no card in this pool misses the seed's conditions by exactly one qualifier).");
  D.traps.forEach(function (x) { L.push("  - " + x.text); });
  D.warnings.forEach(function (w) { L.push("  Note: " + w); });
  return L;
}

function runMilestone5(cardValues, abilityValues, now) {
  now = now || function () { return Date.now(); };
  var L = [], t0 = now();
  L.push("EVENT LEDGER  -  MILESTONE 5 (spec v0.4)  -  validation run");
  L.push("Inputs: Standard_Cards (" + (cardValues.length - 1) + " rows) and Card_Abilities (" + (abilityValues.length - 1) + " rows). USD and Popularity Rank are never read for scoring.");
  // ---- 0. regression on the 30 hand-compiled cards
  var tr = runTests(), g = buildGraph(), found = 0;
  GRAPH_EXPECT.forEach(function (x) { if (hasEdge(g, x[0], x[1], x[2], x[3])) found++; });
  L.push(""); L.push("0. REGRESSION (30 hand-compiled cards from v0.2)");
  L.push("  unifier tests " + tr.pass + " of " + tr.total + " | graph " + g.edges.length + " edges, " + found + " of " + GRAPH_EXPECT.length + " expected edges found");
  // ---- 1. compilePool
  var R = compilePool(cardValues, abilityValues, now), st = R.stats, lib = { pool: R.pool };
  L.push(""); L.push("1. compilePool()");
  L.push("  cards " + st.cards + " | abilities " + st.abilities + " | fully compiled " + st.compiled + " (" + (100 * st.compiled / st.abilities).toFixed(1) + "%) | opaque fallback " + st.opaque + " (" + (100 * st.opaque / st.abilities).toFixed(1) + "%)");
  L.push("  cards with every ability compiled: " + st.cardsFullyCompiled + " of " + st.cards + " (" + (100 * st.cardsFullyCompiled / st.cards).toFixed(1) + "%)");
  L.push("  compiled JSON " + (st.jsonBytes / 1048576).toFixed(2) + " MB | compile time " + st.ms.toFixed(0) + " ms");
  L.push("  by kind: " + Object.keys(st.byKind).map(function (k) { return k + " " + st.byKind[k].compiled + "/" + st.byKind[k].n; }).join(", "));
  L.push("  top reasons for the opaque fallback: " + Object.keys(st.unhandled).sort(function (a, b) { return st.unhandled[b] - st.unhandled[a]; }).slice(0, 14).map(function (k) { return k + " " + st.unhandled[k]; }).join(", "));
  // ---- 2. prices
  lib.full = preparePool(R.pool, now);
  function sub(filter) { var cards = R.pool.filter(function (c) { return passesFilter(c, filter); }), times = [], ctx, i; for (i = 0; i < 21; i++) { ctx = fitContext(cards, lib.full, now); times.push(ctx.fitMs); } ctx.first = times[0]; ctx.med = median(times); return ctx; }
  var cu = sub({ rarity: ["common", "uncommon"] }), two = sub({ sets: ["BLB", "WOE"] });
  L.push(""); L.push("2. fitPrices() on the compiled pool (mana value ~ body + effects; ridge; sub-pools shrink toward the full-pool prices)");
  L = L.concat(priceTable(lib.full, "FULL POOL", lib.full.fitMs.toFixed(1) + " ms (two passes, builds the cached feature rows)"));
  L.push("");
  L = L.concat(priceTable(cu, "COMMONS & UNCOMMONS ONLY", "median " + cu.med.toFixed(2) + " ms over 21 runs (first run " + cu.first.toFixed(2) + " ms)  target < 2 ms: " + (cu.med < 2 ? "PASS" : "FAIL")));
  L.push("");
  L = L.concat(priceTable(two, "2-SET SUB-POOL (BLB + WOE)", "median " + two.med.toFixed(2) + " ms over 21 runs (first run " + two.first.toFixed(2) + " ms)  target < 2 ms: " + (two.med < 2 ? "PASS" : "FAIL")));
  // ---- 3. Part A
  L.push(""); L.push("3. PART A");
  L.push("  A1 marginal 3rd-card lift on the 30 hand-compiled cards (prices: v0.2 snapshot, v_turn and v_combat_dmg now derived)");
  var lift = measureLift(g), m3 = marginal3Table(lift).sort(function (a, b) { return b.marginal3 - a.marginal3; });
  L.push("    " + lift.pairs.length + " pairs, " + lift.triples.length + " triples; " + m3.filter(function (x) { return x.promote; }).length + " triples pass marginal3 > " + MARGINAL3_MIN);
  m3.slice(0, 6).forEach(function (x) { L.push("    " + pad(x.cards.join(" + "), 74) + " lift " + f2(x.lift) + "  marginal3 " + f2(x.marginal3) + "  " + (x.promote ? "PROMOTE to 3-card Trick" : "keep the pair")); });
  ["Mossborn Hydra + Traveling Chocobo", "Ajani's Pridemate + Healer's Hawk", "Infestation Sage + Vampire Gourmand"].forEach(function (k) { var r = lift.pairs.filter(function (p) { return p.cards.slice().sort().join(" + ") === k.split(" + ").sort().join(" + "); })[0]; if (r) L.push("    pair " + pad(k, 44) + " lift " + f2(r.lift)); });
  L.push("  A2 pool-derived constants (v0.2 snapshot prices): clock " + PRICE.clock.toFixed(2) + ", v_turn " + turnValue(PRICE, SIM.turns).toFixed(2) + " (was fixed 1.5), v_combat_dmg " + combatPrice(PRICE, SIM.discount, SIM.turns).toFixed(3) + " (was fixed 0.117). Sub-pool values are in section 2.");
  L.push("  A4 calibrations, solo quality at full-pool prices (v0.2 figure in brackets)");
  var byName = {}; R.pool.forEach(function (c) { byName[c.name] = c; });
  [["Day of Judgment", "+6.00", "a"], ["Get Lost", "+0.67", "b"], ["Giant Growth", "-0.72", "c"], ["Snakeskin Veil", "n/a", "c"], ["Zombify", "-4.00", "d"], ["Doubling Season", "-5.00", "d"]].forEach(function (x) {
    var c = byName[x[0]]; if (!c) { L.push("    (" + x[2] + ") " + x[0] + ": not in the sheet"); return; }
    var s = scoreCard(c, lib.full);
    L.push("    (" + x[2] + ") " + pad(x[0], 18) + f2(s.q) + " [" + x[1] + "]  " + s.parts.map(function (p) { return p.label + " " + f2(p.v); }).join("; ") + (s.notes.length ? "  (" + s.notes.join("; ") + ")" : ""));
  });
  var zb = byName["Zombify"], ds = byName["Doubling Season"];
  if (zb) { var zn = prepCard(zb, lib.full).needs[0], zs = scoreCard(zb, lib.full).q; if (zn) L.push("    (d) Zombify inside a deck: 4 big creatures + 4 graveyard fillers " + f2(zs + needValue(zn, 1, 1)) + "; 12 + 8 " + f2(zs + needValue(zn, 3, 2)) + "; 16 + 16 " + f2(zs + needValue(zn, 4, 4))); }
  if (ds) { var dn = prepCard(ds, lib.full).needs, dq = scoreCard(ds, lib.full).q; if (dn.length) L.push("    (d) Doubling Season inside a deck: 4 token/counter makers " + f2(dq + dn.reduce(function (a, n) { return a + needValue(n, 1, 0); }, 0)) + "; 12 makers " + f2(dq + dn.reduce(function (a, n) { return a + needValue(n, 3, 0); }, 0)) + "; 20 makers " + f2(dq + dn.reduce(function (a, n) { return a + needValue(n, 5, 0); }, 0))); }
  L.push("  Part B checks: solo quality of the cards named in the audit (Milestone 3 figure in brackets)");
  [["Skyskipper Duo", "+3.81"], ["Faller's Faithful", "+4.08"], ["Assassin's Trophy", "+2.56"], ["Greed's Gambit", "+2.47"], ["Sleep-Cursed Faerie", "+1.58"], ["Seam Rip", "+5.18"], ["H.E.R.B.I.E. Scout Unit", "-0.84"], ["Frolicking Familiar // Blow Off Steam", "n/a"]].forEach(function (x) {
    var c = byName[x[0]]; if (!c) return;
    var s = scoreCard(c, lib.full), needs = prepCard(c, lib.full).needs.map(function (n) { return n.kind + ":" + n.verb; });
    L.push("    " + pad(x[0], 38) + f2(s.q) + " [" + x[1] + "] " + s.role + "  " + s.parts.map(function (p) { return p.label + " " + f2(p.v); }).join("; ") + (needs.length ? "  needs: " + needs.join(", ") : "  needs: none"));
  });
  L.push("  Token rules prior applied (full pool): " + (lib.full.tokenPrior.join("; ") || "none"));
  L.push("  Pillar 1: keywords as two-player operators (full pool). Fitted goldfish rate -> credit on a sample creature");
  [["deathtouch", "Hired Poisoner"], ["double strike", "Swiftblade Vindicator"], ["first strike", null], ["trample", null], ["lifelink", "Healer's Hawk"], ["vigilance", null], ["haste", null], ["ward", null], ["flash", null]].forEach(function (x) {
    var c = x[1] && byName[x[1]] ? byName[x[1]] : R.pool.filter(function (k) { return k.pt && !k.starPT && k.kw.length === 1 && k.kw[0] === x[0] && k.mv >= 2 && k.mv <= 4 && k.full; }).sort(function (a, b) { return a.name < b.name ? -1 : 1; })[0];
    if (!c) return;
    var ops = keywordOperators(c, lib.full).filter(function (o) { return o.label.indexOf(x[0]) === 0 || (x[0] === "ward" && /resists/.test(o.label)); }), sc = scoreCard(c, lib.full);
    L.push("    " + pad(x[0], 14) + "fitted " + pad(f2(lib.full.w[FI["kw_" + x[0]]]), 7) + "two-player " + pad(ops.length ? f2(ops[0].v + Math.max(0, lib.full.w[FI["kw_" + x[0]]])) : "(no gain)", 10) + " e.g. " + c.name + " " + c.cost + " " + c.pt.join("/") + " quality " + f2(sc.q));
  });
  var mo = byName["Momo, Friendly Flier"];
  if (mo) { var mp = prepCard(mo, lib.full), ms = scoreCard(mo, lib.full); L.push("  Momo, Friendly Flier: " + (mo.full ? "every ability compiled" : mo.opaqueCount + " ability unread") + "; quality " + f2(ms.q) + "; needs: " + mp.needs.map(function (n) { return n.kind + (n.on && n.on.obj && n.on.obj.kw ? "[" + n.on.obj.kw.join(",") + "]" : n.want ? "[" + n.want + "]" : ""); }).join(", ")); }
  var spellQ = [], creatQ = [];
  R.pool.forEach(function (c) { if (c.types.indexOf("land") >= 0 || c.mv < 1 || c.cost.indexOf("{X}") >= 0) return; var q = scoreCard(c, lib.full).q; if (isSpellCard(c)) spellQ.push(q); else if (c.types.indexOf("creature") >= 0) creatQ.push(q); });
  function pct(a, p) { a = a.slice().sort(function (x, y) { return x - y; }); return a[Math.floor((a.length - 1) * p)]; }
  L.push("  Solo quality, creatures vs instants+sorceries: median " + f2(pct(creatQ, 0.5)) + " vs " + f2(pct(spellQ, 0.5)) + " | 75th percentile " + f2(pct(creatQ, 0.75)) + " vs " + f2(pct(spellQ, 0.75)) + " | 90th " + f2(pct(creatQ, 0.9)) + " vs " + f2(pct(spellQ, 0.9)) + "   (v0.3.1, same measure: median -0.28 vs -1.17, 75th +0.22 vs +0.39, 90th +0.68 vs +1.23)");
  // ---- 4. config hooks
  var mb = bindMoodPacks(R.pool);
  L.push(""); L.push("4. CONFIG HOOKS");
  Object.keys(mb.packs).forEach(function (k) { L.push("  MOOD_PACKS." + pad(k, 16) + " -> " + mb.packs[k].sets.join(", ") + " (" + mb.packs[k].cards + " cards, standardOnly " + mb.packs[k].standardOnly + ")" + (mb.missing[k].length ? "   not in the sheet, dropped: " + mb.missing[k].join(", ") : "")); });
  Object.keys(INTENSITY).forEach(function (k) { var I = INTENSITY[k]; L.push("  intensity " + pad(k, 13) + " lands " + I.lands + ", interaction target " + I.interaction + ", flow " + I.flow + ", curve weight " + I.curveWeight + ", lift weight " + I.liftWeight + ", solo floor " + I.soloFloor + ", cheap-answer bonus " + I.cheapAnswerBonus + ", slow-card penalty " + I.slowPenalty + ", max mana value " + I.maxMv + ", dummies " + (I.dummySet ? I.dummySet.join("+") : "all three") + ", curve 1/2/3/4/5+ " + [1, 2, 3, 4, 5].map(function (b) { return Math.round(I.curve[b] * 100) + "%"; }).join("/")); });
  // ---- 5. the four builds
  L.push(""); L.push("5. FOUR SAMPLE 60-CARD BUILDS");
  var builds = [
    ["BUILD 1  Cozy Fireside (BLB + WOE)", "Colour bubbles U + R -> picked the offered trick \"Spells matter\" -> hero chosen by the engine. No seed. Intensity: cozy.",
      { colors: ["U", "R"], filters: { sets: ["BLB", "WOE"] }, cluster: { type: "trick", key: "spells" }, intensity: "cozy" }],
    ["BUILD 2  Artisan (Commons & Uncommons Only) Rogue Giant-Killer", "No seed and no colours given: the engine picks the colour pair and the trick. Intensity: giant_killer.",
      { filters: { rarity: ["common", "uncommon"] }, intensity: "giant_killer" }],
    ["BUILD 3  Exponential Engine", "Seed: Mossborn Hydra. Full pool. Intensity: balanced.",
      { seed: ["Mossborn Hydra"], intensity: "balanced" }],
    ["BUILD 4  Sacrifice / Graveyard Loop", "Colour bubbles B + G -> trick \"Sacrifice for value\". Full pool. Intensity: balanced.",
      { colors: ["B", "G"], cluster: { type: "trick", key: "sacrifice" }, intensity: "balanced" }]
  ];
  builds.push(
    ["BUILD 5  Keyword playstyle: Flash & Open-Mana Ambush", "Colour bubbles U + B -> playstyle \"Flash & Open-Mana Ambush\". No seed. Full pool. Intensity: balanced.",
      { colors: ["U", "B"], cluster: { type: "playstyle", key: "flash" }, intensity: "balanced" }],
    ["BUILD 6a Creature coalition: Momo, Friendly Flier (Skies)", "Seed: Momo, Friendly Flier, with blue added. Full pool. Intensity: balanced.",
      { seed: ["Momo, Friendly Flier"], colors: ["W", "U"], cluster: { type: "playstyle", key: "skies" }, intensity: "balanced" }],
    ["BUILD 6b Keyword engine: Venom & Bite", "Colour bubbles B + G -> playstyle \"Venom & Bite\". No seed. Full pool. Intensity: balanced.",
      { colors: ["B", "G"], cluster: { type: "playstyle", key: "venom" }, intensity: "balanced" }]);
  var out = [];
  builds.forEach(function (b) { var D = buildLedgerDeck(lib, b[2], now); out.push(D); L = L.concat(deckReport(b[0], b[1], D, lib)); });
  // Chocobo, the other card named for build 3
  var ch = byName["Traveling Chocobo"], hy = byName["Mossborn Hydra"];
  if (ch && hy) {
    var cl = coreLift([hy, ch], lib.full);
    L.push(""); L.push("Build 3 note: Traveling Chocobo " + (out[2].deck.some(function (d) { return d.card === ch; }) ? "was picked." : "was not picked by the fast graph (its lift over the deck, " + "its repeat modifier on Hydra's landfall, did not beat the landfall feeders above).") +
           " Sandbox Lift(Mossborn Hydra + Traveling Chocobo) at full-pool prices = " + (cl.pairs[0] ? f2(cl.pairs[0].lift) : "error") + ".");
  }
  // ---- 6. trap warnings on two more seeds
  L.push(""); L.push("6. TRAP WARNINGS ON TWO MORE SEEDS (same builder)");
  [["Colours W + G, BLB + WOE, cozy, no seed", { colors: ["W", "G"], filters: { sets: ["BLB", "WOE"] }, intensity: "cozy" }],
   ["Seed Mossborn Hydra with black added (colours G + B), full pool", { seed: ["Mossborn Hydra"], colors: ["G", "B"], intensity: "balanced" }]].forEach(function (x) {
    var D = buildLedgerDeck(lib, x[1], now);
    L.push("  " + x[0] + " -> built around " + (D.hero ? D.hero.name : "?") + " in " + D.timing.totalMs.toFixed(0) + " ms");
    if (!D.traps.length) L.push("    none found");
    D.traps.forEach(function (t) { L.push("    - " + t.text); });
  });
  L.push(""); L.push("7. LIMITS OF THIS RUN");
  [ (100 * st.opaque / st.abilities).toFixed(1) + "% of abilities are still opaque. Those that carry trigger, cost or effect atoms now feed the deck graph through light sockets (fixed value 0.6) and are charged 0.15 instead of 0.40; the sockets know that something happens, not how much.",
    "The two-player keyword values are modelling rules evaluated on the pool's dummy boards (one combat or one removal exchange, 0.55 window), not fitted prices. They are added on top of the goldfish regression only where they exceed it. Double strike gains nothing because the regression already prices it at about 1.1.",
    "Keyword needs (open mana, deathtouch + bite, pump on double strike, shields for investments, evasion for saboteurs, haste, tap costs) use fixed strengths between 0.4 and 1.2 mana and saturate; they are not measured by the sandbox, which still plays a one-sided goldfish with no blockers or opposing removal.",
    "Pair-first seeding searches the best " + COALITION_POOL + " partners per hero and verifies only the top pair of each offered cluster in the sandbox; flash and answer pairs always read +0.00 there for the reason above.",
    "The matchup check counts card roles against thresholds taken from the dummy curves; it does not play games. Its swap is the best-quality candidate with the missing property, replacing the lowest-scoring non-seed pick.",
    "Lords are read for subtype and keyword filters; scaling text is read for creatures, artifacts, enchantments, graveyard and power only. Removal conditions other than those listed in v0.3.1 are still unread, so some conditional removal is overrated (for example 1-mana Auras that exile).",
    "Solo quality of compounding engines is still conservative (Mossborn Hydra " + f2(scoreCard(byName["Mossborn Hydra"], lib.full).q) + ").",
    "Not run in Apps Script; the web app was tested in headless Chrome only."
  ].forEach(function (x) { L.push("  - " + x); });
  L.push(""); L.push("Whole run: " + (now() - t0).toFixed(0) + " ms.");
  return { text: L.join("\n"), lib: lib, builds: out, stats: st };
}

/* ================================================================== */
/* SELF-RUN (Node only; in Apps Script call runMilestone3 with the two */
/* tabs' getValues() and write .text wherever you like)                */
/* ================================================================== */
if (typeof module !== "undefined" && module.exports) {
  module.exports = { compilePool: compilePool, preparePool: preparePool, fitContext: fitContext, fitPrices: fitPrices, scoreCard: scoreCard,
                     buildLedgerDeck: buildLedgerDeck, MOOD_PACKS: MOOD_PACKS, bindMoodPacks: bindMoodPacks, INTENSITY: INTENSITY, coreLift: coreLift,
                     runMilestone5: runMilestone5, fit: fit, fitDemand: fitDemand, simulate: simulate, CARDS: CARDS,
                     // v0.5
                     runTests: runTests, TESTS: TESTS, prepCard: prepCard, feeds: feeds, needValue: needValue, pairHandshake: pairHandshake, directedLift: directedLift, graphPairLift: graphPairLift,
                     cheatSources: cheatSources, setEnv: setEnv, sat: sat, handshakeList: handshakeList,
                     ARCHETYPES: ARCHETYPES, discoverArchetypes: discoverArchetypes, archTags: archTags, tribalRecipes: tribalRecipes, warmLibrary: warmLibrary, SOLO_CEILING: SOLO_CEILING, vulnerability: vulnerability, actCeiling: actCeiling, cardFeatureParts: cardFeatureParts, allocateLands: allocateLands, landColors: landColors, landTempo: landTempo,
                     isPermanentCard: isPermanentCard, isSpellCard: isSpellCard, unitsValue: unitsValue, FI: FI, PERM_DENSITY: PERM_DENSITY, HANDSHAKE_TOP: HANDSHAKE_TOP, HANDSHAKE_EXP: HANDSHAKE_EXP, VERSION: "0.6.2-magnets" };
  if (require.main === module && process.argv[2] !== "--lib") {
    var fs = require("fs"), a = process.argv;
    var cardsFile = a[2] || "pool_raw.json", abilFile = a[3] || "abil_raw.json";
    var res = runMilestone5(JSON.parse(fs.readFileSync(cardsFile, "utf8")).values, JSON.parse(fs.readFileSync(abilFile, "utf8")).values, function () { return Number(process.hrtime.bigint()) / 1e6; });
    fs.writeFileSync("milestone5_results.txt", res.text + "\n");
    console.log(res.text);
  }
}
