//# allFunctionsCalledOnLoad
/* =====================================================================
 * BREWER'S CODEX  -  codex_match.js              spec v2.2-codex-bridge-cli
 * The line above this box is for Chrome: it compiles the whole file while
 * the page loads, on a second thread. For everyone else it is a comment.
 *
 * The part of the Codex that a page needs: the slim card directory and
 * the four handshake channels. build_codex_signals.js uses the same file,
 * so the command line and codex.html can never disagree about a partner.
 *
 *   CodexMatch.findCardPartners(card, pool, opts)   partners and near-miss traps for one card
 *   CodexMatch.findLinks(card, pool, opts)          every single link and near miss between one card and a pool (the Sketchpad builds with these)
 *   CodexMatch.unpack(CODEX_MANIFEST)               data/codex_manifest.js -> 5,460 slim records
 *   CodexMatch.pack(codex)                          the other way round, used by the build
 *   CodexMatch.leansOn(card, pins)                  the special kind of card it lives on although no pin brings it, or null (the Sketchpad asks this)
 *
 * Plain JavaScript, no dependencies. Runs in Node, in a page and in Apps Script.
 * Nothing here names a card.
 *
 *    1  findCardPartners(): the four channels
 *    2  near-miss traps
 *    3  the slim manifest
 * ===================================================================== */
(function (root) {
"use strict";

const COLORS = ["W", "U", "B", "R", "G"];
const KEYWORD_COUNTERS = ["flying", "first strike", "double strike", "deathtouch", "haste", "hexproof", "indestructible", "lifelink", "menace", "reach", "trample", "vigilance", "shadow"];
const PIPS = {};
function pipOptions(cost) {                                        // each coloured symbol as the list of colours that can pay for it
  const known = PIPS[cost]; if (known) return known;               // a few hundred different costs serve the whole pool
  const out = PIPS[cost] = []; let m; const re = /\{([^}]+)\}/g;
  while ((m = re.exec(cost || ""))) { const o = m[1].split("/").filter(c => COLORS.indexOf(c) >= 0); if (o.length && m[1].indexOf("P") < 0 && !/^\d/.test(m[1])) out.push(o); }
  return out;
}
function slug(s) { return String(s).toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/['\u2019.,!?"]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, ""); }
function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
function uniq(a) { return a.filter((x, i) => a.indexOf(x) === i); }

/* ================================================================== */
/* 1. findCardPartners(): THE FOUR QUALIFIED HANDSHAKE CHANNELS        */
/* ================================================================== */
// Works on finished records only: the full ones a build makes, or the slim ones unpacked from data/codex_manifest.js.
// As in the v0.6.2 unifier a test has three answers: it fits, it nearly fits (one qualifier is off: shown as a trap), or it does not apply.

const CHANNELS = ["fuel_timing", "bottleneck_rescue", "loophole_key", "shared_fuel_squad"];
const R_RANK = { common: 0, uncommon: 1, rare: 2, mythic: 3 };
// The few answers the matcher needs from printed text and clauses. A slim record brings them along as `facts`, a full record works them out here.
const CAST_MODES = /plot|sneak|web-slinging|evoke/;
// ----- a spell that makes itself cheaper -----
// [how, least]: least is the mana you still pay when the discount is as big as it gets.  each: affinity, "costs {1} less to cast for each ...", and if: "costs {2} less to cast if ..." are no choice
// (rule 601.2f). Bargain and evidence are a choice, and so are convoke and improvise. The mana value stays the printed one in every case (rule 202.3).
function ownDiscount(r) {
  const t = r.oracle || ""; if (!r.cost || t.indexOf("less to cast") < 0 && !/(?:^|\n)(?:Affinity|Convoke|Improvise|Delve)\b/.test(t)) return undefined; const pips = pipOptions(r.cost).length, m = /\bThis spell costs \{(\d+|X)\} less to cast([^.\n]*)/.exec(t);
  if (/(?:^|\n)Affinity for /.test(t) || m && (m[1] === "X" || /^ for each\b/.test(m[2]))) return ["each", pips];
  if (m) return [/\bbargained\b|\bevidence was collected\b/.test(m[2]) ? "choice" : "if", Math.max(pips, r.mv - m[1])]; const k = /(?:^|\n)(Convoke|Improvise|Delve)\b/.exec(t); return k ? [k[1].toLowerCase(), 0] : undefined;
}
const DOUBLE_NOTHING = /^(?:create [^.]*?, a legendary [^.]*tokens?\.?|untap (?:all|each) [^.]*\.?)$/i;
function textFacts(r) {
  if (r.facts) return r.facts;
  const gear = r.sub.indexOf("Equipment") >= 0, modes = r.telemetry.modes || [], f = { acc: r.mv, how: "cast", equipCost: 0, trig: r.clauses.some(c => c.kind === "triggered" && c.worksFrom !== "stack" && !(c.limitsAndTiming && c.limitsAndTiming.oncePerTurn) && !DOUBLE_NOTHING.test(c.effectRightOfColon || "")) };
  if (r.types.indexOf("creature") >= 0) {
    const own = r.clauses.filter(c => c.kind === "triggered" && c.worksFrom === "battlefield" && !c.face && (c.repeat !== "one_shot" && c.repeat !== "static" || /\bdies\b|\bleaves the battlefield\b/.test(c.triggerWhen || "")));
    if (own.some(c => !(c.limitsAndTiming && c.limitsAndTiming.oncePerTurn) && !DOUBLE_NOTHING.test(c.effectRightOfColon || ""))) f.steady = true; else if (own.length) f.capped = true;
  }
  modes.forEach(m => { if (m.label === "warp" && m.mana > 0 && m.mana < r.mv) f.warp = m.mana; if (m.replacesCast && m.mana < f.acc && CAST_MODES.test(m.label)) { f.acc = m.mana; f.how = m.label; } });
  if (gear && !r.clauses.some(c => /^equip/i.test(c.effectRightOfColon) || c.kind === "activated" && /attach/i.test(c.effectRightOfColon)) && !/attach (it|this Equipment) to (up to one )?target creature/.test(r.oracle)) f.stuck = true;   // an Equipment that can never move to another creature
  const kin = gear && /enters,? attach (?:it|this [A-Za-z]+) to target ([A-Z][a-z]+) you control/.exec(r.oracle); if (kin) f.freeFor = kin[1];   // free for a Dwarf, everyone else pays the equip cost
  if (gear && (kin || !/enters,? attach (it|this)/i.test(r.oracle))) f.equipCost = ((modes.find(m => m.label === "equip") || {}).mana - (/costs \{1\} less to activate for each color/.test(r.oracle) ? 1 : 0)) || 0;
  const again = gear && (modes.find(m => m.label === "equip") || {}).mana; if (again) { const e = r.clauses.find(c => /^equip/i.test(c.effectRightOfColon) && (c.costLeftOfColon || {}).mv === again), pips = e ? uniq([].concat.apply([], pipOptions(e.costLeftOfColon.mana || ""))) : []; if (pips.length) f.equipPips = pips.join(""); }
  if (f.equipCost) { f.how = "equip"; f.acc += f.equipCost; } else if (again) f.moves = again;   // the first creature wears it for free, the next one costs this much
  const asks = /as long as you control an? ([A-Z][a-z]+)/.exec(r.oracle || ""); if (asks) f.asksFor = asks[1];
  if (/isn't legendary|not legendary/.test((r.oracle || "") + ((r.back || {}).oracle || ""))) f.freeCopy = true;
  if (/deck can have any number of cards named/.test(r.oracle || "")) f.anyNumber = true;
  if (/[Ww]henever [^.\n]*(?:\bmodified|\bface-down|\bpower|\benchanted)\b[^.\n]* combat damage to/.test((r.oracle || "") + "\n" + ((r.back || {}).oracle || ""))) f.hitsAsk = true;   // it only pays for a modified, a grown or a face-down attacker
  const less = ownDiscount(r); if (less) f.less = less; (r.signals.costReduce || []).forEach(k => { const c = {}; Object.keys(k).forEach(q => { if (q === "per") { c.per = {}; Object.keys(k.per).forEach(p => { if (p !== "each") c.per[p] = k.per[p]; }); } else if (!/^(?:who|what|src|face|when)$/.test(q)) c[q] = k[q]; }); (f[k.who === "self" ? "cut" : "eases"] = f[k.who === "self" ? "cut" : "eases"] || []).push(c); });
  // {2/R} costs one red mana in a red deck (rule 107.4e)
  const own2 = (String(r.cost).match(/\{2\/[WUBRG]\}/g) || []).map(q => q.charAt(3)).join(""); if (own2) (f.cut = f.cut || []).push({ how: "color", n: 1, of: own2 }); if (r.signals.host) f.host = r.signals.host; if (r.signals.ward) f.ward = r.signals.ward; if (r.signals.loyalty) f.loyalty = r.signals.loyalty; if (r.signals.anchors) f.anchors = r.signals.anchors;
  if (/As an additional cost to cast this spell, (?!you may)/.test(r.oracle || "")) f.extra = true;   // its mana value is not the whole price
  const printed = (r.oracle || "").replace(/\([^()]*\)/g, ""), me = shortName(r.name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (/\bput an? \+1\/\+1 counter on target creature that entered (?:the battlefield )?this turn\b/i.test(printed) && r.clauses.some(c => c.kind === "triggered" && /\benters\b/.test(c.triggerWhen || ""))) f.funnel = true;
  const arr = /\bcreature you control(?: with power \d+ or less)? enters, (?:[^.]*?\. (?:If you do, )?)?put (a|two|X|that many) \+1\/\+1 counters? on (?:it|that creature)\b/i.exec(printed); if (arr) f.arrival = { n: arr[1] === "a" ? 1 : arr[1] === "two" ? 2 : "power", pay: /you may pay life/i.test(arr[0]) || undefined };
  const mob = /(?:^|\n)Mobilize (\d+|X)\b/.exec(printed); if (mob) f.mobilize = mob[1] === "X" ? "X" : +mob[1];
  r.clauses.forEach(c => { if (c.kind !== "triggered" || !/combat damage/.test(c.triggerWhen || "")) return; const t = c.triggerWhen, e = c.effectRightOfColon || "", own = new RegExp("^(?:this creature|" + me + "[^,]*?) deals combat damage").test(t);
    if (own && new RegExp("^(?:you may )?(?:sacrifice|exile) (?:this creature|it|him|her|" + me + ")\\b", "i").test(e) || new RegExp("\\b" + me + "'s owner shuffles (?:him|her|it) into|\\bshuffle (?:this creature|" + me + ") into", "i").test(e)) f.oneHit = true; });
  const offs = r.signals.offers, wnts = r.signals.wants;   // the short records carry no ability numbers, so these three point at offers and wants by their place in the list
  offs.forEach((s, i) => { if (!s.gate || !/^it (?:had|was) /.test(s.gate.when || "") || s.src === undefined) return; const c = r.clauses.find(c => c.abIndex === s.src && (c.face || "") === (s.face || "")), who = c && /^(?:an?|another|one or more) (?:[a-z-]+ )*(creature|permanent|artifact)s? you control (leaves the battlefield|dies|is put into a graveyard)/.exec(c.triggerWhen || ""); if (who) (f.itWas = f.itWas || {})[i] = "the " + who[1] + " that " + (who[2] === "dies" ? "died" : "left"); });
  offs.forEach(m => { if (m.kind !== "modal_choice" || !m.singleTarget) return; offs.forEach((s, i) => { if (s === m || s.src !== undefined && (s.face || "") === (m.face || "") && s.src > m.src && s.src <= m.src + (m.modes || 0)) (f.oneTarget = f.oneTarget || []).push(i); }); });
  wnts.forEach((w, j) => { if (w.kind !== "mana_sink" || w.src === undefined) return; const mine = offs.filter(o => o.src === w.src && (o.face || "") === (w.face || "")), pure = mine.length > 0 && mine.every(o => o.kind === "grant" && o.kw === "haste"), lord = offs.some(g => g.kind === "grant" && g.kw === "haste" && !!g.filter && !!g.filter.withCounter) && mine.some(o => o.kind === "counters" && o.counter === "+1/+1"); if (pure || lord) (f.hasteSink = f.hasteSink || []).push(j); });
  // a once-only ability that is no mana sink (its effect is no payoff of its own, or it costs no mana) still has a word and a price
  if (!r.signals.wants.some(w => w.kind === "mana_sink" && w.exhaust)) {
    const c = r.clauses.find(c => c.repeat === "once_ever" && c.limitsAndTiming && c.limitsAndTiming.onceEver); if (c) { const k = c.costLeftOfColon || {}, mv = k.mv || 0; f.once = { exhaust: c.limitsAndTiming.onceEver, amount: mv, generic: Math.max(0, mv - pipOptions(k.mana || "").length) }; }
  }
  return f;
}
// ----- v2.4: what a card pays out, and what for -----
// The slim list notes one letter for each offer: the fuel that sets it off, which only the full record knows (the want in the same line of text). Everything else stands in the offer itself.
// physOf() turns both into one short list per card for the deck math: [on, gives, n, to, more].
// on: the fuel that sets it off (the kind of the want in the same line: land_enters, noncreature_spell, creature_dies ...), or attack, hit, turn (once a turn by itself), etb, dies, use (an activated ability), always, cast, pay (a line of a spree card, with a price of its own).
// gives: counters, power, keywords, tokens, draw, damage, mana, land, answer ... and x2 in front of it when it doubles. to: s itself, a one creature that you choose, t the team.
// more: c mana for one use, o at most once a turn, s starts at this many counters, k keywords, p and t the size of a token, e gone at end of turn, f only this kind, g waits for something, i takes only special ones of its fuel, when the words for that, any a number that the text leaves open, r does not come every turn, l costs that many loyalty counters, j how often this mode is the one you choose, h the land comes from your hand, x only with this many lands, v only from this level of a Class on, or once a Spacecraft is charged, d so many turns after the card (the later chapters of a Saga),
// w what a doubler doubles: a kind of trigger, burn (damage outside of combat), or self (a token that copies itself again). plus and other: one more token, or other ones. army: the counters go on an Army
const FUELS = { land_enters: 1, noncreature_spell: 1, instant_or_sorcery: 1, any_spell: 1, creature_spell: 1, creature_enters: 1, artifact_enters: 1, enchantment_enters: 1, token_enters: 1, tokens_made: 1, creature_dies: 1, creature_died: 1, life_gain: 1, draw: 1, discard_outlet: 1, leaves_graveyard: 1, permanents_to_graveyard: 1, be_tapped: 1, targeted_by_you: 1, exhaust_activation: 1, modal_choice: 1, opponent_life_loss: 1, attackers: 1, connect: 1, small_attackers: 1, library_to_graveyard: 1, scry_or_surveil: 1, bounced_permanent: 1, recursion_enters: 1, counters_placed: 1, subtype_bodies: 1 };
const GIFT = { trample: 1, flying: 1, menace: 1, unblockable: 1, haste: 1, hexproof: 1, indestructible: 1, "double strike": 1, protection: 1, clears_a_blocker: 1, lifelink: 1 };
const ONS = ["", "always", "etb", "cast", "dies", "use", "turn", "attack", "hit", "connect", "sometimes", "late", "pay", "next", "after"].concat(Object.keys(FUELS).filter(k => k !== "connect" && k !== "attackers" && k !== "small_attackers"));
const XS = r => (String(r.cost).match(/\{X\}/g) || []).length, xOf = r => { const k = XS(r); return k ? k > 1 ? 1 : 2 : 3; };   // an X that you pay for is two in these six turns, and one when it costs double. An X that counts something is three
const manaOf = cost => (String(cost).match(/\{[^}]+\}/g) || []).reduce((n, q) => n + (/^\{\d+\}$/.test(q) ? +q.slice(1, -1) : q === "{X}" ? 2 : 1), 0);
function onCodes(r) {                                              // one letter per offer of a full record. A second row says what stands in the way: "?" for "if ...", a digit for "six or more lands", a letter from a to i for "you may pay {1}" to {9}, r for something rare, z for something that does not happen in six turns, A to J for one mode of several, L to T for a price of 1 to 9 on top of something rare, K for only those that entered this turn. A fourth row holds one digit where the number of the offer says too much: an X that is the card's own power, or two cards drawn and one discarded
  if (r.on !== undefined) return r.on; const S = r.signals, lines = {}; (r.clauses || []).forEach(c => { lines[c.abIndex + (c.face || "")] = c; });
  // a mode of "Whenever this creature attacks, choose one" happens when its ability says. Only the two halves of a Siege speak for themselves
  const head = c => { const p = c && c.kind === "mode" && lines[c.modeOf + (c.face || "")]; return p && p.kind !== "static" ? p : c; }, spree = c => c && c.kind === "spell" && /^\+ (?:\{[^}]+\})+ \u2014 /.exec(c.effectRightOfColon || "");
  const chosen = (c, p) => { const t = p.effectRightOfColon || "", m = /\bchoose (?:up to )?(one or both|one or more|one|two|three|four|five|x|that many)\b/i.exec(t), k = r.clauses.filter(q => q.kind === "mode" && q.modeOf === p.abIndex && (q.face || "") === (p.face || "")).length; return Math.min(1, 1.15 * (m ? { one: 1, two: 2, three: 3, four: 4, five: 2 }[m[1].toLowerCase()] || 1.5 : 1) / Math.max(1, k)); };
  // second row: what stands between the trigger and the payoff
  const same = (o, q) => q.src === o.src && (q.face || "") === (o.face || "") && q.kind === o.kind && (q.to || q.on || "") === (o.to || o.on || "") && (q.counter || "") === (o.counter || "") && (q.kw || "") === (o.kw || "");
  const conds = S.offers.map((o, i) => {
    const at = o.src + (o.face || ""), own = o.src === undefined ? null : lines[at], c = head(own), k0 = c && c.costLeftOfColon || {}, w = c ? S.wants.filter(w => w.src !== undefined && (w.src + (w.face || "") === at || w.src + (w.face || "") === c.abIndex + (c.face || ""))) : []; if (!c) return "."; if (/\binstead\b/i.test(own.effectRightOfColon || "") && S.offers.findIndex(q => same(o, q)) < i) return "z"; if (o.conditional && /\b(?:second|third|fourth|fifth) time\b/i.test(own.effectRightOfColon || "")) return "z";
    // the second half of the card: an Adventure, a prepared spell or the other side of a split card has a price of its own. Of two spells on one card you cast one
    const half = o.face === "back" && r.back && r.back.cost && (/Instant|Sorcery/.test(r.back.typeLine || "") || isRoom(r) && o.repeat === "one_shot"), fee2 = half ? Math.max(1, Math.min(9, manaOf(r.back.cost))) : 0; if (half && r.types.some(t => t === "instant" || t === "sorcery")) return "D"; if (half) return String.fromCharCode((/\bother creatures?\b/.test((S.offers.find(q => q.how === "prepared") || {}).pace || "") ? 75 : 96) + fee2);
    if ((o.kind === "free_cast" || o.kind === "cheat_into_play") && !o.mana && !o.act) { const q = S.offers.find(q => q.src === o.src && (q.face || "") === (o.face || "") && (q.mana || q.act) > 0); if (q) return String.fromCharCode(96 + Math.min(9, q.mana || q.act)); }
    if (/\bnamed\b|\bsame name\b/.test(o.amountIs || "")) return "C"; const t = own.conditionIf || c.conditionIf || "", extra = spree(c);
    if (extra) return String.fromCharCode(96 + Math.max(1, Math.min(9, (extra[0].match(/\{[^}]+\}/g) || []).reduce((n, q) => n + (/^\{\d+\}$/.test(q) ? +q.slice(1, -1) : 1), 0))));
    const n = /\byou control (four|five|six|seven|eight|nine|ten) or more lands\b/.exec(t); if (n) return String.fromCharCode(48 + { four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 }[n[1]]);
    const xs = c.kind === "activated" ? (String(k0.mana || k0.text || "").match(/\{X\}/g) || []).length : 0; if (xs && o.mana === undefined) return String.fromCharCode(96 + Math.min(9, 3 * xs + manaOf(String(k0.mana || k0.text).replace(/\{X\}/g, "")))); if (o.delayed) return "?"; if (/^(?:tokens|draw|recursion|earthbend)$/.test(o.kind) && c.kind === "spell" && /\bWhen (?:that|the|it)\b[^.,]*\bdies\b/i.test(own.effectRightOfColon || "")) return "C";   // "When that creature dies this turn, create ...": seldom
    if (c.kind === "activated" && o.repeat === "one_shot" && k0.sacSelf && r.types.indexOf("creature") >= 0) return "F";   // it gives itself up for that, so half of the time it stays a creature
    const crowd = c.kind === "activated" && /\btap (two|three|four|five|six|seven|eight|nine|ten) (?:other )?untapped\b/i.exec(k0.text || ""); if (crowd && !/two|three/i.test(crowd[1])) return "z";
    if (crowd || c.kind === "activated" && o.repeat !== "one_shot" && (k0.sacrifice || k0.discard || /\bremove\b|\bexile\b|\bcollect evidence\b|\breveal\b|\breturn\b/i.test(k0.text || ""))) return "r"; if (w.some(q => q.kind === "any_spell" && Object.keys(q).some(f => SELDOM[f] && q[f] !== undefined) || q.minManaSpent >= 4)) return "r";
    const fee = c.kind === "triggered" && w.find(q => q.kind === "mana_sink" && q.perTrigger); if (fee && fee.amount > 0) return String.fromCharCode(96 + Math.min(9, fee.amount));
    if (/\bcost (?:was|were) paid\b/i.test(t) && !/\badditional cost\b/i.test(t) || /\bkicked\b|\bcast using\b|\bcast from a graveyard\b/i.test(t)) return "C";   // paid for in another way, which is rare in six turns
    if (t && !/^you cast (?:it|him|her|them|this)|^it's your turn|^during your turn$|^this is the first|^you attacked this turn/i.test(t)) return "?"; const does = own.effectRightOfColon || "";
    if (o.kind === "token_multiplier" && o.times === 1 && !o.replaces && !/\bplus (?:an?|one|two) \d+\/\d+\b/i.test(does)) return "z"; if (o.kind === "damage_multiplier" && /\bthat entered this turn\b/i.test(does)) return "C";
    if ((o.to || o.on) === "team" && /\bthat entered (?:the battlefield )?(?:under your control )?this turn\b/i.test(does)) return "K"; if (/\bfor every (?:five|six|seven|eight|nine|ten)\b/i.test(does)) return "?";
    if (o.kind === "recursion" && !o.self && o.to === "battlefield" && !/\bland\b/.test(o.what || "") && !S.offers.some(q => q.kind === "graveyard_fill")) return "?"; const j = c !== own ? chosen(own, c) : 1; return j < 0.95 ? String.fromCharCode(65 + Math.round(10 * j)) : ".";
  }).join("");
  const sizes = S.offers.map(o => { const c = o.src === undefined ? null : lines[o.src + (o.face || "")]; return c ? sizeOf(r, o, c, S) : "."; }).join("");
  // third row: a body that is gone at the end of its first turn (E) or goes back to your hand (H), a planeswalker that fights as a creature on your turn, blockers that have to be big, a creature that is a Saga and leaves with its last chapter (S and the number of chapters)
  const said1 = (r.clauses || []).filter(c => !c.face), traits = (said1.some(c => /\bend step\b/.test(c.triggerWhen || "") && /\breturn (?:this creature|it|him|her) to (?:its|his|her) owner's hand\b/i.test((c.effectRightOfColon || "").replace(/\u2019/g, "'"))) ? "H" : "") + (said1.some(c => /\bend step\b/.test(c.triggerWhen || "") && /^(?:you may )?(?:sacrifice|exile) (?:this creature|it|him|her)\b/i.test(c.effectRightOfColon || "")) ? "E" : "") + (said1.some(c => /\bcan't be blocked by (?:more than one creature|creatures with (?:power|flying|greater|less))|\bcreatures with (?:power|toughness)[^.]* can't block (?:it|this creature)\b/i.test(c.effectRightOfColon || "")) ? "M" : "") + ((r.types.indexOf("creature") < 0 && said1.map(c => /\b(?:he|she|it|they)(?:'s| is|'re| are) an? (\d+)\/(\d+) [^.]*\bcreature\b/.exec((c.effectRightOfColon || "").replace(/\u2019/g, "'"))).filter(Boolean).map(m => "B" + m[1] + "/" + m[2])[0]) || "") + (r.types.indexOf("creature") >= 0 && r.sub.indexOf("Saga") >= 0 ? "S" + Math.min(9, Math.max.apply(null, [2].concat(said1.filter(c => c.kind === "chapter").map(c => Math.max.apply(null, chapters(c)))))) : "");
  const codes = S.offers.map(o => {
    const at = o.src + (o.face || ""), c = head(lines[at]), up = c ? c.abIndex + (c.face || "") : at, w = o.src === undefined || c && c.kind === "activated" || o.repeat === "one_shot" ? null : S.wants.find(w => w.src !== undefined && (w.src + (w.face || "") === at || w.src + (w.face || "") === up) && FUELS[w.kind] && !(w.kind === "counters_placed" && w.on === "itself") && !(w.kind === "subtype_bodies" && !w.onEnter && !w.onCast) && !w.lord), said = String(c && c.triggerWhen || "");
    const first = c && c.kind === "chapter" ? Math.min.apply(null, chapters(c)) : 0;
    const on = spree(c) || o.face === "back" && o.repeat === "one_shot" && r.back && r.back.cost && (/Instant|Sorcery/.test(r.back.typeLine || "") || isRoom(r)) && !r.types.some(t => t === "instant" || t === "sorcery") ? "pay" : isRoom(r) && !o.face && /\byou unlock this door\b/i.test(said) || /\benters and when you sacrifice it\b/i.test(said) ? "etb" : first > 1 ? ["next", "after", "late"][Math.min(first, 4) - 2] : LASTING[o.kind] && !(c && (c.kind === "triggered" || c.kind === "activated")) ? "always" : w ? w.kind === "attackers" || w.kind === "small_attackers" ? "attack" : w.kind === "connect" ? w.self ? "hit" : "connect" : w.kind
      : o.kind === "land_enters" && r.types.indexOf("land") >= 0 || c && c.kind === "activated" ? "use"
      : c && c.kind === "triggered" ? /\battacks?\b/.test(said) ? "attack" : /\bcombat damage to\b/.test(said) ? "hit" : o.repeat === "one_shot" ? /\bdies\b|\bgraveyard from the battlefield\b|\bleaves the battlefield\b/.test(said) ? "dies" : /\benters?\b|\bcast\b/.test(said) || !said ? "etb" : "late" : /\b(?:upkeep|end step|beginning of|main phase|draw step)\b/.test(said) ? "turn" : "sometimes"
      : o.repeat === "static" ? "always" : o.repeat === "once_per_turn" || o.repeat === "repeatable" ? "turn" : r.types.indexOf("instant") >= 0 || r.types.indexOf("sorcery") >= 0 || o.face === "back" ? "cast" : "etb";
    return String.fromCharCode(48 + ONS.indexOf(on));
  }).join(""); const last = /[^.]/.test(sizes) ? sizes : ""; return last ? codes + "|" + conds + "|" + traits + "|" + last : traits ? codes + "|" + conds + "|" + traits : /[^.]/.test(conds) ? codes + "|" + conds : codes;
}
const isRoom = r => r.sub.indexOf("Room") >= 0;                    // the first half opens as you cast it. The second half has a price of its own
const ROMAN = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6 }, chapters = c => { const l = (/\bchapters? ([ivx, ]+)/i.exec(String(c.triggerWhen || "")) || ["", "i"])[1].toLowerCase().split(/[ ,]+/).map(q => ROMAN[q]).filter(Boolean); return l.length ? l : [1]; };
// what the number of an offer comes to, if the text says less than the number does. "Draw three cards, then discard two cards" is one card more in your hand
const WORDS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7 };
function sizeOf(r, o, c, S) {
  const t = String(c.effectRightOfColon || "").toLowerCase().replace(/\u2019/g, "'"), when = String(c.triggerWhen || "").toLowerCase();
  if (o.kind === "draw") {
    if (/\bdiscards? (?:up to (?:one|two|three)|any number of) cards?, then draws? that many cards\b/.test(t)) return "0"; if (/\bdraws? cards equal to the difference\b/.test(t)) return "2";
    const had = typeof o.n === "number" ? o.n : 0; if (!had) return /\bone or more\b/.test(when) && /\bthat many cards\b/.test(t) ? "1" : "."; let back = 0, m;
    if ((m = /\bdraws? [a-z]+ cards?(?:,|\.)? then (?:discard|put) (a|one|two|three) cards?( [^.]*)?/.exec(t))) back = /\bputs?\b/.test(m[0]) && !/\bfrom your hand on (?:top|the bottom)\b/.test(m[0]) ? 0 : WORDS[m[1]] - (/\bunless\b/.test(m[2] || "") ? 1 : 0);
    else if (/\bdiscards? (?:your|their) hand\b/.test(t)) back = 2; else if (/\b(?:discard|exile) a card(?: from your hand)?(?:\. if you do)?, (?:then )?draw\b/.test(t)) back = 1;
    if (c.kind === "spell" && !o.face && /\bas an additional cost to cast this spell, discard (?:a|two) cards?\b/i.test(r.oracle || "")) back += 1;
    return back > 0 ? String(Math.max(0, Math.min(9, had - back))) : ".";
  }
  if (o.kind === "token_multiplier") return o.replaces ? "2" : "."; if (o.n !== "X" && o.p !== "X" && o.power !== "X") return ".";
  const body = r.types.indexOf("creature") >= 0 && c.kind !== "spell", p = +((r.ptEnters || r.pt || [])[0]), own = "(?:this creature|it|he|she|" + String(r.name).split(" // ")[0].split(",")[0].toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + ")";
  if (body && !isNaN(p) && new RegExp("\\b(?:where x is|equal to) (?:its|his|her|" + own + "'s) power\\b").test(t) && !/\btarget creature[^.]*\bits power\b/.test(t)) return String(Math.max(1, Math.min(9, p)));
  if (/\bnumber of (?:shrines|lesson cards|unlocked doors|times|auras|equipment|soul counters|mounts|squirrels|cards you've (?:discarded|drawn))\b|\bnumber of other squirrels\b/.test(t) || /\bone or more cards\b/.test(when) && /\bthat many\b/.test(t)) return "1";
  return /\bnumber of (?:colors|counters|creature cards)\b|\byour speed\b|\bamount of life you gained\b|\bthat much (?:life|damage)\b|\bdiscarded card's mana value\b/.test(t) ? "2" : ".";
}
const LASTING = { damage_multiplier: 1, token_multiplier: 1, counter_multiplier: 1, trigger_multiplier: 1 };   // the build gives these no rhythm of their own: they hold as long as the card is there
const SELDOM = { second: 1, nth: 1, zone: 1, special: 1, opponentsTurn: 1, modal: 1, legend: 1, multicolor: 1, colorless: 1, hasX: 1, minManaSpent: 1, expend: 1, aimsAt: 1, outlaw: 1, treasure: 1, whileAttacking: 1, prepared: 1 };   // a spell of a special sort, or the second one of a turn, does not come every turn
const traitsOf = r => (onCodes(r) || "").split("|")[2] || "";
// "When you sacrifice this Aura", "when this creature is turned face up": such a line pays much later, or needs mana first
function comesLate(r, o) { const c = onCodes(r), i = c ? r.signals.offers.indexOf(o) : -1; return i >= 0 && ONS[c.charCodeAt(i) - 48] === "late"; }
const STANDING = { pump: 1, grant: 1, graveyard_land_play: 1, token_multiplier: 1, counter_multiplier: 1, damage_multiplier: 1, trigger_multiplier: 1, undefend: 1, land_enters: 1, mana: 1 };
const PHYS = new WeakMap();
function physOf(r) {
  let out = PHYS.get(r); if (out) return out; PHYS.set(r, out = []); const x3 = xOf(r), some = n => typeof n === "number" ? n : x3, S = r.signals, both = (onCodes(r) || "").split("|"), codes = both[0], conds = both[1] || "", sizes = both[3] || "", aim = o => { const a = o.to || o.on; return a === "self" ? "s" : a === "team" ? "t" : "a"; };
  S.offers.forEach((o, i) => {
    let on = ONS[codes.charCodeAt(i) - 48] || "etb"; if (on === "always" && !STANDING[o.kind]) on = "sometimes";   // an ability in quotes ("Equipped creature has '{T}: ...'") is no standing bonus
    const says = sizes.charAt(i), some3 = n => says >= "0" && (n === "X" || o.kind === "draw") ? +says : some(n), more = {}, wait = on === "next" ? 1 : on === "after" ? 2 : 0; if (wait) { on = "etb"; more.d = wait; } if (says === "0") return; const cost = o.mana || o.act || 0; if (cost) more.c = cost; if (o.repeat === "once_per_turn") more.o = 1; if (o.startsAt) more.s = o.startsAt; const quest = o.startsAt && o.gate && o.gate.act === "built_up", cond = quest && conds[i] === "?" ? "." : conds[i] || "."; if (cond === "z") return; const held = o.gate && !quest; if (held && o.gate.when) more.when = o.gate.when; if (held && FUELS[on]) more.i = 1; if (held && !FUELS[on] || cond === "?") more.g = 1; else if (cond === "r") { more.r = 1; more.o = 1; } else if (cond >= "a" && cond <= "i") more.c = (more.c || 0) + cond.charCodeAt(0) - 96; else if (cond >= "A" && cond <= "J") more.j = (cond.charCodeAt(0) - 65) / 10; else if (cond === "K") more.f = "fresh"; else if (cond >= "L" && cond <= "T") { more.c = cond.charCodeAt(0) - 75; more.r = 1; more.o = 1; } else if (cond !== ".") more.x = cond.charCodeAt(0) - 48; if (o.repeat === "once_ever" || on === "use" && o.repeat === "one_shot") more.u = 1; if (o.anchor) more.m = o.anchor; if (o.atLevel || o.atCharge) more.v = o.atLevel || 9; if (o.loyalty) more.l = +o.loyalty.slice(1) || 3; if (o.face === "back" && r.back && !/Instant|Sorcery/.test(r.back.typeLine || "") && !(isRoom(r) && on === "pay")) more.b = 1;
    const f = o.filter || {}; if (o.kind === "counters" && f.types && f.types.every(q => q === "land")) return; if (f.sub) more.f = f.sub; else if (f.withCounter) more.f = "counter"; else if (f.token) more.f = "token"; else if (f.chosen) more.f = "chosen"; else if (f.legendary) more.f = "legendary"; else if (typeof f.kw === "string") more.f = f.kw; const push = (gives, n, to, extra) => out.push(Object.keys(Object.assign(more, extra)).length ? [on, gives, n, to || "", Object.assign({}, more)] : to ? [on, gives, n, to] : [on, gives, n]);
    switch (o.kind) {
      case "counters": if (o.counter === "+1/+1") { if (/^(?:self|team|target_own|target_any|that|attached|other)$/.test(o.on) && !o.enters) push("counters", some3(o.n), aim(o)); } else if (o.counter === "-1/-1" && o.on === "target_opp") push("answer", 0.5); break;
      case "counter_doubler": push("x2counters", 1, aim(o)); break;
      case "pump": if (!o.newcomer) { const w = o.scale === "per_board" && S.wants.find(q => q.counts && /power|size/.test(q.effect || "")); push(o.p === "double" ? "x2power" : "power", o.p === "double" ? 1 : some3(o.p), aim(o), Object.assign(o.untilEndOfTurn ? { e: 1 } : {}, o.scale === "per_board" ? { y: w ? w.sub || w.kind : 1 } : null)); } break;   // y: that much for each of these
      case "grant": if (GIFT[o.kw] && !o.partial) push("keywords", 1, aim(o), Object.assign({ k: o.kw }, o.untilEndOfTurn ? { e: 1 } : null)); break;
      case "tokens": if (o.certainty === "opponent_chooses" || o.wearsIt) break; if ((o.types || []).indexOf("creature") >= 0) push(o.amass ? "counters" : "tokens", some3(o.n), o.amass ? "a" : "", o.amass ? { w: "army" } : Object.assign({ p: some3(o.power), t: some3(o.toughness) }, o.kw ? { k: o.kw } : null, o.shortLived ? { e: 1 } : null, o.attacking || o.hasty ? { a: 1 } : null)); else if ((o.sub || []).indexOf("Treasure") >= 0) push("mana", some3(o.n), "", { u: 1 }); else if ((o.sub || []).some(x => x === "Lander" || x === "Map")) push("land", 0.6); break;
      case "token_copy": push("tokens", 1, "", Object.assign({ p: o.of === "itself" && r.pt ? +r.pt[0] || 0 : 2, t: o.of === "itself" && r.pt ? +r.pt[1] || 1 : 2 }, o.copiesItself ? { w: "self" } : o.shortLived ? { e: 1 } : null)); break;
      case "draw": if (!o.theirs) push("draw", some3(o.n) * (o.holder ? 0.5 : 1), "", typeof o.n === "number" ? null : { any: 1 }); break;
      case "cast_elsewhere": if (o.how === "impulse" || o.how === "discover") push("draw", 0.8); break;
      case "face_damage": push("damage", some3(o.n)); break;
      case "life_gain": push("life", some3(o.n)); break;
      case "mana": if (o.window !== "combat" && !o.only && !o.notFor) push("mana", o.scaling || o.amount === "X" ? 2 : Math.max(0, (o.amount || 1) - Math.max(o.mana || 0, more.c || 0)), "", o.sick ? { a: 1 } : null); break;
      case "land_enters": push(o.extraDrop ? "drop" : "land", some3(o.n) - (o.forLands || 0), "", o.landFrom === "hand" ? { h: 1 } : null); break;
      case "graveyard_land_play": push("gyland", 1); break;
      case "earthbend": push("tokens", o.lands || 1, "", { p: some3(o.n), t: some3(o.n), a: 1, z: 1 }); break;   // z: it is a land, and it comes back
      case "graveyard_fill": push("fill", some3(o.n)); break;
      case "mills_them": push("mill", some3(o.n)); break;
      case "extra_combat": push("combat", 1); break;
      case "token_multiplier": if (o.only !== "artifact") push("x2tokens", 1, "", o.times === 1 ? { w: says === "2" ? "other" : "plus" } : null); break;   // "those tokens plus a 1/1 Frog", or other tokens in their place
      case "counter_multiplier": if (!o.counter || o.counter === "any" || o.counter === "+1/+1") push("x2more", o.times || 1.5); break;
      case "damage_multiplier": if (!o.plus) push("x2damage", 1, "", o.noncombat ? { w: "burn" } : null); else if (!o.noncombat) push("power", some3(o.plus) === 3 ? 2 : o.plus, "t", { w: "plus" }); break;
      case "trigger_multiplier": push("x2trig", 1, "", { w: /\blands? /i.test(o.what || "") ? "land_enters" : /\battack/.test(o.what || "") ? "attack" : /\benter/.test(o.what || "") ? "creature_enters" : /\bdie/.test(o.what || "") ? "creature_dies" : "" }); break;
      case "removal": if (o.mode === "bounce" && /you control/.test(o.what || "")) break; push("answer", o.mode === "damage" ? Math.min(1, some3(o.n) / 4) : o.mode === "bounce" ? 0.5 : /artifact|enchantment/.test(o.what || "") && !/creature|permanent/.test(o.what || "") ? 0.2 : 1); break;
      case "shrink_or_stun": if (o.edict) push("answer", 0.6); break;
      case "recursion": if (o.self || o.to === "library") break; if (o.to === "battlefield" && /\bland\b/.test(o.what || "")) push("land", o.mass ? 2.2 : /\bcards\b/.test(o.what) ? 1.6 : 0.9); else push(o.to === "battlefield" ? "tokens" : "draw", o.to === "battlefield" ? 1 : 0.8, "", o.to === "battlefield" && !/\bland\b/.test(o.what || "") ? { p: 3, t: 3, q: 1 } : null); break;
      case "cheat_into_play": case "free_cast": if (more.c) push("tokens", 1, "", { p: 3, t: 3, q: 1 }); else push("cheat", 2); break;   // a card from your hand without its price: that saves about two mana each time. q: no token, a card that is put into play
      case "undefend": push("keywords", 1, "t", { k: "undefend" }); break;
    }
  });
  if (r.kw && r.kw.indexOf("prowess") >= 0) out.push(["noncreature_spell", "power", 1, "s", { e: 1 }]);
  return out;
}
// ----- v2.4: effective mana -----
// What a discount counts grows with the turns: about grow more of it each turn, from turn 1 + late on. A card that saves n mana for each of them can be cast on the first turn T with
// mv - n x grow x (T - late) <= T, and it costs T mana then. share: how much of your lands (or of your cards) is of that kind, 1 for Forests in a deck of green cards alone
const GROWS = { creature: [0.75, 1], artifact: [0.6, 1], graveyard: [0.5, 1], attacks: [0.6, 1.5], land: [1, 0], total_power: [2.2, 1.6], greatest_power: [1, 0], total_toughness: [2.4, 1.6], greatest_toughness: [1, 0], greatest_mana_value: [0.9, 0.6], colors: [0.45, 0], land_names: [0.4, 0], sacrifice: [0.5, 1], speed: [0.7, 1] };
function effective(mv, cut, share, T) {                            // T: at least from this turn on (the deck math asks turn by turn), otherwise the first turn on which it can be cast
  if (cut.how === "if") return mv - 0.6 * cut.n * share; if (cut.how === "color") return mv - cut.of.length * share; const p = cut.per || {}, k = p.on !== "control" ? p.on : (p.sub || []).some(q => BASIC_LAND[q]) || (p.types || []).indexOf("land") >= 0 ? "land" : (p.types || []).indexOf("artifact") >= 0 ? "artifact" : "creature", g = GROWS[k] || GROWS.creature, n = (typeof cut.n === "number" ? cut.n : 1) * g[0] * share, floor = cut.least || 0;
  return Math.max(floor, Math.min(mv, T === undefined ? (mv + n * g[1]) / (1 + n) : mv - n * Math.max(0, T - g[1])));
}
// for a pair of cards: how much of what the discount counts does the other one bring?
function pairShare(cut, A, B) {
  if (cut.how === "if") return 0.8; if (cut.how === "color") { let n = 0; for (const c of cut.of) if (A.colors.indexOf(c) >= 0) n++; return Math.max(1, n) / cut.of.length; } const p = cut.per || {}, sub = p.sub || [], land = sub.filter(q => BASIC_LAND[q]);
  if (land.length) { const hues = {}; (A.colors + B.colors).split("").forEach(c => { if (c) hues[c] = 1; }); const n = Math.max(1, Object.keys(hues).length); return land.some(q => hues[LAND_HUE[q]]) ? 1 / n : 0.1; }
  if (sub.length) return A.changeling || sub.some(q => A.sub.indexOf(q) >= 0) || (A.signals.wants || []).some(w => (w.sub || []).some(q => sub.indexOf(q) >= 0)) || (A.signals.offers || []).some(o => o.kind === "tokens" && (o.sub || []).some(q => sub.indexOf(q) >= 0)) ? 0.9 : 0.12;
  const t = p.types || []; if (t.indexOf("artifact") >= 0 && t.indexOf("creature") < 0) return A.types.indexOf("artifact") >= 0 || A.signals.offers.some(o => o.kind === "tokens" && (o.types || []).indexOf("artifact") >= 0) || A.signals.wants.some(w => /^artifact/.test(w.kind)) ? 0.9 : 0.25;
  if (t.indexOf("instant") >= 0 || p.on === "graveyard") return A.signals.wants.some(w => /^(?:noncreature_spell|instant_or_sorcery|graveyard_fuel|permanents_to_graveyard|leaves_graveyard|library_to_graveyard)$/.test(w.kind)) || A.signals.offers.some(o => o.kind === "graveyard_fill") ? 1 : 0.6;
  return t.indexOf("creature") >= 0 || p.on === "control" ? (A.types.indexOf("creature") >= 0 || A.signals.offers.some(o => o.kind === "tokens")) ? 0.9 : 0.6 : 0.8;
}
const LAND_HUE = { Plains: "W", Island: "U", Swamp: "B", Mountain: "R", Forest: "G" };
function meffNext(B, bx, A) { return bx.cut ? bx.cut.reduce((n, c) => Math.min(n, effective(bx.mv, c, pairShare(c, A, B))), bx.mv) : bx.mv; }
// ----- v2.4: payout per trigger -----
// How much one trigger of this engine gives, next to one +1/+1 counter that stays (1). A doubler counts for the powers of two that a few turns bring, a token for its power and its body
const WORTH_OF = { counters: (e, h) => e[2] * (e[3] === "t" ? 2 : 1), x2counters: () => 3, x2power: () => 2.2, x2tokens: () => 2.5, x2more: () => 2, x2damage: () => 3, tokens: e => e[2] * ((e[4] || {}).e ? 0.7 : 1) * (((e[4] || {}).p || 1) + 0.5), draw: e => 1.6 * e[2], damage: e => e[2], mana: e => e[2], answer: () => 1.8, combat: () => 3, land: e => 1.5 * e[2], mill: e => 0.3 * e[2] };
const enginesOf = (B, id) => { const kinds = WANTS_OF_ENGINE[id]; return kinds ? physOf(B).filter(e => kinds.indexOf(e[0]) >= 0) : []; };
function payout(B, bx, A, ax, id) {
  const l = enginesOf(B, id); if (!l.length) return null; let n = 0, twice = null; l.forEach(e => { const f = WORTH_OF[e[1]], m = e[4] || {}; if (!f) return; const v = f(e) * (m.s ? 0.55 : 1) * (m.c ? taxed(m.c) : 1) * (m.o ? 0.85 : 1) * (m.r ? 0.6 : 1) * (m.v ? 0.4 : 1) * (m.j ? 0.4 + 0.6 * m.j : 1); if (v > n) n = v; if (e[1] === "x2power") twice = e; });
  // power that doubles until end of turn is a burst: 4, 8, 16. It needs a way past a chump blocker, on the creature that doubles
  const gets = x => !!x.creature && (x.kw.indexOf("trample") >= 0 || slips(x)), open = !twice || (twice[3] === "s" ? gets(bx) || (ax.o.grant || []).some(g => (g.kw === "trample" || SLIPS[g.kw]) && hits(B, bx, g)) : gets(ax) || gets(bx));
  return { n: n, twice: !!twice, open: open, rate: (twice ? open ? 1 : 0.8 : null), lift: n > 1 && open ? Math.min(1.25, 1 + 0.14 * Math.log2(n)) : 1 };
}
// All lookups come from one constructor, the stored ones and the copies made for a pair (nextTo). Objects of one shape keep the search over 5,460 cards fast.
function Look(q) {
  this.equipCost = q.equipCost; this.equipPips = q.equipPips; this.moves = q.moves; this.freeFor = q.freeFor; this.trig = q.trig; this.asksFor = q.asksFor; this.freeCopy = q.freeCopy; this.once = q.once; this.extra = q.extra; this.less = q.less; this.cut = q.cut; this.eases = q.eases; this.warp = q.warp; this.host = q.host; this.ward = q.ward; this.loyalty = q.loyalty; this.anchors = q.anchors; this.funnel = q.funnel; this.arrival = q.arrival; this.mobilize = q.mobilize; this.oneHit = q.oneHit; this.one = q.one; this.hasteSink = q.hasteSink; this.steady = q.steady; this.capped = q.capped; this.xCost = q.xCost; this.zeroX = q.zeroX; this.o = q.o; this.w = q.w; this.late = q.late; this.flags = q.flags;
  this.creature = q.creature; this.artifact = q.artifact; this.land = q.land; this.enchantment = q.enchantment; this.walker = q.walker; this.spell = q.spell; this.instant = q.instant; this.equip = q.equip; this.aura = q.aura; this.vehicle = q.vehicle; this.craft = q.craft; this.saga = q.saga; this.borg = q.borg;
  this.power = q.power; this.toughness = q.toughness; this.kw = q.kw; this.tier = q.tier; this.solo = q.solo; this.mv = q.mv; this.acc = q.acc; this.how = q.how; this.pips = q.pips; this.short = q.short;
  this.ties = q.ties; this.freeTokens = q.freeTokens; this.tiedTokens = q.tiedTokens; this.asks = q.asks; this.shut = q.shut; this.why = q.why; this.firm = undefined; this.cure = undefined; this.rest = undefined; this.marks = null;   // ties, asks, cure, rest and marks are filled in when first asked for
}
const BLANK = {}, NOTHING = Object.create(null), NO_SIZE = [0, 0], SLOW = { grant: 1, pump: 1, untap: 1, counters: 1, flicker: 1, mana: 1 }, FLAGS = new WeakMap();
function flagsOf(b) { let f = FLAGS.get(b); if (f) return f; f = Object.create(null); for (const k in b) b[k].forEach(x => { f[x.flag] = x; }); FLAGS.set(b, f); return f; }   // slim records with the same weaknesses share one list
function whenOf(g) { return (g.said || g.when || "").replace(/\bnon-([a-z])/g, (m, c) => "non-" + c.toUpperCase()); }
function shortName(n) { let i = n.indexOf(" // "); if (i >= 0) n = n.slice(0, i); i = n.indexOf(", "); return i < 0 ? n : n.slice(0, i); }
const TYPED = new WeakMap();                                        // what the type line says. The records of the slim list share one list of types per type line
function typed(types, sub) {
  const known = TYPED.get(types); if (known && known.sub === sub) return known; const is = t => types.indexOf(t) >= 0, has = s => sub.indexOf(s) >= 0, t = { sub: sub, creature: is("creature"), artifact: is("artifact"), land: is("land"), enchantment: is("enchantment"), walker: is("planeswalker"), instant: is("instant"), spell: is("instant") || is("sorcery"), equip: has("Equipment"), aura: has("Aura"), vehicle: has("Vehicle"), craft: has("Spacecraft"), saga: has("Saga"), borg: has("Borg") };
  TYPED.set(types, t); return t;
}
function look(r) {                                                 // per-record lookups, built once and never serialised
  if (r._ix) return r._ix;
  const offers = r.signals.offers, wants = r.signals.wants, o = offers.length ? Object.create(null) : NOTHING, w = wants.length ? Object.create(null) : NOTHING, flags = flagsOf(r.bottlenecks), types = r.types, sub = r.sub;
  // a bonus printed behind a station threshold, a later Class level or a big loyalty cost is not a cheap cure, so those wait in `late`
  // the same goes for the far side of a card that first has to transform (an Adventure or a Room half can simply be cast)
  let late = NOTHING, tied = false; const farSide = !!r.back && !/Instant|Sorcery|Room/.test(r.back.typeLine || "");
  const tf = textFacts(r), own = tf.itWas ? offers.slice() : offers; if (tf.itWas) Object.keys(tf.itWas).forEach(i => { const s = own[i]; if (s && s.gate) own[i] = Object.assign({}, s, { gate: Object.assign({}, s.gate, { said: tf.itWas[i] + s.gate.when.slice(2) }) }); });
  for (let i = 0; i < offers.length; i++) { const s = own[i], k = s.kind; if (s.gate || s.per || s.filter && GROUP_BONUS[k] && special(s.filter)) tied = true; let at = o; if (farSide && s.face === "back" || s.loyalty && parseInt(s.loyalty, 10) <= -4 || SLOW[k] && (s.atCharge || s.atLevel)) at = late === NOTHING ? late = Object.create(null) : late; if (at[k]) at[k].push(s); else at[k] = [s]; }
  for (let i = 0; i < wants.length; i++) { const s = wants[i], k = s.kind; if (w[k]) w[k].push(s); else w[k] = [s]; }
  const pt = r.ptEnters || r.pt || NO_SIZE;                        // the size it really has when it arrives
  if (tf.stuck) ["grant", "pump"].forEach(k => { if (o[k]) { if (late === NOTHING) late = Object.create(null); late[k] = (late[k] || []).concat(o[k].filter(x => x.to === "attached")); o[k] = o[k].filter(x => x.to !== "attached"); } });
  const x = new Look(BLANK); x.equipCost = tf.equipCost; x.equipPips = tf.equipPips; x.moves = tf.moves; x.freeFor = tf.freeFor; x.trig = tf.trig; x.steady = !!tf.steady; x.capped = !!tf.capped; x.asksFor = tf.asksFor; x.freeCopy = tf.freeCopy; x.once = tf.once; x.extra = tf.extra; x.less = tf.less; x.cut = tf.cut; x.eases = tf.eases; x.warp = tf.warp; x.host = tf.host; x.ward = tf.ward; x.loyalty = tf.loyalty; x.anchors = tf.anchors; x.funnel = tf.funnel; x.arrival = tf.arrival; x.mobilize = tf.mobilize; x.oneHit = tf.oneHit; if (tf.oneTarget) x.one = new Set(tf.oneTarget.map(i => own[i])); if (tf.hasteSink) x.hasteSink = new Set(tf.hasteSink.map(j => wants[j])); x.xCost = /\{X\}/.test(r.cost); x.o = o; x.w = w; x.late = late; x.flags = flags; const ty = typed(types, sub); x.creature = ty.creature; x.artifact = ty.artifact; x.land = ty.land; x.enchantment = ty.enchantment; x.walker = ty.walker; x.instant = ty.instant; x.spell = ty.spell; x.equip = ty.equip; x.aura = ty.aura; x.vehicle = ty.vehicle; x.craft = ty.craft; x.saga = ty.saga; x.borg = ty.borg; x.power = pt[0]; x.toughness = pt[1]; x.kw = r.kw || [];
    x.zeroX = x.xCost && x.creature && !(pt[1] > 0); x.tier = r.telemetry.ceilingTier; x.solo = r.telemetry.engine ? r.telemetry.engine.solo : 0; x.mv = r.mv; x.acc = tf.acc; x.how = tf.how; x.pips = pipOptions(r.cost); x.short = shortName(r.name); x.ties = tied ? undefined : null; x.freeTokens = null; x.tiedTokens = null; x.asks = null; x.shut = null; x.why = null;
  if (o.enters_with_counters) o.enters_with_counters.forEach(c => { if (c.counter === "+1/+1" && typeof c.n === "number" && !r.ptEnters && !c.maybe) { x.power += c.n; x.toughness += c.n; } });
  if (r instanceof Slim) r._ix = x; else Object.defineProperty(r, "_ix", { value: x, enumerable: false, configurable: true });   // full records are written to files, so there it stays out of sight
  return x;
}
function atOnce(x) { const v = new Look(x); v.acc = x.mv; v.equipCost = 0; v.how = "cast"; return v; }   // an Equipment that puts itself on this very creature
const LEGAL = 0.205;                                              // mana that can only pay for abilities and an ability it may pay for are a match, however small the share
const IDLE = 0.55;                                                 // what is left of a single use when neither card does what the ability waits for
const PRICE = [1, 1, 1, 0.97, 0.88, 0.76, 0.64, 0.54, 0.46, 0.4];   // how much of a payoff's value survives its own mana cost
const CHEAP = [1, 1, 0.85, 0.55, 0.3, 0.15, 0.08];
function between(mv) { const a = Math.floor(mv), b = CHEAP[Math.min(6, a + 1)], c = CHEAP[Math.min(6, a)]; return c + (b - c) * (mv - a); }   // the same for a price that is no whole number
function cheap(mv) { return CHEAP[Math.max(0, Math.min(6, Math.round(mv)))]; }
function plus(m) { return m === "X" ? "X" : String(m); }
function realAmount(m, x) { if (m.amount !== "X") return m.amount; return /\b(its|~'s) power/.test(m.amountIs || "") ? Math.max(1, x.power + (x.kw.indexOf("prowess") >= 0 ? 1 : 0)) : 3; }
function manaText(n, colors) { return n === "X" ? "X mana" : colors && colors.length === 1 ? new Array(Math.min(6, n)).fill("{" + colors[0] + "}").join("") : n + " mana"; }
function hasSub(r, x, sub) { return r.sub.indexOf(sub) >= 0 && x.creature; }
function tokensOf(x, f) { return (x.o.tokens || []).filter(t => t.certainty !== "opponent_chooses" && f(t)); }
function fills(x) { return (x.o.graveyard_fill || []).slice().sort((p, q) => (p.mana || 0) - (q.mana || 0))[0]; }   // its cheapest way to fill the graveyard
function keeps(t) { return often(t.repeat) && !t.amass && !(parseFloat(String(t.loyalty || "0").replace("\u2212", "-")) <= -3); }                // new bodies again and again. Amass only makes its one Army bigger
function eatsAll(d) { return !d.what || /^(?:hand|card|(?:non)?land card|creature card)/.test(d.what); }   // "discard a legendary card" is no outlet for the cards that other decks hold
function nTok(t) { return t.n === "X" || typeof t.n !== "number" ? 2 : t.n; }   // an X counts as two in the scores
function soMany(t) { return typeof t.n === "number" ? t.n : "X"; }  // and stays an X in the sentences
// can "return target [what]" bring back a card of one of these types? A creature type or "permanent" counts as a creature card, "land card" does not
function canBring(what, only) {
  if (!only || !what) return true;
  if (only.some(t => new RegExp("(^|[^a-z-])" + t + "\\b").test(what)) && !/^non/.test(what)) return true;
  if (/\bpermanent/.test(what)) return !(only.length === 1 && only[0] === "creature" && /noncreature/.test(what));
  return /^cards?$/.test(what) || only.indexOf("creature") >= 0 && !/\b(land|instant|sorcery|artifact|enchantment|saga|cave|aura|equipment|spacecraft|planeswalker|vehicle|creature)\b/.test(what) || only.indexOf("creature") >= 0 && /^non-?[a-z]+ creature/.test(what);
}
// ----- who comes back from the graveyard, and who pays for it? -----
const CARD_WORDS = { creature: 1, artifact: 1, enchantment: 1, planeswalker: 1, land: 1, instant: 1, sorcery: 1, battle: 1 }, HUES = { white: "W", blue: "U", black: "B", red: "R", green: "G" }, hueOf = c => Object.keys(HUES).find(h => HUES[h] === c);
const FILLERS = { card: 1, cards: 1, permanent: 1, a: 1, an: 1, all: 1, up: 1, to: 1, one: 1, two: 1, three: 1, that: 1, many: 1, each: 1, other: 1, another: 1, strong: 1, big: 1, small: 1, spare: 1 };
// "Return target [what] from your graveyard": null if this very card may be the one. Otherwise the words that say why not: "is colorless", "is a creature", "is no Zombie"
function refuses(what, O) {
  const sub = O.sub.map(x => x.toLowerCase()), kin = w => sub.indexOf(w) >= 0 || !!O.changeling && !NO_CREATURE_TYPE.some(x => x.toLowerCase() === w), has = w => CARD_WORDS[w] ? O.types.indexOf(w) >= 0 : w === "legendary" ? !!O.legendary : kin(w), colors = O.colors || "";
  const all = String(what || "card").replace(/ and all other cards\b.*$/, "").replace(/,? (?:each )?with .*$/, "").split(/\btarget\b/), parts = all.filter(p => /\bcards?\b/.test(p)); let why = null;   // "up to one target artifact card and up to one target land card": each of them by itself
  for (const part of parts.length ? parts : all) {
    let no = null; const rest = part.replace(/\bnon-?([a-z]+)\b/g, (m, w) => { if (!no && has(w)) no = w === "legendary" ? "is legendary" : "is " + an(CARD_WORDS[w] ? w : cap(w)); return " "; }), hues = Object.keys(HUES).filter(h => new RegExp("\\b" + h + "\\b").test(rest));
    if (!no && (hues.length && !hues.some(h => colors.indexOf(HUES[h]) >= 0) || /\bcolorless\b/.test(rest) && colors)) no = colors ? "is " + listOf(colors.split("").map(hueOf)) : "is colorless";
    if (!no) { const kinds = rest.split(/,|\band\/or\b|\bor\b|\band\b/).map(k => k.trim()).filter(k => k && !/^(?:up to \w+|colorless)$/.test(k)).map(k => k.split(/\s+/).filter(w => !FILLERS[w] && !HUES[w] && w !== "colorless")).filter((k, i, l) => k.length || l.length < 2); if (kinds.length && !kinds.some(k => k.every(has))) { const miss = uniq(kinds.map(k => k.find(w => !has(w)))); no = miss[0] === "legendary" ? "is not legendary" : "is no " + listOr(miss.map(w => CARD_WORDS[w] ? w : cap(w))); } }
    if (!no) return null; why = why || no;
  }
  return why;
}
// What really goes onto the battlefield. "Return two nonland permanent cards to your hand, then two land cards to the battlefield" are two offers, each with its own kind of card
function ontoTable(x) { return (x.o.recursion || []).concat(x.late.recursion || []).filter(r => r.to === "battlefield"); }
// How W uses card O in the graveyard.  free: it puts O onto the battlefield, so nobody pays its mana cost.  hand, cast: O is there for you again, and you pay its cost again.
// no: it does that for other cards only.  null: it uses cards up (exiles them, copies them), and then an expensive one is no better than any other.  by: the ability that does it
function wayBack(w, O, wx, ox) {
  const table = ontoTable(wx), open = l => l.find(r => !refuses(r.what, O));
  const free = open(table), hand = free ? null : open((wx.o.recursion || []).filter(r => r.to === "hand")), again = (wx.o.cast_elsewhere || []).find(c => c.zone === "graveyard" && c.how === "from_graveyard"); if (free) return { free: true, by: free }; if (hand) return { hand: true, by: hand };
  if (again && again.filter) { const f = again.filter, small = (f.ptMax === undefined || !ox.zeroX && (ox.power <= f.ptMax || ox.toughness <= f.ptMax)) && (f.powerMax === undefined || ox.power <= f.powerMax) && (f.mvMax === undefined || ox.mv <= f.mvMax); if (!ox.creature && f.types && f.types.indexOf("creature") >= 0 || !small) return { no: wx.short + " only lets you cast " + (f.ptMax !== undefined ? "creatures with power or toughness " + f.ptMax + " or less" : "small cards") + " from your graveyard, and " + ox.short + " is not one." }; }
  if (again) { const no = refuses(w.what, O); return no ? { no: wx.short + " only lets you cast " + w.what + " from your graveyard, and " + ox.short + " " + no + "." } : { cast: true, by: again }; }
  return table.length ? { no: wx.short + " only brings back " + cardsOf(table[0].what) + ", and " + ox.short + " " + refuses(table[0].what, O) + "." } : null;
}
// "target green or white creature card" -> "green or white creature cards", "zombie creature card" -> "Zombie creature cards"
function cardsOf(what) { const t = (what.split(/\btarget\b/).filter(p => /\bcards?\b/.test(p)).pop() || what).trim(), at = t.search(/,? (?:each )?with | and all other /), head = at < 0 ? t : t.slice(0, at); return head.replace(/\bcard\b/, "cards").replace(/\b[a-z]+\b/g, m => FILLERS[m] || CARD_WORDS[m] || HUES[m] || /^(?:or|and|non.*|legendary|colorless)$/.test(m) ? m : cap(m)) + t.slice(head.length); }
// For the Sketchpad, whose deck engine only knows that a card takes something out of the graveyard. Does W put O onto the battlefield? Without O: any big creature. And what does W bring back?
function putsBack(W, O) { const big = O || { types: ["creature"], sub: [], colors: "WUBRG", mv: 6, pt: [6, 6] }, x = look(W); return !(x.w.graveyard_fuel || []).some(w => w.mvMax < big.mv) && ontoTable(x).some(r => { const t = r.what || "", mv = /mana value (\d+) or less/.exec(t), p = /power (\d+) or less/.exec(t); return !refuses(t, big) && !(mv && big.mv > +mv[1]) && !(p && big.pt && big.pt[0] > +p[1]); }); }
function bringsBack(W) { return uniq(ontoTable(look(W)).map(r => cardsOf(r.what || "cards"))).join(" or "); }
// ----- what is left of a cheap permanent once it has entered? -----
const FIGHTS = ["flying", "menace", "lifelink", "first strike", "double strike", "deathtouch", "trample", "prowess", "indestructible", "hexproof"];   // a body with one of these goes on working in combat
const STANDS = { cost_reducer: 1, counter_multiplier: 1, damage_multiplier: 1, exhaust_support: 1, graveyard_exiler: 1, mana_keep: 1, spell_tax: 1, token_multiplier: 1, trigger_multiplier: 1, undefend: 1 };
// offers that do not say what happened as it entered. A card drawn is one of them: a flier for two mana that simply draws a card does not exist, so the data miss whose card it is, or how often
const VAGUE = { enters_value: 1, tempo: 1, draw: 1, enters_with_counters: 1, discard_fodder: 1, sac_fodder: 1, noncreature_spell: 1 };
const AS_IT_ENTERS = { graveyard_fuel: 1, enters_value: 1, creature_to_pick_up: 1, discard_fodder: 1, sac_fodder: 1 };   // needs of the enters ability itself, as long as they come up once
// null: it keeps working, by a trigger, a standing bonus, its crew, or an exile that ends when it leaves.  0: nothing is left to do.  A number: the mana of the one ability that is left, or -1 for several.
// Words: "a 1/1 body with flying", which is worth more than its food value. That is only said when the data know what the enters ability did, because an exile that ends when the body leaves may be missing there
function leftover(O) {
  // "{1}: Add one mana of any color" only changes the color of mana. That is one ability left, not an engine
  const x = look(O); if (x.rest !== undefined) return x.rest; const turns = O.back && !/Instant|Sorcery|Room/.test(O.back.typeLine || ""), here = l => l.filter(q => !(turns && q.face === "back")), once = q => q.repeat === undefined || q.repeat === "one_shot";   // its far side comes only after an ability that turns it over, and that one counts
  if (x.tier > 1 || x.vehicle || x.craft || x.equip || x.aura || x.flags.answer_is_temporary || textFacts(O).anyNumber) return (x.rest = null);   // anyNumber: the next Hare Apparent counts this one
  const asks = here(O.signals.wants).filter(q => !q.unlocks), pays = asks.filter(q => q.kind === "mana_sink" && !q.zone && !q.perTrigger), ever = here(O.signals.offers).some(q => q.repeat === "once_ever");
  if (here(O.signals.offers).some(q => STANDS[q.kind] || !once(q) && q.repeat !== "once_ever" && !(q.kind === "mana" && q.mana >= q.amount)) || ever && !pays.length || asks.some(q => q.kind !== "mana_sink" && !(AS_IT_ENTERS[q.kind] && once(q)))) return (x.rest = null);
  const arms = x.kw.filter(k => FIGHTS.indexOf(k) >= 0); if (!arms.length) return (x.rest = !pays.length ? 0 : pays.length > 1 || pays[0].x || !pays[0].amount ? -1 : pays[0].amount);
  const did = O.signals.offers.some(q => once(q) && !VAGUE[q.kind]), grown = O.signals.offers.some(q => q.kind === "optional_extra_cost" || q.kind === "enters_with_counters" && q.n === "X");   // a kicker is seldom paid, and {X} makes a big body
  return (x.rest = pays.length || !did || grown || !O.pt || O.ptVaries ? null : an(O.pt[0] + "/" + O.pt[1]) + " body with " + listOf(arms));
}
function paid(x) { return x.mv + " mana" + (x.extra ? " plus its additional cost" : ""); }
function poss(n) { return /s$/.test(n) ? n + "'" : n + "'s"; }
function an(w) { return (/^(?:8|11\b|18\b|[AEIOU](?!ne\b|ni[^nm]|se))/i.test(w) ? "an " : "a ") + w; }
const MASS = { Food: "Food", Equipment: "Equipment", Spacecraft: "Spacecraft", Merfolk: "Merfolk", Borg: "Borg", Kithkin: "Kithkin", Samurai: "Samurai", Mouse: "Mice", Ox: "Oxen", Hero: "Heroes", Blood: "Blood", Gold: "Gold", Junk: "Junk", Army: "Armies", Yeti: "Yetis" };
function manyOf(sub) { return MASS[sub] || (/(fish|folk|kin|sheep|elk|deer|squid)$/i.test(sub) ? sub : /(s|x|ch|sh)$/.test(sub) ? (/s$/.test(sub) && !/(us|ss|is|as)$/.test(sub) ? sub : sub + "es") : /(el|ar|ol)f$/i.test(sub) ? sub.slice(0, -1) + "ves" : /[^aeiou]y$/.test(sub) ? sub.slice(0, -1) + "ies" : sub + "s"); }   // "Goblins", "Elves", "Allies", "Monkeys"
function someOf(sub, t) { return nTok(t) > 1 || keeps(t) ? manyOf(sub) : an(sub); }   // "a Bat", "Goblins"
function plainWhen(w) { return w.replace(/^the beginning of/, "you reach").replace(/~/g, "it").replace(/^this (creature|vehicle|artifact|land)/i, "it"); }
function inOne(types) { return types.slice().sort((a, b) => (a === "creature") - (b === "creature")).join(" "); }   // "artifact creature", "enchantment creature"
function listOr(a) { return a.length < 2 ? a.join("") : a.slice(0, -1).join(", ") + " or " + a[a.length - 1]; }
function listOf(a) { return a.length < 2 ? a.join("") : a.slice(0, -1).join(", ") + " and " + a[a.length - 1]; }
const often = r => r === "repeatable" || r === "once_per_turn" || r === "static";

// "Spend this mana only to activate abilities of Elemental sources": does that cover this card's ability?  An activated ability is a cost, a colon and an effect (rule 602.1), in whatever zone
// it works: {T} abilities, exhaust, cycling from your hand (702.29a), "exile this card from your graveyard" and a mana ability that costs mana itself (605.1a). "You may pay {1}" in a trigger, ward and
// the price of a spell (beam me up, flashback, warp, kicker, spree) are none, and they make no mana_sink of this sort. Turning a card face up is a special action (116.2b).
function abilityManaFits(only, W, w) {
  const m = /activate (?:an? )?(?:(equip|exhaust|loyalty|power-up) )?abilit(?:y|ies)(?: of (?:an? )?([a-z ,]+?) sources?| of ([a-z ]+?)s? you control)?(?:\b|$)/.exec(only || ""); if (!m || w.perTrigger || w.special) return false;
  if (w.manaAbility && /\b(?:aren't|that are not|isn't) (?:a )?mana abilit/.test(only)) return false;
  if (m[1]) return m[1] === "equip" ? !!w.equip : m[1] === (w.exhaust || "");
  const of = (m[2] || m[3] || "").trim(); if (!of) return true; if (m[3] && w.zone) return false;   // "abilities of creatures you control" means the battlefield, "creature sources" means any zone (rule 109.2c)
  return W.types.some(t => of.indexOf(t) >= 0) || W.sub.some(x => of.indexOf(x.toLowerCase()) >= 0) || !!W.changeling && !/artifact|land|creature|equipment/.test(of);   // a changeling is a Dinosaur source as well
}
// "cast an artifact spell or activate an ability of an artifact source": what the sentence says about it
function takers(only) { const m = /^cast (?:an? )?([a-z]+) spells?\b/.exec(only || ""); return (m ? (m[1] === "artifact" ? m[1] : cap(m[1])) + " spells and " : "") + (/\bequip abilit/.test(only || "") ? "equip costs" : "abilities"); }
// how much of the cost this mana can pay: the generic part, and the colored part if it has one of the colors. X takes whatever is left
function pays(m, w, ox) { const all = realAmount(m, ox), part = Math.min(all, w.generic + (w.colors.some(c => (m.colors || []).indexOf(c) >= 0) ? w.amount - w.generic : 0)); return { part: part, x: w.x ? all - part : 0, share: w.x && all > 0 ? Math.max(0.5, part / Math.max(1, w.amount)) : part / Math.max(1, w.amount) }; }
const capWord = w => w.exhaust === "once" ? "" : w.exhaust, nameOf = (w, x) => poss(x.short) + " " + (capWord(w) || w.called || "ability"), paidWords = (p, w) => p.part ? "covers " + p.part + " of " + w.amount + (p.x ? " and adds " + p.x + " to X" : "") : "makes X " + p.x + " bigger", manaWord = w => (w.x ? "{X}" : "") + (w.amount || !w.x ? "{" + w.amount + "}" : "");
const MANA_STAYS = " An exhaust that makes mana never uses the stack, so that one can't be copied.";

// "return a creature or artifact you control": may this card be the one that is picked up or blinked?
function canPick(f, O) {
  if (!f || typeof f !== "object") return true;
  if (f.types && !f.types.some(t => O.types.indexOf(t) >= 0)) return f.either && (f.sub || []).some(s => O.sub.indexOf(s) >= 0);
  if ((f.notTypes || []).some(t => O.types.indexOf(t) >= 0)) return false;
  return !(f.mvMax < O.mv);
}

// ----- gates: does a partner's ability run next to the card being looked up? -----
// An offer can ask for more than mana and time.  gate: its trigger, cost or condition needs a special kind of card ("another Shrine you control enters").
// filter, on a bonus for a group: only such cards get it ("each Angel you control").  per: its size counts them ("for each Shrine you control").
// The card being looked up brings them when it is one, makes them, or asks for them itself, because then its deck is full of them. A partner can also feed
// itself: a Pirate that watches Pirates attack. If neither does, the ability is shut: no engine, and only what the partner does without it counts.
// A gate can also name a deed (act: "you commit a crime", "you expend 4") or a size (powerMin, powerMax, totalPower, mvMin). signals.acts says which deeds a card does.
// Deeds that only a few decks do are shut like a missing Shrine. The others, and the sizes, happen in many decks, only not thanks to these two cards: such an
// ability is idle. It stays on the shelf with the value of a single use and less, and its sentence says what it waits for.
const SIDE_KINDS = { Adventure: 1, Omen: 1, Room: 1, Lesson: 1 }, COMMON_TYPE = { creature: 1, land: 1, instant: 1, sorcery: 1, permanent: 1 }, BASIC_LAND = { Plains: 1, Island: 1, Swamp: 1, Mountain: 1, Forest: 1 };
// the special kind of card behind a filter, or null when any deck has the cards it covers ("creatures you control", "target land")
function specialGroup(f, team) {
  if (!f) return null; const sub = (f.sub || []).filter(s => !BASIC_LAND[s]), types = f.types || [], rare = types.filter(t => !COMMON_TYPE[t]), usual = rare.length < types.length, g = {};
  if ((f.sub || []).length > sub.length || f.either && usual && !f.both || f.any && usual) return null;
  if (sub.length) { g.sub = sub; if (f.either && f.both) { g.types = types; g.all = true; g.either = true; } else if (f.either && rare.length) { g.types = rare; g.either = true; } else if (f.either && f.token) g.either = true; }
  else if (rare.length && !usual) g.types = rare; else if (rare.length && (team || f.both)) { g.types = types; g.all = true; }   // "artifact creatures you control": both at once. "Target artifact or creature": either will do
  if (f.token) g.token = true; if (f.legendary) g.legendary = true; if (f.kw) g.kw = f.kw; if (f.powerMin >= 4) g.powerMin = f.powerMin; if (f.powerMax <= 2) g.powerMax = f.powerMax; if (f.ptMax <= 2) g.ptMax = f.ptMax;
  if (!Object.keys(g).length) return null; if ((g.token || g.legendary || isSize(g)) && !g.sub && !g.types && types.indexOf("creature") >= 0) g.types = ["creature"]; if (f.other) g.other = true; return g;
}
// ----- deeds and sizes -----
const NARROW = { max_speed: 1, five_colors: 1, exhaust: 1, explore: 1, face_down: 1, dilemma: 1, evidence: 1, forage: 1, gift: 1, bend: 1, tap_theirs: 1, no_life: 1 }, TO_TAP = { saddle: 1, crew: 1, station: 1 }, NO_ACTS = {}, SPELL_KIND = { colorless_spell: 1, multicolored_spell: 1, x_spell: 1 };
function isSize(g) { return g.powerMin !== undefined || g.powerMax !== undefined || g.ptMax !== undefined || g.ptMin !== undefined || g.mvMin !== undefined || g.toughnessMin !== undefined || g.totalPower !== undefined || g.totalToughness !== undefined; }
function isBroad(g) { return g.act ? !NARROW[g.act] : isSize(g) && !g.sub && !g.theirs; }
function idles(g) { return g.theirs ? true : g.act ? g.act !== "no_life" : isBroad(g); }   // without help such an ability waits, and its sentence says for what. One that waits for a Shrine is left out altogether
// 2: it does that again and again, 1: once, 0: not at all.  own: the ability belongs to this very card, so its own body and its own casting are no help
// ---- v2.3.1: mana flow ----------------------------------------------------------------------------------------------------------------------------
// what one use of an ability costs: mana, or act where the sentence of the ability does not name its price
function useMana(g) { return g ? (typeof g.mana === "number" ? g.mana : 0) || g.act || 0 : 0; }
const taxed = c => 1 / (1 + 0.12 * c);                             // an ability that costs mana each time falls behind one that is free: 89% for one mana, 63% for five
// What the engine's own fuel costs: a land or an attack nothing, a cheap spell or creature one mana, the rest about two
const FUEL_MANA = { land_enters: 0, attackers: 0, connect: 0, small_attackers: 0, be_tapped: 0, any_spell: 1, noncreature_spell: 1, instant_or_sorcery: 1, targeted_by_you: 1, creature_enters: 1, creature_spell: 1, creature_dies: 1, discard_outlet: 1, scry_or_surveil: 1 };
// Four mana or more for one use: is that a better deal for this engine than one more piece of its own fuel? Then it falls behind that fuel. Off its colors a little more
function dominated(c, W, off) { if (c < 4) return 1; let n = 9; W.signals.wants.forEach(w => { if ((w.weight || 0) >= 3 && !w.once && FUEL_MANA[w.kind] !== undefined) n = Math.min(n, FUEL_MANA[w.kind]); }); return n > 2 ? 1 : Math.max(0.5, Math.min(1, (2 + n) / c)) * (off ? 0.85 : 1); }
function manaFlow(by, w, W, off) { const c = useMana(by), own = w && w.act >= 4 ? w.act : 0; return (by && by.act && !by.mana ? taxed(c) : 1) * dominated(c, W, off) * (own ? taxed(own) : 1); }
// How much of a payoff stays: 1 for counters, tokens, cards, lands and damage, less for power that is gone at end of turn, for a trigger that stops when you cast spells,
// and for a result that has to be bought each time. A one-mana card that keeps what it gets, turn after turn, has a turn's lead
const PASSES_BY = /^(?:adds|doubles) power$/;
function lasts(R, x, id) {
  const kinds = WANTS_OF_ENGINE[id] || [], asks = [].concat.apply([], kinds.map(k => x.w[k] || [])).filter(w => w.effect), all = R.signals.offers, again = all.filter(o => o.kind !== "tap_outlet" && !(o.kind === "grant" && o.untilEndOfTurn)).filter(o => often(o.repeat) && o.repeat !== "static" || o.act && /rest of the turn/.test(o.timing || "")), big = x.kw.indexOf("trample") >= 0 || x.kw.some(k => SLIPS[k]);
  if (asks.length && asks.every(w => PASSES_BY.test(w.effect)) && (x.o.pump || []).some(p => p.untilEndOfTurn)) return (x.o.pump.some(p => p.to === "team") ? 0.85 : big ? 0.8 : 0.62);
  if (!again.length) return 1; const rate = o => { const c = useMana(o); return (o.kind === "pump" && o.untilEndOfTurn ? o.to === "team" ? 0.85 : big ? 0.8 : 0.62 : 1) * (o.gate && o.gate.act === "no_spell" ? 0.6 : 1) * taxed(c) * (c >= 4 ? 0.8 : 1); }, top = again.reduce((n, o) => Math.max(n, rate(o)), 0);
  const grows = again.some(o => (o.kind === "counters" && o.counter === "+1/+1" || o.kind === "tokens" || o.kind === "draw") && !useMana(o) && !(o.gate && /^(?:no_spell|saddle)$/.test(o.gate.act || ""))) && !x.xCost; return top * (x.mv === 1 && x.creature && grows ? 1.12 : 1);
}
// "Whenever a creature you control deals combat damage to a player": a cheap body with flying, menace or no blockers at all pays from turn 2 or 3 on. So does a card that is put
// into play attacking for a returned attacker (ninjutsu, sneak): nobody has blocked it (rule 702.49)
function arrivesAttacking(r, x) { return !x.land && !!(r.signals.acts || NO_ACTS).pick_up && (x.w.mana_sink || []).find(k => k.zone === "hand" && k.window === "instant_or_combat"); }
function hitsEarly(w, W, O, wx, ox) {
  if (ox.land || wx.equip || wx.aura || textFacts(W).hitsAsk || w.group.types && !w.group.types.every(t => O.types.indexOf(t) >= 0) && ox.creature) return null; const sneak = arrivesAttacking(O, ox), then = wx.short + " " + (!w.effect || /^an? /.test(w.effect) ? "gets " + (w.effect || "its bonus") : w.effect) + ".";
  // "a creature with a counter on it" has to bring its own counter, and not only maybe
  if (w.group.withCounter && !(ox.o.counters || []).some(c => (c.on || c.to) === "self" && !c.gate && !useMana(c)) && !(ox.o.enters_with_counters || []).some(c => !c.maybe && !/^(?:-1|stun|finality)/.test(c.counter || ""))) return null;
  if (ox.creature && !isOne(w.group, O, ox)) return null; if (!ox.creature && (w.group.sub || w.group.kw || w.group.withCounter || (w.group.types || []).some(t => t !== "creature"))) return null;
  if (slips(ox) && ox.mv >= 1 && ox.mv <= 3 && !ox.vehicle) { const how = ["flying", "menace"].find(k => ox.kw.indexOf(k) >= 0); return { s: [0, 0.82, 0.7, 0.48][ox.mv], id: "evasive_body", why: ox.short + " costs " + ox.mv + " and " + (how ? "has " + how : "can't be blocked") + ", so it gets through early, and then " + then }; }
  return sneak && sneak.amount <= 4 ? { s: 0.72 - 0.08 * Math.max(0, sneak.amount - 1), id: "arrives_unblocked", why: ox.short + " arrives attacking and unblocked, for " + sneak.amount + " mana from your hand, and then " + then, rules: ["702.49"] } : null;
}
const SLIPS = { flying: 1, menace: 1, unblockable: 1 };
function slips(x) { return !!x.creature && !x.zeroX && x.power > 0 && x.kw.indexOf("defender") < 0 && (x.kw.some(k => SLIPS[k]) || (x.o.grant || []).some(g => g.to === "self" && g.kw === "unblockable" && g.repeat === "static")); }
function deedBy(g, r, x, own) {
  const a = g.act; if (own && g.other) return 0; const known = (r.signals.acts || NO_ACTS)[a] || 0; if (SPELL_KIND[a]) return own || g.types && !g.types.some(t => r.types.indexOf(t) >= 0) ? 0 : known;   // its own casting comes before its trigger is in play
  if (known > 1 || TO_TAP[a] && known) return 2;
  if (TO_TAP[a]) return !own && x.creature && x.power > 0 || (own || tokensOf(x, t => true)).some(t => t.types.indexOf("creature") >= 0 && !t.shortLived) ? 2 : 0;
  if (a === "expend") { const pays = x.less && x.less[0] === "each" ? x.less[1] : x.mv; return g.n >= 8 ? !own && (pays >= 7 || x.xCost) ? 1 : 0 : Math.max(known, !own && !x.land && (pays >= 4 || x.xCost) ? 1 : 0); }
  if (a === "second_spell") return Math.max(known, !own && !x.land && Math.min(x.acc, x.mv) <= 2 ? 1 : 0);
  if (a === "two_enter") return Math.max(known, !own && !x.land && !x.spell && Math.min(x.acc, x.mv) <= 2 ? 1 : 0);
  if (a === "uncast") { const f = freeEntry(x); return f ? often(f.by.repeat) ? 2 : 1 : 0; }
  if (a === "their_turn") return !own && !x.land && (x.instant || x.kw.indexOf("flash") >= 0) ? 1 : 0;
  if (a === "any_counter") return Math.max(known, (r.signals.acts || NO_ACTS).counters || 0);
  if (a === "elsewhere" && x.o.flicker && /\benter(?:s|ed)? from exile\b/.test(g.when)) return Math.max(known, often(x.o.flicker[0].repeat) ? 2 : 1);   // what is exiled and comes right back enters from exile
  if (a === "life_change") return Math.max((r.signals.acts || NO_ACTS).life_gain || 0, (r.signals.acts || NO_ACTS).life_loss || 0);
  if (a === "storied") return !own && (x.artifact || x.saga || r.legendary) || (own || tokensOf(x, t => true)).some(t => t.types.indexOf("artifact") >= 0) ? 2 : 0;
  if (a === "grown") return own ? (r.pt && r.pt[0] >= g.n ? 2 : 0) : lifts({ on: "have", powerMin: g.n }, x) ? 2 : 0;   // "if her power is 4 or greater"
  if (a === "built_up") return own ? Math.max(known, 1) : known;    // its own clock runs by itself, it only takes a while
  if (a === "opp_life_loss") return Math.max((r.signals.acts || NO_ACTS).burn || 0, (x.o.face_damage || []).reduce((n, f) => Math.max(n, often(f.repeat) ? 2 : 1), 0), !own && slips(x) ? 2 : 0);
  if (a === "creature_died" && g.n > 1) return known > 1 ? 2 : 0;    // "if two or more creatures died this turn": one removal spell is not enough, a free outlet or a sweep is
  return known;
}
// "... if none of them were cast or no mana was spent to cast them": what brings a creature card into play without a cast.  by: the ability, how: in words.  Airbend is none, because you cast the card again
const CREATURELY = f => !f || typeof f !== "object" || !f.types && !f.sub || !!f.types && f.types.indexOf("creature") >= 0 || !!f.sub && f.sub.some(s => NO_CREATURE_TYPE.indexOf(s) < 0);
function freeEntry(x) {
  const l = []; (x.o.flicker || []).forEach(s => { if (!s.airbend && CREATURELY(s.what)) l.push({ by: s, how: " blinks a creature, and that comes back without being cast" }); }); ontoTable(x).forEach(r => { if (canBring(r.what, ["creature"])) l.push({ by: r, how: " puts a creature from the graveyard onto the battlefield" }); });
  (x.o.cheat_into_play || []).forEach(s => { if (/\b(?:creature|permanent)\b/.test(s.what || "") && CREATURELY(s.filter)) l.push({ by: s, how: " can put a creature into play without a cast" }); }); if (x.creature) (x.o.discard_fodder || []).forEach(d => { if (d.returns === "battlefield") l.push({ by: d, how: " comes back from the graveyard without being cast" }); }); tokensOf(x, t => t.faceDown).forEach(t => l.push({ by: t, how: " puts a card face down onto the battlefield" }));
  return l.find(f => often(f.by.repeat)) || l[0] || null;
}
const big = (v, n) => v === "X" || v === "double" || v >= n;
function fitsSize(g, power, toughness, varies) { return (g.powerMin === undefined || varies || big(power, g.powerMin)) && (g.powerMax === undefined || !varies && typeof power === "number" && power <= g.powerMax) && (g.toughnessMin === undefined || varies || big(toughness, g.toughnessMin)) && (g.ptMax === undefined || !varies && (typeof power === "number" && power <= g.ptMax || typeof toughness === "number" && toughness <= g.ptMax)) && (g.ptMin === undefined || varies || big(power, g.ptMin) || big(toughness, g.ptMin)); }
// "you attack while creatures you control have total power 8 or greater": half of that on one card, tokens that keep coming or a bonus for everyone
function heaps(g, r, x, own) {
  const half = (g.totalPower || g.totalToughness) / 2, of = (p, t) => g.totalPower ? p : t; if (x.creature && (r.ptVaries || of(x.power, x.toughness) >= (own ? 2 * half : half))) return true;
  return (own || tokensOf(x, t => true)).some(t => t.types.indexOf("creature") >= 0 && !t.amass && (keeps(t) && big(of(t.power, t.toughness), 1) || of(t.power, t.toughness) === "X" || nTok(t) * of(t.power, t.toughness) >= half)) || !own && lifts(g, x);
}
// does its bonus bring a creature up to that size?  What is checked as a creature enters takes a lasting bonus for the whole team
function lifts(g, x) {
  const total = g.totalPower || g.totalToughness, side = g.powerMin !== undefined || g.totalPower ? "p" : g.toughnessMin !== undefined || g.totalToughness ? "t" : null; if (!side) return false;
  const pumps = (x.o.pump || []).concat(x.late.pump || []), puts = (x.o.counters || []).concat(x.late.counters || []).filter(c => c.counter === "+1/+1");
  if (g.on === "enters") return pumps.some(p => p.to === "team" && !p.untilEndOfTurn && big(p[side], 1)) || puts.some(c => c.enters && c.on === "team");
  return pumps.some(p => p.to === "team" ? big(p[side], 1) : big(p[side], total ? 3 : 2)) || puts.some(c => often(c.repeat) && c.repeat !== "once_ever" || big(c.n, 2));
}
// a split card, an Adventure or an Omen is cast one half at a time, so its other half can be the big spell
function bigHalf(g, x) { return g.mvMin !== undefined && g.on !== "enters" && !(g.types && g.types.indexOf("instant") < 0) && (x.o.noncreature_spell || []).some(n => n.mv + (n.spree || 0) >= g.mvMin && (n.spell || !g.types)); }
function isOne(g, r, x) {
  if (bigHalf(g, x)) return true;
  if (g.act || g.totalPower || g.totalToughness || isSize(g) && (g.mvMin !== undefined ? x.land || !(x.mv >= g.mvMin || x.xCost) || !!x.less && x.less[0] === "each" && x.less[1] < g.mvMin && (g.spent || /\bspent\b/.test(g.when)) || !!g.notTypes && g.notTypes.some(t => r.types.indexOf(t) >= 0) : !x.creature || (g.ptMax !== undefined || g.powerMax !== undefined) && x.zeroX || !fitsSize(g, g.powerMin !== undefined && r.pt && r.pt[0] > x.power ? r.pt[0] : x.power, x.toughness, r.ptVaries))) return false;
  if (g.on === "cast" && x.land) return false;                     // "whenever you cast an enchantment spell": a land is never cast
  if (g.theirs || g.token && !g.either || g.legendary && !r.legendary || g.kw && x.kw.indexOf(g.kw) < 0 || g.faceDown && x.kw.indexOf("disguise") < 0 && x.kw.indexOf("morph") < 0) return false;
  const kin = !!g.sub && (g.sub.some(s => r.sub.indexOf(s) >= 0 || SIDE_KINDS[s] && r.back && new RegExp("\\b" + s + "\\b").test(r.back.typeLine || "")) || !!r.changeling && g.sub.some(s => NO_CREATURE_TYPE.indexOf(s) < 0)), type = !!g.types && (g.all ? g.types.every(t => r.types.indexOf(t) >= 0) : g.types.some(t => r.types.indexOf(t) >= 0));
  return g.either ? kin || type : (!g.sub || kin) && (!g.types || type);
}
const CARDS_ONLY = { cast: 1, graveyard: 1, hand: 1 }, KEYS = new WeakMap();
function groupKey(g) { let k = KEYS.get(g); if (k === undefined) { k = [g.sub, g.types, g.all, g.either, g.token, g.legendary, g.nontoken, g.kw, g.faceDown, g.theirs, !!CARDS_ONLY[g.on], g.act, g.act ? g.n : "", isSize(g) ? [g.powerMin, g.powerMax, g.ptMax, g.ptMin, g.toughnessMin, g.totalPower, g.totalToughness, g.mvMin, g.notTypes, g.on === "enters"] : "", g.theirs ? g.when : ""].join("|"); KEYS.set(g, k); } return k; }
function makesSome(g, tokens) {                                    // the best of these token makers whose tokens count, or null
  if (g.theirs || g.nontoken || g.legendary || CARDS_ONLY[g.on] || g.act || g.mvMin !== undefined || g.totalPower || g.totalToughness) return null; const size = isSize(g);
  const l = tokens.filter(t => { if (size && (t.types.indexOf("creature") < 0 || !fitsSize(g, t.power, t.toughness))) return false; if (g.faceDown || g.kw && (t.kw || []).indexOf(g.kw) < 0) return !!g.faceDown && !!t.faceDown; const kin = !!g.sub && (t.sub || []).some(s => g.sub.indexOf(s) >= 0), type = !!g.types && (g.all ? g.types.every(q => t.types.indexOf(q) >= 0) : g.types.some(q => t.types.indexOf(q) >= 0)); return g.either ? kin || type || !!g.token : (!g.sub || kin) && (!g.types || type); });
  return l.find(keeps) || l[0] || null;
}
function asksOf(x) {                                               // the special cards its own text asks for
  if (x.asks) return x.asks; const a = x.asks = { sub: {}, types: {}, acts: {}, kw: {} }, w = x.w, all = (k, f) => (w[k] || []).forEach(f), kin = l => (l || []).forEach(s => { a.sub[s] = true; }), group = (f, team) => { const g = specialGroup(f, team); if (!g) return; kin(g.sub); (g.types || []).forEach(t => { if (!COMMON_TYPE[t]) a.types[t] = true; }); if (g.token) a.token = true; if (g.legendary) a.legendary = true; };
  all("subtype_bodies", k => kin(k.sub)); all("free_spells", k => kin([].concat(k.sub || []))); all("tappers", k => group(k.filter)); all("attackers", k => group(k.group, true)); all("connect", k => group(k.group, true)); all("big_target", k => group(k.filter)); all("sac_fodder", k => group(k.what)); all("counters_placed", k => group(k.filter));
  all("creature_dies", k => { if (k.theirs) return; kin(k.only); if (k.what !== "creature") a.types[k.what] = true; }); all("any_spell", k => { if (k.legend) a.legendary = true; if (k.treasure) a.sub.Treasure = true; });
  ["any_spell", "instant_or_sorcery"].forEach(kind => all(kind, k => { if (k.colorless) a.acts.colorless_spell = true; if (k.multicolor) a.acts.multicolored_spell = true; if (k.hasX) a.acts.x_spell = true; }));   // a card that pays for X spells is played with X spells
  for (const k in w) w[k].forEach(v => { const g = v.reach; if (!g) return; kin(g.sub); (g.types || []).forEach(t => { if (!COMMON_TYPE[t]) a.types[t] = true; }); if (g.token) a.token = true; if (g.legendary) a.legendary = true; });   // a card that can only improve Goblins is played with Goblins
  if (w.artifact_enters || w.artifact_bodies) a.types.artifact = true; if (w.enchantment_enters) a.types.enchantment = true; if (w.token_enters || w.tokens_made) a.token = true; if (w.legendary_bodies) a.legendary = true;
  // a card that waits for crimes is played with cards that commit them, and one that pays for big creatures with big creatures
  const waits = g => { if (g.act) a.acts[g.act] = true; else { if (g.powerMin || g.ptMin) a.big = true; if (g.powerMax !== undefined || g.ptMax !== undefined) a.small = true; if (g.mvMin >= 4) a.dear = true; if (g.totalPower || g.totalToughness) a.heap = true; if (g.kw) a.kw[g.kw] = true; } (g.also || []).forEach(waits); };
  [x.o, x.late].forEach(from => { for (const k in from) from[k].forEach(s => { if (s.gate) waits(s.gate); if (s.per) waits(s.per); }); }); for (const k in w) { (FUEL_OF[k] || []).forEach(d => { a.acts[d] = true; }); w[k].forEach(v => { if (v.gate) waits(v.gate); if (v.reach) waits(v.reach); if (v.powerMin >= 4) a.big = true; if (v.powerMax <= 2) a.small = true; if (v.minManaSpent >= 4) a.dear = true; if (v.power >= 8) a.heap = true; if (v.form === "crew" || v.form === "saddle" || v.form === "station") a.acts[v.form] = true; }); } return a;
}
const FUEL_OF = { opponent_life_loss: ["opp_life_loss"], creature_died: ["creature_died"], creature_dies: ["creature_died"], creature_enters: ["uncast"], life_gain: ["life_gain", "life_change"], draw: ["second_draw"], discard_outlet: ["discard"], exhaust_activation: ["exhaust"], modal_choice: ["dilemma"], scry_or_surveil: ["scry"], leaves_graveyard: ["leaves_graveyard"], permanents_to_graveyard: ["graveyard", "descend"], graveyard_fuel: ["graveyard", "descend"], counters_placed: ["counters", "any_counter", "modified"], counter_threshold: ["built_up"], bounced_permanent: ["pick_up"], targeted_by_you: ["own_target"], noncreature_spell: ["second_spell"], instant_or_sorcery: ["second_spell"], any_spell: ["second_spell"] };
// "Whenever you face a dilemma, if you faced one this turn": where the fuel itself is the condition, a card that is fuel meets it
function ownFuel(w) { const g = w.gate; return w.how === "ferocious" || !!w.fromExile || g.mvMin !== undefined && !!w.minManaSpent || !!g.act && (FUEL_OF[w.kind] || []).indexOf(g.act) >= 0; }
const THEY_DIE = /\bcreatures? an opponent controls (?:would die|dies?)\b/;
function kills(x) { return !x.land && (x.o.removal || []).find(r => r.speed !== "trigger" && (r.mode === "damage" ? r.n === "X" || r.n >= 2 : (r.mode === "destroy" || r.mode === "fight") && /creature|nonland permanent/.test(r.what || "") && !/you control/.test(r.what))); }
function bringsFor(g, r, x) {
  if (g.theirs) return THEY_DIE.test(g.when) && !!kills(x); const a = asksOf(x);
  if (g.act) return deedBy(g, r, x) > 0 || !!a.acts[g.act] || g.act === "counters" && !!a.acts.any_counter || g.act === "any_counter" && !!a.acts.counters; if (g.totalPower || g.totalToughness) return heaps(g, r, x) || !!a.heap;
  if (isSize(g)) return isOne(g, r, x) || !!makesSome(g, tokensOf(x, () => true)) || lifts(g, x) || !!(g.mvMin !== undefined ? a.dear : g.powerMax !== undefined || g.ptMax !== undefined ? a.small : a.big);
  return isOne(g, r, x) || !!makesSome(g, tokensOf(x, () => true)) || !!(g.token && x.o.token_copy && (!g.sub || g.either)) || !!g.sub && g.sub.some(s => a.sub[s]) || !!g.types && !g.token && (g.all ? a.types.artifact && g.types.indexOf("artifact") >= 0 : g.types.some(t => a.types[t])) || !!g.token && (!g.sub || g.either) && a.token || !!g.legendary && !g.sub && a.legendary || !!g.kw && !g.sub && !!a.kw[g.kw];
}
// one such card on the table is enough, turn after turn
const STAYS = { control: 1, have: 1, attacks: 1, connects: 1, tapped: 1, tap: 1, is: 1, counter: 1, event: 1 };
// 2: as often as it says.  1: once, through the partner's own arrival or its one batch of tokens.  0: not with these two cards
function runsAlone(g, brings, B, bx, free) {                      // the same for this one condition, without those that stand beside it
  let n = brings(g) ? 2 : g.self ? STAYS[g.on] && !g.act ? 2 : 1 : 0;
  if (n < 2 && g.act) return Math.max(n, deedBy(g, B, bx, free)); if (n < 2 && (g.totalPower || g.totalToughness)) return heaps(g, B, bx, free) ? 2 : n;
  if (n < 2) {
    const t = makesSome(g, free), many = g.n || 1; if (t && (keeps(t) || nTok(t) >= many)) n = Math.max(n, keeps(t) || STAYS[g.on] ? 2 : 1);
    if (!g.other && many < 2 && isOne(g, B, bx)) n = Math.max(n, STAYS[g.on] ? 2 : g.on === "enters" || g.on === "dies" || g.on === "leaves" ? 1 : 0);
  }
  return n;
}
function runs(g, brings, B, bx, free) { let n = runsAlone(g, brings, B, bx, free); (g.also || []).forEach(h => { if (n) n = Math.min(n, runs(h, brings, B, bx, free)); }); return n; }
// the conditions that nobody meets: the first of them that only a few decks meet, else the first one
function missing(g, brings, B, bx, free) { const l = [g].concat(g.also || []).filter(h => !runsAlone(h, brings, B, bx, free)); return l.find(h => !isBroad(h)) || l[0]; }
const GROUP_BONUS = { counters: "on", grant: "to", pump: "to", untap: "to" };
function special(f) { const t = f.types; return !!(f.sub || f.token || f.legendary || f.kw || f.powerMin >= 4 || f.powerMax <= 2 || f.ptMax <= 2 || t && (t.length > 1 || !COMMON_TYPE[t[0]])); }   // a first quick look, before specialGroup()
const GROUPS = new WeakMap();                                       // cards with the same ability share its signal, so its special kind is worked out once
function groupOf(s) { const at = GROUP_BONUS[s.kind]; if (!at || !s.filter) return null; let g = GROUPS.get(s); if (g === undefined) GROUPS.set(s, g = /^(team|target|that)/.test(s[at] || "") ? specialGroup(s.filter, s[at] === "team") : null); return g; }
// which offers of a card are tied to a special kind of card, and which kinds that are. It never changes, so it is worked out once. Most cards have none
function tiesOf(r, x) {
  if (x.ties !== undefined) return x.ties; const l = [], kinds = [], keys = [], ask = g => { const k = groupKey(g); if (keys.indexOf(k) < 0) { keys.push(k); kinds.push(g); } (g.also || []).forEach(ask); };
  (x.late === NOTHING ? [x.o] : [x.o, x.late]).forEach((from, late) => { for (const k in from) from[k].forEach(s => { const g = groupOf(s); if (!s.gate && !s.per && !g) return; if (s.gate) ask(s.gate); if (s.per) ask(s.per); if (g) ask(g); l.push({ s: s, kind: k, late: late, group: g, one: !!g && !g.other && isOne(g, r, x), perOne: !!s.per && !s.per.other && s.per.on !== "graveyard" && isOne(s.per, r, x) }); }); });
  if (!l.length) return (x.ties = null);
  const t = (x.o.tokens || []).filter(q => q.certainty !== "opponent_chooses"); x.freeTokens = t.filter(q => !q.gate); x.tiedTokens = t.filter(q => q.gate);
  return (x.ties = { list: l, kinds: kinds, views: {} });
}
// The partner as it works in this pair. `brings` answers for the card being looked up, or for the pins of a deck.  shut: the abilities that stay off.
// An offer it returns can be marked once (the steady part is off), lone (only the partner itself gets the bonus) or few (its amount counts no other such card).
// The view depends on nothing but which of its special kinds are there, so each one is made once and kept.
function nextTo(brings, B, bx) {
  const T = tiesOf(B, bx); if (!T) return bx; const n = T.kinds.length; let bits = 0; for (let i = 0; i < n; i++) if (brings(T.kinds[i])) bits |= 1 << i;
  if (bits === (1 << n) - 1) return bx; return T.views[bits] || (T.views[bits] = viewOf(brings, B, bx, T.list));
}
function viewOf(brings, B, bx, ties) {                             // a Goblin that makes a Goblin for each Goblin needs no help: that count stays as it is
  let free = bx.freeTokens, swap = null, idle = 0; const shut = [], why = [], off = (s, g) => { shut.push(s); why.push(g); }, wait = (s, g) => { idle++; return Object.assign({}, s, { repeat: "one_shot", once: true, idle: g }); };
  if (bx.tiedTokens.length) { free = free.slice(); bx.tiedTokens.forEach(t => { const n = runs(t.gate, brings, B, bx, free); if (n) free.push(n > 1 ? t : Object.assign({}, t, { repeat: "one_shot" })); }); }
  for (let i = 0; i < ties.length; i++) {
    const t = ties[i], s = t.s; let q = s;
    if (s.gate) { const n = runs(s.gate, brings, B, bx, free); if (!n) { const g = missing(s.gate, brings, B, bx, free); off(s, g); q = idles(g) ? wait(s, g) : null; } else if (n < 2 && often(s.repeat)) { off(s, s.gate); q = Object.assign({}, q, { repeat: "one_shot", once: true }); } }
    if (q && !q.idle && s.per && !brings(s.per) && !(t.perOne && makesSome(s.per, free.filter(x => x.per && x.src === s.src)))) { const m = makesSome(s.per, free), n = (t.perOne ? 1 : 0) + (m ? nTok(m) : 0); if (!n) { off(s, s.per); q = isBroad(s.per) ? wait(s, s.per) : null; } else { q = Object.assign({}, q, { few: true }); ["n", "amount", "p", "t"].forEach(k => { if (s[k] !== undefined) q[k] = typeof s[k] === "number" ? s[k] * n : n; }); } }
    if (q && !q.idle && t.group && !brings(t.group)) { if (t.one || makesSome(t.group, free)) q = Object.assign({}, q, { lone: true }); else { off(s, t.group); q = isBroad(t.group) ? wait(s, t.group) : null; } }
    if (q === s) continue; if (!swap) swap = new Map(); swap.set(s, q);
  }
  if (!swap) return bx; const look2 = map => { const v = new Look(bx); v.shut = shut; v.why = why; v.o = swapped(bx.o, map); v.late = swapped(bx.late, map); v.freeTokens = free; return v; }, v = look2(swap);
  if (idle) { const firm = new Map(); swap.forEach((q, s) => firm.set(s, q && q.idle ? null : q)); v.firm = look2(firm); } return v;   // firm: the same partner without its idle abilities, for every channel but the first
}
const bodies = bx => bx.shut ? bx.freeTokens : tokensOf(bx, () => true);   // the tokens the partner makes next to this card
// "{3}: put a +1/+1 counter on target Goblin" is worth its mana only where Goblins are: in the deck around A, or the partner is one or makes them
function lands(g, brings, B, bx) { return brings(g) || !g.other && isOne(g, B, bx) || !!makesSome(g, bodies(bx)); }
function swapped(from, swap) { if (from === NOTHING) return from; const to = Object.create(null); for (const k in from) { const l = from[k]; let m = l; for (let i = 0; i < l.length; i++) if (swap.has(l[i])) { m = []; const last = []; l.forEach(s => { const q = swap.has(s) ? swap.get(s) : s; if (q) (q.idle ? last : m).push(q); }); m = m.concat(last); break; } if (m.length) to[k] = m; } return to; }   // what works stands before what waits
// exactly when an ability behind a gate works: "each time another Shrine you control enters", "while you control a Villain"
function timing(g) { const w = whenOf(g); if (/^the (?:creature|permanent|artifact) that (?:left|died) /.test(w)) return "if " + w; return (/ this turn$/.test(w) && !/^you (?:attack|cast|gain|draw|sacrifice|discard) /.test(w) || /\bmana was spent\b/.test(w) ? "if " : (/^(?:you control|there|it has|creatures you control have|you have|your life total is|an?(?:other)? creature of yours has)\b|^(?:it|he|she)'s /.test(w) && !/ while /.test(w)) ? "while " : /^(?:that|mana|you've|you attacked|you behold|you reveal or)\b|^it (?:was|had|targets)|\b(?:entered|attacked|was|were) | this way$/.test(w) ? "if " : "each time ") + w; }
function pace(c, plain) { return c.gate && !c.once ? timing(c.gate) : plain; }   // "again and again", unless a gate says when
function onCue(c) { return c.gate ? timing(c.gate) : "each time " + plainWhen(c.when); }
// "another Shrine", "a Goblin or an Orc", "an artifact"
function oneOf(g) {
  const names = (g.sub && g.sub.length === 5 && g.sub[0] === "Assassin" ? ["outlaw"] : g.sub || []).concat(g.either || !g.sub ? g.all ? [inOne(g.types)] : g.types || [] : [], g.either && g.token ? ["token"] : []), word = (g.legendary ? "legendary " : "") + (names.length ? listOr(names) : g.token || g.faceDown ? "" : "creature") + (g.token && !g.either ? (names.length ? " " : "") + "token" : "") + (g.faceDown ? "face-down creature" : "") + (g.kw ? " with " + g.kw : "") + (g.powerMin ? " with power " + g.powerMin + " or greater" : "") + (g.powerMax !== undefined ? " with power " + g.powerMax + " or less" : "") + (g.ptMax !== undefined ? " with power or toughness " + g.ptMax + " or less" : "") + (g.ptMin !== undefined ? " with power or toughness " + g.ptMin + " or greater" : "") + (g.mvMin ? " with mana value " + g.mvMin + " or greater" : "");
  return g.other ? "another " + word : an(word);
}
// A handshake that runs through a tied ability says so, unless its sentence already does. And when the steady half of that ability is off, the sentence says what it waits for.
// What neither of the two cards does, so that an idle ability stays idle
const LACKS = { opp_life_loss: "makes an opponent lose life", creature_died: "makes a creature die", no_spell: "gives you something else to do with your mana", crime: "targets an opponent or something of theirs", expend: "helps you spend that much", warp: "makes a permanent leave the battlefield", saddle: "is a creature that could saddle it", crew: "is a creature that could crew it", station: "helps to station it", graveyard: "fills your graveyard", descend: "puts permanent cards into your graveyard", leaves_graveyard: "takes cards out of your graveyard",
  second_spell: "makes a second spell easy", second_draw: "draws extra cards", life_gain: "gains life", life_change: "gains or costs you life", life_loss: "costs you life", scry: "scries or surveils", discard: "lets you discard", anyone_discards: "makes anyone discard", sacrifice: "sacrifices anything", counters: "puts +1/+1 counters on your creatures", any_counter: "puts counters on your creatures", modified: "modifies a creature", burn: "deals that kind of damage", own_target: "targets your own creatures", aimed_spell: "is a spell like that",
  elsewhere: "is cast from anywhere but your hand", their_turn: "can be cast then", pick_up: "returns your permanents to your hand", own_leaves: "makes a permanent of yours leave", two_enter: "brings two permanents at once", uncast: "puts a creature into play without a cast", storied: "is an artifact, a legend or a Saga", built_up: "speeds that up", grown: "makes it that big",
  colorless_spell: "is a colorless spell", multicolored_spell: "is a multicolored spell", x_spell: "has {X} in its cost",
  max_speed: "gets you there at once", five_colors: "brings five colors", exhaust: "has an exhaust ability", explore: "makes a creature explore", face_down: "brings anything face down", dilemma: "makes you choose", evidence: "collects evidence", forage: "forages", gift: "gives a gift", bend: "bends anything", tap_theirs: "taps their creatures" };
function lackOf(g) { return g.act ? /^(?:counters|any_counter)$/.test(g.act) && /\b(?:has an?(?: \+1\/\+1)?|had(?: an?| one or more)?|put a \+1\/\+1) counters? on it\b/.test(g.when) ? "puts one there" : g.other ? "brings that about without going away itself" : LACKS[g.act] : g.totalPower ? "brings much power" : g.totalToughness ? "brings much toughness" : g.mvMin !== undefined ? (g.on === "enters" ? "is that expensive" : "is " + (g.notTypes ? an("non" + g.notTypes[0] + " spell") : !g.types ? "a spell" : g.types[0] === "instant" ? "an instant or sorcery" : an(g.types[0] + " spell")) + " that big") : g.powerMax !== undefined || g.ptMax !== undefined ? "is or makes a creature that small" : "is, makes or pumps up a creature that big"; }
function waitsFor(g) { return g.theirs ? " That only works " + timing(g).replace(/^each time /, "when ") + (THEY_DIE.test(g.when) ? ", and neither card kills one." : ", and they decide when.") : g.when ? " That only works " + timing(g).replace(/^each time (?:it or )?/, "when ") + ", and neither card " + lackOf(g) + "." : " That takes " + (g.each ? g.each : oneOf(g)) + ", and neither card " + lackOf(g) + "."; }
function told(r, bx) { let t = told0(r, bx); const c = r.by; if (r.uses && !new RegExp("\\b" + r.uses[1] + " mana|\\{" + r.uses[1] + "\\}").test(t)) t += " " + r.uses[0] + " asks " + r.uses[1] + " mana for it" + (r.uses[2] ? " each time" : "") + "."; if (c && c.filter && c.filter.chosen && !/ type you choose|once you choose /.test(t)) t += " Only one creature type gets it: you choose that type as the card enters."; return c && c.anchor && t.indexOf(c.anchor) < 0 ? t + " That is its " + c.anchor + " mode, chosen as it enters: the other mode is off then." : t; }
function told0(r, bx) {
  const c = r.by; if (c && c.idle) return r.why + waitsFor(c.idle); if (r.waits) return r.why + waitsFor(r.waits); let t = r.why; if (c && c.amountIs && c.kind === "tokens" && t.indexOf(" makes X ") > 0) t += " X is " + c.amountIs + "."; const said = g => t.indexOf(whenOf(g)) >= 0;
  const also = () => r.met && !said(r.met) ? " " + bx.short + " works only " + timing(r.met).replace(/^each time (?:it or )?/, "when ") + "." : ""; if (!c || !c.gate && !bx.shut) return t + also();   // the partner's own condition, which one of the two cards meets. Said once is enough
  if (c.gate && !c.once && !said(c.gate)) t += " That works " + timing(c.gate) + ".";
  const off = bx.shut && (bx.o[c.kind] || []).indexOf(c) >= 0 && bx.shut.find(x => x.kind === c.kind && x.gate && often(x.repeat)); if (off && !said(off.gate)) t += (often(c.repeat) ? " There is more " : " It only repeats ") + timing(off.gate).replace(/^each time (?:it or )?/, "when ").replace(/^when it enters or (?=(?:you|an?|another|one|the) )/, "when ") + ".";
  return t + also();
}

// when a card that is no spell asks for its one choice
const CHOICE = { enters: " makes you choose as it enters", leaves: " makes you choose as it leaves the battlefield", activated: " lets you choose as you use its ability", trigger: " makes you choose when it triggers", other: " makes you choose once" };
// a creature that is expensive to cast, and a card that does something with your graveyard. guest: that card is the partner, so its line also tells what its ability waits for
function backAgain(w, O, wx, ox, guest) {
  const b = wayBack(w, O, wx, ox), needsCast = (ox.o.enters_value || []).some(e => e.castOnly); if (!b) return null; if (b.no) return { near: "other_cards_come_back", pull: 0.45, why: b.no };
  const by = guest ? b.by : undefined;
  if (b.free && b.by.bare) {                                         // "It's a Skeleton in addition to its other types and has no abilities": the body comes back, its text does not
    const p = O.pt || [0, 0], size = p[0] + "/" + p[1]; if (O.ptVaries || !(p[1] > 0)) return { near: "comes_back_bare", pull: 0.6, why: wx.short + " brings " + ox.short + " back without its abilities, and its size comes from one of them. It would be a 0/0 and die.", rules: ["613.1f", "704.5f"] };
    if ((ox.tier >= 2 || ox.o.enters_value) && p[0] < 5) return { near: "comes_back_bare", pull: 0.6, why: wx.short + " brings " + ox.short + " back without its abilities. A plain " + size + " is left of it.", rules: ["613.1f"] };
    return { s: Math.min(0.38, 0.1 + 0.042 * p[0] + 0.005 * Math.min(8, p[1])), by: by, why: ox.short + " costs " + ox.mv + " mana to cast, and " + wx.short + " brings it back without that cost. It has no abilities then, so you get a plain " + size + "." };
  }
  if (b.free && b.by.mass) return { s: (needsCast ? 0.5 : 0.62) * PRICE[Math.min(9, b.by.mana || 0)], by: by, why: ox.short + " costs " + ox.mv + " mana to cast, and " + wx.short + " brings it back without that cost, together with every other " + (b.by.graves === "all" ? "creature from all graveyards." : "card of that kind in your graveyard.") + (needsCast ? " You get the body, but not its enters bonus, which needs a cast." : "") };
  if (b.free) return { s: needsCast ? 0.3 : 0.42, by: by, why: ox.short + " costs " + ox.mv + " mana to cast, and " + wx.short + " brings it back without that cost." + (needsCast ? " You get the body, but not its enters bonus, which needs a cast." : "") };
  const price = ox.less ? "its own mana cost" : "its full " + ox.mv + " mana"; return { s: 0.24, by: by, why: b.hand ? wx.short + " returns " + ox.short + " to your hand. To cast it again you pay " + price + "." : wx.short + " lets you cast " + ox.short + " from your graveyard. You pay " + price + " for that." };
}
const PAID_WORDS = { kicked: "it was kicked", bargained: "it was bargained", "web-slinging": "it was cast using web-slinging", gift: "its gift was promised", sneak: "its sneak cost was paid", evidence: "evidence was collected as you cast it" };
// "Artifacts and creatures entering the battlefield don't cause abilities to trigger": beside such a card no ability triggers for an artifact or a creature that enters, its own arrival included
function silences(ox, wx, type) {
  const s = (ox.o.etb_silencer || []).find(s => s.types.indexOf(type) >= 0); if (!s) return null; const kinds = s.types.length > 3 ? "a permanent" : listOr(s.types.slice().sort().map(an)), itself = type === "creature" ? ox.creature : ox.artifact;
  return { near: "silenced", why: "While " + ox.short + " is in play, no ability triggers when " + kinds + " enters, so " + wx.short + " gets nothing" + (itself ? ", not even for " + ox.short + " itself." : "."), rules: ["603.6a", "603.10"] };
}
// "if you've gained 3 or more life this turn": how far one card's gain goes toward that, and what the sentence says
function lifeShare(w, n, again) { if (!w.n) return 1; const a = (n === "X" ? w.n : typeof n === "number" ? n : 1) * (again ? 2 : 1); return a >= w.n ? 1 : Math.max(0.35, a / w.n); }
function lifeTail(w, wx) { return w.counts ? ", and " + wx.short + " counts the life you gained that turn." : w.n ? ", toward the " + w.n + " life in one turn that " + wx.short + " asks for." : ", and " + wx.short + " asks whether you gained life that turn."; }
// creatures with much toughness (for a card that lets toughness deal the damage, or whose cost shrinks by it) and creatures with much power (for a cost that shrinks by the greatest power)
function bigBody(w, wx, ox, O, side) {
  const wild = w.how === "ferocious", cost = w.how === "cost" || wild, pays = wild ? v => "that is the power of 4 or more that " + wx.short + " asks for, and it " + (/^[a-z]+s\b/.test(w.effect) && !/^its\b/.test(w.effect) ? w.effect : "gets " + w.effect) + "." : v => cost ? wx.short + " costs " + v + " less." : "with " + wx.short + " it hits for " + v + ".";
  const worn = !cost && w.to === "attached" ? ((wx.o.pump || []).find(p => p.to === "attached" && !p.untilEndOfTurn && typeof p.t === "number") || { t: 0, p: 0 }) : { t: 0, p: 0 };   // Bark of Doran gives +0/+1 as well
  const of = (p, t) => side === "t" ? t + worn.t : p, fits = (p, t) => typeof p === "number" && typeof t === "number" && of(p, t) >= 4 && (cost || of(p, t) - (p + (worn.p || 0)) >= 2);
  if (ox.creature && !ox.zeroX && !O.ptVaries && fits(ox.power, ox.toughness) && ox.mv <= (cost ? 5 : 4) && ox.mv < (cost && !wild ? wx.mv : 99) && (cost || ox.kw.indexOf("defender") < 0 || !!wx.o.undefend))
    return { s: Math.min(0.92, 0.26 + 0.11 * of(ox.power, ox.toughness)) * (0.55 + 0.45 * cheap(ox.mv)), why: ox.short + " is " + an(ox.power + "/" + ox.toughness) + " for " + paid(ox) + ": " + pays(of(ox.power, ox.toughness)), rules: cost ? ["601.2f"] : ["510.1a"] };
  const t = tokensOf(ox, t => t.types.indexOf("creature") >= 0 && fits(t.power, t.toughness))[0];
  return t ? { s: Math.min(0.8, 0.2 + 0.1 * of(t.power, t.toughness)) * (0.55 + 0.45 * cheap(ox.mv)), by: t, why: ox.short + " makes " + an(t.power + "/" + t.toughness) + " token: " + pays(of(t.power, t.toughness)), rules: cost ? ["601.2f"] : ["510.1a"] } : null;
}
// what an activated ability costs on top of its card: "and 1 more each time, from the turn after it arrives"
function useCost(g) { return (g.mana ? " and " + g.mana + " more each time" : "") + (g.sick ? ", from the turn after it arrives" : g.taps ? ", and it taps for that" : ""); }
// "a +2 of Garruk becomes +3": the printed plus steps of a planeswalker under a bonus that also counts costs. null: it has no plus ability
function plusWords(L, m, name) {
  if (L && L.noPlus) return null; const steps = L ? uniq(L.steps.map(s => s.n).filter(n => n === "+X" || n > 0)) : [1], more = n => n === "+X" ? (m.plus ? "+X and " + m.plus + " more" : "twice X") : "+" + (m.plus ? n + m.plus : n * (m.times || 2));
  return steps.length ? listOf(steps.map((n, i) => (name ? i ? "a " : "a " : "its ") + (n === "+X" ? "+X" : "+" + n) + (name && !i ? " of " + name : "") + " becomes " + more(n))) : null;
}
// the creatures a bonus for the team really reaches, in words. null: the whole team
function teamWords(f, g, all) {
  f = f || {}; if (f.chosen) return { w: "each " + (f.other ? "other " : "") + "creature of the type you choose", one: true }; const twin = g && all && (f.powerMax !== undefined || f.toughnessMax !== undefined) && f.ptMax === undefined ? all.find(x => x !== g && x.kw === g.kw && x.to === g.to && x.src === g.src && x.filter && (f.powerMax !== undefined ? x.filter.toughnessMax === f.powerMax : x.filter.powerMax === f.toughnessMax)) : null;   // two rows for one printed "power or toughness 1 or less"
  if (twin) f = Object.assign({}, f, { ptMax: f.powerMax !== undefined ? f.powerMax : f.toughnessMax });
  const size = f.ptMax !== undefined ? " with power or toughness " + f.ptMax + " or less" : f.powerMax !== undefined ? " with power " + f.powerMax + " or less" : f.powerMin !== undefined ? " with power " + f.powerMin + " or greater" : f.toughnessMin !== undefined ? " with toughness " + f.toughnessMin + " or greater" : f.toughnessMax !== undefined ? " with toughness " + f.toughnessMax + " or less" : "", more = (f.kw ? " with " + f.kw : "") + (f.withCounter ? " with a counter on it" : ""), both = !!f.types && f.types.length > 1 && !f.any && !f.either;
  if (f.sub && !f.either) return { w: "each " + (f.other ? "other " : "") + listOr(f.sub) + " you control" + size + more, one: true };
  if (!size && !more && !f.token && !both && !f.legendary) return null; return { w: "your " + (f.legendary ? "legendary " : "") + (f.token ? "creature tokens" : both ? inOne(f.types) + "s" : "creatures") + size + more.replace(" on it", " on them"), one: false };
}
function oneTarget(c, x) { const n = c && x && x.one && x.one.has(c) ? x.short : null; return n ? " If you choose several of " + poss(n) + " modes and their only target is gone by then, none of them happens." : ""; }
// FEED[want kind](want, W, O, wx, ox): does card O feed this want of card W?   -> { s: 0..1, why, rules? }  |  { near, why }  |  null
const FEED = {
  // "This creature doesn't untap during your untap step": vigilance keeps it untapped through its attack, and an untap effect stands in for the step
  untap_skip: (w, W, O, wx, ox) => {
    const v = (ox.o.grant || []).find(g => g.kw === "vigilance" && hits(W, wx, g) && !g.untilEndOfTurn), u = (ox.o.untap || []).find(u => u.to !== "self" && u.to !== "target_opp" && !(u.filter && u.filter.token) && hits(W, wx, { to: u.to === "team" ? "team" : "target", filter: u.filter }));
    return v ? { s: 0.8 * (0.6 + 0.4 * cheap(ox.acc)), by: v, why: ox.short + " gives " + wx.short + " vigilance: attacking no longer taps it, so the untap step it skips is not missed.", rules: ["702.20b", "502.3"] }
      : u ? { s: (often(u.repeat) ? 0.7 : 0.4) * (0.6 + 0.4 * cheap(ox.mv + (u.mana || 0))), by: u, why: ox.short + " untaps " + wx.short + (often(u.repeat) ? " " + pace(u, "turn after turn") : " once") + ", which its own untap step does not do.", rules: ["502.3"] } : null;
  },
  // "put target creature card from that player's graveyard onto the battlefield under your control": a card that kills their creatures puts them there
  opponent_graveyard: (w, W, O, wx, ox) => { const l = (ox.o.mills_them || [])[0]; if (l) { const n = l.n === "X" ? 3 : l.n; return { s: Math.min(0.72, (0.26 + 0.06 * n) * (often(l.repeat) ? 1.25 : 1)) * (0.55 + 0.45 * cheap(ox.mv + (l.mana || 0))), by: l, why: ox.short + " mills the opponent" + (l.gate || l.once ? "" : often(l.repeat) ? " again and again" : "") + ", and " + wx.short + " can take a creature out of that graveyard for you.", id: "their_graveyard" }; } const r = (ox.o.removal || []).find(r => r.speed !== "trigger" && (r.mode === "damage" ? r.n === "X" || r.n >= 3 : (r.mode === "destroy" || r.mode === "fight") && /creature|nonland permanent/.test(r.what || "") && !/you control/.test(r.what))); return r && !ox.land ? { s: (0.5 + (often(r.repeat) ? 0.1 : 0)) * (0.55 + 0.45 * cheap(ox.mv + (r.mana || 0))), by: r, why: ox.short + " kills their creature, and " + wx.short + " takes it out of their graveyard for you." } : null; },
  // "target instant or sorcery card in your graveyard gains flashback": a cheap instant or sorcery is cast a second time for its mana cost
  spell_to_recast: (w, W, O, wx, ox) => { if (w.types) {
      const half = (ox.o.noncreature_spell || []).find(n => n.face && n.spell), tale = half && (ox.o.cast_elsewhere || []).some(e => e.how === "adventure"), kind = w.types.indexOf("instant") >= 0 || w.types.indexOf("sorcery") >= 0, plain = !ox.land && !ox.xCost && ox.mv <= 5 && (ox.spell ? kind : ox.artifact ? w.types.indexOf("artifact") >= 0 : ox.creature ? w.types.indexOf("creature") >= 0 : ox.enchantment && w.types.indexOf("enchantment") >= 0), leaves = (O.signals.wants || []).some(q => q.kind === "mana_sink" && q.once) || (ox.o.sac_fodder || []).some(f => !/tokens$/.test(f.what));
      if (tale && kind) return { s: 0.6 * (0.6 + 0.4 * cheap(half.mv)), why: ox.short + " has an Adventure. From your graveyard " + wx.short + " can cast " + O.name.split(" // ")[1] + ", and then the " + (ox.land ? "land" : ox.creature ? "creature" : ox.artifact ? "artifact" : "enchantment") + " is waiting in exile: two plays from one dead card.", rules: ["601.3e", "716.3d"], id: "adventure_from_graveyard" };
      return plain && (ox.spell || leaves) ? { s: (0.4 + (ox.o.removal || ox.o.draw ? 0.1 : 0)) * (0.6 + 0.4 * cheap(ox.mv)), why: ox.short + " goes to the graveyard " + (ox.spell ? "once it is cast" : "through its own ability") + ", and " + wx.short + " can cast it a second time from there.", id: "second_cast" } : null; }
    const n = (ox.o.noncreature_spell || []).find(n => n.spell && !n.face); if (!n || !ox.spell || ox.xCost || ox.mv > 4) return null; return { s: (0.42 + (ox.tier >= 2 ? 0.1 : 0) + (ox.o.removal || ox.o.draw ? 0.08 : 0)) * (0.6 + 0.4 * cheap(ox.mv)), why: wx.short + " gives " + ox.short + " " + w.how + " for a turn: you cast it again from your graveyard for " + (w.free ? "its mana cost, or for nothing at best" : ox.mv + " mana") + ", then it is exiled.", rules: [w.how === "harmonize" ? "702.180a" : "702.34a"] }; },
  opponent_life_loss: (w, W, O, wx, ox) => {
    const tail = " Then " + (w.effect === "a bigger body" ? wx.short + " enters bigger." : wx.short + " " + (/^[a-z]+s\b/.test(w.effect) && !/^(?:its|a)\b/.test(w.effect) ? w.effect : "gets " + w.effect) + "."), soon = f => !w.before_combat || f.window !== "combat" && f.window !== "end_step";
    const f = (ox.o.face_damage || []).filter(soon).sort((a, b) => (often(b.repeat) ? 1 : 0) - (often(a.repeat) ? 1 : 0))[0], price = ox.mv + (f && f.mana || 0);
    if (f) return { s: (often(f.repeat) ? 0.82 : 0.6) * (0.55 + 0.45 * cheap(price)) * (f.window === "combat" ? 0.85 : 1), by: f, why: ox.short + (f.window === "combat" ? " costs an opponent life when you attack" : " makes an opponent lose life without combat damage") + (f.gate ? "" : often(f.repeat) ? f.window === "combat" ? ", blocked or not" : ", turn after turn" : f.window === "etb_immediate" ? " as it enters" : "") + "." + tail, id: "noncombat_life_loss" };
    const r = (O.signals.acts || NO_ACTS).burn && !ox.land && (ox.o.removal || []).find(r => r.mode === "damage"); if (r) return { s: (often(r.repeat) ? 0.74 : 0.42) * (0.55 + 0.45 * cheap(ox.mv + (r.mana || 0))), by: r, why: ox.short + " can point its damage at the opponent." + tail, id: "noncombat_life_loss" };
    return !w.before_combat && slips(ox) && ox.mv <= 3 && !(ox.flags.attack_condition) ? { s: 0.4 * cheap(ox.mv) + 0.1, why: ox.short + " " + (ox.kw.indexOf("flying") >= 0 ? "flies" : ox.kw.indexOf("menace") >= 0 ? "has menace" : "can't be blocked") + ", so its hits land early." + tail, id: "easy_hit" } : null;
  },
  // "if a creature died this turn": yours or theirs, unless the card says "under your control"
  creature_died: (w, W, O, wx, ox) => {
    const known = (O.signals.acts || NO_ACTS).creature_died || 0; if (!known || w.n > 1 && known < 2) return null;
    const o = (ox.o.sac_outlet || []).find(x => !x.what.types && !x.what.sub || (x.what.types || []).indexOf("creature") >= 0), r = !o && !w.yours && kills(ox); if (!o && !r && (w.yours || ox.land)) return null;
    const use = o || r || null, thing = o && o.what.token ? "a token" : "a creature", again = o ? often(o.repeat) && !o.when : r ? often(r.repeat) : known > 1, price = ox.mv + (use && use.mana || 0);
    return { s: (o ? again ? 0.8 : 0.5 : r ? again ? 0.7 : 0.5 : again ? 0.46 : 0.36) * (0.55 + 0.45 * cheap(price)), by: use || ox.one && Array.from(ox.one)[0] || undefined, why: ox.short + (o ? " sacrifices " + thing + (again ? " whenever you need it" : "") : r ? " kills a creature first" : " makes a creature die") + ". A death in the same turn is what " + wx.short + " asks for, and it gets " + (/^(?:a|its|flash)\b/.test(w.effect) ? w.effect : "its bonus: it " + w.effect) + ".", id: "a_death_this_turn" };
  },
  // Storied: three artifacts, legends and Sagas, once. After that the story stays, whatever happens to them (rule 702.195)
  storied: (w, W, O, wx, ox) => {
    const piece = !ox.spell && (ox.artifact || ox.saga || !!O.legendary), t = tokensOf(ox, t => t.types.indexOf("artifact") >= 0 || t.legendary)[0], n = Math.min(3, (piece ? 1 : 0) + (t ? nTok(t) : 0)); if (!n || ox.mv > 4 || n < 2 && ox.mv > 1 || n < 2 && ox.land) return null;
    return { s: n >= 2 ? (0.4 + 0.12 * n) * (0.5 + 0.5 * cheap(ox.mv)) : 0.33, by: t, why: n >= 2 ? ox.short + (piece ? " and its token are" : " makes") + " " + (n === 2 ? "two" : "three") + " of the three pieces for the story of " + wx.short + (piece ? "" : "") + ". It has to be true only once, then " + w.effect + " stays on." : ox.short + (piece ? " is" : " makes") + " one of the three pieces for the story of " + wx.short + ", for " + paid(ox) + ". It has to be true only once.", rules: ["702.195a"], id: "story_piece" };
  },
  // "the number of lands you control": a land from the library is one more, and so is an extra land drop. A land that is sacrificed for another one is not
  land_count: (w, W, O, wx, ox) => { const l = !ox.land && (ox.o.land_enters || [])[0], n = !l ? 0 : (l.n === "X" ? 2 : l.n) - (l.forLands || 0); return n > 0 ? { s: Math.min(0.92, l.landFrom === "hand" ? often(l.repeat) ? 0.52 : 0.3 : often(l.repeat) ? 0.76 : 0.34 + 0.15 * n) * (ox.mv <= 3 ? 1 : 0.8), by: l, why: ox.short + (l.extraDrop ? often(l.repeat) ? " gives you an extra land drop every turn" : " lets you play one more land this turn" : l.forLands ? " puts " + l.n + " lands into play for the " + (l.forLands > 1 ? l.forLands + " that you sacrifice" : "one that you sacrifice") : " puts " + (l.n > 1 ? l.n + " extra lands" : "an extra land") + " into play" + (often(l.repeat) ? " again and again" : "")) + ", and " + wx.short + " counts your lands" + (w.effect === "its size" ? ": it stays that much bigger." : "."), id: "more_lands" } : null; },
  // "its base power and toughness become equal to ~'s power and toughness": best on a small creature that is hard to block (layer 7b, so counters and pumps still add up)
  small_attackers: (w, W, O, wx, ox) => { const twice = ox.kw.indexOf("double strike") >= 0; if (!ox.creature || ox.zeroX || ox.mv > 3 || O.ptVaries || ox.kw.indexOf("defender") >= 0 || !(slips(ox) || twice || ox.kw.indexOf("trample") >= 0) || ox.power > w.power - 2) return null;
    return { s: Math.min(0.9, 0.3 + 0.1 * (w.power - ox.power) + (twice ? 0.2 : 0)) * (0.6 + 0.4 * cheap(ox.mv)), why: ox.short + " is " + an(ox.power + "/" + ox.toughness) + " with " + (twice ? "double strike" : ox.kw.find(k => SLIPS[k] || k === "trample") || "an attack nobody can block") + ". When " + wx.short + " attacks, it can hit as " + an(w.power + "/" + w.toughness) + " that turn.", rules: ["613.4b"], id: "borrowed_size" }; },
  // "~ has all activated abilities of all Elf cards in your graveyard"
  graveyard_abilities: (w, W, O, wx, ox) => {
    if (!ox.creature || !(O.changeling || w.sub.some(s => O.sub.indexOf(s) >= 0))) return null; const k = (ox.w.mana_sink || []).filter(k => !k.zone && !k.perTrigger && !k.special && !k.called).sort((a, b) => a.amount - b.amount)[0], m = (ox.o.mana || []).find(m => m.window !== "combat" && m.holder === "itself" && often(m.repeat)); if (!k && !m) return null;
    return { s: Math.max(0.3, (k && k.weight >= 2 ? 0.66 : 0.46) - 0.04 * (k && !m ? k.amount : 0)) + (ox.mv <= 2 ? 0.06 : 0), why: ox.short + " has an activated ability. Once it lies in your graveyard, " + wx.short + " has that ability too" + (k ? "" : " and makes mana") + ".", rules: ["113.3b"], id: "lends_an_ability" };
  },
  high_toughness: (w, W, O, wx, ox) => bigBody(w, wx, ox, O, "t"),
  high_power: (w, W, O, wx, ox) => bigBody(w, wx, ox, O, "p"),
  noncreature_spell: (w, W, O, wx, ox) => spellFeed(w, wx, ox, false, O, W),
  instant_or_sorcery: (w, W, O, wx, ox) => spellFeed(w, wx, ox, true, O, W),
  any_spell: (w, W, O, wx, ox) => {
    const prep = ox.o.cast_elsewhere && preparedCopy(ox); if (w.prepared) return prep ? { s: (prep.steady ? 0.82 : 0.66) * (0.55 + 0.45 * cheap(ox.mv)) * (1 - 0.06 * Math.min(5, prep.mana)), by: prep.by, why: "Once " + ox.short + " is prepared, you cast " + spellOf(O) + " for " + prep.mana + " mana. That is a prepared spell, the only kind " + wx.short + " counts." } : null;
    if (ox.land || w.special) return null;
    const n = (ox.o.noncreature_spell || [])[0], again = n && n.castAgainFor !== undefined, quick = n && n.window === "instant_any" ? "an instant" : ox.kw.indexOf("flash") >= 0 ? "a flash card" : "", few = ox.mv + " mana";
    const only = (ok, most, what) => ok && ox.mv <= most ? { s: 0.5 * cheap(ox.mv) + (again ? 0.14 : 0), why: ox.short + " is " + what + " for " + few + ", and " + wx.short + " counts only those." } : null;
    if (w.minManaSpent) return ox.mv >= w.minManaSpent && ox.mv <= 6 ? paidFor(w, wx, ox, { s: 0.5, why: ox.short + " costs " + ox.mv + ", enough for " + wx.short + " to trigger." }, ox.mv) : null;
    if (w.treasure) { const t = tokensOf(ox, t => (t.sub || []).indexOf("Treasure") >= 0 && !t.noSac)[0]; return t ? { s: (often(t.repeat) ? 0.8 : 0.56) * (ox.mv <= 4 ? 1 : 0.75), by: t, why: ox.short + " makes Treasure, and " + wx.short + " pays you when Treasure mana goes into a spell." } : null; }
    if (w.expend) {
      const m = (ox.o.mana || []).find(m => m.window !== "combat" && !m.only && !m.conditional && !m.mana && m.holder === "itself"), k = (ox.w.mana_sink || []).find(k => !k.perTrigger && !k.special && !k.onlyFor && !k.once && k.amount >= 1 && k.amount <= 4);
      return m && ox.mv <= 3 ? { s: (0.62 * cheap(ox.mv) + (often(m.repeat) ? 0.1 : 0)) * (m.notFor ? 0.7 : 1), by: m, why: ox.short + (m.notFor ? " makes extra mana that can't pay for " + m.notFor + ". Spent on abilities, it still counts toward the " + w.expend + " mana in one turn that sets off " + wx.short + " (expend " + w.expend + ")." : " makes extra mana, so you reach " + w.expend + " mana spent in one turn sooner. That is what sets off " + wx.short + " (expend " + w.expend + ").") }
        : k && ox.mv <= 3 ? { s: 0.42 * cheap(ox.mv) + 0.08, why: ox.short + " gives you something to spend " + k.amount + " mana on every turn, and " + wx.short + " counts the mana you spend (expend " + w.expend + ")." } : null;
    }
    if (w.zone) {
      const e = prep ? prep.by : (ox.o.cast_elsewhere || []).find(e => w.zone === "not_hand" || e.zone === "exile"); if (!e) return null;
      if (prep) return { s: (prep.steady ? 0.74 : 0.6) * (0.55 + 0.45 * cheap(ox.mv)) * (1 - 0.07 * Math.min(5, prep.mana)), by: e, why: "Once " + ox.short + " is prepared, you cast " + spellOf(O) + " from exile for " + prep.mana + " mana, and " + wx.short + " counts " + (w.zone === "exile" ? "spells cast from exile." : "spells that don't come from your hand.") };
      const exile = w.zone === "exile", counts = wx.short + " counts " + (exile ? "spells cast from exile." : "spells that don't come from your hand."), own = { again: " can be cast a second time from the graveyard for " + e.mana, plot: " is cast from exile once you have plotted it for " + e.mana, warp: " waits in exile after its warp turn and is cast again from there", foretell: " is cast from exile once foretold", adventure: " is cast from exile after its Adventure" }[e.how],
        others = { impulse: " exiles cards that you may play", discover: " discovers: the free spell is cast from exile", airbend: " airbends: the exiled card is cast again from exile", from_graveyard: " lets you cast cards from your graveyard", flashback: " gives a spell in your graveyard flashback", harmonize: " gives a spell in your graveyard harmonize", from_library: " lets you cast from the top of your library" }[e.how];
      return { s: (own ? 0.62 * (0.55 + 0.45 * cheap(Math.min(ox.mv, e.mana === undefined ? ox.mv : e.mana))) : (often(e.repeat) ? 0.8 : 0.6) * Math.max(0.3, 1 - 0.09 * (e.mana || 0))) * (ox.mv <= 4 ? 1 : 0.8), by: e, why: ox.short + (own || others) + ", and " + counts };
    }
    // the colors and the {X} are those of the half you cast, so the price has to belong to that half
    const kindly = (kind, most, what, front) => !(O.signals.acts || NO_ACTS)[kind] ? null : front ? only(true, most, what) : ox.mv <= 3 ? { s: 0.36 * cheap(ox.mv), why: (O.name.split(" // ")[1] || "The spell") + ", the other half of " + ox.short + ", is " + what + ": one trigger for " + wx.short + "." } : null, dyed = COLORS.filter(x => (O.cost || "").indexOf(x) >= 0).length;
    if (w.hasX) return kindly("x_spell", 4, "an X spell", /\{X\}/.test(O.cost || ""));
    if (w.modal) return only((ox.o.modal_choice || []).some(m => m.source === "spell"), 3, "a modal spell");
    if (w.legend) return only(O.legendary, 3, "a legendary spell");
    if (w.outlaw) return only(["Assassin", "Mercenary", "Pirate", "Rogue", "Warlock"].some(s => O.sub.indexOf(s) >= 0), 3, "an outlaw");
    if (w.multicolor) return kindly("multicolored_spell", 3, "a multicolored spell", dyed > 1);
    if (w.colorless) return kindly("colorless_spell", 3, "a colorless spell", !dyed || !O.colors);
    if (w.ofColors && !w.ofColors.some(x => O.colors.indexOf(x) >= 0)) return null;
    if (w.aimsAt) return (n && n.spell || ox.aura) && aims(w.aimsAt, ox) && ox.mv <= 3 ? { s: 0.56 * cheap(ox.mv) + (n && n.replacesItself ? 0.12 : 0) + (again ? 0.1 : 0), why: ox.short + " aims at " + AIM_WORDS[w.aimsAt] + " for " + few + ", and " + wx.short + " counts exactly that." } : null;
    if (w.opponentsTurn) return quick && ox.mv <= 3 ? { s: 0.6 * cheap(ox.mv) + (n && n.replacesItself ? 0.12 : 0), why: ox.short + " is " + quick + " for " + few + ", so you can cast it on their turn. " + wx.short + " only counts spells then." } : null;
    if (w.whileAttacking) return quick && ox.mv <= 3 ? { s: 0.6 * cheap(ox.mv) + (n && n.replacesItself ? 0.12 : 0), why: ox.short + " is " + quick + " for " + few + ", so you can cast it while " + wx.short + " attacks. Only those spells count." } : null;
    if (w.nth === 1) return quick && ox.mv <= 3 ? { s: 0.5 * cheap(ox.mv) + (n && n.replacesItself ? 0.12 : 0), why: ox.short + " is " + quick + " for " + few + ", so it can be your first spell on their turn too: a second trigger of " + wx.short + " each round." } : null;
    // a creature that enters prepared is two casts in one card: itself and the copy of its spell
    const both = prep && prep.first ? ox.mv + prep.mana : 9; if (both <= 5 && (!w.ofColors || w.ofColors.length === 4) && (w.second || w.nth !== 1)) return { s: (w.second || w.nth === 2 ? 0.78 : w.nth ? 0.66 : 0.6) - 0.08 * Math.max(0, both - 1), by: prep.by, why: ox.short + " brings two spells for " + both + " mana: itself and, cast from exile, " + spellOf(O) + ". " + (w.second ? "The second spell of a turn is the one " + wx.short + " waits for." : w.nth === 2 ? wx.short + " pays for every spell but the first of the turn." : w.nth === 3 ? "That is two of the three that " + wx.short + " asks for." : wx.short + " counts both.") };
    if (prep && prep.steady && prep.mana <= 2 && (w.second || w.nth > 1)) return { s: (w.nth === 3 ? 0.5 : 0.66) * (0.6 + 0.4 * cheap(ox.mv)) - 0.05 * prep.mana, by: prep.by, why: readyAgain(ox, prep.by) + ", so " + spellOf(O) + ", cast from exile for " + prep.mana + " mana, is an easy extra spell in a turn. " + (w.nth === 2 ? wx.short + " pays for every spell but the first of the turn." : "The " + (w.nth === 3 ? "third" : "second") + " one is what " + wx.short + " waits for.") };
    if (ox.mv > 2) return null;
    const s = 0.32 * cheap(ox.mv) + (again ? 0.2 : 0), rest = w.ofColors && w.ofColors.length === 4 ? { W: "white", U: "blue", B: "black", R: "red", G: "green" }["WUBRG".split("").find(x => w.ofColors.indexOf(x) < 0)] : "", color = w.ofColors && w.ofColors.length < 4 ? { W: "white", U: "blue", B: "black", R: "red", G: "green" }[w.ofColors.find(x => O.colors.indexOf(x) >= 0)] : "";
    return { s: s, why: w.nth === 2 ? ox.short + " costs only " + few + ", so it is easy to cast after another spell. " + wx.short + " pays for every spell but the first of the turn." : w.second || w.nth ? ox.short + " costs only " + few + ", so a " + (w.nth === 3 ? "third" : "second") + " spell in the same turn is easy. That is the one " + wx.short + " waits for." : ox.short + " is a cheap " + (color ? color + " spell" : "cast") + ", and " + wx.short + " counts every " + (color ? "one." : rest ? "spell that is not just " + rest + "." : w.ofColors ? "spell that has a color." : "spell.") };
  },
  creature_spell: (w, W, O, wx, ox) => {
    const craft = w.also && O.sub.indexOf(w.also) >= 0; if (!ox.creature && !craft || w.mvIsPower && ox.mv !== wx.power) return null;
    if (w.minManaSpent) return ox.mv >= w.minManaSpent ? paidFor(w, wx, ox, { s: ox.mv <= 5 ? 0.56 : 0.4, why: ox.short + " costs " + ox.mv + ", enough for " + wx.short + " to trigger as you cast it.", rules: ["603.3"] }, ox.mv) : null;
    return { s: 0.42 * cheap(ox.mv) + (ox.o.enters_value ? 0.12 : 0) + (craft ? 0.15 : 0), why: "Casting " + ox.short + " for " + ox.mv + " sets off " + wx.short + " before it even resolves.", rules: ["603.3"] };
  },
  mana_sink: (w, W, O, wx, ox) => {
    let best = null; const exhaustWord = nameOf(w, wx);
    (ox.o.mana || []).forEach(m => {
      if (m.mana && m.window !== "combat" && m.amount !== "X" && m.amount <= m.mana || w.onlyFor && !m.only) return;   // "{4}, {T}: Add four mana" only changes colors
      const amt = realAmount(m, ox), ownPower = m.amount === "X" && /power/.test(m.amountIs || ""), fits = m.only && abilityManaFits(m.only, W, Object.assign({}, w, { perTrigger: false })), abil = fits && !w.perTrigger, payable = w.generic + (w.colors.some(c => (m.colors || []).indexOf(c) >= 0) ? w.amount - w.generic : 0), p = pays(m, w, ox), covers = p.share;
      if (covers <= 0) return;
      if (m.only && !fits) return;
      if (fits && !abil) { if (!best) best = { near: "ability_mana_not_for_triggers", why: wx.short + " asks for mana while a trigger resolves. That is not activating an ability, so " + poss(ox.short) + (/^cast /.test(m.only) ? " mana" : " ability-only mana") + " can't pay it.", rules: ["602.1", "603.3"] }; return; }   // "you may pay {1}" is no activation
      const kept = ox.o.mana_keep || wx.o.mana_keep;                // "If you would lose unspent mana, that mana becomes red instead": nothing is lost between steps
      // "At the beginning of combat on your turn, you may pay {1}": attackers are declared one step later, and only then does their mana come
      if (m.window === "combat" && w.beforeAttack && !kept) { if (!best) best = { near: "attack_mana_too_late", why: ox.short + " brings its mana with an attack. " + wx.short + " asks for " + manaWord(w) + (w.window === "combat" ? " as combat begins" : " before combat") + ", so that mana comes too late.", rules: w.window === "combat" ? ["507.1", "508.1m", "106.4"] : ["508.1m", "106.4"] }; return; }
      if (m.window === "combat" && w.window === "main_only" && !kept && m.until !== "end_of_turn") { if (!best) best = { near: "combat_mana_sorcery_sink", why: poss(ox.short) + " mana is gone when combat ends, and " + wx.short + " can only spend mana at sorcery speed.", rules: ["702.189a"] }; return; }
      if (m.window === "combat" && !kept && wx.hasteSink && wx.hasteSink.has(w)) { if (!best) best = { near: "attack_mana_too_late", why: ox.short + " brings its mana with an attack. " + poss(wx.short) + " ability is there to give haste, and a creature needs haste before attackers are declared, so that mana comes too late.", rules: ["508.1", "702.10b"] }; return; }
      let s, why;
      if (m.window === "combat") {
        s = 0.2 + 0.74 * covers; if (m.conditional) s *= 0.72; if (m.holder === "a creature you choose" && m.mana) s *= 0.8;
        const life = kept ? "is never lost, thanks to " + (ox.o.mana_keep ? ox.short : wx.short) : m.until === "end_of_turn" ? "stays until end of turn" : "lasts until end of combat", paid = Math.min(amt, payable);
        const src = m.holder === "each creature you control" ? ox.short + " gives every creature you control firebending " + plus(m.amount) + (wx.creature ? ", " + wx.short + " included" : "") : m.holder === "a creature you choose" ? ox.short + " can give " + (wx.creature ? wx.short : "an attacker") + " firebending " + plus(m.amount) : m.holder === "its token" ? ox.short + "'s token adds " + manaText(m.amount, m.colors) + " when it attacks" : ox.short + " adds " + (ownPower ? "mana equal to its power (" + ox.power + " printed" + (ox.kw.indexOf("prowess") >= 0 ? ", more after each spell" : "") + ")" : manaText(m.amount, m.colors) + (m.amount === "X" && m.amountIs ? " (" + m.amountIs.trim() + ")" : "")) + " when it attacks";
        why = src + ". That mana " + life + (w.perTrigger ? ", so " + (w.beforeAttack ? "from your next turn on " : "") + "it covers the " + manaText(w.amount) + " " + wx.short + (w.window === "combat" ? " asks for in combat." : " asks for as its trigger resolves.") : paid >= w.amount ? (m.amount === "X" && !ownPower ? ", so once X is " + w.amount + " it pays the whole {" : ", so it pays the whole {") + w.amount + "} for " + exhaustWord + (w.window === "main_only" ? " in your second main phase." : kept && wx.hasteSink && wx.hasteSink.has(w) ? " before your next attack." : w.beforeBlocks ? " right after attackers are declared, before blocks." : " after blocks.") : (w.window === "main_only" ? ", so in your second main phase it pays " : kept && wx.hasteSink && wx.hasteSink.has(w) ? ", so before your next attack it pays " : w.beforeBlocks ? ", so once attackers are declared, before blocks, it pays " : ", so after blocks it pays ") + (ownPower ? "at least " + Math.min(paid, ox.power) : m.amount === "X" ? "much" : paid) + " of the {" + w.amount + "} for " + exhaustWord + ".");
        if (!paid && !w.perTrigger) { s *= 0.7; why = src + ". That mana " + life + ", so " + (w.window === "main_only" ? "in your second main phase" : w.beforeBlocks ? "before blocks" : "after blocks") + " it makes the X of " + exhaustWord + " " + p.x + " bigger."; }   // "Cycling {X}{G}{G}" and red mana: only X can take it
        if (m.conditional) why += " Needs its own condition met first.";
      } else if (abil) {
        s = w.manaAbility ? 0.3 + 0.2 * covers : (0.18 + 0.68 * covers) * (w.onlyFor ? 0.6 : 1);
        why = ox.short + " makes " + amt + " mana that can only pay for " + takers(m.only) + ". " + (w.manaAbility ? "The " + manaWord(w) + " for " + poss(wx.short) + " mana ability is such a payment, and the mana that comes out is no longer tied to abilities." : cap(exhaustWord) + " is one" + (w.zone ? ", from your " + w.zone + " as well" : "") + ", so it " + paidWords(p, w) + ".");
      }
      else { s = ox.creature || ox.artifact ? 0.16 + 0.22 * covers * (often(m.repeat) ? 1 : 0.7) : 0.12 + 0.2 * covers; why = ox.short + " makes spare mana for " + exhaustWord + "."; if (m.sick) { s *= 0.7; why = poss(ox.short) + " token makes spare mana for " + exhaustWord + " from the turn after it arrives: it is a creature, so it can't tap at once."; } }
      if (m.conditional && m.window !== "combat") s *= 0.4;
      s *= ox.mv <= 3 ? 1 : ox.mv === 4 ? 0.88 : ox.mv === 5 ? 0.76 : 0.6;
      if (!best || best.near || s > best.s) best = { s: s, why: why, by: m, rules: m.window === "combat" ? w.beforeBlocks ? ["702.189a", "509.1h"] : ["702.189a", "511.2"] : !abil && m.sick ? ["302.6"] : !abil ? undefined : w.manaAbility ? ["602.1", "605.1a"] : /cycling/.test(w.called || "") ? ["602.1", "702.29a"] : w.zone ? ["602.1", "113.6"] : undefined, id: m.window === "combat" ? "combat_mana" : abil ? "ability_mana" : "spare_mana" };
    });
    return best;
  },
  modal_choice: (w, W, O, wx, ox) => {
    const m = (ox.o.modal_choice || [])[0]; if (!m) { const k = (ox.o.optional_extra_cost || [])[0]; return k && k.how === "kicker" && ox.mv <= 2 ? { near: "kicker_is_not_a_mode", why: ox.short + " has a choice, but kicker is a cost, not a mode. No dilemma, no trigger.", rules: ["700.17"] } : null; }
    const engine = often(m.repeat), mv = ox.mv + (m.mana || 0), sameStep = engine && w.perEach && w.window === "end_step" && m.window === "end_step";
    let s = engine ? 0.9 - 0.07 * Math.max(0, ox.mv - 2) - 0.1 * (m.mana || 0) - (m.usesUp ? 0.12 : 0) - (m.theirTiming ? 0.2 : 0) + (sameStep ? 0.1 : 0) : m.source === "spell" ? [1, 0.95, 0.85, 0.6, 0.35, 0.2][Math.min(5, mv)] : ox.land ? 0.34 : 0.62 * cheap(ox.mv) + 0.1;
    const again = (ox.o.noncreature_spell || [])[0]; if (m.source === "spell" && again && again.castAgainFor !== undefined) s += 0.08; if (m.source === "spell" && again && again.replacesItself) s += 0.05; if (m.window === "instant_any") s += 0.04;
    const gets = w.effect === "makes creatures" ? "one more body from " + wx.short : "a trigger for " + wx.short;
    const why = engine ? ox.short + " asks you to choose " + (m.source === "activated" ? "every time you use it" : m.when ? onCue(m) : pace(m, "again and again")) + (m.usesUp ? " until its modes run out" : "") + ". Each choice is a dilemma: " + gets + "." + (sameStep ? " Both trigger at your end step, and modes are picked as the trigger goes on the stack, so it already counts this turn." : "")
      : ox.short + (ox.land ? " comes with a choice when it enters" : CHOICE[m.source] ? CHOICE[m.source] : m.spree ? " lets you choose modes as you cast it, for " + mv + " mana or more" : " is " + an(ox.mv + "-mana modal spell")) + ". That is one dilemma, so " + gets + ", even if it is countered.";
    return { s: s, why: why, by: m, rules: sameStep ? ["700.17", "603.3c"] : ["700.17"], id: engine ? "modal_engine" : m.source === "spell" ? "modal_spell" : "modal_choice" };
  },
  counters_placed: (w, W, O, wx, ox) => {
    let best = null; const mult = (wx.o.counter_multiplier || [])[0], add = mult && mult.plus, put = (s, why, rules, id, by) => { if (s > 0 && (!best || s > best.s)) best = { s: s, why: why, rules: rules, id: id, by: by }; };
    // what the counters are for: more of them, or a payoff of its own ("draws cards", "more to double")
    const tail = mult ? "" : /^[a-z]+s\b/.test(w.effect || "") ? " " + wx.short + " " + w.effect + " for that." : " That gives " + wx.short + " " + (w.effect || "what it wants") + ".";
    const kindOk = k => w.counter === "any" || w.counter === k || (k === "any"), onlyCreatures = w.on === "your creatures", itself = w.on === "itself";
    const kin = w.filter && w.filter.sub, inKin = !kin || ox.creature && (O.changeling || O.sub.some(q => kin.indexOf(q) >= 0));   // "whenever you put counters on a Goblin, Orc, or Army"
    (ox.o.counters || []).forEach(c => {
      if (kin && (c.on === "self" ? !inKin : c.filter && c.filter.sub && !c.filter.sub.some(q => kin.indexOf(q) >= 0))) return;
      if (c.counter === "-1/-1" || c.counter === "stun" || !kindOk(c.counter) || !(c.on in { self: 1, target_own: 1, target_any: 1, team: 1, that: 1, attached: 1 })) return;
      if (itself && (c.on === "self" || !wx.creature && c.counter === "+1/+1" || w.counter === "any" && !wx.creature && c.counter !== "any")) return; if (itself && !hits(W, wx, { to: c.on === "team" ? "team" : c.on === "attached" ? "attached" : "target", filter: c.filter }) || itself && c.enters) return; if (onlyCreatures && (c.on === "self" && !ox.creature || c.counter === "loyalty")) return; if (w.on === "your artifacts" && (!(c.counter === "charge" || c.counter === "any") || c.on === "self" && !ox.artifact)) return; if (onlyCreatures && c.filter && c.filter.sub && c.filter.sub.every(q => q === "Spacecraft" || q === "Vehicle")) return;
      const n = c.n === "X" ? 2 : c.n, rep = often(c.repeat) && (!c.lone || !!c.holder), team = c.on === "team", f = c.filter || {}, narrow = team && (f.sub || f.kw || f.token || (f.types && f.types.indexOf("creature") < 0)), x = wx.short, ev = c.on_event;
      let s = (rep ? 0.6 : 0.4) + (team && !c.lone ? narrow ? 0.06 : 0.22 : 0) + (add && n === 1 ? 0.08 : 0) - 0.06 * (c.mana || 0) - 0.05 * Math.max(0, ox.mv - 2) - (c.conditional || c.after ? 0.16 : 0), when = "";
      // a bonus that has to be switched on by tapping only helps counters that arrive later the same turn
      if (w.afterTap) {
        if (ev === "attacks" || ev === "attacks_self") { s += 0.1; when = " Attacking taps " + x + ", and you stack the triggers so its bonus comes first."; }
        else if (ev === "damage_player" || ev === "deals_damage") { s += 0.1; when = " Attack with " + x + " and the bonus is live before damage."; }
        else if (ev === "combat_begin") { s -= 0.06; when = " That is before attackers are declared, so tap " + x + " in the main phase (station or crew)."; }
        else if (ev === "upkeep") { s *= 0.45; when = " It happens in your upkeep, so " + x + " must be tapped by then."; }
        else if (ev === "end_step") { when = " Attack with " + x + " and the bonus still applies at your end step."; }
        else if (ev === "life_gain" && wx.kw.indexOf("lifelink") >= 0) { s += 0.12; when = " " + x + " attacks with lifelink, so one swing does both jobs."; }
        else if (rep && c.on === "self" && c.mana === undefined) s -= 0.06;
      }
      const bonus = add ? (team && !c.lone ? "every one of them gets an extra counter" : n + " becomes " + (n + 1)) : mult ? n + " becomes " + n * (mult.times || 2) : "";
      const picky = !team && c.filter && /^target/.test(c.on) ? specialGroup(c.filter) : null;   // "target Wolf you control"
      const who = c.holder ? "on " + c.holder : team ? "on " + (f.sub ? "each " + (f.other ? "other " : "") + (f.either ? listOr((f.both ? [inOne(f.types)] : f.types || ["token"]).concat(f.sub)) : listOf(f.sub)) + (f.token && !f.either ? " token" : "") + " you control" : f.kw ? "each creature with " + f.kw : f.token ? "each token you control" : narrow ? "each " + f.types.join(" or ") + " you control" : f.withCounter ? "each creature that already has a counter" : f.legendary ? "each legendary creature you control" : f.other ? "each of your other creatures" : "your whole team") : c.on === "self" ? "on itself" : picky ? "on " + oneOf(picky) + " you control" : "where you want " + (n === 1 ? "it" : "them");
      // a bonus for Angels only, and no Angel but the partner itself: that is one body, not an engine for the team
      const alone = c.lone && !c.holder ? " Of these two cards only " + ox.short + (isOne(specialGroup(c.filter, team), O, ox) ? " is " : " makes ") + oneOf(specialGroup(Object.assign({}, c.filter, { other: undefined }), team)) + "." : "", cue = c.after ? "once the " + c.after + " is on it" : f.withCounter && c.gate && !c.gate.also ? "" : c.gate && !c.once ? timing(c.gate) : c.when ? "each time " + c.when : rep ? "again and again" : "";
      if (c.enters && team) { put(0.42 - 0.04 * Math.max(0, ox.mv - 2), ox.short + " makes " + who.replace(/^on /, "") + " enter with " + (n === 1 ? "an extra " + c.counter + " counter." : n + " extra " + c.counter + " counters.") + (mult ? " While " + poss(x) + " bonus is on, that is " + (add ? n + 1 : n * (mult.times || 2)) + "." : tail) + alone, ["122.6", "614.16"], "enters_with", c); return; }
      put(s, ox.short + " puts " + (n === 1 ? an(c.counter === "any" ? "extra" : c.counter) : n + " " + (c.counter === "any" ? "extra" : c.counter)) + " counter" + (n === 1 ? "" : "s") + " " + who + (cue ? " " + cue : "") + "." + (mult ? " With " + x + " " + bonus + "." : tail) + alone + when, w.afterTap ? ["603.3b", "614.16"] : ["614.16"], "counter_source", c);
    });
    (ox.o.enters_with_counters || []).forEach(c => { if (inKin && c.counter !== "-1/-1" && c.counter !== "stun" && kindOk(c.counter) && !itself && !(onlyCreatures && !ox.creature) && !(w.on === "your artifacts" && !ox.artifact)) put((c.maybe ? 0.3 : 0.42) - 0.04 * Math.max(0, ox.mv - 2), ox.short + (c.maybe ? " can enter" : " enters") + " with counters, and entering with them counts as putting them on" + (mult ? ": it arrives with " + (add ? "one extra" : "twice as many") + "." : "." + tail), ["122.6"], "enters_with"); });
    if (!kin && ox.o.tap_outlet && ox.o.tap_outlet.some(t => t.form === "station") && kindOk("charge") && !itself && !onlyCreatures && !w.afterTap && !(w.on === "your artifacts" && !ox.artifact)) put(0.8, "Every station activation of " + ox.short + " puts on " + (mult ? (add ? "one extra charge counter" : "twice the charge counters") + "." : "charge counters." + tail), ["702.184a"], "station");
    if (!kin && ox.walker && kindOk("loyalty") && !itself && !onlyCreatures && w.on !== "your artifacts" && !w.afterTap) { const L = ox.loyalty, none = !!L && !!L.noPlus, exact = mult && mult.coversCosts ? plusWords(L, mult, null) : null;
      put(0.5, mult ? ox.short + " enters with " + (add ? "extra loyalty" : "twice the loyalty") + (none ? ". It has no plus ability to add more." : mult.coversCosts ? ", and " + exact + " each time." : ". Its plus abilities are costs, so they stay as printed.") : ox.short + " enters with loyalty counters" + (none ? "." : ", and its plus abilities put on more.") + tail, ["606.4", "122.6"], "loyalty"); }
    return best;
  },
  counter_threshold: () => null,                                   // a loophole, see channel 3
  tappers: (w, W, O, wx, ox) => {
    if (w.filter && w.filter.sub) {
      const sub = w.filter.sub[0], toks = tokensOf(ox, t => (t.sub || []).indexOf(sub) >= 0);
      if (toks.length) { const t = toks[0], n = nTok(t); return { s: Math.min(1, (keeps(t) ? 0.72 : 0.42) + 0.16 * n) * (ox.mv <= 4 ? 1 : 0.8) * (t.mana >= 4 ? 0.6 : 1), by: t, why: ox.short + " makes " + (keeps(t) ? someOf(sub, t) + " " + pace(t, "turn after turn") : soMany(t) + " " + sub + (n > 1 ? "s" : "")) + ", and tokens can be tapped for " + wx.short + "'s cost the turn they arrive.", rules: ["302.6"], id: "bodies" }; }
      if (hasSub(O, ox, sub) && !ox.zeroX) return { s: 0.78 * cheap(ox.mv) + 0.08 + (ox.o.enters_value ? 0.05 : 0), why: ox.short + " is " + an(ox.mv + "-mana ") + sub + ": " + (w.n > 1 ? "one of the " + w.n + " bodies " : "the body ") + wx.short + " wants to tap, summoning sick or not.", rules: ["302.6"], id: "bodies" };
      return null;
    }
    if (w.form === "station") {
      if (ox.creature && !ox.zeroX && ox.power >= 2 && ox.mv <= 4 && !O.ptVaries && !ox.flags.enters_tapped_lag && !(ox.o.enters_with_counters || []).some(c => c.counter === "stun") && !(ox.o.tap_outlet || []).some(t => t.speed === "while casting" && t.form === "tap_n")) { const rate = ox.power / Math.max(1, ox.mv); if (rate < 1 && ox.power < 4) return null; return { s: Math.min(0.9, 0.34 * rate + 0.05 * ox.power) * (ox.mv <= 3 ? 1 : 0.8) * (ox.extra ? 0.7 : 1), why: ox.short + (ox.extra ? ", once its additional cost is paid," : "") + " stations for " + ox.power + " the turn it lands, " + (w.threshold ? "toward the " + w.threshold + " that " + wx.short + " needs" : "so " + wx.short + " fills up fast") + ".", rules: ["702.184a", "302.6"], id: "station_power" }; }
      const t = tokensOf(ox, t => t.types.indexOf("creature") >= 0 && nTok(t) >= 2 && !t.attacking && !t.shortLived)[0]; return t ? { s: 0.4 + 0.06 * nTok(t), by: t, why: ox.short + " makes several bodies at once, each able to station.", rules: ["702.184a"], id: "station_power" } : null;
    }
    if (w.form === "tap_n") {
      const f = w.filter || {}, both = f.types && f.types.length === 2 && f.types.indexOf("artifact") >= 0;
      const ok = t => !f.types || f.types.some(x => t.indexOf(x) >= 0) && (!both || f.types.every(x => t.indexOf(x) >= 0));
      const t = tokensOf(ox, t => ok(t.types) && !t.attacking)[0]; if (t && (nTok(t) >= 2 || keeps(t))) return { s: 0.5 + 0.1 * Math.min(3, nTok(t)), by: t, why: ox.short + " makes cheap bodies to tap for " + wx.short + ".", rules: ["302.6"], id: "bodies" };
      return ox.creature && !ox.zeroX && ok(O.types) && ox.mv <= 1 ? { s: 0.4, why: ox.short + " is a one-mana body to tap for " + wx.short + ".", rules: ["302.6"], id: "bodies" } : null;
    }
    if ((w.form === "crew" || w.form === "saddle") && ox.creature && !ox.zeroX && ox.power >= w.power && ox.mv <= 2 && ox.mv < w.power + 1) return { s: 0.3 + 0.06 * (ox.power - ox.mv), why: ox.short + " has the " + w.power + " power to " + w.form + " " + wx.short + " alone, for " + ox.mv + " mana.", id: "pilot" };
    return null;
  },
  artifact_enters: (w, W, O, wx, ox) => {
    if (ox.o.etb_silencer && !w.onCast) { const mute = silences(ox, wx, "artifact"); if (mute) return mute; }
    if (w.mvMin && ox.artifact && !ox.land) return ox.mv >= w.mvMin && ox.mv <= w.mvMin + 2 ? { s: 0.78 - 0.14 * (ox.mv - w.mvMin) + (ox.o.enters_value ? 0.1 : 0), why: ox.short + " is an artifact with mana value " + ox.mv + ". " + wx.short + " needs " + w.mvMin + " or more, so it triggers.", id: "cheap_artifact" } : null;
    if (ox.artifact && !ox.land) { const extra = ox.o.enters_value || (ox.o.noncreature_spell || [{}])[0].replacesItself; return { s: Math.min(1, cheap(ox.mv) * 0.82 + (extra ? 0.14 : 0) + (ox.o.tap_outlet ? 0.02 : 0)), why: ox.short + " is a nontoken artifact for " + paid(ox) + (ox.o.enters_value ? " that already pays for itself when it enters" : extra ? " that replaces itself" : "") + ": one trigger of " + wx.short + " each time.", id: "cheap_artifact" }; }
    const t = tokensOf(ox, t => t.types.indexOf("artifact") >= 0)[0]; if (!t) return null;
    if (w.mvMin) return { near: "token_mana_value", why: ox.short + " makes artifact tokens, and those have mana value 0. " + wx.short + " needs mana value " + w.mvMin + " or more.", rules: ["202.3"] };
    if (w.nontoken || w.onCast) return { near: "token_artifacts", why: ox.short + " makes artifact tokens. " + wx.short + (w.onCast ? " needs the artifact to be cast." : " only counts nontoken artifacts, so they do nothing for it."), rules: ["111.1"] };
    return { s: Math.min(0.95, (often(t.repeat) ? 0.66 : 0.4) + 0.1 * nTok(t)), by: t, why: ox.short + (often(t.repeat) ? t.gate ? " makes artifact tokens " + timing(t.gate) : " keeps making artifact tokens" : " makes " + (nTok(t) > 1 ? "artifact tokens" : "an artifact token")) + ", and " + wx.short + " counts " + (often(t.repeat) || nTok(t) > 1 ? "them." : "it."), id: "artifact_tokens" };
  },
  // an enchantment land, such as Valgavoth's Lair, is played like any other land and can't be cast (rules 305.1 and 305.9)
  enchantment_enters: (w, W, O, wx, ox) => w.onCast && ox.land ? (ox.enchantment ? { near: "needs_a_cast", why: ox.short + " is an enchantment, but it is a land as well. Lands are played and never cast, so " + wx.short + " doesn't trigger.", rules: ["305.1", "305.9"] } : null) : ox.enchantment ? { s: 0.8 * cheap(ox.mv) + (ox.o.enters_value ? 0.12 : 0), why: ox.short + " is an enchantment for " + paid(ox) + ": one " + (w.counts ? "more for " + wx.short + " to count." : "trigger of " + wx.short + ".") } : null,
  creature_enters: (w, W, O, wx, ox) => {
    if (ox.o.etb_silencer) { const mute = silences(ox, wx, "creature"); if (mute) return mute; }
    if (w.uncast) { const f = freeEntry(ox); return f ? { s: (often(f.by.repeat) ? 0.8 : 0.56) * (0.5 + 0.5 * cheap(Math.max(0, ox.mv - 1))) - 0.04 * (f.by.mana || f.by.again || 0), by: f.by, why: ox.short + f.how + ". " + wx.short + " " + w.effect + " for that." } : null; }
    if (w.fromExile) { const e = (ox.o.cast_elsewhere || []).find(e => e.zone === "exile" && (e.how === "warp" || e.how === "plot" || e.how === "adventure" || e.how === "foretell")), f = (ox.o.flicker || [])[0]; return e && ox.creature ? { s: 0.6 * (0.5 + 0.5 * cheap(ox.mv)), by: e, why: ox.short + " comes back from exile by itself (" + e.how + "), and " + wx.short + " counts what enters from exile." } : f ? { s: 0.56 * (0.5 + 0.5 * cheap(ox.mv)), by: f, why: ox.short + " blinks a creature: it enters from exile, which is what " + wx.short + " counts." } : null; }
    if (w.faceDown) { const f = tokensOf(ox, t => t.faceDown)[0]; return f || ox.kw.indexOf("disguise") >= 0 || ox.kw.indexOf("morph") >= 0 ? { s: (f && often(f.repeat) ? 0.8 : 0.56) * (ox.mv <= 4 ? 1 : 0.75), by: f, why: ox.short + (f ? " puts a face-down creature into play" : " can be played face down") + ", and " + wx.short + " counts exactly those." } : null; }
    if (w.mvMin) { const own = (wx.o.free_attach || []).find(a => a.own); return ox.creature && ox.mv >= w.mvMin ? { s: Math.max(0.3, 0.62 - 0.08 * (ox.mv - w.mvMin)), why: ox.short + " costs " + ox.mv + ", enough for " + wx.short + " to trigger" + (own ? ": as it enters, it picks up " + wx.short + " for no mana." : "."), rules: own ? ["701.3a"] : undefined } : null; }
    if (w.bigger || w.wide || w.mustCast) {
      const big = w.bigger ? ox.power > wx.power || ox.toughness > wx.toughness : w.wide ? ox.toughness > ox.power : true; if (!ox.creature || ox.mv > 4 || !big || O.ptVaries || ox.zeroX) return null;
      return { s: 0.5 * cheap(ox.mv) + 0.12, why: ox.short + " is " + an(ox.power + "/" + ox.toughness) + " for " + paid(ox) + (w.bigger ? ", bigger than " + wx.short + " as printed, so it triggers." : w.wide ? ". Its toughness is greater than its power, so " + wx.short + " triggers." : ". You cast it yourself, so " + wx.short + " triggers.") };
    }
    const t = tokensOf(ox, t => t.types.indexOf("creature") >= 0 && !(w.onNewcomer && t.shortLived))[0], okP = (p, q) => (w.powerMax === undefined || (typeof p === "number" && p <= w.powerMax)) && (w.powerMin === undefined || (typeof p === "number" && p >= w.powerMin)) && (w.ptMax === undefined || typeof p === "number" && p <= w.ptMax || typeof q === "number" && q <= w.ptMax);
    const rush = w.onNewcomer && !w.kw && !w.nontoken && (wx.funnel || wx.arrival) ? tokensOf(ox, t => t.types.indexOf("creature") >= 0 && t.shortLived && t.attacking && often(t.repeat) && okP(t.power, t.toughness))[0] : null;
    if (rush) { const many = soMany(rush), exact = typeof many === "number" && typeof rush.power === "number", base = exact ? many * rush.power : 0, some = many === 1 ? "an attacking token" : many + " attacking tokens", end = rush.gone === "combat" ? "end of combat" : "the end step", a = wx.arrival, c = a ? a.n === "power" ? rush.power : a.n : 1, known = exact && typeof c === "number";
      const tail = wx.funnel ? wx.short + " triggers for each: " + (exact ? (many === 1 ? "its counter turns " : many + " counters turn ") + base + " attacking power into " + (base + many) : "X counters are X more damage") + " in that combat, or " + (many === 1 ? "stays" : "stay") + " on a creature that entered earlier this turn."
        : wx.short + " puts " + (c === 1 ? "a +1/+1 counter" : typeof c === "number" ? c + " +1/+1 counters" : "+1/+1 counters") + (many === 1 ? " on it" : " on each") + (a.pay ? " if you pay the life" : "") + (known ? ": " + base + " attacking power becomes " + (base + many * c) + " in that combat." : ", and that is more damage in that combat.") + " The " + (many === 1 ? "token is" : "tokens are") + " gone at " + end + ", and the counters with " + (many === 1 ? "it." : "them.");
      return { s: Math.min(0.95, 0.5 + 0.13 * nTok(rush)) * (ox.mv <= 4 ? 1 : 0.8), by: rush, why: ox.short + " makes " + some + " each combat" + (ox.mobilize ? " for no mana" : "") + ", before blockers. " + tail, rules: (ox.mobilize ? ["702.181a", "508.4"] : ["508.4"]).concat(wx.funnel ? ["603.2c"] : ["400.7"]), id: "attacking_tokens" }; }
    if (t && !w.kw) { if (w.nontoken && !t.faceDown) return { near: "token_bodies", why: ox.short + " makes tokens, and " + wx.short + " only counts nontoken creatures.", rules: ["111.1"] }; if (okP(t.power, t.toughness)) return { s: Math.min(1, (keeps(t) ? 0.68 : 0.36) + 0.12 * nTok(t)) * (ox.mv <= 4 ? 1 : 0.8), by: t, why: ox.short + (keeps(t) ? t.gate ? " makes " + (nTok(t) > 1 ? "bodies " : "a body ") + timing(t.gate) : " keeps making bodies" : " makes " + soMany(t) + (nTok(t) > 1 ? " bodies at once" : " body")) + ", and " + wx.short + " triggers for " + (keeps(t) || nTok(t) > 1 ? "each." : "it.") }; }
    return ox.creature && ox.mv <= 2 && !ox.zeroX && okP(ox.power, ox.toughness) && (!w.kw || ox.kw.indexOf(w.kw) >= 0) ? { s: 0.4 * cheap(ox.mv) + (ox.o.enters_value ? 0.1 : 0), why: ox.short + " is a cheap body that sets off " + wx.short + "." } : null;
  },
  token_enters: (w, W, O, wx, ox) => { const t = tokensOf(ox, t => !t.faceDown && (!w.reach || !!makesSome(w.reach, [t])))[0]; return t ? { s: Math.min(1, (keeps(t) ? 0.7 : 0.4) + 0.1 * nTok(t)) * (ox.mv <= 4 ? 1 : 0.8), by: t, why: ox.short + " makes tokens" + (keeps(t) ? " " + pace(t, "turn after turn") : "") + " for " + wx.short + " to count." } : null; },
  // "If you would create one or more artifact tokens": a Jace token or a plain creature token is none. And a card that swaps the new token for a copy of something else loses a Jace token, whose loyalty counters then have nowhere to go
  tokens_made: (w, W, O, wx, ox) => {
    if (!w.only && !w.swaps) return FEED.token_enters(w, W, O, wx, ox);
    const jace = t => t.types.indexOf("planeswalker") >= 0, t = tokensOf(ox, t => !t.faceDown && (!w.only || t.types.indexOf(w.only) >= 0) && !(w.swaps && jace(t)) && (!w.reach || !!makesSome(w.reach, [t])))[0];
    if (!t) return w.swaps && !w.only && tokensOf(ox, jace).length ? { near: "token_swapped_away", why: wx.short + " would put a token of another kind in place of the new Jace token. Then the loyalty counters from " + ox.short + " have nowhere to go.", rules: ["701.71a", "614.1a"] } : null;
    return { s: Math.min(1, (keeps(t) ? 0.7 : 0.4) + 0.1 * nTok(t)) * (ox.mv <= 4 ? 1 : 0.8), by: t, why: ox.short + " makes " + (w.only ? w.only + " " : "") + "tokens" + (keeps(t) ? " " + pace(t, "turn after turn") : "") + " for " + wx.short + " to count." };
  },
  // v2.4: a land from your hand is a land you would have played later. Seven cards and one draw a turn hold about four lands by turn 4, so extra land drops run dry then, unless the card also draws, or plays lands from the graveyard or the library
  land_enters: (w, W, O, wx, ox) => {
    const l = (ox.o.land_enters || [])[0], back = (ox.o.graveyard_land_play || [])[0], bend = (ox.o.earthbend || [])[0], mine = wx.o.graveyard_land_play, draws = (ox.o.draw || []).some(d => often(d.repeat) && !d.gate), top = (ox.o.cast_elsewhere || []).some(e => e.how === "from_library"), refill = !!back || !!mine || draws || top, rows = [];
    if (l && ox.land) rows.push({ s: mine && spent(O) ? 0.95 : 0.82, by: l, why: ox.short + " counts twice: once when you play it, and again for the land it fetches. " + wx.short + " triggers both times." + (mine && spent(O) ? " And it can be played again from your graveyard." : "") });
    else if (l && l.landFrom === "hand") { const every = often(l.repeat), pace = l.repeat === "once_per_turn" ? " every turn" : " again and again"; rows.push({ s: (every ? refill ? 0.88 : 0.58 : 0.34) * (ox.mv <= 3 ? 1 : 0.86), by: l, why: ox.short + (l.extraDrop ? every ? " gives you an extra land drop" + pace : " lets you play one more land this turn" : " puts a land from your hand into play" + (every ? pace : "")) + ", and " + wx.short + (every ? " triggers for each one." : " triggers for it too.") + (every ? back ? " It also plays lands from your graveyard, so it does not run out: a land that sacrifices itself comes back turn after turn." : draws ? " It also draws cards, so it does not run out." : top ? " It can also play lands from the top of your library, so it does not run out." : mine ? l.extraDrop ? " The lands can come from your graveyard too, so they do not run out." : " Your land for the turn can come from your graveyard, so the ones in your hand last longer." : " The lands come from your hand, so that lasts until about turn 4." : ""), id: refill ? "endless_lands" : "land_enters" }); }
    else if (l) rows.push({ s: Math.min(1, often(l.repeat) ? 0.8 : 0.36 + 0.16 * (l.n === "X" ? 2 : l.n)) * (ox.mv <= 3 ? 1 : 0.8) * (comesLate(O, l) ? 0.6 : 1), by: l, why: ox.short + " puts " + (l.n > 1 ? l.n + " extra lands" : "an extra land") + " into play, and " + wx.short + " triggers for each one." });
    if (back && !(l && l.landFrom === "hand")) rows.push({ s: 0.76 * (0.6 + 0.4 * cheap(Math.max(1, ox.mv - 1))), by: back, why: ox.short + " lets you play lands from your graveyard. A land that sacrifices itself for another one comes back turn after turn: two lands for each land drop, with no card from your hand, and " + wx.short + " triggers for each.", rules: ["305.1"], id: "endless_lands" });
    if (bend) { const eats = (wx.o.sac_outlet || []).concat(ox.o.sac_outlet || []).find(x => !x.what.types && !x.what.sub && !x.what.token || (x.what.types || []).some(t => t === "creature" || t === "land")); rows.push({ s: (eats ? 0.62 : 0.3) * (0.6 + 0.4 * cheap(ox.mv)) * (often(bend.repeat) ? 1.2 : 1), by: bend, why: ox.short + " earthbends a land. When that land dies or is exiled it comes back tapped, and " + wx.short + " triggers once more" + (eats ? ". You can sacrifice it for that whenever you like." : ", so a block or a removal spell feeds you."), rules: ["701.66a"], id: "earthbent_land" }); }
    // "Return all land cards from your graveyard to the battlefield": each of them enters, and the lands that sacrificed themselves are there
    const ret = (ox.o.recursion || []).find(o => !o.self && o.to === "battlefield" && /\bland\b/.test(o.what || "")), many = !ret ? 0 : ret.mass ? 2.5 : /\bcards\b/.test(ret.what) ? 2 : 1;
    if (ret) rows.push({ s: Math.min(1, 0.36 + 0.16 * many) * 0.82 * (ox.mv <= 3 || ret.mana && ox.mv >= 6 ? 1 : 0.8) * (ret.mana >= 3 ? 0.88 : 1) * (often(ret.repeat) ? 1.2 : 1), by: ret, why: ox.short + (ret.mass ? " returns all lands from your graveyard to the battlefield at once, and " + wx.short + " triggers for each one. Lands that sacrificed themselves for another one wait there." : many > 1 ? " returns lands from your graveyard to the battlefield, and " + wx.short + " triggers for each one." : " returns a land from your graveyard to the battlefield, and " + wx.short + " triggers."), id: "returned_lands" });
    return rows.sort((a, b) => b.s - a.s)[0] || null;
  },
  // v2.4: "You may play lands from your graveyard": what puts lands there?
  land_loop: (w, W, O, wx, ox) => {
    const l = ox.land && spent(O) && (ox.o.land_enters || [])[0], out = (ox.o.sac_outlet || []).find(x => (x.what.types || []).indexOf("land") >= 0), g = fills(ox), d = (ox.o.discard_outlet || []).find(eatsAll);
    if (l) return { s: 0.95, by: l, why: ox.short + " sacrifices itself for another land, and " + wx.short + " lets you play it again next turn: two lands enter for each land drop, and it costs no card from your hand.", rules: ["305.1"], id: "land_loop" };
    if (out) return { s: (often(out.repeat) ? 0.66 : 0.42) * (0.6 + 0.4 * cheap(ox.mv)), by: out, why: ox.short + " sacrifices a land, and " + wx.short + " lets you play that land again.", rules: ["305.1"], id: "land_loop" };
    if (g && g.how === "mill") { const n = g.n === "X" ? 3 : g.n; return { s: Math.min(0.62, 0.22 + 0.06 * n) * (often(g.repeat) ? 1.3 : 1) * (0.6 + 0.4 * cheap(ox.mv + (g.mana || 0))), by: g, why: ox.short + " mills " + (n === 1 ? "a card" : n + " cards") + (often(g.repeat) ? " again and again" : "") + ". About four in ten are lands, and " + wx.short + " can play them.", id: "land_loop" }; }
    return d && often(d.repeat) ? { s: 0.34 * (0.6 + 0.4 * cheap(ox.mv)), by: d, why: ox.short + " lets you discard a spare land, and " + wx.short + " can still play it.", id: "land_loop" } : null;
  },
  subtype_bodies: (w, W, O, wx, ox) => {
    if (w.onCast && ox.land || w.legendary && !O.legendary && !tokensOf(ox, t => t.legendary).length) return null; let best = null;
    // Kindred: an artifact or an enchantment can have a creature type. It counts wherever the card does not say "creature" (rule 109.2). An instant is no permanent, so it counts only as a spell or as a card in hand
    const any = !!O.changeling && w.sub.some(s => NO_CREATURE_TYPE.indexOf(s) < 0), mine = w.sub.find(s => O.sub.indexOf(s) >= 0) || (any ? w.sub[0] : null), here = w.onCast || w.behold ? !!mine : !!mine && !ox.spell && (ox.creature || !w.creatures);
    if (w.behold) return here ? { s: 0.4 + 0.08 * cheap(ox.mv), why: ox.short + " is " + an(mine) + (any && O.sub.indexOf(mine) < 0 ? " (every creature type)" : "") + ". On the battlefield, or shown from your hand, " + (w.n ? "it is one of the " + w.n + " that " + wx.short + " beholds" : "it is enough for " + wx.short + " to behold") + " for " + w.effect + ".", rules: ["701.4a"], id: "beheld" } : null;
    if (w.unlocks) {
      const t = tokensOf(ox, t => (t.sub || []).some(s => w.sub.indexOf(s) >= 0))[0], kind = t ? t.sub.find(s => w.sub.indexOf(s) >= 0) : mine; if (!t && (!here || any && O.sub.indexOf(mine) < 0)) return null;   // a changeling has its own rule in channel 3
      return { s: t ? Math.min(0.9, (keeps(t) ? 0.6 : 0.44) + 0.1 * (w.n > 1 ? nTok(t) : 1)) * (ox.mv <= 4 ? 1 : 0.8) : (w.n > 1 ? 0.44 : 0.52) * cheap(ox.mv) + 0.12, by: t, why: ox.short + (t ? " makes " + someOf(kind, t) : " is " + an(kind) + " for " + paid(ox)) + ". " + (w.n > 1 ? wx.short + " asks for " + w.n + " of them" : "One is enough for " + wx.short) + (w.effect === "its attack" ? " to be allowed to attack." : " to switch on its bonus" + (/^its effect$/.test(w.effect) ? "." : ": " + w.effect + ".")), rules: !t && !ox.creature ? ["109.2"] : undefined, id: "one_of_the_kind" };
    }
    if (ox.o.etb_silencer && w.onEnter && ox.creature && (w.sub || []).some(s => O.sub.indexOf(s) >= 0)) { const mute = silences(ox, wx, "creature"); if (mute) return mute; }
    (w.sub || []).forEach(sub => {
      const t = w.onCast ? null : tokensOf(ox, t => (t.sub || []).indexOf(sub) >= 0 && (!w.legendary || t.legendary))[0];
      if (t && w.nontoken) { if (!best) best = { near: "token_bodies", why: ox.short + " makes " + (nTok(t) > 1 || keeps(t) ? "tokens" : "a token") + " of that kind (" + someOf(sub, t) + "), and " + wx.short + " only counts cards, no tokens.", rules: ["111.1"] }; }
      else if (t) { const s = Math.min(1, (keeps(t) ? 0.72 : 0.42) + 0.14 * nTok(t)) * (ox.mv <= 4 ? 1 : 0.8); if (!best || best.near || s > best.s) best = { s: s, by: t, why: ox.short + " makes " + someOf(sub, t) + (w.lord ? " for " + wx.short + " to improve." : w.onEnter ? ", and " + wx.short + (nTok(t) > 1 || keeps(t) ? " triggers as they enter." : " triggers as it enters.") : " for " + wx.short + " to count."), id: "bodies" }; }
      if (O.sub.indexOf(sub) >= 0 && here && (!w.legendary || O.legendary)) { const s = 0.66 * cheap(ox.mv) + 0.12 + (ox.tier >= 2 ? 0.06 : 0); if (!best || best.near || s > best.s) best = { s: s, rules: ox.creature || w.onCast || NO_CREATURE_TYPE.indexOf(sub) >= 0 ? undefined : ["109.2"], why: ox.short + " is " + an((w.legendary ? "legendary " : "") + sub + (ox.creature || w.onCast || NO_CREATURE_TYPE.indexOf(sub) >= 0 ? "" : " " + (ox.enchantment ? "enchantment" : "artifact"))) + " for " + paid(ox) + ", which is what " + wx.short + " rewards.", id: "bodies" }; }
    });
    return best;
  },
  artifact_bodies: (w, W, O, wx, ox) => {
    const t = tokensOf(ox, t => t.types.indexOf("artifact") >= 0 && (!w.creature || t.types.indexOf("creature") >= 0))[0], ev = ox.kw.some(k => k === "flying" || k === "menace") && w.attack;
    if (t) return { s: Math.min(1, (often(t.repeat) ? 0.7 : 0.42) + 0.13 * nTok(t)) * (ox.mv <= 4 ? 1 : 0.8), by: t, why: ox.short + " makes " + (t.types.indexOf("creature") >= 0 ? nTok(t) > 1 || often(t.repeat) ? "artifact creatures" : "an artifact creature" : nTok(t) > 1 || often(t.repeat) ? "artifact tokens" : "an artifact token") + ", and " + wx.short + (w.counts ? " counts" : " improves") + " each one.", id: "artifact_bodies" };
    return ox.artifact && (!w.creature || ox.creature) && ox.mv <= 3 ? { s: 0.62 * cheap(ox.mv) + 0.1 + (ev ? 0.2 : 0), why: ox.short + " is " + an(ox.mv + "-mana artifact") + (ox.creature ? " creature" : "") + (w.counts ? " for " + wx.short + " to count." : ev ? " that is hard to block, so it lands the hits " + wx.short + " pays for." : " for " + wx.short + " to improve."), id: "artifact_bodies" } : null;
  },
  creature_bodies: (w, W, O, wx, ox) => { const r = FEED.bodies0(w, W, O, wx, ox), kind = r && w.chosen && ((r.by || {}).sub || [])[0]; if (r && w.chosen && r.by && r.by.kind === "tokens" && !kind) return null;   // a face-down 2/2 has no creature type to choose
    if (kind) r.why = r.why.replace(/\.$/, ", once you choose " + kind + "."); return r; },
  bodies0: (w, W, O, wx, ox) => { const t = tokensOf(ox, t => t.types.indexOf("creature") >= 0 && (!w.reach || !!makesSome(w.reach, [t])) && !(w.colored && t.colorless) && !(w.hasteOnly && (t.attacking || t.hasty || (t.kw || []).indexOf("haste") >= 0)) && !(w.counts && t.gone === "combat"))[0]; return t && (nTok(t) >= 2 || keeps(t)) ? { s: Math.min(0.95, (keeps(t) ? 0.6 : 0.36) + 0.12 * nTok(t)) * (ox.mv <= 4 ? 1 : 0.8), by: t, why: ox.short + " makes " + (keeps(t) ? "bodies " + pace(t, "every turn") : soMany(t) + " bodies") + ", and " + wx.short + (w.counts ? " counts each one." : " improves each one."), id: "go_wide" } : null; },
  legendary_bodies: (w, W, O, wx, ox) => O.legendary && ox.creature && ox.mv <= 4 ? { s: 0.5 * cheap(Math.max(1, ox.mv - 1)) + 0.06 * ox.tier, why: ox.short + " is legendary, and " + wx.short + " only covers legendary creatures." } : null,
  creature_types: (w, W, O, wx, ox) => {
    if (!ox.creature) return null;
    if (O.changeling) return { near: "changeling_is_borg", why: ox.short + " is every creature type, and Borg is one of them. Federation counts non-Borg creatures only, so it adds nothing.", rules: ["702.73a"] };
    if (ox.borg) return { near: "borg_vs_federation", why: ox.short + " is a Borg, and Federation skips Borg creatures.", rules: [] };
    const kinds = O.sub.filter(s => NO_CREATURE_TYPE.indexOf(s) < 0), n = kinds.length; return n >= 2 ? { s: [0, 0, 0.36, 0.72, 0.95][Math.min(4, n)] * (0.45 + 0.55 * cheap(ox.mv)), why: ox.short + " brings " + n + " creature types (" + kinds.join(", ") + ") for one card." } : null;
  },
  land_names: (w, W, O, wx, ox) => { const l = (ox.o.land_enters || [])[0] || (ox.o.land_card || [])[0]; if (ox.land) return ox.tier >= 1 && O.typeLine.indexOf("Basic") < 0 ? { s: 0.4, why: ox.short + " is one more land name for " + wx.short + ", with a use of its own." } : null; return l ? { s: 0.45 + 0.08 * Math.min(3, l.n === "X" ? 2 : l.n || 1), by: l, why: ox.short + " finds lands, so you reach different names sooner." } : null; },
  life_gain: (w, W, O, wx, ox) => { const today = w.unlocks || w.counts, all = ox.o.life_gain || [], l = all.find(x => !x.conditional) || all[0], iffy = !!l && !!l.conditional, ll = ox.kw.indexOf("lifelink") >= 0; return l || ll ? { s: (ll ? 0.62 : (often(l.repeat) ? 0.74 : 0.34) * (iffy ? 0.7 : 1)) * (0.6 + 0.4 * cheap(ox.mv)) * (today ? lifeShare(w, ll ? ox.power : l.n, !ll && often(l.repeat)) : 1), by: ll ? undefined : l, why: ox.short + (ll ? " has lifelink" : iffy ? " can gain life" : often(l.repeat) ? " gains life " + pace(l, "turn after turn") : " gains life") + (today ? lifeTail(w, wx) : ", and each gain triggers " + wx.short + ".") } : null; },
  draw: (w, W, O, wx, ox) => { const soon = d => !w.before_combat || d.window !== "combat" && d.window !== "end_step", all = (ox.o.draw || []).filter(d => soon(d) && (!d.theirs || !w.second)), d = all.find(d => !d.holder) || all[0], l = (ox.o.discard_outlet || []).find(x => x.draws && eatsAll(x) && soon(x)); return d || l ? { s: ((d ? (often(d.repeat) ? 0.7 : 0.5) * (d.holder ? d.later ? 0.6 : 0.8 : 1) * (d.whose === "its controller" ? 0.8 : 1) : often(l.repeat) ? 0.64 : 0.42)) * (0.55 + 0.45 * cheap(ox.mv)), by: d || l, why: ox.short + (d && d.holder ? " makes a Jace token that draws a card for three loyalty" + (d.later ? " once it has that many" : "") + ", and " : d && d.whose === "each player" ? " draws an extra card every turn, for your opponents as well, and " : d && d.whose === "its controller" ? " draws a card every turn for whoever controls its creature, and " : d && d.gate && !d.once ? " draws " + timing(d.gate) + ", and " : d && d.theirs ? " draws when they act, and " : d && d.repeat === "static" && (ox.w.draw || []).some(x => x.effect === "two cards for each") ? " turns one draw into two, and " : " draws on your own terms, and ") + wx.short + (w.before_combat ? " needs that second card before combat begins." : w.second ? " needs a second card each turn." : " counts every card.") } : null; },
  discard_fodder: (w, W, O, wx, ox) => {
    if (w.land && !ox.land || w.legendary && !O.legendary || w.only && O.types.indexOf(w.only) < 0) return null; const f = (ox.o.discard_fodder || []).slice().sort((a, b) => b.n - a.n)[0]; if (!f) return null;
    const s = (f.n >= 2 ? 0.94 : /comes back/.test(f.why) ? 0.8 : 0.62) * (w.loot ? 0.8 : 1) * (w.weight >= 3 ? 1 : 0.9);
    return { s: s, by: f, why: f.n >= 2 ? "One " + ox.short + " puts up to three more in your hand. Discard a spare to " + wx.short + (w.effect && / /.test(w.effect) && !/^(its|a|the) /.test(w.effect) ? " and it " + w.effect : " for " + (w.effect || "its effect")) + (w.free ? ", at no mana cost." : ".") : ox.short + " is a fine card to discard to " + wx.short + ": " + f.why + ".", id: "discard_fodder" };
  },
  discard_outlet: (w, W, O, wx, ox) => { const d = (ox.o.discard_outlet || []).filter(d => !d.what || W.types.indexOf(d.what.split(" ")[0]) >= 0 || /^card/.test(d.what))[0]; return d ? { s: (often(d.repeat) ? (d.when ? 0.72 : 0.97) - 0.15 * (d.mana || 0) : 0.46) * (0.6 + 0.4 * cheap(ox.mv)), by: d, why: d.insteadOf ? ox.short + " equips for a discarded card instead of " + d.insteadOf + ", as often as you have cards, and " + wx.short + (w.spares ? " fetches up to three spares to pay with." : " pays you for each one.") : ox.short + " lets you discard " + (d.when && !d.once ? onCue(d) : d.when ? "once" : d.mana ? "for " + d.mana + " mana" : "for free") + (often(d.repeat) && !d.when ? ", turn after turn" : "") + (d.draws ? " and draws a card for it" : "") + ". " + (w.spares ? "One " + wx.short + " fetches up to three more: those are the cards to throw away." : poss(wx.short) + " payoff each time: " + w.effect + ".") } : null; },
  sac_fodder: (w, W, O, wx, ox) => {
    const f = w.what || {}, fits = types => !f.types || f.types.some(x => types.indexOf(x) >= 0) || (f.token && false);
    if (f.sub) { const t = tokensOf(ox, t => !t.noSac && (t.sub || []).some(x => f.sub.indexOf(x) >= 0))[0], own = O.sub.some(x => f.sub.indexOf(x) >= 0) && ox.mv <= 2; return t ? { s: Math.min(0.95, (often(t.repeat) ? 0.7 : 0.42) + 0.1 * nTok(t)) * (ox.mv <= 4 ? 1 : 0.8), by: t, why: ox.short + " makes " + someOf(f.sub.find(x => t.sub.indexOf(x) >= 0), t) + " for " + wx.short + " to sacrifice.", id: "sac_fodder" } : own ? { s: 0.4 * cheap(ox.mv), why: ox.short + " is a cheap " + f.sub.find(x => O.sub.indexOf(x) >= 0) + " that " + wx.short + " can sacrifice.", id: "sac_fodder" } : null; }
    const s0 = (ox.o.sac_fodder || []).find(x => fits(x.types || ["creature"]) && (!f.token || /tokens$/.test(x.what))); if (s0) { const n = s0.n === "X" ? 2 : s0.n || 1; return { s: Math.min(0.95, (often(s0.repeat) ? 0.7 : 0.42) + 0.1 * n + ((ox.o.tutor || []).some(t => t.self) ? 0.08 : 0)) * (ox.mv <= 4 ? 1 : 0.8), by: s0, why: ox.short + " supplies " + (s0.what === "tokens" || s0.what === "artifact tokens" ? s0.what : s0.what) + " to sacrifice to " + wx.short + ".", id: "sac_fodder" }; }
    if (f.token) return null;
    const left = (ox.artifact || ox.creature) && ox.mv <= 2 && fits(O.types) && ox.o.enters_value ? leftover(O) : null;
    return left !== null ? { s: 0.4 * cheap(ox.mv) + (left ? 0 : 0.1), why: left ? ox.short + " pays you as it enters. " + (typeof left === "string" ? cap(left) + " is left, and " : "If you don't need its " + (left > 0 ? left + "-mana ability" : "other abilities") + ", ") + wx.short + " can eat it." : ox.short + " has done its work once it enters, so " + wx.short + " can eat it.", id: "sac_fodder" } : (ox.o.tutor || []).some(t => t.self) && fits(O.types) ? { s: 0.52, why: ox.short + " never runs out: one copy fetches the rest, so " + wx.short + " always has another to eat.", id: "sac_fodder" } : null;
  },
  creature_dies: (w, W, O, wx, ox) => {
    if (w.shrunk) return null;                                     // "if its toughness was less than 1": ordinary removal doesn't qualify
    if (w.theirs) {                                                // "whenever a creature an opponent controls dies": your own sacrifices don't count, removal does
      const r = w.what === "creature" && (ox.o.removal || []).find(r => r.speed !== "trigger" && (r.mode === "damage" ? r.n === "X" || r.n >= 2 : (r.mode === "destroy" || r.mode === "fight") && /creature|nonland permanent/.test(r.what || "") && !/you control/.test(r.what))); if (!r || ox.land) return null;
      const all = r.zone === "hand" ? r.mana || 0 : ox.mv + (r.mana || 0), price = r.zone === "hand" ? r.mana + " mana from your hand" : r.mana ? paid(ox) + " and " + r.mana + " more to use it" : paid(ox);
      return { s: (0.66 * cheap(all) + (often(r.repeat) ? 0.12 : 0)) * (r.sick ? 0.85 : 1), by: r, why: ox.short + " can kill their creature for " + price + (r.sick ? ", a turn after it arrives" : "") + ", and " + wx.short + " pays when it dies.", rules: r.sick ? ["302.6"] : undefined };
    }
    const o = (ox.o.sac_outlet || []).find(x => (!x.what.types && !x.what.sub || (x.what.types || []).indexOf(w.what || "creature") >= 0) && !(x.what.token && (w.nontoken || w.withCounter && !(wx.o.counters || ox.o.counters)))); if (w.what === "enchantment" && !o) return null;
    if (o) {
      const free = often(o.repeat) && !o.when, main = o.window === "precombat_main", open = free && o.repeat !== "once_per_turn" && !main, how = open ? " sacrifices on your schedule" : free ? " can sacrifice something " + (o.repeat === "once_per_turn" ? main ? "once a turn, in your main phase" : "once a turn" : "in your main phase") : often(o.repeat) ? " can sacrifice something " + onCue(o) : o.once ? " can sacrifice something" : o.when ? " can sacrifice something as it enters" : " sacrifices something as you cast it";
      return { s: (free ? 0.95 - 0.12 * (o.mana || 0) : often(o.repeat) ? 0.7 : 0.4) * (0.6 + 0.4 * cheap(ox.mv)) * (o.what.token ? 0.85 : 1), by: o, why: ox.short + (o.what.token ? how.replace(/ something\b/, " a token").replace(/^ sacrifices on/, " sacrifices tokens on") : how) + ", and " + wx.short + " pays out " + (often(o.repeat) ? w.only ? "for every " + listOr(w.only) : w.nontoken ? "for every card that is not a token" : "each time" : w.only ? "if it is " + an(listOr(w.only)) : w.nontoken ? "if it is not a token" : "for it") + "." };
    }
    // "Whenever a creature you control with a +1/+1 counter on it dies": a plain body is no fuel, unless it brings a counter or the watching card puts one on it
    if (w.withCounter) { const plus = w.gate && w.gate.act === "counters", fits = c => c.counter !== "charge" && c.counter !== "loyalty" && (!plus || c.counter === "+1/+1"); if (!(ox.o.enters_with_counters || []).some(fits) && !(ox.o.counters || []).some(c => fits(c) && c.on !== "target_opp") && !(wx.o.counters || []).some(c => fits(c) && c.on !== "self" && c.on !== "target_opp")) return null; }
    const f = (ox.o.sac_fodder || []).find(f => (f.types || O.types).indexOf(w.what || "creature") >= 0 && !(w.nontoken && /token/.test(f.what)) && (!w.only || w.only.some(s => /token/.test(f.what) ? tokensOf(ox, t => (t.sub || []).indexOf(s) >= 0).length : O.sub.indexOf(s) >= 0))); return f ? { s: 0.36 + 0.06 * (f.n === "X" ? 2 : f.n || 1), by: f, why: ox.short + " brings bodies that can die for " + wx.short + "." } : null;
  },
  leaves_graveyard: (w, W, O, wx, ox) => {
    const row = exits(w, W, O, wx, ox); if (!row || !w.unlocks) return row; if (w.n > 1 && !(row.by && row.by.mass)) return null;   // three cards in one turn: only a card that takes many at once does that
    row.why = row.why.replace(/, (?:and [^,]*|which triggers [^,]*)\.$/, ", and " + (w.n > 1 ? "that is what " + wx.short + " asks for." : "one such card in a turn is what " + wx.short + " asks for.")); return row;
  },
  permanents_to_graveyard: (w, W, O, wx, ox) => { const d = (ox.o.discard_outlet || []).filter(x => often(x.repeat) && !x.mana && !x.when && !x.what).sort((p, q) => (p.repeat === "repeatable" ? 0 : 1) - (q.repeat === "repeatable" ? 0 : 1))[0], fill = ox.o.graveyard_fill || [], g = fill.find(g => !g.holder) || fill[0], any = d && d.repeat === "repeatable"; return d ? { s: (any ? d.life ? 0.7 : 0.97 : 0.66) * (0.7 + 0.3 * cheap(ox.mv)), by: d, why: ox.short + (any ? d.life ? " discards for " + d.life + " life at a time" : " discards for no mana, as often as you have cards" : " discards a card every turn for no mana") + ". Each permanent card that hits the graveyard triggers " + wx.short + ".", id: "free_discard" } : g ? { s: Math.min(0.8, 0.3 + 0.08 * (g.n === "X" ? 3 : g.n)) * (often(g.repeat) ? 1.15 : 1) * (0.6 + 0.4 * cheap(ox.mv)), by: g, why: ox.short + (g.holder ? " makes a planeswalker token that can surveil, and " + wx.short + " triggers when a permanent card goes to your graveyard that way." : " fills your graveyard, and one trigger of " + wx.short + " follows each batch with a permanent card in it.") } : null; },
  graveyard_fuel: (w, W, O, wx, ox, dir) => { const g = fills(ox), d = (ox.o.discard_outlet || []).find(eatsAll), price = ox.mv + (g ? g.mana || 0 : d ? d.mana || 0 : 0); return g || d ? { s: (g ? Math.min(0.75, 0.3 + 0.08 * (g.n === "X" ? 3 : g.n)) : 0.48) * (0.55 + 0.45 * cheap(price)), by: g || d, why: ox.short + (g && g.holder ? " makes a planeswalker token that can surveil, and that puts cards in your graveyard" : " puts cards in your graveyard") + (price <= 3 ? " early" : "") + ", where " + wx.short + " wants them." } : ox.creature && ox.mv >= 6 && (ox.solo > -1 || (ox.power >= 5 || ox.tier >= 2) && ontoTable(wx).some(r => r.mass)) && !(w.mvMax < ox.mv) && !w.only ? backAgain(w, O, wx, ox, dir === "i_feed_it") : null; },
  library_to_graveyard: (w, W, O, wx, ox) => {
    const l = (ox.o.graveyard_fill || []).filter(g => g.how === "mill" || g.how === "surveil"), g = l.find(g => !g.holder && often(g.repeat)) || l.find(g => !g.holder) || l[0]; if (!g) return null; const n = g.n === "X" ? 3 : g.n, price = ox.mv + (g.mana || 0);
    return { s: Math.min(0.85, (g.how === "mill" ? 0.34 : 0.28) + 0.09 * n) * (often(g.repeat) ? 1.12 : 1) * (0.55 + 0.45 * cheap(price)), by: g, why: ox.short + (g.holder ? " makes a planeswalker token that can surveil" : g.how === "mill" ? " mills " + (g.n === "X" ? "cards" : n === 1 ? "a card" : n + " cards") : " surveils " + (g.n === "X" ? "X" : n)) + (often(g.repeat) && !g.holder ? " " + pace(g, "turn after turn") : "") + ", and " + wx.short + (w.counts ? " counts" : " pays for") + " each " + (w.only ? w.only + " " : "") + "card that goes from a library to a graveyard" + (w.counts ? " that turn." : ".") };
  },
  bounced_permanent: (w, W, O, wx, ox) => { const p = (ox.o.pick_up || [])[0], n = (ox.o.noncreature_spell || [])[0]; return p ? { s: 0.8 * (0.6 + 0.4 * cheap(ox.mv)), by: p, why: ox.short + " picks up your own permanent, and " + wx.short + " rewards that." } : n && n.how === "beam_me_up" ? { s: 0.7, why: "Beaming with " + ox.short + " returns a creature to hand as a cost, which is what " + wx.short + " checks for.", rules: ["702.196"] } : null; },
  targeted_by_you: (w, W, O, wx, ox) => { if (!w.ifYours) return null; const t = (ox.o.pump || []).concat(ox.o.grant || []).find(x => /^target/.test(x.to) && hits(W, wx, x)); return t && !ox.land ? { s: (ox.spell ? 0.9 : 0.5) * cheap(ox.mv), by: t, why: ox.short + " targets " + wx.short + " for " + ox.mv + " mana, which is the trigger." } : null; },
  exhaust_activation: (w, W, O, wx, ox) => { const k = (ox.w.mana_sink || []).find(x => x.exhaust === "exhaust"); return k ? { s: 0.7 * cheap(Math.min(4, (ox.mv + k.amount) / 2)), why: ox.short + " has an exhaust ability for {" + k.amount + "}, and " + wx.short + " triggers when you use it." } : null; },
  enters_value: (w, W, O, wx, ox) => {
    const e = (ox.o.enters_value || [])[0]; if (!e) return null;
    const imp = (ox.o.impending || [])[0], bare = imp && { types: O.types.filter(t => t !== "creature"), sub: O.sub, mv: O.mv }, early = imp && !e.castOnly && (wx.o.flicker || []).find(s => !s.airbend && canPick(s.what, bare));
    if (early) return { s: 0.84 * cheap(Math.max(1, imp.mana - 1)) + 0.08, by: early, why: wx.short + " blinks " + ox.short + " while it still has time counters. It comes back without them: " + an(ox.power + "/" + ox.toughness) + " creature for " + imp.mana + " mana, and its enters ability pays again.", rules: ["702.176a", "400.7"] };
    const again = (wx.o.flicker || []).find(s => canPick(s.what, O)), take = (wx.o.pick_up || []).find(s => canPick(s.what, O)), hand = !!take || again && again.airbend, by = [take, again].find(s => s && (s.gate || s.once)) || e;
    if (e.prepared) return again || hand ? { s: (0.74 * cheap(ox.mv) + 0.08) * (1 - 0.06 * Math.min(5, e.mana || 0)), by: by, why: wx.short + " reuses " + ox.short + ": it " + (e.maybe ? "can get prepared as it enters" : "enters prepared again") + ", so you can cast " + spellOf(O) + (e.mana ? " once more for " + e.mana + " mana." : " once more."), rules: ["400.7"] } : null;
    if (e.castOnly) {
      const k = e.castOnly, x = k === "x", dies = x && ox.creature && !(ox.toughness > 0), paid = PAID_WORDS[k];
      if (hand) return { s: 0.7 * cheap(ox.mv) + 0.06, by: by, why: wx.short + " lets you cast " + ox.short + " again, " + (x ? "with a new X for its enters bonus." : paid ? "and its enters bonus pays again if " + paid + "." : "and only a cast sets off its enters bonus."), rules: ["400.7"] };
      return again ? { near: "needs_a_cast", why: x ? (dies ? ox.short + " gets its size from the X that you pay as you cast it. " : poss(ox.short) + " enters bonus counts the X that you pay as you cast it. ") + wx.short + " puts it back without a cast, so X is 0" + (dies ? " and it dies." : ".") : ox.short + " only pays if " + (paid || "you cast it") + ". " + wx.short + " puts it back without casting it, so nothing happens.", rules: x ? (dies ? ["107.3m", "704.5f"] : ["107.3m"]) : ["603.4"] } : null;
    }
    return again || hand ? { s: 0.78 * cheap(ox.mv) + (e.readies ? 0.12 : 0.08), by: by, why: wx.short + " reuses " + ox.short + ": it enters again and pays again." + (e.readies ? " It is prepared again, too, so you can cast " + spellOf(O) + " once more for " + e.readies + " mana." : ""), rules: ["400.7"] } : null;
  },
  // "Target creature becomes prepared": the spell of this creature comes back without its own line or a new arrival
  prepared: (w, W, O, wx, ox) => {
    const l = ox.o.prepares || [], h = l.find(p => !p.attacked) || l[0]; if (!h) return null; const steady = often(h.repeat), daily = (wx.o.cast_elsewhere || []).some(e => e.how === "prepared" && e.pace === "every turn");
    return { s: ((steady ? 0.78 : 0.56) - 0.05 * Math.min(5, h.mana || 0)) * (0.7 + 0.3 * cheap(ox.mv)), by: h, why: ox.short + " prepares " + (h.to === "team" ? wx.short + " and every other creature with such a spell" : wx.short) + " again" + (h.mana ? " for " + h.mana + " mana" : steady ? "" : " as it enters") + (h.attacked ? " once it has attacked" : "") + (daily ? ". " + wx.short + " prepares itself every turn, so this casts a second copy of " + spellOf(W) + " in one turn." : ", so you can cast " + spellOf(W) + (steady ? " turn after turn." : " once more.")) };
  },
  creature_to_pick_up: (w, W, O, wx, ox) => ox.creature && ox.o.enters_value ? { s: 0.8 * cheap(ox.mv) + 0.06, by: ox.o.enters_value[0], why: "Return " + ox.short + " to pay for " + (wx.spell ? wx.short : "a spell through " + wx.short) + (ox.o.enters_value[0].prepared ? ", then cast it again: " + (ox.o.enters_value[0].maybe ? "it can get prepared once more." : "it enters prepared once more.") : ", then cast it again for its enters bonus."), rules: ["601.2h"] } : null,
  connect: (w, W, O, wx, ox) => { const body = w.group && !w.self ? hitsEarly(w, W, O, wx, ox) : null; const g = (ox.o.grant || []).find(x => (x.kw === "unblockable" || x.kw === "flying" || x.kw === "menace") && /^(target|team|attached)/.test(x.to) && reaches(x, W, wx, w.group) && !(!w.group && x.kw !== "unblockable" && (wx.kw.indexOf("flying") >= 0 || wx.kw.indexOf(x.kw) >= 0))); const tw = g && g.to === "team" ? teamWords(g.filter, g, ox.o.grant) : null; const help = g && ox.acc <= 3 ? { s: (g.to === "team" ? 0.82 : w.group ? 0.46 : 0.6) * cheap(ox.acc), by: g, why: ox.short + (g.to === "team" ? g.kw === "menace" ? " makes " + (tw ? tw.w : "your whole team") + " harder to block" : " gets " + (tw ? tw.w : "your whole team") + " past blockers" : " gets one attacker past blockers" + (g.mana || g.sick ? " for " + (g.mana || 0) + " mana a turn" + (g.sick ? ", from the turn after it arrives" : "") : "")) + ", and " + wx.short + " only pays when damage lands.", rules: g.sick ? ["302.6"] : undefined } : null; return body && (!help || body.s > help.s) ? body : help; },
  attackers: (w, W, O, wx, ox) => w.power ? (ox.creature && ox.power >= 4 && ox.mv <= 3 ? { s: ox.extra ? 0.52 : 0.66, why: ox.short + " brings " + ox.power + " power for " + paid(ox) + " toward the total of " + w.power + " that " + wx.short + " asks for." } : null) : null,
  big_target: (w, W, O, wx, ox) => {
    const f = w.filter || {}; if (f.sub && !f.sub.some(s => O.sub.indexOf(s) >= 0)) return null; if (f.types && !f.types.some(t => O.types.indexOf(t) >= 0)) return null; if (!f.sub && !f.types) return null;
    const st = (ox.w.tappers || []).find(x => x.form === "station"), online = st && w.counters && st.threshold <= w.counters;
    return { s: Math.min(1, 0.12 + 0.105 * ox.mv + ((ox.o.enters_value || []).some(e => !e.castOnly) || ox.o.cheat_into_play || ox.o.free_cast && !(ox.o.enters_value || []).some(e => e.castOnly) ? 0.1 : 0) + (online ? 0.14 : 0) + (ox.tier >= 3 ? 0.1 : 0)), why: wx.short + " puts " + ox.short + " into play without paying its " + ox.mv + " mana" + (st && w.counters ? online ? ", already past its " + st.threshold + "-counter line" : ", with " + w.counters + " of the " + st.threshold + " counters it needs" : "") + ".", rules: w.counters ? ["122.6"] : undefined, id: "big_target" };
  },
  recursion_enters: (w, W, O, wx, ox) => {                        // a creature has to come back. Lands, Auras and the like don't count
    const l = ontoTable(ox), some = r => ({ artifact: "an artifact creature", enchantment: "an enchantment creature", saga: "a Saga that is a creature", mount: "a Mount" })[(/^(artifact|enchantment|saga|mount) /.exec(r.what || "") || [])[1]];
    const any = l.find(r => canBring(r.what, ["creature"])), home = !any && ox.creature ? (ox.o.discard_fodder || []).filter(d => d.returns === "battlefield" || d.returns === "cast").sort((p, q) => (p.returns === "cast" ? 1 : 0) - (q.returns === "cast" ? 1 : 0) || (p.again || 0) - (q.again || 0))[0] : null;
    if (home) { const back = home.returns === "battlefield", price = home.again ? " for " + home.again + " mana" : ""; return { s: Math.max(0.26, (back ? home.finality ? 0.62 : 0.8 : 0.6) - 0.05 * (home.again || 0)) * (ox.mv <= 4 ? 1 : 0.85), by: home, why: back ? ox.short + " comes back from the graveyard by itself" + price + (home.finality ? ", once" : "") + ", which is what " + wx.short + " watches for." : "You can cast " + ox.short + " from the graveyard" + price + ", which is what " + wx.short + " watches for.", id: "comes_back" }; }
    const itself = !any && ox.creature && (ox.o.discard_fodder || []).some(d => /works from the graveyard/.test(d.why)) && l.find(r => often(r.repeat)), r = any || itself || l.find(some); if (!r) return null;   // "Return this card and target land card from your graveyard to the battlefield"
    return { s: (often(r.repeat) ? 0.8 : 0.56) * (ox.mv <= 4 ? 1 : 0.75) * (any || itself ? 1 : 0.7), by: r, why: ox.short + (any ? " brings creatures back from the graveyard" : itself ? " comes back from the graveyard by itself" : " can bring " + some(r) + " back from the graveyard") + ", which is what " + wx.short + " watches for." };
  },
  host: (w, W, O, wx, ox) => {
    const main = FEED.wearer(w, W, O, wx, ox), twice = wx.o.doubles_wearer_triggers; if (!twice && !(wx.equip && (ox.o.cost_reducer || ox.o.free_attach || ox.o.counters))) return main;
    const l = [main], price = wx.equip ? wx.equipCost || 0 : 0;
    if (wx.o.doubles_wearer_triggers && ox.creature && ox.mv <= 5) {
      if (ox.steady && ox.tier >= 2) l.push({ s: (0.52 + 0.1 * (ox.tier - 2)) * (0.6 + 0.4 * cheap(ox.mv - 1)) + 0.12, by: wx.o.doubles_wearer_triggers[0], why: "While " + ox.short + " wears " + wx.short + ", its triggered abilities trigger one more time each.", rules: ["603.2d"], id: "wearer_triggers_twice" });
      else if (ox.capped && ox.tier >= 2 && !(l[0] && l[0].s > 0.3)) l.push({ s: 0, near: "once_a_turn_stays", why: "The trigger of " + ox.short + " happens only once each turn, and " + wx.short + " does not lift that limit.", rules: ["603.2d", "101.2"] });
    }
    if (wx.equip) {
      const first = price >= 3 && (ox.o.cost_reducer || []).find(r => r.firstEquip), put = price >= 3 && (ox.o.free_attach || []).find(a => !a.own), hone = (ox.o.counters || []).find(c => c.counter === "hone" && c.on === "team");
      if (first) l.push({ s: Math.min(0.9, 0.4 + 0.1 * price) * (0.6 + 0.4 * cheap(ox.mv)), by: first, why: ox.short + " pays for the first equip each turn, so the {" + price + "} for " + wx.short + " costs you nothing.", rules: ["118.9"], id: "free_equip" });
      if (put) l.push({ s: (often(put.repeat) ? 0.34 + 0.09 * price : 0.2 + 0.08 * price) * (0.55 + 0.45 * cheap(ox.mv + (put.mana || 0))), by: put, why: ox.short + " attaches " + wx.short + (put.mana ? " for {" + put.mana + "}" : "") + (often(put.repeat) ? put.gate && !/Equipment/.test(put.gate.when) ? " " + timing(put.gate) : " again and again" : put.window === "etb_immediate" ? " as it enters" : " once") + ". Attaching an Equipment that way is no equip ability, so you save the {" + price + "}.", rules: ["701.3a", "702.6a"], id: "free_attach" });
      if (hone) l.push({ s: 0.62 * (0.6 + 0.4 * cheap(ox.mv)), by: hone, why: ox.short + " puts a hone counter on " + wx.short + (hone.when ? " each time " + hone.when : " again and again") + ". Each one gives its wearer +1/+0 for as long as " + wx.short + " is in play.", rules: ["122.1j"], id: "hone" });
    }
    l.forEach(r => { if (r && r.id === "free_attach" && r.by.gate && /Equipment/.test(r.by.gate.when)) r.by = undefined; }); const good = l.filter(r => r && !r.near).sort((a, b) => b.s - a.s)[0]; return good || l.find(Boolean) || null;
  },
  wearer: (w, W, O, wx, ox) => {
    const body = ox.creature && ox.tier >= 2 && (ox.kw.indexOf("double strike") >= 0 && !(wx.o.grant || []).some(g => g.kw === "double strike") || (ox.w.targeted_by_you || []).some(x => x.ifYours) || ox.w.connect) && ox.mv <= 3 ? { s: 0.62, why: ox.short + " makes the most of " + wx.short + "'s bonus." } : null;
    const price = wx.equipCost || wx.moves; if (!price || !(ox.o.mana || []).some(m => m.only)) return body;   // equip is an activated ability (rule 702.6a), so mana for abilities pays for it
    const pips = (wx.equipPips || "").split("").filter(Boolean), paid = FEED.mana_sink({ kind: "mana_sink", amount: price, generic: price - (pips.length ? 1 : 0), colors: pips, window: "main_only", equip: true, called: "equip", onlyFor: "ability_mana" }, W, O, wx, ox); if (paid && paid.s && !wx.equipCost) paid.s *= 0.7;
    return paid && !(body && body.s >= paid.s) ? Object.assign(paid, { rules: ["602.1", "702.6a"] }) : body;
  },
  scry_or_surveil: (w, W, O, wx, ox) => { const l = (ox.o.graveyard_fill || []).filter(g => g.how === "surveil"), g = l.find(g => !g.holder) || l[0]; return g ? { s: (g.holder && often(g.repeat) ? 0.7 : g.holder ? 0.5 : 0.6) * (0.6 + 0.4 * cheap(ox.mv)) - 0.04 * (g.holder ? g.mana || 0 : 0), by: g, why: g.holder ? ox.short + " makes a planeswalker token that can surveil" + (often(g.repeat) ? " turn after turn" : "") + ", which triggers " + wx.short + "." : ox.short + " surveils, which triggers " + wx.short + "." } : null; }
};
// a land that sacrifices itself for another one goes to the graveyard. One that goes back to the hand does not
function spent(r) { const a = r.signals.acts || {}; return !!(a.sacrifice && a.own_leaves); }
// ----- v2.4: a card that makes your fuel cheaper -----
// "Goblin spells you cast cost {1} less to cast": beside an engine that counts, watches or improves Goblins, one more of them comes down each turn
const EASED = { noncreature_spell: ["instant", "sorcery", "artifact", "enchantment"], instant_or_sorcery: ["instant", "sorcery"], artifact_enters: ["artifact"], enchantment_enters: ["enchantment"], creature_enters: ["creature"], creature_spell: ["creature"] };
function eases(w, W, O, wx, ox) {
  const by = (ox.o.cost_reducer || [])[0]; let best = null; if (!by || ox.mv > 5 || w.lord && w.kind !== "subtype_bodies") return null;
  ox.eases.forEach(c => {
    if (c.offTurn || c.zone || c.faceDown || c.thisTurn || c.how !== "reducer") return; const n = typeof c.n === "number" ? c.n : 2; let k = "", fit = 0;
    if (w.kind === "subtype_bodies") { const kin = (c.sub || []).filter(q => (w.sub || []).indexOf(q) >= 0); if (kin.length && (w.counts || w.onEnter || w.onCast || w.lord)) { fit = 0.86; k = kin[0] + " spells"; } else if (c.chosen && (w.sub || []).some(q => NO_CREATURE_TYPE.indexOf(q) < 0)) { fit = 0.72; k = w.sub[0] + " spells"; } }
    else if (EASED[w.kind] && !c.sub && !w.minManaSpent && !w.mvMin && !w.nontoken && !w.uncast && !w.fromExile) { const on = c.types || (c.notTypes ? EASED.noncreature_spell : null); if (on && on.some(t => EASED[w.kind].indexOf(t) >= 0) && !(w.kind === "noncreature_spell" && on.every(t => t === "creature"))) { fit = on.length > 1 || w.kind !== "noncreature_spell" ? 0.74 : 0.5; k = c.notTypes ? "noncreature spells" : listOf(c.types.map((t, i) => i === c.types.length - 1 ? t : t)) + " spells"; } }
    if (!fit) return; const s = fit * (n > 1 ? 1.1 : 1) * (c.nth ? 0.8 : 1) * (c.gate ? 0.5 : 1) * (0.55 + 0.45 * cheap(Math.max(1, ox.mv - 1))); if (!best || s > best.s) best = { s: Math.min(0.95, s), by: by, why: ox.short + " makes " + (c.nth ? "the " + (c.nth === 1 ? "first" : "second") + " of your " + k + " each turn" : "your " + k) + " {" + (typeof c.n === "number" ? c.n : "X") + "} cheaper, so you cast more of them, and " + wx.short + (w.counts ? " counts each one." : w.lord ? " improves each one." : " triggers more often."), rules: ["601.2f"], id: "cheaper_fuel" };
  });
  return best;
}
// what takes cards out of your graveyard, and how often
function exits(w, W, O, wx, ox) {
  const n = (ox.o.noncreature_spell || [])[0], r = (ox.o.recursion || []).find(x => canBring(x.what, w.only)); return n && n.castAgainFor !== undefined && (!w.only || w.only.some(t => O.types.indexOf(t) >= 0)) ? { s: 0.62 * (0.6 + 0.4 * cheap(ox.mv)), why: "Casting " + ox.short + " again takes it out of your graveyard, and " + wx.short + " sees it leave." } : r ? r.to === "library" ? { s: ((often(r.repeat) ? 0.72 : 0.45) - 0.04 * (r.mana || 0)) * (ox.mv <= 4 ? 1 : 0.75), by: r, why: ox.short + (often(r.repeat) ? " can put a card from your graveyard back into your library every turn" : " puts a card from your graveyard back into your library") + (r.mana ? " for " + r.mana + " mana" : "") + ", and " + wx.short + " pays when one leaves." }
    : { s: (often(r.repeat) ? 0.72 : 0.45) * (ox.mv <= 4 ? 1 : 0.75), by: r, why: ox.short + " pulls cards out of your graveyard, and " + wx.short + " pays for that." } : (!w.only || w.only.some(t => O.types.indexOf(t) >= 0)) && (ox.o.discard_fodder || []).some(f => /works from the graveyard|comes back/.test(f.why)) ? { s: 0.42, by: ox.o.discard_fodder.find(f => /works from the graveyard|comes back/.test(f.why)), why: ox.short + " leaves the graveyard by itself, which triggers " + wx.short + "." } : null;
}
// does this spell aim at what the payoff asks for?
const AIM_WORDS = { yours: "your own creature", creature: "a creature", theirs: "their side", artifact_or_land: "an artifact or land", anything: "a target" };
function aims(at, ox) {
  const h = ox.host, onCreature = ox.aura && (!h || !h.player && (!h.types || h.types.indexOf("creature") >= 0)), mine = (ox.o.pump || []).concat(ox.o.grant || [], ox.o.counters || []).some(x => /^target/.test(x.to || x.on || "")) || onCreature && !(h && h.theirs), hit = (ox.o.removal || []).filter(r => r.speed !== "trigger" && (r.mode !== "fight" || at !== "artifact_or_land")), what = re => hit.some(r => r.mode === "damage" ? re.test("creature") : re.test(r.what || ""));
  if (at === "yours") return mine || hit.some(r => r.mode === "fight");
  if (at === "artifact_or_land") return what(/\bartifact\b|\bland\b|\bpermanent/);
  if (at === "theirs") return what(/creature|permanent/) || !!ox.o.face_damage;
  return mine || onCreature || what(/creature|permanent/) || at === "anything" && (hit.length > 0 || !!ox.o.face_damage || ox.aura);
}
// "If at least four mana was spent to cast it" looks at the mana you really pay. "With mana value 4 or greater" looks at the printed cost, and no discount changes that
function paidFor(w, wx, ox, row, mv) {
  const c = ox.less, min = w.minManaSpent; if (!w.spent || !c || c[1] >= min) return row;
  if (c[0] === "each") return { near: "own_discount", why: ox.short + " costs " + mv + " on paper, but it makes itself cheaper, and you can't turn that off. " + wx.short + " counts the mana you really spend, so a cast for less than " + min + " does nothing for it.", rules: ["601.2f"] };
  row.s *= 0.6; row.why = row.why.replace(/\.$/, c[0] === "if" ? ", unless its own discount takes it below " + min + "." : c[0] === "choice" ? ", as long as you don't take its own discount." : ", as long as you pay " + min + " of it with mana: what " + c[0] + " covers is not mana spent."); return row;
}
// A prepared creature brings an instant or a sorcery of its own. You cast a copy of it from exile, never from your hand, and that is a cast like any other.
// first: the copy that comes as the creature enters.  steady: a line of the creature prepares it again and again, and here it works
const spellOf = O => O.name.split(" // ")[1] || "its spell";
const readyAgain = (x, e) => x.short + " gets prepared again " + (e.when ? "if " + e.when : e.pace || "and again"), easily = e => !e.pace || e.pace === "every turn" ? 0.14 : /^each time/.test(e.pace) ? 0.09 : 0.04;
function preparedCopy(x) { const l = x.o.cast_elsewhere.filter(e => e.how === "prepared"), steady = l.find(e => often(e.repeat) && !e.when), first = l.find(e => !often(e.repeat)), by = steady || first || l[0]; return by ? { by: by, first: first && !first.maybe ? first : null, steady: !!steady, mana: by.mana || 0 } : null; }
function copyFeed(w, wx, ox, O) {
  const p = preparedCopy(ox), e = p && p.by, price = p && p.mana; if (!p || w.multicolor || w.opponentsTurn && !e.instant || w.aimsAt && !aims(w.aimsAt, ox) || w.ofColors && !w.ofColors.some(x => O.colors.indexOf(x) >= 0)) return null;
  const cost = " for " + (e.x ? price + " mana plus {X}" : price + " mana"), start = p.steady || e.when ? readyAgain(ox, e) + ". Casting " : ox.short + (e.maybe ? " can get prepared as it enters. Casting " : " enters prepared. Casting "), min = w.minManaSpent;
  if (min) return price >= min ? { s: 0.5 * (0.55 + 0.45 * cheap(ox.mv)) + (p.steady ? easily(e) : 0), by: e, why: start + spellOf(O) + " from exile" + cost + (w.beside ? " is enough for the bigger effect of " + wx.short + ": it " + w.effect + "." : " is enough for " + wx.short + " to count it."), id: "big_spell" } : null;
  if (price > 3) return null;
  return { s: Math.min(1, [0.62, 0.6, 0.47, 0.28][price] * (0.55 + 0.45 * cheap(ox.mv)) + (p.steady ? easily(e) : 0) + (e.instant ? 0.04 : 0)), by: e, why: start + spellOf(O) + " from exile" + cost + (w.unlocks ? " is the one such spell in a turn that " + wx.short + " asks for." : p.steady || e.when ? " triggers " + wx.short + " each time." : " is one more trigger for " + wx.short + "."), rules: w.unlocks ? undefined : ["603.3"], id: "cheap_spell" };
}
function spellFeed(w, wx, ox, strict, O, W) {
  const list = ox.o.noncreature_spell || [], n = w.minManaSpent ? list.slice().sort((a, b) => b.mv - a.mv)[0] : list.slice().sort((a, b) => a.mv - b.mv)[0]; if (!n) return ox.o.cast_elsewhere ? copyFeed(w, wx, ox, O) : null; if (strict && !n.spell) return null;
  const mv = n.mv + (n.spree || 0);
  if (w.discount) { const plain = Math.max(0, mv - (n.face ? 1 : ox.pips.length)), cut = Math.min(4, plain); return n.spell && mv >= w.mvMin && cut >= 2 ? { s: Math.min(0.86, 0.34 + 0.11 * cut), why: ox.short + " costs " + mv + ", and " + (n.face ? "most" : plain) + " of that is generic mana. " + wx.short + " can take a big part of it off.", rules: ["601.2f"], id: "dear_spell" } : null; }
  if (w.perMana) {
    const big = list.slice().sort((a, b) => b.mv - a.mv)[0], m = big.mv + (big.spree || 0), c = ox.less; if (m < 3) return null; if (c && c[0] === "each") return { near: "own_discount", why: ox.short + " costs " + m + " on paper, but it makes itself cheaper. " + wx.short + " draws for the mana you really spend.", rules: ["601.2f"] };
    return { s: [0, 0, 0, 0.42, 0.58, 0.68, 0.66, 0.6][Math.min(7, m)] * (c ? 0.75 : 1), why: ox.short + " costs " + m + ". Spend all of it, and " + wx.short + " draws " + m + " cards before you discard two." + (c ? " Its own discount would make that fewer." : ""), rules: ["601.2f"], id: "cards_for_mana" };
  }
  if (w.splitSecond) return n.spell && !n.face && mv <= 5 ? { s: (0.4 + (ox.o.removal ? 0.12 : 0) + (ox.tier >= 2 ? 0.08 : 0)) * (0.6 + 0.4 * cheap(mv)), why: ox.short + " is " + an(mv + "-mana") + (n.window === "instant_any" ? " instant" : " sorcery") + ": with " + wx.short + " it has split second, so nobody can respond to it.", rules: ["702.61a"], id: "split_second" } : null;
  if (w.beside) return mv >= w.minManaSpent ? paidFor(w, wx, ox, { s: mv <= 5 ? 0.66 : 0.42, why: ox.short + " costs " + mv + ". For a spell that costs you " + w.minManaSpent + " mana or more, " + wx.short + " also " + w.effect + ".", id: "big_spell" }, mv) : null;   // "... create a Hero token. If four or more mana was spent to cast that spell, draw two cards"
  if (w.minManaSpent) return mv >= w.minManaSpent ? paidFor(w, wx, ox, { s: mv <= 5 ? 0.7 : 0.45, why: ox.short + " costs " + mv + ", enough for " + wx.short + " to count it.", id: "big_spell" }, mv) : mv <= 2 ? { near: "mana_spent", why: wx.short + " only rewards a spell you spent " + w.minManaSpent + " or more mana on. " + ox.short + " costs " + mv + "." } : null;
  if (w.opponentsTurn && n.window !== "instant_any" || w.aimsAt && !aims(w.aimsAt, ox) || w.multicolor && !(O.signals.acts || NO_ACTS).multicolored_spell || w.ofColors && !w.ofColors.some(x => O.colors.indexOf(x) >= 0)) return null;
  if (mv > 3) return null;
  const grows = !!wx.flags.chump_blocked_no_evasion, pump = (ox.o.pump || []).find(p => /^target/.test(p.to) && p.p !== 0 && hits(W, wx, p)), pierce = (ox.o.grant || []).find(g => /^target/.test(g.to) && hits(W, wx, g) && (g.kw === "trample" || g.kw === "unblockable" || g.kw === "flying"));
  let s = [0.72, 0.72, 0.52, 0.24][mv] * (n.spell ? 1 : 0.62), bits = [];
  if (n.replacesItself) { s += 0.14; bits.push("replaces itself"); } if (n.castAgainFor !== undefined) { s += 0.1; bits.push("can be cast again for " + n.castAgainFor); } if (n.window === "instant_any") s += 0.05;
  if (wx.creature && grows && pump) { s += 0.1; bits.push("adds power on top"); } if (wx.creature && grows && pierce) { s += 0.12; bits.push("gets " + wx.short + " past a blocker"); }
  return { s: Math.min(1, s), why: ox.short + " is a " + (n.mv === 0 ? "free" : n.mv + "-mana") + (ox.xCost ? " (X can be 0)" : "") + (n.spell ? (n.window === "instant_any" ? " instant" : " sorcery") : " noncreature spell") + (bits.length ? " that " + listOf(bits) : "") + (w.unlocks ? ": one such spell in a turn is what " + wx.short + " asks for." : ": one more trigger for " + wx.short + "."), rules: w.unlocks ? undefined : ["603.3"], id: "cheap_spell" };
}

// ----- channel 2: a cheap cure for a printed flaw -----
// does the bonus g actually reach card A?  A targeted bonus can be picky too ("target Ally", "target creature with power 2 or less")
function hits(A, ax, g) {
  if (g.to !== "team" && g.to !== "attached" && !/^target|^that/.test(g.to)) return false;
  if (g.to === "attached" && !g.filter && A.types.indexOf("creature") < 0 && A.sub.indexOf("Spacecraft") < 0 && !(A.back && /\bCreature\b/.test(A.back.typeLine || ""))) return false;   // an Equipment and a plain Aura go on creatures only (rules 301.5 and 303.4a): no bonus for a land, an enchantment or a planeswalker. A Spacecraft and a card that turns into a creature get there. Any other host stands in the filter
  const f = g.filter || {}, any = (want, have) => !want || want.some(v => have.indexOf(v) >= 0);
  if (f.theirs || f.notSub && f.notSub.some(s => A.sub.indexOf(s) >= 0)) return false;   // "Enchant creature an opponent controls", "Enchant artifact or non-Aura enchantment"
  if (f.either) return any(f.sub, A.sub) || !!f.types && (f.both ? f.types.every(t => A.types.indexOf(t) >= 0) : any(f.types, A.types));
  if (g.to === "team" ? !any(f.types, A.types) || (f.types && f.types.length > 1 && !f.any && !f.types.every(t => A.types.indexOf(t) >= 0)) : f.both ? !f.types.every(t => A.types.indexOf(t) >= 0) : !any(f.types, A.types)) return false;
  return any(f.sub, A.sub) && !f.token && !f.withCounter && (!f.kw || ax.kw.indexOf(f.kw) >= 0) && (f.powerMax === undefined || !ax.zeroX && ax.power <= f.powerMax) && (f.powerMin === undefined || ax.power >= f.powerMin) && (f.toughnessMax === undefined || ax.toughness <= f.toughnessMax) && (f.ptMax === undefined || !ax.zeroX && (ax.power <= f.ptMax || ax.toughness <= f.ptMax)) && (f.ptMin === undefined || ax.power >= f.ptMin || ax.toughness >= f.ptMin) && (f.mvMax === undefined || ax.mv <= f.mvMax) && (!f.legendary || A.legendary);
}
// the same question for a payoff that watches a whole group ("artifact creatures you control"): can the bonus land on members of that group?
function reaches(g, W, wx, group) {
  if (!group) return hits(W, wx, g);
  const f = g.filter || {}, worn = f.ptMax !== undefined && (wx.equip || wx.aura) ? (wx.o.pump || []).find(p => p.to === "attached" && !p.untilEndOfTurn && typeof p.p === "number" && typeof p.t === "number") : null;
  if (worn && 1 + worn.p > f.ptMax && 1 + worn.t > f.ptMax) return false;
  if (f.kw || f.token || f.withCounter || (f.sub && !(group.sub && f.sub.some(s => group.sub.indexOf(s) >= 0)))) return false;
  return !f.types || f.types.indexOf("creature") >= 0 && (f.types.length < 2 || f.any || f.types.every(t => (group.types || ["creature"]).indexOf(t) >= 0)) || f.types.some(t => t !== "creature" && (group.types || []).indexOf(t) >= 0);
}
// ----- haste: what does it cost on the turn the creature is cast? -----
// h: the mana on that very turn.  P: what was paid on an earlier turn, for a card that is in play by then.  stays: it is there for the next creature as well.
// Free haste wins a whole turn when its card costs less than the creature. One mana wins it only when one mana is left over, and two mana or more come a turn too late.
function overhead(g, bx) {
  if (g.to === "attached") return bx.equip ? { h: bx.equipCost || 0, P: bx.mv, stays: true } : { h: bx.mv, P: 0, stays: true };      // an Aura goes on the creature, so it is paid on the same turn
  if (bx.spell || g.window === "etb_immediate" && g.repeat === "one_shot") return bx.how === "plot" ? { h: 0, P: bx.acc } : { h: bx.xCost ? Math.max(1, bx.acc) : bx.acc, P: 0 };
  return bx.land ? { h: (g.mana || 0) + 1, P: 0 } : { h: g.mana || 0, P: bx.mv, stays: true };
}
// its own attack makes mana: firebending, or a Treasure for each attack
function swingMana(ax) { return (ax.o.mana || []).some(m => m.window === "combat" && m.holder === "itself") || (ax.o.tokens || []).some(t => (t.sub || []).indexOf("Treasure") >= 0 && t.window === "combat" && t.repeat !== "one_shot"); }
const HASTE = [0.92, 0.56, 0.28];                                  // no mana, one mana, two mana on that turn. Three or more are not shown
// Both kinds of creature that wait a turn are helped by the same cards: one with an attack trigger of its own and one with a {T} ability. elsewhere: that haste goes to a copy, a token or a stolen creature
// early: "enters or attacks". A two-drop has severity 1 anyway, so there the bonus for entering tells
function quicken(A, ax, bx, flag, push) {
  const g = (bx.o.grant || NO_RESCUE).find(g => g.kw === "haste" && !g.elsewhere && hits(A, ax, g)), c = g && overhead(g, bx); let s = c ? HASTE[c.h] || 0 : 0; if (!s) return;
  const attack = flag === "attack_trigger_waits_a_turn", early = attack && ax.flags[flag].severity < 2 && (ax.mv >= 3 || !!ax.o.enters_value), paysBack = attack && c.h > 0 && swingMana(ax), shield = bx.o.grant.find(q => ["hexproof", "indestructible", "ward"].indexOf(q.kw) >= 0 && !q.partial && (q.to === "attached" || !q.untilEndOfTurn) && hits(A, ax, q) && !q.mana);
  if (c.h === 0) s *= (c.P < ax.mv ? 1 : c.P === ax.mv ? 0.85 : 0.7) * (g.repeat === "one_shot" || g.repeat === "once_ever" ? 0.88 : 1);
  else s += (c.stays ? 0.08 : 0) + (bx.o.draw ? 0.06 : 0) + (paysBack ? 0.1 : 0) + (shield ? 0.15 : 0) - 0.04 * Math.max(0, Math.min(6, ax.mv) - 3);
  if (c.P) s *= 0.85 + 0.15 * cheap(c.P);
  const gives = (g.via ? poss(bx.short) + " " + g.via : bx.short) + " gives " + ax.short + " haste" + (shield ? " and " + shield.kw : "") + " for " + (c.h ? c.h + " mana on that turn" : "no mana on that turn") + (c.P ? ", once it is in play" : "");
  push(flag, c.h ? "haste_for_" + c.h : "haste_free", s, gives + (attack ? (early ? ". It attacks at once, so you get both triggers." : ", so its attack trigger pays the turn it lands.") + (paysBack ? " The attack gives mana back." : "") : ", so its {T} ability works the turn it lands."), attack ? ["302.6", "702.10b"] : ["302.6", "702.10c"], g);
}
const NO_RESCUE = [], CURES = { attack_trigger_waits_a_turn: 1, summoning_sick_tap_delay: 1, low_base_power: 1, once_ever_exhaust_cap: 1, mana_sink_3plus_tax: 1, requires_discard_fodder: 1, requires_sac_fodder: 1, requires_stocked_graveyard: 1, defender_cant_attack: 1 }, FRAIL = ["dies_to_1dmg_ping", "dies_to_shock_2dmg", "dies_to_bolt_3dmg", "no_innate_protection"];
// which of its flaws another card could cure at all. Worked out once per card, because most cards have none and the question comes up 5,460 times per search
function curable(ax) {
  if (ax.cure !== undefined) return ax.cure;
  const fl = ax.flags, c = { blocked: null, frail: null, pilot: undefined, st: undefined, drive: undefined, keyword: false, open: false }; let any = false;
  for (const f in fl) { if (CURES[f]) any = true; else if (f.indexOf("requires_pilot_power_") === 0) { c.pilot = f; any = true; } else if (f.indexOf("requires_station_charge_") === 0) { c.st = f; any = true; } }
  if (ax.creature && (fl.chump_blocked_no_evasion || fl.combat_damage_player_gate)) { c.blocked = fl.chump_blocked_no_evasion ? "chump_blocked_no_evasion" : "combat_damage_player_gate"; any = true; }
  if (ax.tier >= 2) for (let i = 0; i < 4; i++) if (fl[FRAIL[i]]) { c.frail = FRAIL[i]; any = true; break; }
  if (c.pilot) c.drive = (ax.w.tappers || []).find(w => w.form === "crew" || w.form === "saddle");
  c.keyword = !!(c.blocked || c.frail || fl.attack_trigger_waits_a_turn || fl.summoning_sick_tap_delay); c.open = !!(c.st || fl.requires_discard_fodder || fl.requires_sac_fodder);   // open: many kinds of card can help
  return (ax.cure = any ? c : null);
}
// Does the other card bring anything that one of these flaws needs? A quick no for most pairs, before rescuesFrom() looks at the details
function couldCure(can, fl, bx) {
  const o = bx.o; return can.open || !!o.grant && can.keyword || !!o.pump && !!fl.low_base_power || !!fl.mana_sink_3plus_tax && !!(o.mana || o.cost_reducer) || !!fl.once_ever_exhaust_cap && !!(o.exhaust_support || o.flicker) ||
    !!can.pilot && bx.creature && bx.mv <= 2 || !!fl.requires_stocked_graveyard && bx.acc <= 3 || !!fl.defender_cant_attack && !!o.undefend;
}
function rescuesFrom(A, B, ax, bx) {
  const can = curable(ax); if (!can || A === B || !couldCure(can, ax.flags, bx)) return NO_RESCUE;
  const out = [], fl = ax.flags, push = (flag, id, s, why, rules, by) => out.push({ flaw: flag, id: id, s: s * [0, 0.55, 0.85, 1][Math.min(3, fl[flag].severity)], why: why, rules: rules, by: by });
  const acc = bx.acc, rider = bx.creature && bx.o.enters_value;
  const costOk = acc <= 2 ? 1 : acc === 3 ? 0.55 : 0, perm = g => g.to === "attached" || !g.untilEndOfTurn, price = " for " + acc + " mana" + (bx.how === "plot" ? " (plotted)" : bx.equipCost ? " with the first equip" : "");
  if (costOk) {
    const blocked = can.blocked;
    if (blocked && bx.o.grant) {
      const Q = { trample: 1, unblockable: 1, flying: 0.9, menace: 0.6, clears_a_blocker: 0.5, "semi-evasion": 0.45 }, gs = (bx.o.grant || []).filter(g => Q[g.kw] && hits(A, ax, g) && !(bx.vehicle && g.to === "self") && (g.mana || 0) <= 2);
      const g = gs.sort((a, b) => Q[b.kw] - Q[a.kw])[0];
      if (g) {
        const fed = bx.o.noncreature_spell && (ax.w.noncreature_spell || []).some(w => !w.minManaSpent), ds = (ax.o.counters || []).some(c => c.counter === "double strike") || ax.kw.indexOf("double strike") >= 0, pump = (bx.o.pump || []).find(p => hits(A, ax, p) && p.p !== 0), also = gs.filter(x => x !== g && x.kw !== g.kw).map(x => x.kw);
        let s = (Q[g.kw] * (perm(g) ? 0.84 : 0.7) + (pump ? 0.06 : 0) + (g.speed === "instant" || bx.kw.indexOf("flash") >= 0 ? 0.05 : 0) + (fed ? 0.08 : 0) + (!perm(g) && !bx.spell && !g.once ? 0.05 : 0) - (g.mana ? 0.08 * g.mana : 0)) * costOk * (0.82 + 0.18 * cheap(acc));
        const word = { trample: "trample", unblockable: "an unblockable attack", flying: "flying", menace: "menace", clears_a_blocker: "a blocker out of the way", "semi-evasion": "partial evasion" }[g.kw];
        push(blocked, "evasion", s, bx.short + " gives " + ax.short + " " + word + (also.length && g.kw !== "clears_a_blocker" ? " and " + uniq(also)[0] : "") + (g.alone ? " each time it attacks alone" : perm(g) ? " for good" : " for a turn") + price + (g.to !== "attached" ? useCost(g) : "") + (g.kw === "trample" ? ", so the extra damage runs over a chump blocker" + (ds ? ", twice with double strike." : ".") : ", so its power reaches the player.") + (fed ? " Casting it is a trigger as well." : ""), g.kw === "trample" ? (ds ? ["702.19b", "702.4b"] : ["702.19b"]) : undefined, g);
      }
    }
    const frail = can.frail;
    if (frail && bx.o.grant) {
      const shields = (bx.o.grant || []).filter(g => ["hexproof", "indestructible", "ward", "protection"].indexOf(g.kw) >= 0 && hits(A, ax, g) && (g.mana || 0) <= 2 && !(g.partial === "its_colors" && !(A.colors || "").length)), g = shields.find(g => !g.partial) || shields[0];
      if (g && g.partial) push(frail, "protection", (perm(g) ? 0.34 : 0.16) * costOk * (0.8 + 0.2 * cheap(acc)), bx.short + " gives " + ax.short + " " + g.kw + " from " + (g.partial === "its_colors" ? "its own colors only" : g.partial + " only") + price + (g.partial === "its_colors" ? ". Removal of another color still hits it." : "."), g.kw === "hexproof" ? ["702.11d"] : ["702.16a"], g);
      else if (g) push(frail, "protection", ((g.speed === "instant" ? 0.92 : perm(g) && g.to !== "team" ? 0.8 : perm(g) ? 0.7 : 0.35) - (g.mana ? 0.1 * g.mana : 0)) * costOk * (0.8 + 0.2 * cheap(acc)), bx.short + (g.speed === "instant" ? " answers their removal spell" : " gives " + ax.short + " " + g.kw + (perm(g) ? " that stays" : " for a turn")) + price + (g.speed === "instant" ? " (" + g.kw + ")" : "") + ".", g.kw === "hexproof" ? ["702.11b"] : g.kw === "indestructible" ? ["702.12b"] : undefined, g);
    }
    if (fl.low_base_power) { const p = (bx.o.pump || []).find(p => hits(A, ax, p) && perm(p) && typeof p.p === "number" && p.p >= 2); if (p && !out.some(o => o.id === "evasion")) push("low_base_power", "base_power", (p.to === "attached" && bx.equip ? 0.4 : 0.5) * costOk, bx.short + " adds " + p.p + " power that stays, so " + ax.short + " hits hard before you spend a spell.", undefined, p); }
  }
  if (bx.o.grant && fl.attack_trigger_waits_a_turn) quicken(A, ax, bx, "attack_trigger_waits_a_turn", push);
  if (bx.o.grant && fl.summoning_sick_tap_delay && fl.summoning_sick_tap_delay.severity >= 2) quicken(A, ax, bx, "summoning_sick_tap_delay", push);
  if (out.length > 1) { const h = out.find(r => r.id.indexOf("haste_") === 0 && / haste and /.test(r.why)), p = h && out.find(r => r.id === "protection"); if (p) h.s = Math.max(h.s, 1.04 * p.s); }   // Boots that also protect never count for less than their protection alone
  const sinks = ax.w.mana_sink || NO_RESCUE, once = fl.once_ever_exhaust_cap, sink = sinks.find(w => w.exhaust && !w.manaAbility) || ax.once || {}, alsoMana = sinks.some(w => w.exhaust && w.manaAbility), spent = once && (ax.o.counters || []).some(c => c.repeat === "once_ever" && KEYWORD_COUNTERS.indexOf(c.counter) >= 0);
  if (once) {
    (bx.o.exhaust_support || []).forEach(e => { const cut = Math.min(e.n || 0, sink.generic || 0);   // a discount never touches coloured mana
      if (e.how === "discount") { if (cut && sink.exhaust === "exhaust") push(fl.mana_sink_3plus_tax ? "mana_sink_3plus_tax" : "once_ever_exhaust_cap", "exhaust_discount", cut > 1 ? 1.3 : 0.8, bx.short + " takes {" + cut + "} off " + poss(ax.short) + " exhaust, so it costs " + (sink.amount - cut) + " mana instead of " + sink.amount + "."); } else if (sink.exhaust === "exhaust" || e.how === "reset" && alsoMana) push("once_ever_exhaust_cap", "exhaust_" + e.how, spent ? 0.5 : 0.95, e.how === "copy" ? bx.short + " copies the activation" + (spent ? ", but a second counter of the same keyword does nothing on " + ax.short + ". Play it for the mana instead." : ", so one exhaust pays twice." + (alsoMana ? MANA_STAYS : "")) : bx.short + " lets you use exhaust abilities again" + (spent ? ". The counter " + ax.short + " earns is redundant the second time, so the value is in your other exhaust cards." : "."), spent ? ["702.4e", "707.10"] : e.how === "copy" && alsoMana ? ["707.10", "605.3b"] : ["707.10"]); });
    const fk = (bx.o.flicker || [])[0]; if (fk && acc <= 2 && !spent) push("once_ever_exhaust_cap", "exhaust_flicker", 0.62, bx.short + " makes " + ax.short + " a new object, so the once-only ability is fresh.", ["400.7"], fk);
    else if (fk && acc <= 2 && spent && (fk.speed === "instant" || fk.airbend)) push("once_ever_exhaust_cap", "dodge_and_reset", 0.4, bx.short + " dodges removal" + (fk.airbend ? " and " + ax.short + " comes back for {2}" : "") + " with its exhaust unused. Its counters are gone, so do this before you pay for them, or only to save its life.", ["400.7", "122.2"], fk);
  }
  if (fl.mana_sink_3plus_tax) {                                      // the ability the flaw is about, and of several the one this mana pays best
    const dear = sinks.filter(k => k.amount >= 3 && !k.special && !k.perTrigger && !k.manaAbility);
    (bx.o.mana || []).forEach(m => { let k = null, n = 0; if (m.only) dear.forEach(d => { if (!abilityManaFits(m.only, A, d)) return; const p = pays(m, d, bx).part; if (p > 0 && (!k || p / d.amount > n / k.amount)) { k = d; n = p; } }); if (k) push("mana_sink_3plus_tax", "ability_mana", (0.3 + 1.1 * n / k.amount) * costOk, poss(bx.short) + " mana can only pay for " + takers(m.only) + ", so it goes straight into " + poss(ax.short) + " " + (capWord(k) || k.called || "activation") + ": " + n + " of " + k.amount + " covered.", undefined, m); });
  }
  if (fl.mana_sink_3plus_tax) (bx.o.cost_reducer || []).forEach(r => { if (r.abilities && /creatures you control/.test(r.what) && ax.creature && sinks.some(w => !w.special && !w.perTrigger && !w.zone)) push("mana_sink_3plus_tax", "ability_discount", 0.95, bx.short + " makes " + poss(ax.short) + " ability cheaper."); });
  if (fl.requires_discard_fodder) { const w = (ax.w.discard_fodder || [])[0], f = w && FEED.discard_fodder(w, A, B, ax, bx); if (f) push("requires_discard_fodder", "discard_fodder", f.s, f.why, undefined, f.by); }
  if (fl.requires_sac_fodder) { const w = (ax.w.sac_fodder || [])[0], f = w && FEED.sac_fodder(w, A, B, ax, bx); if (f) push("requires_sac_fodder", "sac_fodder", f.s * 0.95, f.why, undefined, f.by); }
  if (fl.requires_stocked_graveyard && bx.acc <= 3) { const g = fills(bx); if (g && (g.n === "X" || g.n >= 2)) push("requires_stocked_graveyard", "fill_graveyard", Math.min(0.85, 0.35 + 0.1 * (g.n === "X" ? 3 : g.n)) * (0.5 + 0.5 * cheap(bx.mv + (g.mana || 0))), bx.short + " stocks the graveyard" + (bx.mv + (g.mana || 0) <= 3 ? " early" : "") + ", so " + ax.short + " has something to work with.", undefined, g); }
  const pilot = can.pilot, drive = can.drive; if (pilot && drive && drive.face !== "back") { const n = +pilot.split("_").pop(); if (bx.creature && bx.power >= n && bx.mv <= 2 && !bx.zeroX) push(pilot, "pilot", 0.4 + 0.08 * Math.max(0, bx.power - n) + (bx.w.be_tapped ? 0.2 : 0), bx.short + " crews alone: " + bx.power + " power for " + paid(bx) + "."); }
  const st = can.st; if (st) { const f = FEED.tappers({ form: "station", threshold: +st.split("_").pop() }, A, B, ax, bx); if (f && bx.mv <= 3) push(st, "station_power", f.s, f.why, f.rules, f.by); }
  if (fl.defender_cant_attack && bx.o.undefend) push("defender_cant_attack", "undefend", 0.8, bx.short + " lets defenders attack.");
  return out;
}

// ----- channel 3: rulebook locks and keys -----
// Each rule looks at an ordered pair (X holds the lock, Y the key) and is tried both ways round.
// The short X and Y questions say who can stand on that side at all. The card being looked up answers them once, so a rule it has no part in is skipped for the whole pool.
// Each card of the pool answers them before the long test starts: a test never finds anything where its X or its Y says no.
// a changeling has every creature type, but never a land, artifact, enchantment or planeswalker type
const NO_CREATURE_TYPE = ["Plains", "Island", "Swamp", "Mountain", "Forest", "Cave", "Desert", "Gate", "Town", "Planet", "Locus", "Sphere", "Equipment", "Vehicle", "Spacecraft", "Treasure", "Food", "Clue", "Map", "Lander", "Blood", "Powerstone", "Mutagen", "Junk", "Contraption", "Aura", "Saga", "Class", "Case", "Room", "Role", "Shrine", "Plan", "Lesson", "Adventure", "Omen", "Arcane"];
const LOOPHOLES = [
  { id: "tapped_by_a_cost", X: x => x.w.be_tapped, Y: y => y.o.tap_outlet, rules: ["302.6", "603.3"], test: (X, Y, x, y) => {
    const w = (x.w.be_tapped || [])[0]; if (!w || w.who === "its wearer") return null; const mult = (x.o.counter_multiplier || [])[0]; let best = null;
    (y.o.tap_outlet || []).forEach(t => {
      if (w.onlyFor && t.form !== w.onlyFor) return;
      const f = t.filter || {}; if (f.sub && !f.sub.some(s => X.sub.indexOf(s) >= 0)) return; if (f.types && !f.types.some(q => X.types.indexOf(q) >= 0)) return; if (f.token) return;
      const alone = !t.power || x.power >= t.power;                // any number of creatures may be tapped together, so a small one can still ride along
      const counts = mult && (mult.counter === "any" || mult.counter === t.counters) && t.counters;
      let s = { station: 0.8, crew: 0.7, saddle: 0.52, tap_n: 0.66, convoke: 0.5, waterbend: 0.54, teamwork: 0.62 }[t.form] + (counts ? 0.16 : 0) + (t.speed === "instant" && mult ? 0.04 : 0) - 0.03 * Math.max(0, y.mv - 3) - (t.form === "tap_n" && t.n >= 4 ? 0.2 : 0);
      if ((y.w.counters_placed || []).length && mult) s += 0.05; if (y.o.mana && t.form === "station") s += 0.03; if (w.onlyFor) s = 0.9; if (!alone) s -= 0.14;
      const how = { station: "Stationing " + y.short + " taps " + x.short, crew: "Crewing " + y.short + " taps " + x.short + " at instant speed", saddle: "Saddling " + y.short + " taps " + x.short, tap_n: poss(y.short) + " cost taps " + x.short, convoke: "Convoking " + y.short + " taps " + x.short, waterbend: "Waterbending " + y.short + " taps " + x.short, teamwork: "Paying teamwork for " + y.short + " taps " + x.short }[t.form];
      const why = how + (t.form === "tap_n" ? ", so " : " as a cost, so ") + poss(x.short) + " trigger goes on the stack above it and resolves first" + (counts ? ": the " + (t.counters === "charge" ? "charge " : t.counters + " ") + "counters then arrive with one extra" + (t.form === "station" ? ", and so does every later station this turn." : ".") : mult ? ": every counter after that gets one extra this turn." : ". No attack needed, and summoning sickness does not matter.");
      if (!best || s > best.s) best = { s: s, why: why, by: t };
    });
    return best;
  } },
  { id: "untap_and_repeat", X: x => x.w.be_tapped, Y: y => y.o.untap, rules: ["603.2", "701.26"], test: (X, Y, x, y) => {
    const w = (x.w.be_tapped || [])[0]; if (!w || w.onlyFor) return null; const u = (y.o.untap || []).find(u => u.to !== "self" && u.to !== "target_opp" && !(u.filter && u.filter.types && !u.filter.types.some(t => X.types.indexOf(t) >= 0)) && !(u.filter && u.filter.sub && !u.filter.sub.some(s => X.sub.indexOf(s) >= 0)) && !(u.filter && u.filter.token) && !(y.o.removal || []).length); if (!u) return null;
    const rep = often(u.repeat), mult = (x.o.counter_multiplier || [])[0], alsoCounter = (y.o.counters || []).some(c => c.counter === "+1/+1" && /^target/.test(c.on) && hits(X, x, { to: c.on, filter: c.filter }) && !(c.gate && c.gate.on === "is" && !isOne(c.gate, X, x)));
    return { by: u, s: (rep ? 0.78 : 0.52) - 0.07 * (u.mana || 0) - 0.04 * Math.max(0, y.mv - 2) + (alsoCounter && mult ? 0.12 : 0) + (u.speed === "instant" ? 0.04 : 0), why: y.short + " untaps " + x.short + (u.gate && !u.once ? " " + timing(u.gate) + "," : rep ? " every turn" : "") + " so it can be tapped a second time" + (mult ? ". Each time the trigger resolves the bonus goes up by one more" + (alsoCounter ? ", and " + y.short + " places a counter itself." : ".") : " for a second trigger.") };
  } },
  { id: "threshold_counter", X: x => x.w.counter_threshold, Y: y => y.o.counter_multiplier, rules: ["614.16", "616.1"], test: (X, Y, x, y) => {
    const w = (x.w.counter_threshold || [])[0], m = (y.o.counter_multiplier || [])[0]; if (!w || !m || !(m.counter === "any" || m.counter === w.counter)) return null;
    if (m.on === "creature" && !x.creature || m.on === "artifact" && !x.artifact || m.on === "creature_or_craft" && !x.creature && !x.craft) return null;
    const per = m.plus ? 2 : 2, t = Math.ceil(w.n / per), feeder = (x.o.counters || []).concat(x.shut || []).find(c => c.kind === "counters" && c.counter === w.counter && c.on === "self" && c.gate); return { by: feeder, s: 0.82 + 0.04 * x.tier - 0.04 * Math.max(0, y.mv - 3) - 0.04 * Math.max(0, x.mv - 3), why: x.short + " gets its bigger effect at " + w.n + " " + w.counter + " counters. With " + y.short + (m.timing !== "always" ? " active" : "") + " each trigger places two instead of one, so it gets there in " + t + " triggers, not " + w.n + "." };
  } },
  { id: "loyalty_costs_count", X: x => x.o.counter_multiplier, Y: y => y.walker, rules: ["606.4", "614.1"], test: (X, Y, x, y) => { const m = (x.o.counter_multiplier || [])[0], said = m && y.walker ? plusWords(y.loyalty, m, y.short) : null; return m && m.counter === "any" && m.on === "permanent" && m.coversCosts && y.walker && said ? { s: 0.6 - 0.03 * Math.max(0, y.mv - 3), why: "Plus abilities put loyalty counters on as a cost. " + poss(x.short) + " bonus does not say \"an effect\", so costs count too: " + said + "." } : null; } },
  { id: "lore_counters", X: x => x.o.counter_multiplier, Y: y => y.saga, rules: ["715.2b", "614.16"], test: (X, Y, x, y) => { const m = (x.o.counter_multiplier || [])[0]; if (!m || m.counter !== "any" || m.on !== "permanent" || !y.saga) return null; const late = m.timing !== "always"; return { s: (late ? 0.3 : 0.5) - 0.03 * Math.max(0, y.mv - 3), why: "An extra lore counter makes two chapters of " + y.short + " trigger in one turn" + (late ? ". Lore counters go on as your main phase starts, so tap " + x.short + " in your upkeep with an instant-speed crew." : ".") }; } },
  { id: "copy_skips_drawback", X: (x, X) => X.ptEnters, Y: y => y.o.copy_from_graveyard || y.o.becomes_copy, rules: ["707.2", "614.12"], test: (X, Y, x, y) => { if (!X.ptEnters || !X.pt) return null; const c = y.o.copy_from_graveyard, b = c ? null : (y.o.becomes_copy || []).find(b => !/equipment|spell|0\/0|\d+\/\d+/.test(b.of) && (/creature|permanent|card/.test(b.of) || /artifact/.test(b.of) && x.artifact)); return c || b ? { by: c ? c[0] : b, s: c ? 0.97 : 0.6, why: (c || b.self ? y.short + " becomes a copy" : "With " + y.short + ", one of your permanents becomes the copy") + " while already in play, so it never \"enters with\" the counters: the full " + X.pt.join("/") + (c ? " out of your graveyard." : ".") } : null; } },
  { id: "free_discard_strips_counters", X: x => x.w.counters_removed, Y: y => y.o.discard_outlet, rules: ["122.3", "603.2"], test: (X, Y, x, y) => { if (!x.w.counters_removed || !x.w.permanents_to_graveyard) return null; const d = (y.o.discard_outlet || []).find(d => d.repeat === "repeatable" && !d.mana && !d.when && !d.what && !d.life); return d ? { s: 0.95 * (0.7 + 0.3 * cheap(y.mv)), why: "Discarding to " + y.short + " costs no mana, so every spare permanent card in hand takes a counter off " + x.short + " right now." } : null; } },
  { id: "self_compensation", X: x => x.o.removal, Y: y => y.o.tokens, rules: ["115.1"], test: (X, Y, x, y) => { const r = (x.o.removal || []).find(r => r.ownOk && r.gives); if (!r) return null; const t = tokensOf(y, t => t.types.indexOf("creature") >= 0), gone = t.find(t => t.shortLived); return gone ? { by: gone, s: 0.62, why: poss(y.short) + " token is sacrificed at end of turn anyway. Point " + x.short + " at it first and keep the compensation." } : t.length && y.mv <= 3 && (nTok(t[0]) >= 2 || often(t[0].repeat)) && !(t[0].power > 2) ? { by: t[0], s: 0.4, why: "In a pinch " + x.short + " can hit one of " + poss(y.short) + " spare " + (t[0].faceDown ? "face-down bodies" : "tokens") + ", and the compensation is yours." } : null; } },
  { id: "exhaust_mana_and_copy", X: x => x.w.mana_sink, Y: y => y.o.exhaust_support, rules: ["702.177a", "707.10"], test: (X, Y, x, y) => {
    const l = (x.w.mana_sink || []).filter(w => w.exhaust === "exhaust"), s = l.find(w => !w.manaAbility), e = (y.o.exhaust_support || [])[0]; if (!s || !e) return null; const note = l.length > 1 && l.some(w => w.manaAbility) ? MANA_STAYS : "", spent = (x.o.counters || []).some(c => c.repeat === "once_ever" && KEYWORD_COUNTERS.indexOf(c.counter) >= 0), m = (y.o.mana || []).find(m => m.only && abilityManaFits(m.only, X, s)), n = m ? pays(m, s, y).part : 0;
    if (e.how === "discount") { const cut = Math.min(e.n, s.generic); return cut ? { s: cut > 1 ? 0.86 : 0.6, why: y.short + " cuts {" + cut + "} from " + poss(x.short) + " exhaust, so it costs " + (s.amount - cut) + " mana instead of " + s.amount + "." } : null; }
    if (spent) return n ? { s: 0.82, why: "Exhaust is an activated ability, so " + poss(y.short) + " ability-only mana pays " + n + " of the {" + s.amount + "}. Skip its copy mode here: a second counter of the same keyword is redundant.", rules: ["702.177a", "702.4e"] } : { s: 0.4, why: y.short + " gives exhaust abilities a second go, but the keyword counter " + x.short + " gets is redundant the second time.", rules: ["702.4e"] };
    return { s: 0.9, why: e.how === "copy" ? "Copying an activation is not activating it, so " + y.short + " doubles " + poss(x.short) + " exhaust without breaking the once-only rule." + note : y.short + " makes " + poss(x.short) + " used exhaust ability available again.", rules: e.how === "copy" && note ? ["702.177a", "707.10", "605.3b"] : undefined };
  } },
  { id: "vigilance_double_duty", X: x => x.o.grant, Y: y => y.o.tap_outlet, rules: ["702.20b", "302.6"], test: (X, Y, x, y) => { const g = (x.o.grant || []).find(g => g.kw === "vigilance" && g.to === "team" && !g.untilEndOfTurn && !g.lone); if (!g) return null; const f = g.filter || {}; const t = (y.o.tap_outlet || []).find(t => t.form === "station" || t.form === "tap_n" || t.form === "crew"); if (!t) return null; const tf = t.filter || {}, exact = tf.types && f.types && f.types.every(q => tf.types.indexOf(q) >= 0); return { by: g, s: (exact ? 0.9 : t.form === "station" ? 0.62 : t.form === "tap_n" ? 0.6 : 0.4) - 0.03 * Math.max(0, y.mv - 3), why: (tw => tw ? "With vigilance " + tw.w + (tw.one ? " attacks and stays untapped, so it" : " attack and stay untapped, so they") + " can pay " + poss(y.short) + " tap cost after combat. Each one works twice a turn." : "With vigilance the team attacks and stays untapped, so the same creatures can pay " + poss(y.short) + " tap cost after combat. Every body works twice a turn.")(teamWords(f)) }; } },
  { id: "double_strike_triggers", X: x => x.o.grant, Y: y => y.w.mana_sink || y.w.connect || y.w.artifact_bodies, rules: ["702.4b", "603.2"], test: (X, Y, x, y) => { const g = (x.o.grant || []).find(g => g.kw === "double strike" && (g.to === "team" || /^target|attached/.test(g.to))); const w = (y.w.mana_sink || []).find(w => w.window === "combat" && w.perTrigger) || (y.w.connect || [])[0]; const group = y.w.artifact_bodies && y.w.artifact_bodies.some(a => a.attack); const conn = (y.w.connect || [])[0]; if (!g || y.oneHit || !group && conn && conn.leavesCombat || !(group || (conn && y.creature))) return null; if (!group && conn.group && !conn.self && g.to !== "team") return null; if (!reaches(g, Y, y, group ? { types: ["artifact", "creature"] } : null)) return null; return { by: g, s: (g.to === "team" && group ? 0.95 : 0.6) - 0.04 * Math.max(0, x.mv - 3), why: "Double strike lands damage twice, so " + (group ? "every creature " + y.short + " covers" : y.short) + " triggers twice per attack." }; } },
  { id: "changeling_fills_in", X: x => x.w.tappers || x.w.subtype_bodies, Y: (y, Y) => Y.changeling, rules: ["702.73a"], test: (X, Y, x, y) => { if (!Y.changeling || y.spell) return null; const w = (y.creature ? x.w.tappers || [] : []).find(w => w.filter && w.filter.sub) || (x.w.subtype_bodies || []).find(w => (w.counts || w.lord || w.onEnter) && !w.onCast && !w.behold && !(w.legendary && !Y.legendary) && (y.creature || !w.creatures)); const sub = w && (w.sub || w.filter.sub).find(s => NO_CREATURE_TYPE.indexOf(s) < 0); if (!sub) return null; return { s: 0.62 * cheap(y.mv) + 0.12, why: y.short + " is every creature type, so it counts as " + an(sub) + " for " + x.short + (y.creature ? "." : ", although it is no creature. The card asks for " + an(sub) + ", not for " + an(sub) + " creature."), rules: y.creature ? undefined : ["702.73a", "109.2"] }; } },
  { id: "counters_on_arrival", X: x => x.w.big_target, Y: y => y.o.counter_multiplier, rules: ["122.6", "616.1"], test: (X, Y, x, y) => {
    const b = (x.w.big_target || []).find(w => w.counters), m = (y.o.counter_multiplier || [])[0]; if (!b || !m || !(m.counter === "any" || m.counter === "charge") || m.on === "creature") return null;
    const crew = (x.w.tappers || []).find(w => w.filter && w.filter.sub), own = crew && y.w.be_tapped && crew.filter.sub.some(s => Y.sub.indexOf(s) >= 0), n = m.plus ? b.counters + m.plus : b.counters * (m.times || 2);
    return { s: own ? 0.96 : 0.86, why: "The Spacecraft " + x.short + " fetches enters with its counters, and that counts as putting them on: " + b.counters + " becomes " + n + "." + (own ? " " + y.short + " can be one of the creatures tapped for the cost, so the bonus is already live when it resolves." : "") };
  } },
  { id: "add_then_double", X: x => x.o.counter_multiplier, Y: y => y.o.counter_multiplier, rules: ["616.1", "616.1f"], test: (X, Y, x, y) => { const a = (x.o.counter_multiplier || [])[0], b = (y.o.counter_multiplier || [])[0]; if (!a || !b || X === Y || !a.plus || !b.times) return null; if (a.counter !== "any" && b.counter !== "any" && a.counter !== b.counter) return null; return { s: 0.84, why: "Two counter effects on one permanent: you choose the order. Take " + poss(x.short) + " extra one first, then double it with " + y.short + ", so a single counter becomes four." }; } },
  { id: "kicker_on_free_spells", X: x => x.w.free_spells, Y: y => y.o.optional_extra_cost, rules: ["118.9d"], test: (X, Y, x, y) => { const w = (x.w.free_spells || [])[0], k = (y.o.optional_extra_cost || []).find(k => k.how === "kicker"); return w && k && y.mv <= 3 && y.spell ? { s: 0.42, why: x.short + " casts " + y.short + " free. Kicker is an additional cost, so you can still pay it and get the big version." } : null; } },
  { id: "mana_that_stays", X: x => x.o.mana_keep, Y: y => y.o.mana, rules: ["702.189a"], test: (X, Y, x, y) => x.o.mana_keep && (y.o.mana || []).some(m => m.window === "combat") ? { by: y.o.mana.find(m => m.window === "combat"), s: 0.9, why: poss(y.short) + " attack mana would vanish after combat. " + x.short + " lets you keep it for the second main phase." } : null },
  { id: "trigger_twice", X: x => x.o.trigger_multiplier, Y: y => y.trig, rules: ["603.2d"], test: (X, Y, x, y) => {
    const m = (x.o.trigger_multiplier || [])[0]; if (!m || !y.trig || (y.o.cast_elsewhere || []).some(e => e.how === "prepared" && often(e.repeat))) return null; const t = m.what, entry = (y.o.enters_value || []).filter(e => !e.prepared && !e.legendToken), pays = entry.length > 0, live = l => !!l && l.some(w => !w.capped), worn = /^equipped creature has\b|\bof equipped creature\b/.test(t), kin = /triggered ability of (?:an?|another) ([a-z]+)(?: creature)? you control/.exec(t);   // "enters prepared" is no trigger, and a creature that is prepared already can't become prepared a second time
    if (worn && !y.creature) return null;                         // The Masamune repeats triggers of the creature that wears it: a planeswalker, an enchantment or a Room wears nothing (rule 301.5)
    const ok = /entering/.test(t) ? (/\bland\b/.test(t) ? live(y.w.land_enters) : false) || (/creature|artifact|permanent/.test(t.split("entering")[0]) && (pays || live(y.w.creature_enters) || live(y.w.artifact_enters))) || (/\bbird\b/.test(t) && Y.sub.indexOf("Bird") >= 0 && pays)
      : /attacking/.test(t) ? live(y.w.attackers) : /gaining life/.test(t) ? live(y.w.life_gain) : /dying/.test(t) ? live(y.w.creature_dies) : /power 2 or less/.test(t) ? y.creature && y.power <= 2 && y.tier >= 2 : /legendary/.test(t) ? Y.legendary && y.creature && y.tier >= 2 : kin ? Y.sub.some(s => s.toLowerCase() === kin[1]) && y.tier >= 2 : null;
    return ok ? { by: /entering/.test(t) && !y.w.land_enters ? entry[0] : m.anchor ? m : undefined, s: 0.58 + (y.tier >= 3 ? 0.12 : 0) - 0.04 * Math.max(0, y.mv - 3), why: x.short + " makes " + poss(y.short) + " trigger happen an additional time." } : null;
  } }
];

// ----- channel 4: two threats on one engine -----
const ENGINE_IS_ONE = { many_spells: 1, casting_from_exile: 1, spending_mana: 1, spells_on_their_turn: 1, creature_spells: 1, life_gain: 1, drawing_cards: 1, discarding: 1, filling_graveyard: 1, tapping_creatures: 1, targeting_your_own: 1, connecting: 1, picking_up_permanents: 1 };   // "discarding feeds both", "modal choices feed both"
const ENGINE_WORDS = { cheap_noncreature_spells: "cheap noncreature spells", many_spells: "casting many spells", creature_spells: "casting creatures", modal_choices: "modal choices", lands_entering: "lands entering", artifacts_entering: "artifacts entering", enchantments_entering: "enchantments entering", creatures_entering: "creatures entering", tokens: "tokens", life_gain: "life gain",
  drawing_cards: "drawing cards", discarding: "discarding", creatures_dying: "creatures dying", artifacts_leaving: "artifacts going to the graveyard", enchantments_leaving: "enchantments going to the graveyard", cards_leaving_graveyard: "cards leaving the graveyard", filling_graveyard: "filling the graveyard", tapping_creatures: "tapping your own creatures", counters: "counters", creature_type_count: "different creature types", land_name_count: "different land names", targeting_your_own: "targeting your own creatures",
  exhaust_abilities: "exhaust abilities", casting_from_exile: "casting spells from exile", spending_mana: "spending a lot of mana in one turn", spells_on_their_turn: "casting spells on the opponent's turn", legendary_spells: "legendary spells", artifact_creatures: "artifact creatures", connecting: "connecting in combat", picking_up_permanents: "returning permanents to hand", expensive_spells: "expensive spells" };
const ENGINE_SPECIFIC = { connecting: 0.35, counters: 0.8, tokens: 0.6, creatures_entering: 0.7, many_spells: 0.6, creature_spells: 0.6, drawing_cards: 0.7 };
const WANTS_OF_ENGINE = { cheap_noncreature_spells: ["noncreature_spell", "instant_or_sorcery"], many_spells: ["any_spell"], casting_from_exile: ["any_spell"], spending_mana: ["any_spell"], spells_on_their_turn: ["any_spell"], legendary_spells: ["any_spell"], creature_spells: ["creature_spell"], modal_choices: ["modal_choice"], lands_entering: ["land_enters"], artifacts_entering: ["artifact_enters"], enchantments_entering: ["enchantment_enters"], creatures_entering: ["creature_enters"], tokens: ["token_enters", "tokens_made"], life_gain: ["life_gain"], drawing_cards: ["draw"],
  discarding: ["discard_outlet"], creatures_dying: ["creature_dies"], cards_leaving_graveyard: ["leaves_graveyard"], filling_graveyard: ["permanents_to_graveyard", "graveyard_fuel", "counters_removed"], tapping_creatures: ["be_tapped"], counters: ["counters_placed"], artifact_creatures: ["artifact_bodies"], targeting_your_own: ["targeted_by_you"], exhaust_abilities: ["exhaust_activation"] };
const counterKinds = x => { if (x.marks) return x.marks; const k = x.marks = {}; (x.o.counter_multiplier || []).concat(x.w.counters_placed || [], (x.o.counters || []).filter(c => c.on !== "self" || !x.w.counters_placed)).forEach(c => { k[c.counter || "any"] = 1; }); if (x.o.counter_doubler || x.w.counter_threshold) k["+1/+1"] = 1; return k; }, sameCounters = (a, b) => !!(a.any || b.any || Object.keys(a).some(q => b[q]));
const growsTeam = x => !!(x.o.counter_multiplier || x.o.counter_doubler || x.w.counter_threshold || x.w.counters_placed || (x.o.counters || []).some(c => c.counter === "+1/+1" && often(c.repeat) && c.on !== "self" && !c.lone));
// "Whenever a creature you control with power 2 or less enters": two such payoffs share a fuel only if one creature can please both, and the sentence says which one
const WHICH = ["powerMin", "powerMax", "ptMax", "toughnessMin", "kw", "nontoken", "faceDown", "wide"], WHICH_KIND = { creatures_entering: "creature_enters", creatures_dying: "creature_dies" };
function whichOnes(id, r) { const l = WHICH_KIND[id] ? r.signals.wants.filter(w => w.kind === WHICH_KIND[id] && !w.theirs) : []; return l.length && l.every(w => WHICH.some(k => w[k] !== undefined)) ? l[0] : {}; }
function clashing(id, A, B) { if (!WHICH_KIND[id]) return false; const a = whichOnes(id, A), b = whichOnes(id, B); return a.powerMin > b.powerMax || b.powerMin > a.powerMax || !!(a.faceDown && (b.powerMin > 2 || b.kw || b.wide) || b.faceDown && (a.powerMin > 2 || a.kw || a.wide)); }
function fuelWords(id, A, B) {
  const g = Object.assign({}, whichOnes(id, A), whichOnes(id, B)), words = ENGINE_WORDS[id]; if (!WHICH_KIND[id] || !WHICH.some(k => g[k] !== undefined)) return words;
  const traits = [g.kw, g.powerMin !== undefined && "power " + g.powerMin + " or greater", g.powerMax !== undefined && "power " + g.powerMax + " or less", g.ptMax !== undefined && "power or toughness " + g.ptMax + " or less", g.toughnessMin !== undefined && "toughness " + g.toughnessMin + " or greater", g.wide && "more toughness than power"].filter(Boolean);
  return (g.nontoken ? "nontoken " : "") + (g.faceDown ? "face-down " : "") + "creatures " + (traits.length ? "with " + traits.join(" and ") + " " : "") + words.split(" ")[1];
}
function squadLink(A, B, ax, bx) {
  const a = A.signals.squad, b = B.signals.squad; if (!a || !b || A === B || ax.tier < 2 || bx.tier < 2) return null;
  let best = null, n = 0;
  a.engines.forEach(e => b.engines.forEach(f => { if (e.id !== f.id || e.id === "counters" && (!sameCounters(counterKinds(ax), counterKinds(bx)) || bx.shut && !growsTeam(bx)) || clashing(e.id, A, B)) return; const v = (e.weight + f.weight) / 6 * (ENGINE_SPECIFIC[e.id] || 1); n++; if (!best || v > best.v) best = { v: v, id: e.id }; }));
  if (!best) return null;
  // two cards that only grow themselves share nothing: "counters" needs one side that multiplies, doubles or counts them
  if (best.id === "counters" && ![ax, bx].some(x => x.o.counter_multiplier || x.o.counter_doubler || x.w.counter_threshold || (x.w.counters_placed || NO_RESCUE).some(w => !w.lord))) return null;
  // gear and vehicles only ride along when the other card can actually wear or drive them
  if ((bx.equip || bx.aura) && !ax.creature || (ax.equip || ax.aura) && !bx.creature) return null;
  if (bx.vehicle && ax.creature) { const w = (bx.w.tappers || []).find(w => w.form === "crew"); if (w && ax.power < w.power) return null; }
  // v2.4: the price is what you really pay (a discount counts, warp is a way in), and what one trigger gives counts as well. A card that makes bodies turn after turn is a threat without being a creature
  const gives = payout(B, bx, A, ax, best.id), makes = !b.threat && enginesOf(B, best.id).some(e => e[1] === "tokens" && !(e[4] || {}).e && (e[4] || {}).p > 0), price = Math.min(meffNext(B, bx, A), bx.warp || 99), threat = b.threat ? 1 : makes ? 0.92 : 0.62;
  const whole = Math.min(1, best.v * 0.8 + 0.07 * (n - 1) + (bx.tier === 3 ? 0.08 : 0)) * threat * (0.55 + 0.45 * between(Math.max(1, price - 1))) * (bx.equip ? 0.55 : 1), stays = (gives && gives.rate !== null ? gives.rate : lasts(B, bx, best.id)) * (gives ? gives.lift : 1), s = Math.min(1, whole * stays);
  const w = fuelWords(best.id, A, B) || manyOf(best.id.replace("tribe:", "")), gets = r => { const k = r.signals.wants.find(x => WANTS_OF_ENGINE[best.id] && WANTS_OF_ENGINE[best.id].indexOf(x.kind) >= 0 && x.effect); return k ? k.effect : null; }, ga = gets(A), gb = gets(B);
  const behind = x => { const grow = (x.o.counters || []).filter(c => c.counter === "+1/+1" && often(c.repeat)), team = grow.filter(c => c.on !== "self"), l = team.length ? team : grow; return x.o.counter_multiplier || x.o.counter_doubler || x.w.counter_threshold || (x.w.counters_placed || NO_RESCUE).some(w => !w.lord) || !l.length || l.some(c => !c.gate) ? undefined : l[0]; }, by = best.id === "counters" ? behind(ax) || behind(bx) : undefined;
  return { s: s, stays: stays, id: best.id, by: by, why: cap(w) + (ENGINE_IS_ONE[best.id] ? " feeds both" : " feed both") + (ga && gb ? ": " + ax.short + " (" + ga + ") and " + bx.short + " (" + gb + ")" : " " + ax.short + " and " + bx.short) + ". " + (gives && gives.twice ? (gives.open ? "Doubled power counts here, because the damage gets past a chump blocker: 4, 8, 16. " : "That power is gone at end of turn, and one chump blocker stops it. ") : "") + (price < bx.mv - 0.6 && bx.cut ? "It costs about " + Math.round(price) + " mana here instead of " + bx.mv + ". " : "") + "Two threats on one fuel, so one removal spell doesn't end the plan." };
}

/* ================================================================== */
/* 2. NEAR-MISS TRAPS                                                  */
/* ================================================================== */
// Pairs that look right and are not. (X, Y) is tried both ways round; `tempt` says how natural the mistake is.
const TRAPS = [
  { id: "mandatory_drawback_counters", X: x => x.o.counter_multiplier, Y: y => y.o.enters_with_counters, tempt: 1, rules: ["614.1", "616.1"], test: (X, Y, x, y) => {
    const m = (x.o.counter_multiplier || [])[0]; if (!m || !(m.counter === "any")) return null; const d = (y.o.enters_with_counters || []).find(c => c.counter === "-1/-1" || c.counter === "stun"); if (!d || (m.on === "creature" && !y.creature)) return null;
    const n = d.n === "X" ? 3 : d.n, more = m.plus ? n + m.plus : n * (m.times || 2), t = Y.pt ? Y.pt[1] : 9, live = m.timing === "always" ? "" : " once its trigger has resolved";
    return { title: "The bonus is not optional", boost: d.counter === "-1/-1" && t - more <= 0 ? 1.15 + 0.04 * n : 0.9, why: d.counter === "-1/-1" ? x.short + " adds to every kind of counter" + live + ". " + y.short + " would enter with " + more + " -1/-1 counters instead of " + n + (t - more <= 0 ? ": " + Y.pt.join("/") + " becomes " + (Y.pt[0] - more) + "/" + (t - more) + " and it dies at once (rule 704.5f)." : ", one size smaller and one trigger further from full size.") : x.short + " adds to stun counters too" + live + ", so " + y.short + " stays tapped a turn longer." };
  } },
  { id: "blight_grows", X: x => x.o.counter_multiplier, Y: y => y.o.counters, tempt: 0.5, rules: ["614.16"], test: (X, Y, x, y) => { const m = (x.o.counter_multiplier || [])[0]; return m && m.counter === "any" && (y.o.counters || []).some(c => c.blight) ? { title: "Blight gets worse", why: "Blight puts -1/-1 counters on your own creature, and " + x.short + " adds one more each time." } : null; } },
  { id: "vigilance_stops_the_tap", X: x => x.w.be_tapped, Y: y => y.o.grant, tempt: 0.9, rules: ["702.20b", "508.1f"], test: (X, Y, x, y) => { const w = (x.w.be_tapped || [])[0]; if (!w || w.onlyFor || w.who === "its wearer") return null; const g = (y.o.grant || []).find(g => g.kw === "vigilance" && (g.to === "attached" || g.to === "team") && hits(X, x, g)); return g ? { title: "Vigilance turns it off", why: y.short + " gives " + x.short + " vigilance. Attacking then no longer taps it, so the attack stops triggering it." } : null; } },
  { id: "borg_vs_federation", X: x => x.w.creature_types, Y: (y, Y) => y.borg || y.o.tokens || Y.changeling, tempt: 0.95, rules: [], test: (X, Y, x, y) => { const w = (x.w.creature_types || [])[0]; if (!w) return null; const t = tokensOf(y, t => (t.sub || []).indexOf("Borg") >= 0); if (y.borg || t.length) return { title: "Federation ignores the Borg", why: x.short + " counts creature types among non-Borg creatures. " + y.short + (t.length ? " makes Borg tokens, and" : " is a Borg, and") + " none of them count." }; return Y.changeling && y.creature ? { title: "A changeling is a Borg too", why: y.short + " is every creature type, Borg included, so " + x.short + " skips it.", rules: ["702.73a"] } : null; } },
  { id: "flicker_wipes_counters", X: x => x.o.counters, Y: y => y.o.flicker, tempt: 0.85, rules: ["122.2", "400.7", "302.6"], test: (X, Y, x, y) => { const c = (x.o.counters || []).find(c => c.repeat === "once_ever" && c.on === "self"); const f = (y.o.flicker || [])[0]; if (!c || !f || !f.own || !x.creature) return null; return { title: "Flicker refunds the ability and burns the result", why: y.short + " makes " + x.short + " a new object. The once-only ability is ready again, but the " + c.counter + " counter it paid for is gone" + (f.speed === "sorcery" && !f.airbend ? ", and it comes back unable to attack this turn." : ".") }; } },
  { id: "enters_ability_is_empty", X: x => x.o.tutor, Y: y => y.o.flicker || y.o.pick_up, tempt: 0.9, rules: ["701.23"], test: (X, Y, x, y) => { if (!(x.o.tutor || []).some(t => t.self && t.n === "any")) return null; const f = (y.o.flicker || []).some(f => f.own) || y.o.pick_up; return f ? { title: "Nothing left to find", why: y.short + " looks like a way to reuse " + x.short + ". The first trigger already took every copy out of the library, so the second finds nothing." } : null; } },
  { id: "mills_its_own_copies", X: x => x.o.tutor, Y: y => y.o.graveyard_fill, tempt: 0.45, rules: [], test: (X, Y, x, y) => { if (!(x.o.tutor || []).some(t => t.self && t.n === "any")) return null; const g = (y.o.graveyard_fill || []).find(g => g.how === "mill" && (g.n === "X" || g.n >= 3)); return g ? { title: "Milling thins the payoff", why: y.short + " can mill the very copies " + x.short + " wants to fetch. Play " + x.short + " first." } : null; } },
  { id: "graveyard_is_exiled", X: x => x.w.permanents_to_graveyard || x.w.graveyard_fuel || x.w.creature_dies || x.w.leaves_graveyard || x.o.noncreature_spell, Y: y => y.o.graveyard_exiler, tempt: 0.8, rules: ["614.1"], test: (X, Y, x, y) => { const g = (y.o.graveyard_exiler || [])[0]; if (!g) return null; const spells = /instant|sorcery/.test(g.only || ""), live = spells ? (x.spell && (x.o.noncreature_spell || []).some(n => n.castAgainFor !== undefined)) : (x.w.permanents_to_graveyard || x.w.graveyard_fuel || x.w.creature_dies || x.w.leaves_graveyard || (x.o.noncreature_spell || []).some(n => n.castAgainFor !== undefined)); return live ? { title: "Nothing reaches the graveyard", why: y.short + " exiles cards that would hit the graveyard, and " + x.short + " lives off that graveyard." } : null; } },
  { id: "needs_big_spells", X: (x, X) => X.signals.squad, Y: y => y.w.noncreature_spell || y.w.instant_or_sorcery, tempt: 0.95, rules: [], test: (X, Y, x, y) => { const a = (X.signals.squad || { engines: [] }).engines.some(e => e.id === "cheap_noncreature_spells"), w = (y.w.noncreature_spell || []).concat(y.w.instant_or_sorcery || []).find(w => w.minManaSpent >= 4 && !w.beside); return a && w && (y.creature || y.enchantment) ? { title: "Same trigger, different fuel", why: y.short + " also says \"noncreature spell\", but only counts one you spent " + w.minManaSpent + " or more mana on. The cheap spells that feed " + x.short + " do nothing for it." } : null; } },
  { id: "locked_treasure", X: x => x.o.tokens, Y: y => y.w.sac_fodder || y.w.creature_dies, tempt: 1, rules: ["101.2"], test: (X, Y, x, y) => { const t = (x.o.tokens || []).find(t => t.noSac), want = t && ((y.w.sac_fodder || []).some(w => !w.what || !w.what.types || w.what.types.indexOf("artifact") >= 0) || (y.w.creature_dies || []).some(w => w.what === "artifact" && !w.theirs && (!w.only || w.only.some(s => (t.sub || []).indexOf(s) >= 0)))); if (!want || y.mv > 4) return null;
    return { title: "These tokens can't be sacrificed", why: x.short + " locks its own " + (t.sub || ["artifact"])[0] + " tokens: you can't sacrifice them. They count as artifacts, but " + y.short + " can't use them up." }; } },
  { id: "mana_ability_not_copied", X: x => (x.w.mana_sink || []).some(w => w.manaAbility && w.exhaust === "exhaust"), Y: y => (y.o.exhaust_support || []).some(e => e.how === "copy"), tempt: 0.9, rules: ["605.3b", "707.10"], test: (X, Y, x, y) => (x.w.mana_sink || []).some(w => w.exhaust === "exhaust" && !w.manaAbility) || !(y.o.exhaust_support || []).some(e => e.how === "copy") || !(x.w.mana_sink || []).some(w => w.manaAbility && w.exhaust === "exhaust") ? null :
    { title: "A mana ability can't be copied", why: y.short + " copies an exhaust ability on the stack. The exhaust of " + x.short + " makes mana, so it never goes on the stack and there is nothing to copy." } },
  { id: "punishes_you_too", X: x => x.o.spell_tax, Y: y => y.o.noncreature_spell, tempt: 0.9, rules: ["603.3"], test: (X, Y, x, y) => { const p = (x.o.spell_tax || [])[0], n = (y.o.noncreature_spell || [])[0]; if (!p || p.cheated || !n || n.mv > 2 || p.offTurn && n.window !== "instant_any") return null;
    return { title: "It punishes you too", why: x.short + " says \"a player\", not \"an opponent\". Cast " + y.short + (p.offTurn ? " on their turn" : "") + " and " + x.short + " hurts you." }; } },
  // Amass (rule 701.47a) puts its counters on an Army you control and makes one only if you have none
  { id: "changeling_is_an_army", X: x => (x.o.tokens || []).some(t => t.amass), Y: (y, Y) => Y.changeling && y.creature, tempt: 0.7, rules: ["702.73a", "701.47a"], test: (X, Y, x, y) => (x.o.tokens || []).some(t => t.amass) && Y.changeling && y.creature && X !== Y ? { title: "A changeling is an Army", why: y.short + " is every creature type, Army included. If it is the only Army you control, " + x.short + " puts its counters on " + y.short + " and makes no new token." } : null },
  { id: "discount_draws_fewer", X: x => (x.w.noncreature_spell || []).some(w => w.perMana), Y: y => y.o.cost_reducer, tempt: 0.85, rules: ["601.2f"], test: (X, Y, x, y) => { if (!(x.w.noncreature_spell || []).some(w => w.perMana)) return null; const r = (y.o.cost_reducer || []).find(r => { const f = r.filter || {}; return !r.abilities && !f.sub && !f.chosen && !(f.types && f.types.every(t => t === "creature")) && !/creature spells|exhaust/.test(r.what || ""); }); return r ? { title: "A discount draws fewer cards", why: x.short + " counts the mana you really spend. " + y.short + " makes spells cheaper, and each mana you save is a card less." } : null; } },
  { id: "copies_are_not_cast", X: x => x.w.noncreature_spell || x.w.instant_or_sorcery, Y: y => y.o.copies_spells, tempt: 0.7, rules: ["707.10", "702.108a"], test: (X, Y, x, y) => y.o.copies_spells && y.mv <= 4 && (x.w.noncreature_spell || []).concat(x.w.instant_or_sorcery || []).some(w => !w.splitSecond) ? { title: "A copy is not a cast", why: y.short + " copies spells. " + x.short + " triggers on casting, so you get the extra effect but no extra trigger." } : null },
  { id: "cannot_crew", X: x => x.w.noncreature_spell || x.w.artifact_enters, Y: y => y.w.tappers, tempt: 0.75, rules: ["702.122a"], test: (X, Y, x, y) => { const w = (y.w.tappers || []).find(w => w.form === "crew"); if (!w || !x.creature || x.tier < 2 || x.power >= w.power || y.mv > 3 || x.w.be_tapped || !(x.w.noncreature_spell || x.w.artifact_enters)) return null; const asks = y.asksFor, miss = asks && X.sub.indexOf(asks) < 0 && ["Creature", "Artifact"].indexOf(asks) < 0; return { title: "Can't drive it", boost: miss ? 1.35 : 0.42, why: x.short + " has " + x.power + " power and " + y.short + " wants crew " + w.power + (miss ? ". Its bonus also asks for " + an(asks) + ", which " + x.short + " is not." : ". Pumping first works, but that spends the pump on parking.") }; } },
  { id: "sorcery_speed_equip", X: x => x.o.mana, Y: y => y.equip, tempt: 0.7, rules: ["702.6a", "702.189a"], test: (X, Y, x, y) => (x.o.mana || []).some(m => m.window === "combat" && m.until === "end_of_combat") && !x.o.mana_keep && !y.o.mana_keep && y.equip && y.mv <= 2 ? { title: "Combat mana can't equip", why: poss(x.short) + " mana disappears when combat ends and equip is sorcery speed, so the two never overlap." } : null },
  { id: "redundant_keyword", X: x => x.creature && (x.o.counters || x.kw.indexOf("double strike") >= 0), Y: y => y.o.grant, tempt: 0.55, rules: ["702.4b", "702.4e"], test: (X, Y, x, y) => { const c = (x.o.counters || []).find(c => c.on === "self" && c.counter === "double strike") || x.kw.indexOf("double strike") >= 0; if (!c || !x.creature) return null; const g = (y.o.grant || []).filter(g => hits(X, x, g)); const more = Object.keys(y.o).some(k => k !== "grant" && k !== "noncreature_spell" && (y.o[k] || []).length > 0) || x.kw.indexOf("prowess") >= 0 && !!y.o.noncreature_spell; return g.length && !more && g.every(g => g.kw === "first strike" || g.kw === "double strike") && y.acc <= 2 ? { title: "It already strikes first", why: y.short + " hands out " + g[0].kw + ". Once " + x.short + " has double strike that adds nothing." } : null; } },
  { id: "second_copy_dies", X: (x, X) => X.legendary && x.creature, Y: y => y.o.token_copy, tempt: 0.5, rules: ["704.5j"], test: (X, Y, x, y) => (y.o.token_copy || []).some(t => /target creature you control|target artifact or creature you control/.test(t.of)) && X.legendary && x.creature && x.tier >= 2 && y.mv <= 4 && !y.freeCopy ? { title: "The copy is legendary too", why: y.short + " copies " + x.short + " as printed, so the legend rule makes you keep only one." } : null }
];

function sidesOf(rules, a, A) { return rules.map(r => ({ r: r, x: !!r.X(a, A), y: !!r.Y(a, A) })).filter(q => q.x || q.y); }
function needColors(x) { const set = []; x.pips.filter(p => p.length === 1).forEach(p => { if (set.indexOf(p[0]) < 0) set.push(p[0]); }); x.pips.filter(p => p.length > 1).forEach(p => { if (!p.some(c => set.indexOf(c) >= 0)) set.push(p[0]); }); return set; }
function extraColors(base, x, r) {
  if (x.land) { const id = (r.identity || r.colors || "").split("").filter(Boolean); return !id.length || id.length >= 4 || id.some(c => base.indexOf(c) >= 0) ? 0 : 1; }
  const set = base.slice(); let n = 0; x.pips.filter(p => p.length === 1).forEach(p => { if (set.indexOf(p[0]) < 0) { set.push(p[0]); n++; } }); x.pips.filter(p => p.length > 1).forEach(p => { if (!p.some(c => set.indexOf(c) >= 0)) { set.push(p[0]); n++; } }); return n; }

// card: a record.  pool: all records.
// opts: { colors: "RG", giantKillerRarity: true, limit: 8, perHandshake: 4, sets: ["TRK"], maxMv: 6, views: true, flaw: "chump_blocked_no_evasion" }
//   views  splits channels 1 and 2 by direction: channels.fuel_timing.views.feeds_me / i_feed_it, channels.bottleneck_rescue.views.fixes_me / i_fix_it.
//          `matched` then counts what the mode lists (commons and uncommons in Low-Rarity mode) and `above` the rares and mythics.
//   flaw   lists only cures for that one bottleneck flag.  Result.cures counts the cures per flag.
const NEAR_TITLES = { once_a_turn_stays: "Once each turn stays once", combat_mana_sorcery_sink: "The mana is gone by then", attack_mana_too_late: "The mana comes too late", own_discount: "Its own discount gets in the way", kicker_is_not_a_mode: "Kicker is not a mode", token_artifacts: "Tokens don't count here", token_bodies: "Tokens don't count here", changeling_is_borg: "A changeling is a Borg too", borg_vs_federation: "Federation ignores the Borg", mana_spent: "Not enough mana spent", ability_mana_not_for_triggers: "That mana is for abilities only", needs_a_cast: "It has to be cast", silenced: "It silences that trigger", token_swapped_away: "The Jace token would be lost", token_mana_value: "Tokens have mana value 0", other_cards_come_back: "It brings back other cards", comes_back_bare: "It comes back without its abilities" };
// For the Sketchpad: all links between one card and a pool, one entry per card of the pool: { name, jobs, snags }. A job is one link: ch, dir, s (0 to 1), want (what is
// asked for), by (the ability that answers it) and say() (the sentence of the page). A snag is a near miss. findCardPartners() keeps only the best link per channel
function linksOf(A, log, traps) {
  const all = new Map(), of = B => { let e = all.get(B.name); if (!e) all.set(B.name, e = { name: B.name, jobs: [], snags: [] }); return e; };
  log.forEach(l => { const from = l.dir === "feeds_me" || l.dir === "fixes_me" ? l.bx : l.dir === "i_feed_it" || l.dir === "i_fix_it" ? look(A) : null; of(l.B).jobs.push({ ch: l.ch, dir: l.dir, s: l.s, want: l.want, by: l.by, id: l.h.id, flaw: l.h.flaw, idle: l.idle, say: () => told(l.h, l.bx) + oneTarget(l.h.by, from) }); });
  traps.forEach(t => of(t.B).snags.push({ id: t.id, mine: t.mine !== false, tempt: t.tempt, title: t.title, why: t.why })); return all;
}
function findLinks(card, pool, opts) { return findCardPartners(card, pool, Object.assign({}, opts, { links: true, views: true })); }
function findCardPartners(card, pool, opts) {
  opts = opts || {};
  const A = card, ax = look(A), limit = opts.limit || 8, perId = opts.perHandshake || 4, base = opts.colors ? String(opts.colors).split("") : needColors(ax), five = (A.identity || "").length === 5, split = !!opts.views;
  const warned = ((A.partners || {}).avoid || []).map(p => p.name);   // a card the curated layer warns about is never offered as a partner
  const found = { fuel_timing: [], bottleneck_rescue: [], loophole_key: [], shared_fuel_squad: [] }, traps = [], cures = {};
  const holes = sidesOf(LOOPHOLES, ax, A), snares = sidesOf(TRAPS, ax, A), clashes = snares.filter(q => q.r === TRAPS[0]), squad = A.signals.squad && ax.tier >= 2;
  const inScope = (B, bx) => !(opts.sets && opts.sets.indexOf(B.set) < 0) && !(opts.maxMv && bx.mv > opts.maxMv) && !(opts.colors && extraColors(base, bx, B));
  // The helpers read the card in hand (B, bx and so on) from these variables, so they are made once and not once per card of the pool.
  let extraOf = 0; const oneColor = base.length === 1; let B, bx, whole, colorF, q, mine, theirs, lk; const tint = {}, FIVE = [1, 0.95, 0.88, 0.78], OFF = [1, 0.8, 0.5, 0.3], needsMine = A.signals.wants, never = warned.length > 0;
  const log = opts.links ? [] : null;   // opts.links: every single link of a pair is written down, for the Sketchpad
  const jot = (ch, h, dir, raw, want, idle) => { log.push({ B: B, bx: bx, ch: ch, dir: dir, h: h, s: 1 - Math.exp(-1.9 * Math.max(0.01, raw * q)), want: want, by: h.by, idle: !!idle }); };
  const known = new Map(), brings = g => { let a = known.get(g); if (a === undefined) { const k = groupKey(g); a = known.get(k); if (a === undefined) known.set(k, a = bringsFor(g, A, ax)); known.set(g, a); } return a; };   // the special cards the deck around A has anyway. Many partners ask for the same kind
  const row = (h, dir, raw) => { const one = oneTarget(h.by, dir === "feeds_me" || dir === "fixes_me" ? bx : dir === "i_feed_it" || dir === "i_fix_it" ? ax : null); return { B: B, name: B.name, rarity: B.rarity, mv: B.mv, typeLine: B.typeLine, handshake: h.id, direction: dir, score: Math.round(100 * (1 - Math.exp(-1.9 * Math.max(0.01, raw * q)))), raw: raw * q, h: h, bx: bx, one: one, rules: one ? (h.rules || []).filter(r => r !== "608.2b").concat("608.2b") : h.rules, flaw: undefined }; };
  // thousands of rows compete, a few dozen are shown: only those get their address and their final shape
  const finish = r => { const o = { key: r.B.key, name: r.name, set: r.B.set, rarity: r.rarity, cost: r.B.cost, mv: r.mv, typeLine: r.typeLine, handshake: r.handshake, direction: r.direction, score: r.score, reason: told(r.h, r.bx) + r.one, rules: r.rules && r.rules.length ? r.rules : undefined }; if (r.flaw !== undefined) o.flaw = r.flaw; return o; };
  const near = (n, w) => traps.push({ B: B, mine: w === 1, id: n.near, tempt: 0.8 * (n.pull || 1) * (0.6 + 0.4 * colorF) * (w || 1), title: NEAR_TITLES[n.near] || "Almost, but not quite", why: n.why, rules: n.rules });
  // what works is judged without what merely waits. An ability that waits gets a line only where it carries that line by itself
  const feed = (w, W, O, wx, ox, dir, t, waits) => { const f = FEED[w.kind]; if (!f) return; let r = f(w, W, O, wx, ox.firm || ox, dir); if (ox.eases) { const q = eases(w, W, O, wx, ox); if (q && (!r || r.near || q.s > r.s)) r = q; } if (ox.firm) { const late = f(w, W, O, wx, ox, dir); if (late && late.by && late.by.idle && (!r || r.near || IDLE * late.s > r.s)) r = late; } if (!r) return; if (r.near) { if (dir === "feeds_me") near(r, 1); else near(r, 0.7); return; } let raw; if (waits) r.waits = waits; else if (dir === "i_feed_it" && w.gate && !ownFuel(w) && (w.gate.act ? !TO_TAP[w.gate.act] : isSize(w.gate) || w.gate.n > 1 && !(w.kind === "sac_fodder" && w.gate.on === "sacrifice"))) r.met = w.gate; { const p = w.act >= 4 ? w : r.by && r.by.act >= 4 ? r.by : null; if (p) r.uses = [p === w ? wx.short : ox.short, p.act, p === w ? !w.once : often(p.repeat)]; } raw = (waits || r.by && r.by.idle ? IDLE : dir === "i_feed_it" ? theirCall(r) : 1) * r.s * (w.kind === "mana_sink" ? 1 : manaFlow(r.by, w, W, oneColor && extraOf)) * (0.55 + 0.15 * Math.min(3, w.weight || 1)) * (dir === "feeds_me" ? 1 : (w.unlocks && w.weight < 3 ? 0.66 : 0.94) * (w.zone === "hand" && r.id === "ability_mana" ? 1 : PRICE[Math.min(9, bx.cut ? Math.round(Math.min(bx.acc, meffNext(B, bx, A))) : bx.acc)])); r.id = r.id || w.kind; if ((r.id === "ability_mana" && !waits || r.id === "life_gain") && raw < LEGAL) raw = LEGAL; const idle = !!(waits || r.by && r.by.idle); if (log && raw > 0.2) jot("fuel_timing", r, dir, raw, w, idle); const more = !t.best || raw > t.best.raw || raw === t.best.raw && t.best.r.met && !r.met ? t.best : { raw: raw, idle: idle }; if (more === t.best) t.best = { raw: raw, r: r, dir: dir, idle: idle }; if (more && !more.idle) t.second = Math.max(t.second, more.raw); };   // a second reason adds a little, but not one that merely waits
  const theirCall = r => r.by && r.by.gate && r.by.gate.theirs && !bringsFor(r.by.gate, B, bx) ? 0.6 : 1;   // an opponent decides when it happens
  const rescue = list => { list.sort((a, b) => b.s - a.s); if (list.length && list[0].s > 0.22) { const r = row(list[0], list[0].dir, list[0].s); r.flaw = list[0].flaw; found.bottleneck_rescue.push(r); } };
  const key = (L, r, dir) => { if (r && (!lk || r.s > lk.r.s)) lk = { r: { s: r.s, why: r.why, by: r.by, id: L.id, rules: r.rules || L.rules }, dir: dir }; };
  const meet = () => {                                             // one card of the pool next to A. A function of its own, because a browser speeds up what it calls often
    if (B === A || B.name === A.name) return;
    const barred = never && warned.indexOf(B.name) >= 0;
    if (opts.sets && opts.sets.indexOf(B.set) < 0) return;
    bx = look(B); if (opts.maxMv && bx.mv > opts.maxMv) return;
    const hue = bx.land ? "L" + (B.identity || B.colors || "") : B.cost, extra = tint[hue] === undefined ? tint[hue] = extraColors(base, bx, B) : tint[hue]; if (opts.colors && extra) return;
    extraOf = extra; colorF = opts.colors ? 1 : (five ? FIVE : OFF)[Math.min(3, extra)];
    if (!opts.colors && !five && extra + base.length > 3) return;
    whole = nextTo(brings, B, bx); bx = whole.firm || whole;       // from here on: the partner as it really works next to A. `whole` still has the abilities that merely wait for something
    if (bx.freeFor && isOne({ sub: [bx.freeFor] }, A, ax)) { bx = atOnce(bx); whole = atOnce(whole); } const a2 = ax.freeFor && isOne({ sub: [ax.freeFor] }, B, bx) ? atOnce(ax) : ax;
    const blank = bx.shut && bx.shut.some(x => often(x.repeat) && (x.on || x.to) !== "self" && x.counter !== "finality");   // an engine of its own stays off here: you still pay for it, and the rating of the whole card earns it no credit
    q = colorF * (1 + 0.05 * Math.max(-2, Math.min(blank ? 0 : 2, bx.solo))) * (blank ? 0.9 : 1);
    if (!barred) {
    // channel 1, both directions.  One shelf keeps the stronger direction of a pair, two views keep the best of each
    mine = { best: null, second: 0 }; theirs = split ? { best: null, second: 0 } : mine;
    for (let k = 0; k < needsMine.length; k++) feed(needsMine[k], A, B, ax, whole, "feeds_me", mine);
    for (let k = 0, list = B.signals.wants; k < list.length; k++) {
      const w = list[k]; let waits; if (w.reach && !lands(w.reach, brings, B, bx)) { if (!isBroad(w.reach)) continue; waits = w.reach; }
      if (w.gate && !ownFuel(w) && !runs(w.gate, brings, B, bx, bodies(bx))) { const g = missing(w.gate, brings, B, bx, bodies(bx)); if (!idles(g)) continue; waits = g; }
      feed(w, B, A, bx, ax, "i_feed_it", theirs, waits);
    }
    if (!log) { if (mine.best && mine.best.raw > 0.2) found.fuel_timing.push(row(mine.best.r, mine.best.dir, mine.best.raw + 0.12 * mine.second)); if (split && theirs.best && theirs.best.raw > 0.2) found.fuel_timing.push(row(theirs.best.r, theirs.best.dir, theirs.best.raw + 0.12 * theirs.second)); }
    // channel 2, both directions
    const cure = rescuesFrom(A, B, ax, bx), help = rescuesFrom(B, A, bx, a2); for (let k = 0; k < cure.length; k++) cure[k].dir = "fixes_me"; for (let k = 0; k < help.length; k++) { help[k].dir = "i_fix_it"; help[k].s *= 0.8 * PRICE[Math.min(9, bx.acc)] * theirCall(help[k]); }
    if (split && !log) cure.forEach(r => { if (r.s > 0.22) { (cures[r.flaw] = cures[r.flaw] || {})[B.name] = R_RANK[B.rarity] <= 1; } });
    if (log) cure.concat(help).forEach(r => { if (r.s > 0.22) jot("bottleneck_rescue", r, r.dir, r.s, null, false); });
    if (log) { /* written down above */ } else if (split) { if (cure.length) rescue(opts.flaw ? cure.filter(r => r.flaw === opts.flaw) : cure); if (help.length) rescue(help); } else if (cure.length || help.length) rescue(cure.concat(help));
    // channel 3, both directions
    lk = null; for (let k = 0; k < holes.length; k++) { const h = holes[k]; if (h.x && h.r.Y(bx, B)) key(h.r, h.r.test(A, B, ax, bx), "key_to_me"); if (h.y && h.r.X(bx, B)) key(h.r, h.r.test(B, A, bx, ax), "i_am_the_key"); }
    if (lk && lk.r.s > 0.2) { found.loophole_key.push(row(lk.r, lk.dir, lk.r.s)); if (log) jot("loophole_key", lk.r, lk.dir, lk.r.s, null, false); }
    // channel 4
    const sq = !squad || clashes.some(h => h.x && h.r.Y(bx, B) && h.r.test(A, B, ax, bx) || h.y && h.r.X(bx, B) && h.r.test(B, A, bx, ax)) ? null : squadLink(A, B, ax, bx); if (sq && sq.s > 0.2) { found.shared_fuel_squad.push(row(sq, "co_pilot", sq.s)); if (log) jot("shared_fuel_squad", sq, "co_pilot", sq.s, null, false); }
    }
    // traps
    for (let k = 0; k < snares.length; k++) { const h = snares[k], T = h.r, r = h.x && T.Y(bx, B) && T.test(A, B, ax, bx) || h.y && T.X(bx, B) && T.test(B, A, bx, ax); if (r) traps.push({ B: B, id: T.id, tempt: T.tempt * (r.boost || 1) * (0.6 + 0.4 * colorF) * (1 + 0.05 * Math.max(-2, Math.min(2, bx.solo))) * (bx.mv <= 4 ? 1 : 0.85), title: r.title, why: r.why, rules: r.rules || T.rules }); }
  };
  for (let i = 0; i < pool.length; i++) { B = pool[i]; meet(); }
  if (log) return linksOf(A, log, traps);
  const low = r => R_RANK[r.rarity] <= 1, out = { card: A.key, name: A.name, mode: { giantKillerRarity: !!opts.giantKillerRarity, colors: opts.colors || undefined }, channels: {}, traps: [] };
  // A shelf shows different ideas before it repeats one: take the best of each handshake in turn, then fill up by strength.
  let held = { haste_free: 0, haste_paid: 0 };                      // haste cards that stand on the shelf by hand count for the limit, too
  const pick = (list, n) => {
    list.sort((a, b) => b.raw - a.raw || a.mv - b.mv || (a.name < b.name ? -1 : 1));
    const top = list.length ? list[0].raw : 0, groups = [], by = {}, res = [], gear = { e: 0, l: 0, haste_free: held.haste_free, haste_paid: held.haste_paid }; let open = false;
    // two cards that give haste for nothing and two that cost mana on that turn are enough, as long as other help is there
    const fits = r => {
      const k = open || r.direction !== "fixes_me" || r.handshake.indexOf("haste_") !== 0 ? null : r.handshake === "haste_free" ? "haste_free" : "haste_paid", e = /Equipment/.test(r.typeLine), l = /Land/.test(r.typeLine);
      if (k && gear[k] >= 2 || e && gear.e >= 2 || l && gear.l >= 2) return false; if (k) gear[k]++; if (e) gear.e++; if (l) gear.l++; return true;
    };
    list.forEach(r => { if (!by[r.handshake]) { by[r.handshake] = []; groups.push(by[r.handshake]); } by[r.handshake].push(r); });
    for (let round = 0; round < perId && res.length < n; round++) for (const g of groups) { if (res.length >= n) break; while (g.length) { const r = g.shift(); if (r.raw < 0.5 * top) break; if (fits(r)) { res.push(r); break; } } }
    for (const r of list) { if (res.length >= n) break; if (res.indexOf(r) < 0 && fits(r)) res.push(r); }
    open = true; for (const r of list) { if (res.length >= n) break; if (res.indexOf(r) < 0 && fits(r)) res.push(r); }
    return res.sort((a, b) => b.raw - a.raw).map(finish);
  };
  const order = list => list.sort((a, b) => (b.curated ? 1 : 0) - (a.curated ? 1 : 0) || b.score - a.score || a.mv - b.mv || (a.name < b.name ? -1 : 1));
  const named = {}; ((A.partners || {}).pin || []).concat((A.partners || {}).avoid || []).forEach(p => { named[p.name] = null; }); if (Object.keys(named).length) pool.forEach(b => { if (named[b.name] === null) named[b.name] = b; });
  const pinsOf = (ch, dir) => ((A.partners || {}).pin || []).filter(p => p.channel === ch && (!dir || (p.direction || dir) === dir)).map(p => { const B = named[p.name]; return B && inScope(B, look(B)) ? { key: B.key, name: B.name, set: B.set, rarity: B.rarity, cost: B.cost, mv: B.mv, typeLine: B.typeLine, handshake: "curated", direction: p.direction || "curated", score: p.score || 95, reason: p.reason, rules: p.rules, curated: true, flaw: p.flaw } : null; }).filter(Boolean);
  // in Low-Rarity mode the list holds commons and uncommons, and the two best rares or mythics stand apart. A hand-written rare comes first there
  const shelf = (pins, list, fill) => {
    const shown = opts.giantKillerRarity ? pins.filter(low) : pins, names = shown.map(p => p.name), rest = list.filter(r => names.indexOf(r.name) < 0); held = { haste_free: 0, haste_paid: 0 }; if (names.length) list.forEach(r => { if (r.handshake.indexOf("haste_") === 0 && names.indexOf(r.name) >= 0) held[r.handshake === "haste_free" ? "haste_free" : "haste_paid"]++; }); if (!opts.giantKillerRarity) return { partners: order(shown.concat(fill(rest, limit - shown.length))), matched: list.length };
    const stars = order(pins.filter(p => !low(p))).slice(0, 2), taken = stars.map(p => p.name);
    return { partners: order(shown.concat(fill(rest.filter(low), limit - shown.length))), spotlight: stars.concat(pick(rest.filter(r => !low(r) && taken.indexOf(r.name) < 0), 2 - stars.length)), matched: list.length };
  };
  const mixed = (rows, n) => { const mine = rows.filter(r => r.direction === "feeds_me"), out2 = pick(mine, ax.tier >= 2 ? Math.ceil(n * 0.65) : Math.ceil(n / 2)), floor = out2.length ? out2[0].score * 0.72 : 0, give = pick(rows.filter(r => r.direction !== "feeds_me" && r.score >= floor), n - out2.length); return out2.concat(give, out2.length + give.length < n ? pick(mine.filter(r => !out2.some(o => o.name === r.name)), n - out2.length - give.length) : []); };
  // opts.views: channels 1 and 2 as two lists, one per direction, each with its own count
  const VIEWS = { fuel_timing: ["feeds_me", "i_feed_it"], bottleneck_rescue: ["fixes_me", "i_fix_it"] };
  CHANNELS.forEach(ch => {
    if (split && VIEWS[ch]) {
      out.channels[ch] = { views: {} };
      VIEWS[ch].forEach(dir => { const rows = found[ch].filter(r => r.direction === dir), pins = pinsOf(ch, dir).filter(p => !(opts.flaw && dir === "fixes_me") || p.flaw === opts.flaw || rows.some(r => r.name === p.name)), v = shelf(pins, rows, pick), extra = pins.filter(p => !rows.some(r => r.name === p.name)), all = rows.concat(extra); v.matched = opts.giantKillerRarity ? all.filter(low).length : all.length; v.above = all.length - v.matched; out.channels[ch].views[dir] = v; });
      return;
    }
    const v = shelf(pinsOf(ch), found[ch], ch === "fuel_timing" ? mixed : pick); if (split) { const n = found[ch].concat(pinsOf(ch).filter(p => !found[ch].some(r => r.name === p.name))); v.matched = opts.giantKillerRarity ? n.filter(low).length : n.length; v.above = n.length - v.matched; } out.channels[ch] = v;
  });
  if (split) { out.cures = {}; Object.keys(cures).sort().forEach(f => { const n = Object.keys(cures[f]); out.cures[f] = opts.giantKillerRarity ? n.filter(k => cures[f][k]).length : n.length; }); }
  const perT = {}, seen = {}, pinned = {}; ((A.partners || {}).pin || []).forEach(p => { pinned[p.name] = true; }); ((A.partners || {}).avoid || []).forEach(p => { const B = named[p.name]; if (B) { seen[p.name] = true; out.traps.push({ key: B.key, name: B.name, set: B.set, title: p.title, explanation: p.reason, rules: p.rules, curated: true }); } });
  traps.sort((a, b) => b.tempt - a.tempt || a.B.mv - b.B.mv || (a.B.name < b.B.name ? -1 : 1)).forEach(t => { if (out.traps.length >= (opts.trapLimit || 8) || (perT[t.id] || 0) >= 2 || seen[t.B.name] || t.id === "redundant_keyword" && pinned[t.B.name]) return; perT[t.id] = (perT[t.id] || 0) + 1; seen[t.B.name] = true; out.traps.push({ key: t.B.key, name: t.B.name, set: t.B.set, title: t.title, explanation: t.why, rules: t.rules && t.rules.length ? t.rules : undefined }); });
  return out;
}

/* ================================================================== */
/* 3. THE SLIM MANIFEST                                                */
/* ================================================================== */
// data/codex_manifest.js holds one line of facts per card plus everything findCardPartners() reads, and nothing else. Full texts, clauses, tech
// notes and turn plans stay in data/sets/<SET>.js and are loaded when a card of that set is opened.
// Repeated values (type lines, costs, signals ...) are stored once and referred to by number, which makes the file about nine times smaller.
const NO_LIST = [];
const UNREAD = { src: 1, tap: 1, scaling: 1, burst: 1, tag: 1, anyTarget: 1, asCost: 1, many: 1, optional: 1, from: 1, oncePerTurn: 1, temporary: 1, bySacrifice: 1, needs: 1, stun: 1, delayed: 1, first: 1,
  attacker: 1, target: 1, persist: 1, delivery: 1, fuel: 1, startsCounter: 1, thisTurn: 1, replaces: 1, yourTurn: 1, landOnly: 1, firstEachTurn: 1, curated: 1 };   // details of a signal that no channel asks about
const CARD_TYPES = { artifact: 1, battle: 1, creature: 1, enchantment: 1, instant: 1, kindred: 1, land: 1, planeswalker: 1, sorcery: 1, tribal: 1 };
function readType(line) {                                          // "Legendary Creature (long dash) Human Officer"
  const p = line.split("\u2014"); return { types: p[0].trim().toLowerCase().split(/\s+/).filter(w => CARD_TYPES[w]), sub: p[1] ? p[1].trim().split(/\s+/) : [], legendary: /\bLegendary\b/.test(p[0]) };
}
// sets: [[code, records in page order], ...]
function pack(sets, info) {
  const all = []; sets.forEach(s => s[1].forEach(r => all.push(r)));
  const table = (values, sorted) => {                              // a list of unique values and, per card, the number of its value
    const text = values.map(v => JSON.stringify(v)), list = uniqText(text); if (sorted) list.sort(); const at = {}; list.forEach((t, i) => { at[t] = i; }); return { list: list.map(t => JSON.parse(t)), of: text.map(t => at[t]), at: at };
  };
  const some = f => { const o = {}; all.forEach((r, i) => { const v = f(r); if (v !== undefined && v !== null && v !== false) o[i] = v; }); return o; };
  const slim = s => { const o = {}; Object.keys(s).forEach(k => { if (!UNREAD[k] && !(k === "scale" && s[k] !== "per_board")) o[k] = s[k]; }); return o; };
  const sigs = [], off = all.map(r => r.signals.offers.map(slim)), want = all.map(r => r.signals.wants.map(slim)); off.concat(want).forEach(l => l.forEach(s => sigs.push(s)));
  const sig = table(sigs, true), nums = l => l.map(s => sig.at[JSON.stringify(s)]);
  // A signal is stored as the number of its shape (which fields, in which order) and one number per field for its value. The same gate stands in dozens of signals
  const short = lists => { const shapes = table(lists.map(l => Object.keys(l)), true), vals = table([].concat.apply([], lists.map(l => Object.keys(l).map(k => l[k]))), true), flat = []; let at = 0; lists.forEach((l, i) => { flat.push(shapes.of[i]); for (let n = Object.keys(l).length; n > 0; n--) flat.push(vals.of[at++]); }); return { shapes: shapes.list, values: vals.list, flat: flat }; };
  const ids = f => { const all2 = all.map(f), parts = table([].concat.apply([], all2), true), lists = table(all2.map(l => l.map(p => parts.at[JSON.stringify(p)]))); return [parts.list, lists.list, lists.of]; };   // unique parts, unique lists of them, and the list of each card
  const col = (f, sorted) => { const t = table(all.map(f), sorted); return [t.list, t.of]; };
  const facts = some(r => { const f = textFacts(r), o = {}; if (f.acc !== r.mv) o.acc = f.acc; if (f.how !== "cast") o.how = f.how; ["equipCost", "equipPips", "moves", "freeFor", "stuck", "asksFor", "freeCopy", "once", "anyNumber", "hitsAsk", "warp", "extra", "less", "cut", "eases", "host", "ward", "loyalty", "anchors", "funnel", "arrival", "mobilize", "oneHit", "itWas", "oneTarget", "hasteSink"].forEach(k => { if (f[k]) o[k] = f[k]; }); return Object.keys(o).length ? o : undefined; });
  return {
    spec: info.spec, source: info.source, count: all.length, sets: sets.map(s => [s[0], s[1].length]), lanes: info.lanes,
    name: all.map(r => r.name).join("|"), rarity: all.map(r => r.rarity.charAt(0)).join(""), tier: all.map(r => r.telemetry.ceilingTier).join(""), trig: all.map(r => { const f = textFacts(r); return f.trig ? f.steady ? 2 : 1 : f.capped ? 3 : 0; }).join(""),
    number: some(r => r.number), named: some(r => r.number !== undefined && !/-\d+$/.test(r.key) ? 1 : undefined), alias: some(r => (r.aliases || []).filter(a => a !== r.set + "-" + slug(r.name.split(" // ")[0]))[0]), curated: some(r => r.curated ? 1 : undefined),
    mv: all.map(r => r.mv), solo: all.map(r => r.telemetry.engine ? r.telemetry.engine.solo : 0), cost: col(r => r.cost), type: col(r => r.typeLine), colors: col(r => r.colors), pt: col(r => r.pt || 0), kw: col(r => r.kw || []), seats: ids(r => r.telemetry.archetypeLanes.map(l => l.laneId + "=" + l.seat)),
    flaws: ids(r => [].concat.apply([], Object.keys(r.bottlenecks).map(b => r.bottlenecks[b].map(x => [x.flag, x.severity])))), squad: col(r => r.signals.squad || 0), acts: col(r => packActs(r.signals.acts)), on: col(onCodes),
    identity: some(r => r.identity), changeling: some(r => r.changeling ? 1 : undefined), ptEnters: some(r => r.ptEnters), ptVaries: some(r => r.ptVaries ? 1 : undefined), back: some(r => r.back ? r.back.typeLine || "" : undefined), facts: facts,
    signals: short(sig.list), offers: off.map(nums), wants: want.map(nums)
  };
}
// { crime: 1, life_gain: 2 } <-> "crime life_gain+": the deeds of a card, with a plus for those it does again and again
function packActs(a) { return a ? Object.keys(a).filter(k => a[k]).map(k => k + (a[k] > 1 ? "+" : "")).join(" ") : ""; }
function readActs(t) { if (!t) return undefined; const o = Object.create(null); t.split(" ").forEach(k => { if (k.slice(-1) === "+") o[k.slice(0, -1)] = 2; else o[k] = 1; }); return o; }
function uniqText(a) { const seen = {}, out = []; a.forEach(t => { if (!seen[t]) { seen[t] = 1; out.push(t); } }); return out; }

// how many copies of a card a deck may hold
function copyLimit(r) { return /^Basic/.test(r.typeLine) || textFacts(r).anyNumber ? 60 : 4; }

// For a deck list: the special kind of card this one lives on although nobody in `core` (the pinned records) brings it, or null: { sub: ["Shrine"], other: true }
// for Southern Air Temple between plain white cards. It leans on that kind when a steady ability, a count or a bonus of its own needs it and nothing steady
// works without it, or when all it does is shut. A spell whose full effect works anyway, a body with keywords and a small extra do not count.
const NO_REASON = { etb_silencer: 1, noncreature_spell: 1, sac_fodder: 1, discard_fodder: 1, enters_value: 1, enters_with_counters: 1, optional_extra_cost: 1, no_legend_rule: 1, spell_tax: 1, graveyard_exiler: 1, mana_keep: 1 };
function leansOn(r, core) {
  const x = look(r), brings = g => core.some(c => bringsFor(g, c, look(c))), v = nextTo(brings, r, x), shut = v.shut || [], lack = s => { const i = shut.indexOf(s); return i >= 0 && v.why[i] || s.gate || s.per || groupOf(s) || {}; }, need = s => lack(s), forSelf = s => (s.on || s.to) === "self" && s.repeat === "static" && !(s.gate && (s.gate.act || isSize(s.gate)));
  // counts and bonuses for a tribe, also those that only make the card itself bigger
  const kin = (x.w.subtype_bodies || []).filter(w => (w.counts || w.lord) && !w.base).concat((x.w.tappers || []).filter(w => w.filter && w.filter.sub).map(w => ({ sub: w.filter.sub }))).map(w => ({ on: "have", sub: (w.sub || []).filter(s => !BASIC_LAND[s]) })).filter(g => g.sub.length && !brings(g))
    .concat((x.w.any_spell || []).filter(w => w.weight >= 3 && (w.hasX || w.multicolor || w.colorless)).map(w => ({ on: "event", act: w.hasX ? "x_spell" : w.multicolor ? "multicolored_spell" : "colorless_spell" })).filter(g => !brings(g)));   // "Whenever you cast a spell with {X} in its mana cost, look at the top X cards"
  const few = []; Object.keys(v.o).forEach(k => v.o[k].forEach(s => { if (s.few) few.push(s); })); if (!shut.length && !kin.length && !few.length) return null;
  const open = []; Object.keys(v.o).forEach(k => { if (!NO_REASON[k]) v.o[k].forEach(s => { if (!s.few && !s.lone && !s.once && !s.idle && s.to !== "self") open.push(s); }); });
  const engine = shut.filter(s => often(s.repeat) && !forSelf(s)).map(need).concat(few.map(need), kin), steady = open.some(s => s.repeat === undefined ? s.kind !== "cast_elsewhere" : often(s.repeat));   // an Adventure is cast from exile once: that is no ability to live on
  if (engine.length && !(x.spell ? open.length : steady)) return engine[0];
  const half = x.spell && shut.find(s => typeof s.n === "number" && (v.o[s.kind] || []).some(q => q.n < s.n)); if (half) return need(half);   // "4 damage instead if you controlled a Mount": without one it is half a spell
  return shut.length && !open.length && !x.kw.length ? need(shut[0]) : null;
}

const RARITY = { c: "common", u: "uncommon", r: "rare", m: "mythic" };
// A slim record answers to the same field names as a full one, so every function above takes either. Its key is spelled out the first time it is asked for.
// All of them get the same fields in the same order (_ix is the place for look()), because a search is faster over 5,460 objects of one shape.
function Slim() {}
Object.defineProperty(Slim.prototype, "key", { get: function () { const v = this.number && !this.named ? this.set + "-" + ("00" + this.number).slice(-3) : this.set + "-" + slug(this.name.split(" // ")[0]); Object.defineProperty(this, "key", { value: v, enumerable: true }); return v; } });
function readSignals(s) { const out = [], f = s.flat; for (let p = 0; p < f.length;) { const keys = s.shapes[f[p++]], o = {}; for (let j = 0; j < keys.length; j++) o[keys[j]] = s.values[f[p++]]; out.push(o); } return out; }
function unpack(m) {
  const names = m.name.split("|"), out = new Array(m.count), types = m.type[0].map(readType), sig = m.sig || readSignals(m.signals), list = ids => { const o = new Array(ids.length); for (let j = 0; j < ids.length; j++) o[j] = sig[ids[j]]; return o; };
  // [parts, lists of parts, list of each card]. An older data/codex_manifest.js, still in the browser's cache, has [lists, list of each card]
  const read = (q, f) => { if (q.length < 3) return [q[0].map(l => l.map(f)), q[1]]; const p = q[0].map(f); return [q[1].map(l => l.map(j => p[j])), q[2]]; }, flawOf = read(m.flaws, x => ({ flag: x[0], severity: x[1] })), seatOf = read(m.seats, t => { const p = t.split("="); return { laneId: p[0], seat: p[1] }; });
  const flaws = flawOf[0].map(l => ({ all: l })), squads = m.squad[0].map(s => s || null), acts = m.acts ? m.acts[0].map(readActs) : [], seats = seatOf[0];
  // what is the same for many cards is made once: the rating of the engine, and the facts of the 5,000 cards that have no special ones
  const ratings = new Map(), usual = new Map(), once = (map, k, make) => { let v = map.get(k); if (v === undefined) map.set(k, v = make()); return v; };
  const factsOf = (f, mv, trig) => ({ acc: f && f.acc !== undefined ? f.acc : mv, how: f && f.how || "cast", equipCost: f && f.equipCost || 0, equipPips: f && f.equipPips, moves: f && f.moves, hitsAsk: f && f.hitsAsk, warp: f && f.warp, freeFor: f && f.freeFor, trig: trig === "1" || trig === "2", steady: trig === "2", capped: trig === "3", stuck: f && f.stuck, asksFor: f && f.asksFor, freeCopy: f && f.freeCopy, once: f && f.once, anyNumber: f && f.anyNumber, extra: f && f.extra, less: f && f.less, cut: f && f.cut, eases: f && f.eases, host: f && f.host, ward: f && f.ward, loyalty: f && f.loyalty, anchors: f && f.anchors, funnel: f && f.funnel, arrival: f && f.arrival, mobilize: f && f.mobilize, oneHit: f && f.oneHit, itWas: f && f.itWas, oneTarget: f && f.oneTarget, hasteSink: f && f.hasteSink });
  let i = 0;
  m.sets.forEach(s => {
    for (let n = 0; n < s[1]; n++, i++) {
      const r = out[i] = new Slim(), t = types[m.type[1][i]], f = m.facts[i], mv = m.mv[i];
      r.name = names[i]; r.set = s[0]; r.number = m.number[i]; r.named = m.named[i] ? true : undefined; r._ix = null; r.rarity = RARITY[m.rarity[i]]; r.cost = m.cost[0][m.cost[1][i]]; r.mv = mv; r.colors = m.colors[0][m.colors[1][i]]; r.identity = m.identity[i];
      r.typeLine = m.type[0][m.type[1][i]]; r.types = t.types; r.sub = t.sub; r.legendary = t.legendary; r.changeling = !!m.changeling[i]; r.pt = m.pt[0][m.pt[1][i]] || undefined; r.ptEnters = m.ptEnters[i]; r.ptVaries = !!m.ptVaries[i]; r.kw = m.kw[0][m.kw[1][i]];
      r.back = m.back[i] === undefined ? undefined : { typeLine: m.back[i] }; r.curated = !!m.curated[i]; r.alias = m.alias[i];
      r.on = m.on ? m.on[0][m.on[1][i]] : undefined; r.telemetry = { ceilingTier: +m.tier[i], engine: once(ratings, m.solo[i], () => ({ solo: m.solo[i] })), archetypeLanes: seats[seatOf[1][i]] };
      r.bottlenecks = flaws[flawOf[1][i]]; r.signals = { offers: list(m.offers[i]), wants: list(m.wants[i]), squad: squads[m.squad[1][i]], acts: m.acts ? acts[m.acts[1][i]] : undefined };
      const c = m.trig[i]; r.facts = f ? factsOf(f, mv, c) : once(usual, 4 * mv + +c, () => factsOf(f, mv, c));   // 0: no trigger, 1: some, 2: one of its own that comes back, 3: only triggers that happen once a turn
    }
  });
  return out;
}
// "TRK-005", "TRK-brad-boimler-eager-ensign" or "TLA-147" -> its record. Only the cards of that set are looked at.
function findKey(records, key) {
  const k = String(key || ""), cut = k.indexOf("-"); if (cut < 0) return null; const set = k.slice(0, cut).toUpperCase(), rest = k.slice(cut + 1).toLowerCase(), n = /^\d+$/.test(rest) ? +rest : 0;
  for (let i = 0; i < records.length; i++) { const r = records[i]; if (r.set !== set) continue; if (n ? r.number === n || r.alias === set + "-" + rest || (r.aliases || NO_LIST).indexOf(set + "-" + rest) >= 0 : slug(r.name.split(" // ")[0]) === rest) return r; }
  // A link typed by hand or built in a spreadsheet can spell a name a little differently: "BLB-Collector's Cage", "BLB-collector-s-cage". Then only plain
  // letters and digits are compared, once with accents turned into plain letters and once with accented letters left out, with and without the second face.
  const bare = t => t.toLowerCase().replace(/[^a-z0-9]+/g, ""), want = bare(rest); if (n || !want) return null;
  for (let i = 0; i < records.length; i++) { const r = records[i]; if (r.set !== set) continue; const front = r.name.split(" // ")[0]; if (bare(slug(front)) === want || bare(front) === want || bare(slug(r.name)) === want || bare(r.name) === want) return r; }
  // last, the second face on its own, unless several cards of the set share it ("Soul Tether" is on three)
  let only = null; for (let i = 0; i < records.length; i++) { const r = records[i], b = r.set === set ? r.name.split(" // ")[1] : ""; if (b && (bare(slug(b)) === want || bare(b) === want)) { if (only) return null; only = r; } }
  return only;
}

// SPEC names the data: the build writes it into data/codex_manifest.js. VERSION names the program. They differ only after a version that changed no data
const API = { SPEC: "v2.4-payout-per-mana-clock", VERSION: "v2.4-payout-per-mana-clock", CHANNELS: CHANNELS, findCardPartners: findCardPartners, pack: pack, unpack: unpack, findKey: findKey, findLinks: findLinks, slips: r => slips(look(r)), leansOn: leansOn, isKind: (g, r) => { const x = look(r); return g.act ? deedBy(g, r, x) > 0 : g.totalPower || g.totalToughness ? heaps(g, r, x) : isOne(g, r, x) || !!makesSome(g, tokensOf(x, () => true)) || isSize(g) && lifts(g, x); }, isBroad: isBroad, UNREAD: UNREAD,
  util: { physOf: physOf, onCodes: onCodes, traitsOf: traitsOf, effective: effective, GROWS: GROWS, payout: (A, B, id) => payout(B, look(B), A, look(A), id), meffNext: (B, A) => meffNext(B, look(B), A), useMana: useMana, lasts: (r, id) => lasts(r, look(r), id || ""), wantsOf: id => WANTS_OF_ENGINE[id] || [], putsBack: putsBack, bringsBack: bringsBack, specialGroup: specialGroup, oneOf: oneOf, copyLimit: copyLimit, NO_CREATURE_TYPE: NO_CREATURE_TYPE, COLORS: COLORS, KEYWORD_COUNTERS: KEYWORD_COUNTERS, pipOptions: pipOptions, slug: slug, cap: cap, uniq: uniq } };
if (typeof module !== "undefined" && module.exports) module.exports = API;
root.CodexMatch = API;
})(typeof globalThis !== "undefined" ? globalThis : this);
