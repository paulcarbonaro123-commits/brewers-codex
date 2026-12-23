/* Brewer's Codex: fills a sketchpad up to a legal 60-card list.                                                          spec v2.3.1-mana-flow-efficiency
 *
 *   CodexShell.complete({ engine, pool, match, records, pins: [{ name, copies, record }], colors: "WU", rarity: "all", full: r => full record })
 *   CodexShell.build(the same, set => promise)      the page uses this one: it loads the set files of the Co-Pilots first
 *
 * Without rarity: "all" the list is a Giant-Killer list: commons and uncommons, and at most 4 rare and 4 mythic copies.
 *
 * 1. Your pins stay, with the copies you chose. If none of them has a colored mana cost (artifacts, Spacecraft, lands) and you chose no colors, the list
 *    gets the two colors that bring the best partners along. A pin that needs green mana for its ability, or makes it, always gets a deck with green in it.
 *    A land next to a colored pin adds the colors that its abilities cost, unless you chose the colors. So does any other card with such an ability
 *    (Mardu Monument, Koya with her {2}{W}{B}), and a card whose Adventure or Omen half has a color that its own cost lacks (Twining Twins).
 *    Hybrid mana needs one of its two colors. A {B/R} card beside a black pin does not make the deck red, and it may join a deck with only one of the two.
 * 2. Stage 1 looks for one or two Co-Pilots: engines of tier 2 or 3 that live on the same cheap cards as your pins, commons and uncommons first. An engine that
 *    counts cards of one kind only takes a Co-Pilot that counts the same kind.
 * 3. Stage 2 judges every other card by all the jobs it does for the whole core (codex_match.js, findLinks). Counted are: when it is ready (the mana curve and
 *    rule 302.6), whether blockers stop it, costs that it turns into income, removal, shields for the core and the curve. Then it swaps cards as long as the list gets better.
 *    v2.3.1: a link is ready when you can pay for it, so an ability for {4}{W} on a two-mana card counts from turn 5. Ninjutsu, sneak, web-slinging, warp and
 *    impending count with the mana they cost. Growth that stays beats growth that ends with the turn. A core with two cards that live on one trigger wants the trigger, not a fourth such card.
 * 4. The frozen deck engine (event_ledger_v06_2.js, used exactly as it is) prices the cards, names the plan and deals the lands with allocateLands().
 *
 * Always true for the result: 60 cards, at most 4 copies of a card, and in a Giant-Killer list at most 4 rare and 4 mythic copies (lands included). There, every card
 * that you did not pin yourself is a common or an uncommon. The one exception is a rare or mythic Co-Pilot, if no common or uncommon fits and your pins leave its copies free.
 * Near-miss traps of your pins are never added, and neither is a card that lives on something your pins do not bring: a subtype (a Shrine payoff without Shrines)
 * or a rare mechanic (exhaust, explore, turning cards face up). What many decks do (crimes, a second spell, big creatures, multicolored spells, {X}) has to be in
 * the list often enough. No randomness, no network. The same file runs in Node, in a page and in Apps Script.
 */
(function (root) {
  "use strict";
  const SIZE = 60, LANDS = 23, FEWEST_LANDS = 20, CAP = { rare: 4, mythic: 4 }, WUBRG = "WUBRG";
  const PARTNER_SLOTS = 20, KEEP_FOR_ENGINE = 14, ANSWERS = 8;     // most copies that partners may take, what stays free for the engine, and the least removal a deck should hold
  const BAR = 0.42;                                                // a partner joins when its link to the pins is worth more than this
  const SWIFT = 4;                                                 // and this many copies of cards that are there to give a pin haste
  const ENOUGH = 6;                                                // so many artifacts, token makers, crimes or creatures of that size have to be in the list before a card that lives on them may join
  const WORTH = { "fuel_timing.feeds_me": 1, "fuel_timing.i_feed_it": 0.8, "bottleneck_rescue.fixes_me": 0.75, "bottleneck_rescue.i_fix_it": 0.45, loophole_key: 1, shared_fuel_squad: 0.9 };
  const sum = (list, f) => list.reduce((a, x) => a + f(x), 0), isLand = c => c.types.indexOf("land") >= 0, low = c => c.rarity === "common" || c.rarity === "uncommon";
  const plural = (n, w) => n + " " + w + (n === 1 ? "" : "s"), NAMES = { W: "white", U: "blue", B: "black", R: "red", G: "green" };
  const PAIRS = ["WU", "WB", "WR", "WG", "UB", "UR", "UG", "BR", "BG", "RG"], BASIC = { Plains: "W", Island: "U", Swamp: "B", Mountain: "R", Forest: "G" }, inWords = list => list.map(x => NAMES[x]).join(", ").replace(/, ([^,]*)$/, " and $1");
  // how many copies the engine gives a card it builds around, and how many a card that is merely good
  const seedCopies = c => c.legendary ? 3 : c.mv >= 5 ? 2 : c.mv === 4 ? 3 : 4, pickCopies = c => c.legendary ? 2 : c.mv >= 5 ? 2 : c.mv === 4 ? 3 : 4;
  // "Exile target creature that's black or red" is a sideboard card. The engine prices it as full removal, so it is kept out by the Codex's own reading.
  function narrow(r) { const a = r ? r.signals.offers.filter(x => x.kind === "removal") : []; return a.length > 0 && a.every(x => x.what && (/that(?:'s| is| are) |with (?:power|toughness|flying|mana value)/.test(x.what) || !/creature|permanent/.test(x.what))); }
  // the engine's notes, without the bookkeeping at the end of the sentence
  const short = t => String(t || "").replace(/, and about \d+ cards here [^.]*/, "").replace(/,? (?:priced against this pool's own creature curve|scored [+-][\d.]+ mana against this pool's prices)/, "").replace(/,? \d+% of the time(?= for)/, "").replace(/ is [+-][\d.]+ mana against this pool's prices/, "").replace(/^Seed card: .*$/, "The engine's starting point.").replace(/^Keyword plan: it wants undefined\.$/, "It fits the plan of this deck.").replace(/, which wants undefined/, "").replace(/colour/g, "color").replace(/^Answer: body (\S+)([^.]*?) for (\d+) mana/, "Removal on a $1$2 body for $3 mana").replace(/^Answer: answers/, "Removal: deals with").replace(/^Answer: /, "Removal: ");
  let ready = null;                                                // the engine's pool with its fitted prices, worked out once

  function prepare(engine, pool) {
    if (ready && ready.pool === pool) return ready;
    pool.forEach(c => { c.usd = Infinity; c.owned = 0; });        // prices and your collection play no part here
    const byName = {}; pool.forEach(c => { byName[c.name] = c; });
    return (ready = { pool: pool, ctx: engine.preparePool(pool), byName: byName });
  }

  // What a card needs. firm: the colors of its plain symbols. either: its hybrid symbols, each of which one of two colors pays ({2/W} counts as white). A color of the other half that no hybrid symbol of the front holds is a firm one
  function needs(c) {
    const either = [], firm = {}; let m; const re = /\{([^}]+)\}/g;
    while ((m = re.exec(c.cost))) { const l = m[1].split("").filter(x => WUBRG.indexOf(x) >= 0); if (l.length === 2) either.push(l); else l.forEach(x => { firm[x] = true; }); }
    c.colors.split("").forEach(x => { if (!either.some(l => l.indexOf(x) >= 0)) firm[x] = true; }); return { firm: Object.keys(firm), either: either };
  }
  // The card as a deck of these colors plays it: a {B/R} card in a black-green deck is a black card. Without a hybrid symbol, or if the deck can't pay for it, it stays as it is
  function played(lib, c, cols) {
    if (!c || c.cost.indexOf("/") < 0 || !c.colors || c.colors.split("").every(x => cols.indexOf(x) >= 0)) return c;
    const n = needs(c); if (!n.either.length || !n.firm.every(x => cols.indexOf(x) >= 0) || !n.either.every(l => l.some(x => cols.indexOf(x) >= 0))) return c;
    const pips = {}; WUBRG.split("").forEach(x => { pips[x] = cols.indexOf(x) >= 0 ? c.pips[x] : 0; }); return Object.assign({}, c, { colors: c.colors.split("").filter(x => cols.indexOf(x) >= 0).join(""), pips: pips });
  }

  // every common and uncommon that shakes hands with at least one pin, best first, with the sentence that explains it
  // open: the pins leave the colors open, so the list is about them and nothing else. Then the strongest of them speaks with a full voice, even if it is a quiet land
  function reachOut(o, pins, traps, open) {
    const found = {}, pinned = {}, voice = p => (p.tier >= 3 ? 1 : p.tier === 2 ? 0.9 : 0.6) * (0.6 + 0.1 * Math.min(4, p.copies)), full = open ? Math.max.apply(null, pins.map(voice)) : 1; pins.forEach(p => { pinned[p.name] = true; });
    pins.forEach(p => {
      const weight = voice(p) / full;
      const P = o.match.findCardPartners(p.record, o.records, { giantKillerRarity: true, limit: 90, perHandshake: 30, views: true }), take = (list, at) => list.forEach(r => {
        if (pinned[r.name]) return; const f = found[r.name] = found[r.name] || { name: r.name, links: [] };
        f.links.push({ s: r.score / 100 * WORTH[at] * weight, pin: p.name, why: r.reason, kind: r.handshake, at: at });
      });
      ["feeds_me", "i_feed_it"].forEach(v => take(P.channels.fuel_timing.views[v].partners, "fuel_timing." + v)); ["fixes_me", "i_fix_it"].forEach(v => take(P.channels.bottleneck_rescue.views[v].partners, "bottleneck_rescue." + v));
      ["loophole_key", "shared_fuel_squad"].forEach(c => take(P.channels[c].partners, c));
      (P.traps || []).forEach(t => { traps[t.name] = true; });
    });
    return Object.keys(found).map(n => {
      const f = found[n], per = {}; f.links.forEach(l => { if (!per[l.pin] || per[l.pin].s < l.s) per[l.pin] = l; });   // one link per pin: its best one
      const best = Object.keys(per).map(k => per[k]).sort((a, b) => b.s - a.s || (a.pin < b.pin ? -1 : 1)); f.best = best[0]; f.value = best.reduce((a, l, i) => a + l.s * Math.pow(0.5, i), 0); f.pins = best.length; f.hand = f.links.some(l => l.kind === "curated"); return f;
    }).sort((a, b) => b.value - a.value || (a.name < b.name ? -1 : 1));
  }
  // a partner that lives on artifacts, enchantments or tokens is judged by the finished list: if that holds too few of them, the list is made again without it
  function choosePartners(list, lib, colors, traps, room, spells, deal) {
    for (const out = {}; ;) { const L = partnerList(list.filter(f => !out[f.name] && !deal.never(f.name)), lib, colors, traps, room, spells), lost = L.find(x => !deal.joins(x.card, spells.concat(L))); if (!lost) return L; out[lost.card.name] = true; }
  }
  function partnerList(list, lib, colors, traps, room, spells) {
    const out = [], kinds = {}, swift = f => f.best.kind.indexOf("haste_") === 0; let slots = 0, shields = 0, quick = 0, dear = sum(spells.filter(p => p.card.mv >= 4), p => p.copies);
    const fits = c => c && low(c) && !isLand(c) && c.standard !== false && c.mv <= 5 && !traps[c.name] && c.colors.split("").every(x => colors.indexOf(x) >= 0), seen = {}, cardOf = f => seen[f.name] || (seen[f.name] = played(lib, lib.byName[f.name], colors)), pool = list.filter(f => fits(cardOf(f)));
    while (slots < room && pool.length) {
      let at = -1, top = BAR;
      pool.forEach((f, i) => { const c = cardOf(f), n = pickCopies(c); if (c.mv >= 4 && dear + n > 8 || f.best.kind === "protection" && shields >= 4 || swift(f) && quick >= SWIFT) return; const v = f.value * Math.pow(0.93, kinds[f.best.kind] || 0) * (c === lib.byName[f.name] ? 1 : 0.93); if (v > top) { top = v; at = i; } });
      if (at < 0) break;
      const f = pool.splice(at, 1)[0], c = cardOf(f), n = Math.min(pickCopies(c), room - slots, swift(f) ? SWIFT - quick : 4); kinds[f.best.kind] = (kinds[f.best.kind] || 0) + 1;
      if (n < 2 && !c.legendary) continue; slots += n; if (c.mv >= 4) dear += n; if (f.best.kind === "protection") shields += n; if (swift(f)) quick += n;
      out.push({ card: c, copies: n, why: f.best.why, pins: f.pins });
    }
    return out;
  }

  // the colored mana that a card's own abilities cost: green for "{3}{G}, {T}, Sacrifice this land". "{1}{W/B}" is paid with either of the two
  const paidWith = r => r.signals.wants.filter(w => w.kind === "mana_sink" && (w.colors || []).length), abilityColors = r => paidWith(r).reduce((a, w) => a.concat(w.colors), []);
  const canPay = (r, cols) => paidWith(r).every(w => w.hybrid ? w.colors.some(x => cols.indexOf(x) >= 0) : w.colors.every(x => cols.indexOf(x) >= 0));
  // Pins without a colored mana cost leave the colors open. need: the colors such a card cannot do without, because an ability or its other half costs them, or because it makes that mana.
  // among: the colors it gets along with. A land for three colors is fine with two of them, and one that "enters tapped unless you control an Island or a Swamp" wants one of these beside its
  // own color. pays: what it costs in colored mana, so that the lands are dealt for that as well. A card for all five colors asks for nothing.
  function tint(p) {
    const land = isLand(p.card), own = p.record.identity || p.record.sub.map(x => BASIC[x] || "").join(""), five = own.length > 4, near = land ? (/unless you control an? (\w+) or an? (\w+)/.exec(p.card.oracle || "") || []).slice(1).map(x => BASIC[x] || "").join("") : "", need = five || land && own.length > 2 ? "" : own;
    return { name: p.name.split(" // ")[0].split(", ")[0], need: need, among: five ? "" : land && own.length > 2 ? own : near && own.length === 1 ? own + near : "", pays: land ? abilityColors(p.record).filter(x => need.indexOf(x) >= 0).join("") : need };
  }
  // beside colored pins: what a pin costs beyond its own mana cost. A land and a colorless card pay for their abilities, and an Adventure or Omen card
  // pays for its other half. half: the color comes from that other half
  // The abilities of a colored card ask for the colors that its cost lacks, unless it is a card for all five. A hybrid symbol in an ability is content with one color of the deck
  function dye(p, have) {
    const land = isLand(p.card), t = land ? tint(p) : null, r = p.record, id = r.identity || "", own = p.card.colors || "", five = id.length > 4, other = !five && !!r.back && /Adventure|Omen/.test(r.back.typeLine || "");
    if (land && !other) return t;
    const known = own + have, abil = land ? t.pays.split("") : five ? [] : paidWith(r).reduce((a, w) => a.concat(!w.hybrid ? w.colors : w.colors.some(x => known.indexOf(x) >= 0) ? w.colors.filter(x => known.indexOf(x) >= 0) : w.colors.slice(0, 1)), []).filter(x => id.indexOf(x) >= 0 && own.indexOf(x) < 0), half = other ? id.split("").filter(x => own.indexOf(x) < 0 && abil.indexOf(x) < 0) : [];
    return { name: p.name.split(" // ")[0].split(", ")[0], need: land ? t.need : "", among: land ? t.among : "", pays: WUBRG.split("").filter(x => abil.indexOf(x) >= 0 || half.indexOf(x) >= 0).join(""), half: half.length > 0 };
  }
  // choose(colors) gives the partners that would make the list. A pair is worth these, playset by playset, and every hand-picked partner that it allows. If that is the same, the next best decide
  function openColors(pins, reach, choose, castable) {
    const T = pins.map(tint), need = WUBRG.split("").filter(x => T.some(t => t.need.indexOf(x) >= 0)), out = { need: need, pins: T, cols: [], partners: [], strong: false, among: "" };
    const weigh = cols => { const P = choose(cols), can = reach.filter(f => castable(f, cols)); return { cols: cols, partners: P, s: sum(P, x => x.copies * x.value) / 4 + sum(can.filter(f => f.hand), f => f.value), rest: sum(can.slice(0, 30), f => f.value), strong: can.some(f => f.value > BAR) }; };
    const take = w => { out.cols = w.cols; out.partners = w.partners; out.strong = w.strong; return out; }; if (need.length > 2) return take(weigh(need));
    let pairs = PAIRS.map(q => q.split("")).filter(q => need.every(x => q.indexOf(x) >= 0)); const fit = pairs.filter(q => T.every(t => !t.among || q.every(x => t.among.indexOf(x) >= 0))), bound = fit.length > 0 && fit.length < pairs.length; if (bound) { pairs = fit; out.among = WUBRG.split("").filter(x => fit.some(q => q.indexOf(x) >= 0)).join(""); }
    const all = (need.length === 1 && !bound ? [need] : []).concat(pairs).map(weigh), better = (a, b) => a.s > b.s + 1e-9 || a.s > b.s - 1e-9 && a.rest > b.rest + 1e-9, best = all.reduce((a, w) => better(w, a) ? w : a);   // the one color comes first, so a second one has to bring something
    take(best); if (!need.length && !all.some(w => better(best, w))) out.cols = [];                                        // the partners do not care: the engine takes its favorite pair
    return out;
  }
  // and the sentence about it. used: the colors that the finished list really holds
  function aboutColors(A, used) {
    const your = A.pins.length > 1 ? "your pins" : "your pin", Your = your.replace("y", "Y"), who = A.pins.filter(t => t.need), three = A.pins.filter(t => !t.need && t.among), joined = used.filter(x => A.need.indexOf(x) < 0), end = " Choose the deck colors yourself to change that.";
    if (A.need.length) return (who.length > 1 ? "Your pins belong" : who[0].name + " belongs") + " in a " + inWords(A.need) + " deck" + (joined.length ? ", and " + inWords(joined) + (!A.among && A.partners.some(p => p.card.colors.indexOf(joined[0]) >= 0) ? " brings the best partners along" : " goes best with " + (who.length > 1 ? "them" : "it")) : "") + "." + end;
    if (A.among && three.length) return "Chose " + inWords(used) + ". " + three[0].name + " makes " + (used.length > 1 ? "both" : "it") + (A.strong && used.length > 1 ? ", and they bring the best partners along." : ".") + end;
    if (!A.cols.length || !used.length) return "";                 // nothing to choose by, or 40 colorless spells and no color at all
    if (!A.strong) return Your + (A.pins.length > 1 ? " have" : " has") + " no strong partners. Chose " + inWords(used) + ", which " + (used.length > 1 ? "have" : "has") + " the best of the rest." + end;
    return (used.length > 1 ? "Chose " + inWords(used) + ", the two colors with the best partners for " + your + "." : A.partners.some(p => p.card.colors) ? "Chose " + inWords(used) + ", the color with the best partners for " + your + "." : "Chose " + inWords(used) + ". The best partners for " + your + " are colorless, so one color is enough.") + end;
  }

  /* ================================================================== */
  /* v2.3: ONE ENGINE CORE, AND 60 CARDS THAT SERVE ALL OF IT            */
  /* ================================================================== */
  // The core is your pins and, by themselves, one or two Co-Pilots. Every other card is judged by the jobs it does for the whole core. All of it is
  // arithmetic on the signals of the Codex and the sizes, costs and types of the pool: no card and no tribe is named here.
  const GAMMA = 0.55, GLUE = 1.25;                                 // a second and a third job count 55% and 30%, and 25% more than that on a card for one or two mana
  const FLOOR = 0.9;                                               // how much more the first six copies of removal count
  const HAND = 1.6;                                                // a partner that the hand-written sheet of a core card names counts this much more than a computed link
  const CROWD = 0.4;                                               // what each copy of one more card loses that only lives on a trigger which two cards of the core live on already
  const TOP_K = 22, GLUE_CARDS = 16;                               // Co-Pilot candidates that are compared pair by pair, and the cheap helpers that say who shares fuel with whom
  const PILOT_BAR = 0.58, THIRD_BAR = 0.7, PILOT_VOICE = 0.7;                         // what a first and a second Co-Pilot must be worth
  const CHEAT = { cheat_into_play: 1, free_cast: 1 }, CHEATED = { big_target: 1, graveyard_fuel: 1, free_spells: 1 }, COMBAT = { attackers: 1, connect: 1, small_attackers: 1 }, MASS_WANTS = { subtype_bodies: 1, creature_bodies: 1, artifact_bodies: 1, legendary_bodies: 1, land_names: 1, land_count: 1, creature_types: 1 };
  const ANYTHING = { any_spell: 0.55, creature_spell: 0.6, creature_enters: 0.75, draw: 0.85 };   // engines that nearly every cheap card feeds share nothing special with your pins
  const offers = (r, k) => r.signals.offers.filter(x => x.kind === k), wants = (r, k) => r.signals.wants.filter(x => x.kind === k), acts = (r, k) => (r.signals.acts || {})[k] || 0, has = (r, k) => (r.kw || []).indexOf(k) >= 0, body = r => r.types.indexOf("creature") >= 0;
  const shortOf = r => r.name.split(" // ")[0].split(", ")[0], often = x => x === "repeatable" || x === "once_per_turn" || x === "static";

  // ---- blockers and removal, read off the pool itself (Standard cards, by mana value). No tournament data -----------------------------------------
  function fieldOf(pool, recOf) {
    const by = [[], [], [], [], [], []], all = pool.filter(c => c.standard !== false && !isLand(c)); let answers = 0;
    all.forEach(c => { const r = recOf[c.name]; if (c.types.indexOf("creature") >= 0 && c.pt) by[Math.max(1, Math.min(5, Math.round(c.mv)))].push({ p: +c.pt[0] || 0, t: +c.pt[1] || 0, air: c.kw.indexOf("flying") >= 0 || c.kw.indexOf("reach") >= 0 }); if (r && c.mv <= 3 && offers(r, "removal").some(x => x.speed !== "trigger")) answers++; });
    const share = by.reduce((n, l) => n + l.length, 0) / Math.max(1, all.length);
    return { by: by, share: share, removal: answers / Math.max(1, all.length) };
  }
  // the chance that this body attacks on that turn without a blocker that stops it. They have played about one card in each turn before, that share of them are creatures, and one in five is busy elsewhere
  function passes(field, r, turn) {
    if (!r.pt) return 0.5; const p = Math.max(1, r.pt[0]), t = r.pt[1], fly = has(r, "flying"), sneaky = has(r, "menace"), row = field.by[Math.max(1, turn - 1)].concat(field.by[Math.min(5, turn)]); if (!row.length) return 1;
    if (offers(r, "grant").some(g => g.to === "self" && g.kw === "unblockable" && !g.gate && !g.mana)) return 1;
    const stops = row.filter(b => (!fly || b.air) && (b.t >= p || b.p >= t)).length / row.length, n = 0.8 * (turn - 1) * field.share, clear = Math.pow(1 - stops, n), one = n * stops * Math.pow(1 - stops, Math.max(0, n - 1));
    return Math.min(1, clear + (sneaky ? one : 0) + (has(r, "trample") && p >= 4 ? 0.35 : 0));
  }

  // ---- when does it work? ---------------------------------------------------------------------------------------------------------------------
  // the first turn on which a card does something: an Adventure or Omen half, warp, plot, impending or cycling can be cheaper than the card
  function firstTurn(r) {
    let n = r.facts && r.facts.how === "cast" && r.facts.acc < r.mv && r.facts.acc > 0 ? r.facts.acc : r.mv; if (r.facts && r.facts.warp) n = Math.min(n, r.facts.warp);   // the first time from your hand. What stands with the offer is the price of the second cast, from exile
    r.signals.offers.forEach(x => { if (x.kind === "noncreature_spell" && x.face && x.mv > 0) n = Math.min(n, x.mv); if (x.kind === "cast_elsewhere" && /^(?:plot|foretell)$/.test(x.how) && x.mana > 0) n = Math.min(n, x.mana); if (x.kind === "impending" && x.mana) n = Math.min(n, x.mana); });
    r.signals.wants.forEach(x => { if (x.kind === "mana_sink" && x.zone === "hand" && /cycling/.test(x.called || "") && x.amount > 0) n = Math.min(n, x.amount); }); return Math.max(1, n);
  }
  // ninjutsu, sneak and web-slinging put a card into play for less, from turn 2 on, once an attacker or a tapped creature can go back to your hand
  // warp and impending are cheaper ways in as well
  function entry(r) { const cheap = r.signals.offers.filter(x => x.kind === "impending" && x.mana > 0).reduce((n, x) => Math.min(n, x.mana), r.facts && r.facts.warp || r.mv), w = r.signals.wants.find(x => x.zone === "hand" && x.window === "instant_or_combat" && x.amount > 0 && acts(r, "pick_up") || x.kind === "creature_to_pick_up" && x.mana > 0 && /cheaper cost/.test(x.effect || "")), n = w ? w.amount || w.mana : 0; return w ? Math.min(cheap, Math.max(2, n)) : cheap; }
  // what the linking ability costs for one use. With it, a link is ready on the turn when you can pay for both the card and the ability
  const useMana = g => !g ? 0 : (typeof g.mana === "number" ? g.mana : 0) || g.act || 0, readyFrom = (r, l) => Math.max(firstTurn(r), useMana(l.by));
  const quickBody = r => has(r, "haste") || has(r, "flash"), needsAttack = l => l.id === "easy_hit" || !!l.by && l.by.window === "combat" || !!l.want && !!COMBAT[l.want.kind], tapsItself = l => !!l.by && !!(l.by.taps || l.by.sick);
  // A sets something up for B (rule 302.6: a creature that has to attack or tap itself waits a turn, unless it has haste or flash)
  function soon(A, B, l) {
    const slow = body(A) && !quickBody(A) && (needsAttack(l) || tapsItself(l)) ? 1 : 0, d = Math.min(readyFrom(A, l), Math.max(entry(A), useMana(l.by))) + slow - entry(B), w = l.want || {};
    if (d < 0) return d === -1 ? 1.15 : 1.12;
    if (B.mv <= 2 && !w.once && !w.unlocks && w.weight >= 2) return 1;                       // a cheap card that grows or triggers off whatever comes later
    if (CHEATED[w.kind] && B.signals.offers.some(x => CHEAT[x.kind] || x.kind === "recursion" && x.to === "battlefield") || w.kind === "graveyard_fuel" || w.kind === "big_target") return 1;
    if (d === 0) return has(A, "flash") || (A.types.indexOf("instant") >= 0) ? 0.92 : 0.78;
    return d === 1 ? 0.7 : 0.55;
  }

  // ---- a cost of one card that is income for the other -----------------------------------------------------------------------------------------
  // an ability used from the hand in combat that returns a permanent (ninjutsu and its kin) also needs a cheap attacker that nobody blocks
  const slipsIn = r => acts(r, "pick_up") && wants(r, "mana_sink").some(w => w.zone === "hand" && w.window === "instant_or_combat") && !isLand(r);
  function getsThrough(r, R, field) { if (r.mv > 2 || !r.pt || !(r.pt[0] > 0) || has(r, "defender") || !body(r) || !slipsIn(R)) return 0; const go = passes(field, r, 3); return go > 0.55 ? (r.mv <= 1 ? 0.66 : 0.54) * go : 0; }
  const COSTS = {
    pickup: r => !isLand(r) && (wants(r, "creature_to_pick_up").length || offers(r, "pick_up").length || acts(r, "pick_up")),
    sacrifice: r => wants(r, "sac_fodder").length || offers(r, "sac_outlet").some(x => !(x.what && x.what.types && x.what.types.every(t => t === "land"))),
    discard: r => wants(r, "discard_fodder").length || offers(r, "discard_outlet").some(x => often(x.repeat)),
    tap: r => wants(r, "tappers").length || offers(r, "tap_outlet").length,
    life: r => acts(r, "life_loss")
  };
  const kindMatches = (what, r) => !what || !what.types && !what.sub && !what.token || !what.token && (!what.types || what.types.some(t => r.types.indexOf(t) >= 0)) && (!what.sub || what.sub.some(s => r.sub.indexOf(s) >= 0));
  // what a card gives back when it is used to pay such a cost: 0 to 1
  const INCOME = {
    pickup: r => r.mv > 2 || r.mv < 1 || r.types.indexOf("land") >= 0 || /Aura/.test(r.typeLine) ? 0 : (r.signals.offers.some(x => x.kind === "enters_value" || x.window === "etb_immediate" && x.repeat === "one_shot") || r.signals.offers.some(x => x.kind === "cast_elsewhere" && x.how === "adventure") || r.sub.indexOf("Saga") >= 0) ? (r.mv <= 1 ? 0.62 : 0.5) : 0,
    sacrifice: (r, B) => { const w = wants(B, "sac_fodder").concat(offers(B, "sac_outlet")).filter(x => kindMatches(x.what, r)), t = offers(r, "tokens").filter(x => !x.noSac); if (r.signals.offers.some(x => /^(?:dies_self|leaves_self)$/.test(x.on_event || "")) && w.length) return 0.55; if (w.length && !/Instant|Sorcery/.test(r.typeLine) && r.signals.offers.some(x => x.kind === "cast_elsewhere" && x.zone === "graveyard" || x.kind === "recursion" && x.self)) return 0.6; return t.length && r.mv <= 3 && COSTS.sacrifice(B) ? (often(t[0].repeat) ? 0.55 : 0.4) : 0; },
    discard: r => offers(r, "discard_fodder").length || r.signals.offers.some(x => x.kind === "cast_elsewhere" && x.zone === "graveyard") ? 0.5 : 0,
    tap: r => !body(r) ? 0 : wants(r, "be_tapped").length ? 0.6 : r.mv <= 3 && offers(r, "enters_value").length ? 0.3 : 0,
    life: r => offers(r, "life_gain").some(x => often(x.repeat)) ? 0.35 : offers(r, "life_gain").length && r.mv <= 2 ? 0.22 : 0
  };
  const COST_OF = { creature_to_pick_up: "pickup", enters_value: "pickup", sac_fodder: "sacrifice", discard_fodder: "discard", tappers: "tap" };   // the wants that ask for the same thing
  // B pays, A profits
  function inversions(A, B) { const out = []; Object.keys(COSTS).forEach(k => { const v = COSTS[k](B) ? INCOME[k](A, B) : 0; if (v) out.push({ cost: k, v: v }); }); return out; }

  // ---- how much an engine needs its cards to be all of one kind: 0 (any good turn helps) to 1 (every other card weakens it) ----------------------------
  // what such an engine cannot do without: it counts one kind, or it waits for a high number
  const steepWant = w => w.kind === "subtype_bodies" && (w.counts && w.weight >= 2 || w.weight >= 2 && (w.n >= 3 || w.unlocks)) || w.kind === "counter_threshold" && w.n >= 6 || w.kind === "land_names" || w.kind === "storied" || w.kind === "tappers" && w.threshold >= 12 || w.kind === "life_gain" && w.n >= 10;
  function parasitism(r) {
    let e = 0; const W = r.signals.wants, copies = offers(r, "token_copy").length > 0;
    W.forEach(w => {
      if (w.kind === "subtype_bodies" && w.counts && w.weight >= 3) e = Math.max(e, (w.sub || []).some(s => offers(r, "mana").some(m => m.per && (m.per.sub || []).indexOf(s) >= 0)) ? copies ? 1 : 0.9 : 0.75);   // each one counts all the others
      else if (w.kind === "counter_threshold" && w.n >= 6 || w.kind === "land_names" || w.kind === "storied") e = Math.max(e, 0.65); else if (w.kind === "tappers" && w.threshold >= 12) e = Math.max(e, 0.6);
      else if (w.kind === "subtype_bodies" && w.weight >= 2 && (w.n >= 3 || w.unlocks)) e = Math.max(e, 0.55); else if (w.kind === "life_gain" && w.n >= 10) e = Math.max(e, 0.6); else if (MASS_WANTS[w.kind] && w.counts) e = Math.max(e, 0.4);
    });
    return e;
  }
  // the kinds that such an engine counts
  const counted = r => { const s = {}; r.signals.wants.forEach(w => { if (!steepWant(w)) return; if (w.kind === "subtype_bodies") (w.sub || []).forEach(x => { s[x] = true; }); else s[w.kind + (w.counter || "")] = true; }); return s; };

  // ---- the jobs of one card for one member of the core -----------------------------------------------------------------------------------------
  const SAME_NEED = { sac_fodder: "sac_fodder", discard_fodder: "discard_fodder", ability_mana: "mana_sink", station_power: "tappers", pilot: "tappers", fill_graveyard: "graveyard_fuel" };   // the cure of a weak spot and the want behind it are one need
  // e: the entry of findLinks(H.record, ...). Two links of one ability are one job, and so are two that answer the same need
  function jobsOf(r, H, e, field) {
    const best = {}, R = H.record, put = j => { const k = j.tag; if (!best[k] || best[k].v < j.v) best[k] = j; }, tags = new Map(); let next = 0;
    const list = e ? e.jobs.slice().sort((a, b) => b.s - a.s) : [], curated = ((R.partners || {}).pin || []).filter(p => p.name === r.name), inv = inversions(r, R), back = inversions(R, r).filter(x => x.v >= 0.5), paid = {};
    list.forEach(l => {
      const at = l.ch === "fuel_timing" || l.ch === "bottleneck_rescue" ? l.ch + "." + l.dir : l.ch, mine = l.dir === "feeds_me" || l.dir === "fixes_me" || l.dir === "key_to_me", hand = curated.find(p => p.channel === l.ch && (!p.direction || p.direction === l.dir) && !p.used);
      let v = l.s * WORTH[at]; const w = l.want || {}, fights = needsAttack(l);
      if (l.dir === "feeds_me") v *= soon(r, R, l); else if (l.dir === "i_feed_it") v *= r.mv <= 2 ? 1 : soon(R, r, l); else if (l.ch === "shared_fuel_squad") v *= r.mv === R.mv ? 0.85 : 1;
      if (l.dir === "feeds_me" && fights && body(r)) { const go = passes(field, r, Math.max(3, Math.min(5, r.mv + 1))); v *= l.by && !/damage/.test(l.by.on_event || "") && l.id !== "easy_hit" && !COMBAT[w.kind] ? 0.7 + 0.3 * go : 0.45 + 0.55 * go; }   // an attack trigger still works when the attacker is blocked, a hit doesn't
      const planB = l.dir === "feeds_me" && !fights && w.kind === "opponent_life_loss"; if (planB) v *= 1.12;      // works against a board full of blockers
      if (l.id === "evasion") v *= 0.8 + 0.5 * (1 - passes(field, R, Math.max(3, Math.min(5, R.mv + 1))));
      const c = COST_OF[w.kind], hit = c && (l.dir === "feeds_me" ? inv : l.dir === "i_feed_it" ? back : []).find(x => x.cost === c); if (hit) { v *= 1.25; paid[(l.dir === "feeds_me" ? "in" : "out") + c] = true; }
      let tag = l.by ? tags.get(l.by) : undefined; if (tag === undefined) { tag = l.by ? l.by.kind + "#" + next++ : at + "." + l.id; if (l.by) tags.set(l.by, tag); }
      const once = l.dir === "i_feed_it" && l.want ? "back|" + r.signals.wants.indexOf(l.want) : l.ch === "shared_fuel_squad" ? "squad|" + l.id : "";   // its own payoff pays once, however many members of the core feed it. So does one shared fuel
      const need = l.dir === "feeds_me" ? "for." + w.kind + (w.sub ? "." + w.sub[0] : "") : l.dir === "fixes_me" && SAME_NEED[l.id] ? "for." + SAME_NEED[l.id] : l.dir === "fixes_me" ? "fix." + (l.id === "protection" ? "shield" : /^haste/.test(l.id) ? "haste" : l.id) : l.dir === "i_feed_it" || l.dir === "i_fix_it" ? "back" : l.ch;
      put({ tag: tag, need: need, once: once, v: v, s: l.s, link: l, at: at, dir: l.dir, id: l.id, want: w, planB: planB, invert: hit ? c : "", core: H, why: l.say });
    });
    curated.forEach((p, i) => { const at = p.channel === "fuel_timing" ? p.channel + "." + (p.direction || "feeds_me") : p.channel === "bottleneck_rescue" ? p.channel + "." + (p.direction || "fixes_me") : p.channel, v = HAND * (p.score || 95) / 100 * Math.max(0.75, WORTH[at] || 0.9), same = Object.keys(best).filter(k => best[k].at === at).sort((a, b) => best[b].v - best[a].v)[0], old = same && best[same], j = Object.assign({ tag: "hand" + i, need: "hand." + p.channel, dir: p.direction || "feeds_me", id: "curated", want: {}, planB: false, invert: "" }, old || {}, { v: Math.max(v, old ? old.v : 0), at: at, core: H, why: () => p.reason, hand: true }); best[old ? same : j.tag] = j; });
    const slip = getsThrough(r, R, field); if (slip && !(best["slip"])) { if (!list.some(l => l.dir === "feeds_me" && l.want && l.want.kind === "connect")) put({ tag: best["fuel_timing.feeds_me.easy_hit"] ? "fuel_timing.feeds_me.easy_hit" : "slip", need: "for.slip", v: slip, dir: "feeds_me", id: "slip", want: { kind: "slip" }, planB: false, invert: "", core: H }); }
    // a cost that no link has counted yet
    inv.forEach(x => { if (!paid["in" + x.cost]) put({ tag: "pay." + x.cost, need: "pay." + x.cost, v: 0.75 * x.v * (r.mv < R.mv ? 1.1 : 0.85), dir: "invert", id: "invert", want: {}, invert: x.cost, tokens: x.cost === "sacrifice" && offers(r, "tokens").length > 0, core: H }); });
    back.forEach(x => { if (!paid["out" + x.cost]) put({ tag: "gain." + x.cost, need: "gain." + x.cost, v: 0.6 * x.v, dir: "invert_back", id: "invert", want: {}, invert: x.cost, core: H }); });
    return Object.keys(best).map(k => Object.assign(best[k], { v: best[k].v * H.voice, key: best[k].once ? best[k].once.split("|")[0] === "squad" ? best[k].once : "|back" : H.name + "|" + best[k].need, mark: best[k].once || H.name + "|" + best[k].need }));
  }
  // jobs for the whole core, the strongest first. One need of one member is met once per card
  function allJobs(r, core, linkOf, field) {
    const best = {}; core.forEach(H => { if (H.name !== r.name) jobsOf(r, H, linkOf(H).get(r.name), field).forEach(j => { if (!best[j.mark] || best[j.mark].v < j.v) best[j.mark] = j; }); });
    return Object.keys(best).map(k => best[k]).filter(j => j.v > 0.1).sort((a, b) => b.v - a.v || (a.mark < b.mark ? -1 : 1));
  }
  const packed = (jobs, mv) => jobs.reduce((n, j, i) => n + j.v * Math.pow(GAMMA, i) * (i && mv <= 2 ? GLUE : 1), 0);

  // ---- Stage 1: the Co-Pilots ------------------------------------------------------------------------------------------------------------------
  // A Co-Pilot is a second engine (ceilingTier 2 or 3) that lives on the same cheap cards as your pins. glue: those cheap cards. Each of them is asked which engines it
  // feeds, so sharing is measured card by card and not guessed from a label.
  function draftPilots(x) {
    const seeds = x.core, most = seeds.reduce((n, H) => n + (H.tier >= 2 ? 1 : 0), 0), one = seeds.length === 1, want = x.only || one ? x.only || 2 : most < 3 && seeds.length < 5 ? 1 : 0; if (!want || !x.room) return [];
    const steep = Math.max.apply(null, seeds.map(H => H.need)), counts = Object.assign.apply(null, [{}].concat(seeds.map(H => counted(H.record)))), narrow = steep >= 0.55;
    const jobs = {}; x.cands.concat(x.stars.filter(c => c.r.signals.squad)).forEach(c => { const j = allJobs(c.r, seeds, x.linkOf, x.field); jobs[c.r.name] = j; });
    // an engine that makes cards, bodies, damage or removal again and again is worth more than one that only grows
    const gain = r => r.signals.offers.some(q => /^(?:draw|tokens|token_copy|face_damage|removal|recursion|cheat_into_play|extra_combat)$/.test(q.kind) && often(q.repeat) && q.window !== "always");
    const isPilot = c => c.r.telemetry.ceilingTier >= 2 && !isLand(c.r) && c.r.mv <= 6 && c.r.signals.squad && c.r.signals.squad.threat && c.r.signals.wants.some(w => (w.weight || 0) >= 2);
    const glue = x.cands.filter(c => firstTurn(c.r) <= 2).map(c => ({ c: c, u: packed(jobs[c.r.name].filter(j => j.dir !== "i_feed_it" && j.dir !== "invert_back" && j.dir !== "co_pilot"), c.r.mv) })).filter(g => g.u > 0.3).sort((a, b) => b.u - a.u || (a.c.r.name < b.c.r.name ? -1 : 1)).filter((g, i, l) => (g.n = i ? l[i - 1].n : 0) < GLUE_CARDS && !x.alien(g.c.r) && ++g.n), total = sum(glue, g => g.u * g.u) || 1, loose = glue.length < 4;   // loose: your pin asks for nothing, it only gives. Then the engine that it feeds best is its partner
    const field = x.cands.concat(x.stars).filter(c => isPilot(c) && !x.alien(c.r)), shares = {}; field.forEach(c => { shares[c.r.name] = glue.map(() => 0); });
    const helpers = field.map(c => c.r); glue.forEach((g, i) => { x.match.findLinks(g.c.r, helpers, { colors: x.dye }).forEach((e, name) => { if (!shares[name] || name === g.c.r.name) return; const H = { name: name, record: x.recOf[name], voice: 1 }, v = Math.max.apply(null, [0].concat(e.jobs.filter(l => l.dir === "i_feed_it" || l.dir === "i_fix_it" || l.dir === "i_am_the_key").map(l => l.s * soon(g.c.r, H.record, l) * (ANYTHING[(l.want || {}).kind] || 1)))), pay = Math.max.apply(null, [0].concat(inversions(g.c.r, H.record).map(q => 0.8 * q.v))); shares[name][i] = Math.min(1, Math.max(v, pay)); }); field.forEach(c => { const s = getsThrough(g.c.r, c.r, x.field); if (s > shares[c.r.name][i] && c.r !== g.c.r) shares[c.r.name][i] = s; }); });
    const fits = v => Math.min(1, v / 0.55), overlap = name => sum(glue.map((g, i) => ({ v: g.u * g.u * fits(shares[name][i]) })), q => q.v) / total;   // how much of the best glue feeds that engine as well. Glue with several jobs for your pins counts more
    const kin = r => { const mine = counted(r); return Object.keys(mine).some(k => counts[k]) || Object.keys(counts).length > 0 && jobs[r.name].some(j => j.dir === "feeds_me" && steepWant(j.want)); };
    const rate = c => {
      const r = c.r, J = jobs[r.name] || allJobs(r, seeds, x.linkOf, x.field), direct = Math.min(1.4, packed(J, 3)), both = overlap(r.name), dear = 0.05 * Math.max(0, r.mv - 3), same = seeds.some(H => entry(H.record) === entry(r) && !has(H.record, "flash")), clash = same && !has(r, "flash") ? 0.16 : 0;   // a card with flash comes down on their turn, so it takes no turn away from your pin
      const squad = J.find(j => j.dir === "co_pilot"), stays = x.match.util.lasts ? x.match.util.lasts(r, squad ? squad.id : "") : 1, grows = stays > 1 ? 0.8 * (stays - 1) : 0.45 * (stays - 1);   // a one-mana engine that keeps what it gets has a turn's lead. Power until end of turn is gone tomorrow
      const top = sum(seeds.filter(H => H.record.mv >= 5), () => 1) && r.mv >= 5 ? 0.25 : r.mv >= 6 ? 0.2 : 0, thin = steep * (1 - both) * (kin(r) ? 0 : 0.5), sameKind = narrow && kin(r) ? 0.25 : 0;
      return { c: c, jobs: J, share: both, direct: direct, v: (loose ? 0.95 * direct : 0.35 * direct + 0.7 * both) + sameKind + 0.05 * Math.max(-2, Math.min(2, c.q)) + (gain(r) ? 0.1 : 0) + grows - clash - top - thin - dear, ok: !narrow || kin(r) };
    };
    const order = (a, b) => b.v - a.v || (a.c.r.name < b.c.r.name ? -1 : 1), bar = PILOT_BAR + 0.08 * steep + (one || x.only ? 0 : 0.1), allowed = c => !x.bars(c.r);
    const choose = list => {
      const ranked = list.map(rate).filter(q => q.ok && allowed(q.c)).sort(order), top = ranked.slice(0, TOP_K); if (x.trace) x.trace(ranked, bar); if (!top.length || top[0].v < bar) return [];
      let best = { v: top[0].v, set: [top[0]] };
      if (want === 2 && !narrow && !loose) {
        const names = top.map(q => q.c.r), web = top.map(q => x.match.findLinks(q.c.r, names, { colors: x.dye }));
        for (let i = 0; i < top.length; i++) for (let j = i + 1; j < top.length; j++) {
          const a = top[i], b = top[j]; if (a.v < bar || b.v < bar * 0.8) continue; const e = web[i].get(b.c.r.name), link = e ? Math.max.apply(null, [0].concat(e.jobs.map(l => l.s))) : 0, snag = e && e.snags.length ? 0.3 : 0;
          const A = shares[a.c.r.name], B = shares[b.c.r.name], common = sum(glue.map((g, k) => ({ v: g.u * g.u * Math.min(fits(A[k]), fits(B[k])) })), q => q.v) / total, third = 0.55 * b.v + 0.3 * link + 0.4 * common - (entry(a.c.r) === entry(b.c.r) && !has(a.c.r, "flash") && !has(b.c.r, "flash") ? 0.12 : 0) - snag; if (third < THIRD_BAR * 0.8) continue;
          const v = a.v + 0.6 * third; if (v > best.v + 1e-9 && third >= THIRD_BAR * 0.8 && a.v >= best.set[0].v - 0.25) best = { v: v, set: [a, b] };
        }
      }
      return best.set;
    };
    // Giant-Killer: commons and uncommons first. A rare or mythic Co-Pilot only if none of them fits and your pins leave its copies free
    let picked = choose(field.filter(c => !x.rare(c.r))); if (!picked.length && x.stars.length) picked = choose(field.filter(c => x.rare(c.r) && x.free[c.r.rarity] >= 2)).slice(0, 1);
    if (loose && picked.length && x.again) { const first = picked[0]; x.again(first.c.r).filter(p => !x.rare(p.record) || !x.rare(first.c.r)).forEach(p => picked.push({ c: { r: p.record }, share: p.share, direct: p.direct, jobs: p.jobs, v: p.v, glue: p.glue })); if (picked.length > 2) picked.length = 2; }
    return picked.map(q => ({ name: q.c.r.name, record: q.c.r, share: q.share, direct: q.direct, jobs: q.jobs, glue: q.glue || glue.map((g, i) => ({ r: g.c.r, v: Math.min(g.u, shares[q.c.r.name][i]) })).filter(g => g.v > 0.3).sort((a, b) => b.v - a.v).map(g => g.r), v: q.v }));
  }

  // ---- Stage 2: every other nonland card, judged by the whole list ------------------------------------------------------------------------------
  // The worth of a list is a sum of needs. Each need of each core card fills up: the first copies that meet it count in full, later ones less and less. So a card with
  // two jobs beats two cards with one, and the ninth card for the same job loses to the first card for another.
  function fillDeck(x) {
    const cap = key => { const n = key.slice(key.lastIndexOf("|") + 1); return x.capOf[key] || (n.indexOf("for.") === 0 ? 11 : n === "fix.shield" ? x.shields : n === "fix.haste" ? 4 : n.indexOf("fix.") === 0 ? 6 : n === "back" ? 9 : n === "hand.loophole_key" ? 9 : n.indexOf("hand.") === 0 ? 14 : /loophole_key$/.test(n) ? 5 : 7); };
    // every need has a number, and S.sums holds how far the list has filled it. So adding or taking out a playset costs a few additions, not a new count
    const items = x.items, id = {}, caps = []; items.forEach(it => { it.ids = it.pay.map(p => { if (id[p.key] === undefined) { id[p.key] = caps.length; caps.push(cap(p.key)); } return id[p.key]; }); });
    const fresh = () => ({ v: 0, sums: new Float64Array(caps.length), n: [x.start.answers, x.start.early, x.start.dear, x.start.top, x.start.three, x.start.bodies], swift: 0 });
    // removal first, then a curve: enough plays for one or two mana, but also about seven for three and five for four or more, because 23 lands want to be used
    const shape = n => FLOOR * Math.min(n[0], 6) + 0.62 * Math.min(n[0], x.answers) + 0.12 * Math.max(0, Math.min(n[0], x.answers + 6) - x.answers) + 0.16 * Math.min(n[1], x.early) + 0.12 * Math.min(n[5], x.bodies) + 0.22 * Math.min(n[4], 7) + 0.3 * Math.min(n[2], 5) - 0.3 * Math.max(0, n[2] - 9) - 0.35 * Math.max(0, n[3] - 5) - 0.1 * Math.max(0, n[4] - 12);
    const count = (n, it, k) => [n[0] + k * it.answer, n[1] + (it.early ? k : 0), n[2] + (it.mv >= 4 ? k : 0), n[3] + (it.mv >= 5 ? k : 0), n[4] + (it.mv === 3 ? k : 0), n[5] + (it.body ? k : 0)];
    const alone = (it, n) => n * it.base - (n < 3 && !it.legend ? 0.25 : 0) + (it.hand && (n > 1 || it.legend) ? 0.9 : 0);
    // what the list gains by k copies of this card (k < 0: loses without them)
    const gains = (S, it, k) => { let v = (k > 0 ? alone(it, k) : -alone(it, -k)) + shape(count(S.n, it, k)) - shape(S.n); for (let i = 0; i < it.ids.length; i++) { const c = caps[it.ids[i]], was = S.sums[it.ids[i]]; v += c * (Math.exp(-was / c) - Math.exp(-(was + k * it.pay[i].v) / c)); } return v; };
    const put = (S, it, k) => { S.v += gains(S, it, k); S.n = count(S.n, it, k); it.ids.forEach((d, i) => { S.sums[d] += k * it.pay[i].v; }); if (it.swift) S.swift += k; };
    const helped = (q, rows) => sum(rows.concat(x.fixed).filter(o => o !== q && x.isKind(q.it.leans, o.it ? o.it.r : o.r)), o => o.n) >= ENOUGH, joins = rows => rows.every(q => !q.it.leans || helped(q, rows));
    // greedy: the best next playset, again and again
    const make = barred => {
      const rows = [], used = {}, S = fresh(); let left = x.need;
      while (left > 0) {
        let best = null; items.forEach(it => { if (used[it.name] || barred[it.name]) return; const n = Math.min(it.copies, left, it.swift ? SWIFT - S.swift : 9); if (n < 1) return; const v = gains(S, it, n) / n; if (!best || v > best.v + 1e-9) best = { it: it, n: n, v: v }; });
        if (!best) break; used[best.it.name] = true; rows.push({ it: best.it, n: best.n }); put(S, best.it, best.n); left -= best.n;
        if (left > 0 && left < 3) rows.forEach(q => { const more = Math.min(left, 4 - q.n); if (more > 0 && !q.it.legend && !q.it.swift && q.it.mv <= 3) { put(S, q.it, -q.n); q.n += more; put(S, q.it, q.n); left -= more; } });
      }
      return { rows: rows, left: left, S: S };
    };
    const barred = {}; let D = make(barred); for (let i = 0; i < 12 && !joins(D.rows); i++) { D.rows.filter(q => q.it.leans && !helped(q, D.rows)).forEach(q => { barred[q.it.name] = true; }); D = make(barred); }
    // 2-opt: swap one row for a card outside the list as long as the whole list gets better
    let swaps = 0; const pool = items.filter(it => !barred[it.name]);
    for (let round = 0; round < 24; round++) {
      const inside = {}, S = D.S; D.rows.forEach(q => { inside[q.it.name] = true; }); let best = null;
      D.rows.forEach((q, i) => {
        const was = q.it, loss = gains(S, was, -q.n), T = { v: 0, sums: S.sums.slice(), n: S.n, swift: S.swift }; put(T, was, -q.n);
        pool.forEach(it => { if (inside[it.name] || it.copies < q.n || it.swift && T.swift + q.n > SWIFT) return; const v = loss + gains(T, it, q.n); if (v > (best ? best.v : 0.02)) { q.it = it; if (joins(D.rows)) best = { i: i, it: it, v: v }; q.it = was; } });
      });
      if (!best) break; const q = D.rows[best.i]; put(S, q.it, -q.n); q.it = best.it; put(S, q.it, q.n); swaps++;
    }
    return { rows: D.rows, left: D.left, swaps: swaps, worth: D.S.v };
  }

  // ---- one sentence per card, made of the jobs that chose it -----------------------------------------------------------------------------------
  const ASKS = { noncreature_spell: "a cheap noncreature spell", any_spell: "a spell that counts", instant_or_sorcery: "an instant or sorcery", creature_spell: "a creature spell", attackers: "an attacker", connect: "an attacker that gets through", evasion: "a way past blockers", creature_bodies: "one more creature", artifact_bodies: "one more artifact", legendary_bodies: "one more legend", land_names: "another land name", host: "a creature to wear it", discard_fodder: "a card you like to discard", sac_fodder: "something to sacrifice", tappers: "a creature to tap", graveyard_fuel: "something to bring back", creature_dies: "a creature that dies", creature_died: "a creature that dies", creature_enters: "a creature that enters", artifact_enters: "an artifact that enters", enchantment_enters: "an enchantment that enters", token_enters: "tokens", tokens_made: "tokens", life_gain: "life gain", land_enters: "an extra land", land_count: "an extra land", counters_placed: "counters", counter_threshold: "counters toward its goal", draw: "extra cards", be_tapped: "a way to tap it", leaves_graveyard: "cards that leave the graveyard", high_power: "a creature with enough power", high_toughness: "a tough creature", big_target: "a big card to put into play", discard_outlet: "a way to discard", targeted_by_you: "a spell that aims at it", spell_to_recast: "a spell to cast again", storied: "a piece of its story", modal_choice: "a modal choice", scry_or_surveil: "scry or surveil", counters_removed: "a way to lose its bad counters", creature_types: "a new creature type", mana_sink: "mana for its ability", enters_value: "an enters ability to use again", creature_to_pick_up: "a cheap creature to pick up", small_attackers: "a small attacker that is hard to block", permanents_to_graveyard: "cards in the graveyard", library_to_graveyard: "cards in the graveyard", prepared: "a way to prepare it", free_spells: "a spell to cast free", bounced_permanent: "a permanent that returns to hand", opponent_graveyard: "creatures in their graveyard", exhaust_activation: "an exhaust ability", untap_skip: "an untap", recursion_enters: "a creature that comes back" };
  const CURE = { evasion: "gives # a way past blockers", protection: "protects #", base_power: "makes # hit harder", ability_mana: "pays for the ability of #", ability_discount: "makes the ability of # cheaper", discard_fodder: "gives # a card you like to discard", sac_fodder: "gives # something to sacrifice", fill_graveyard: "fills the graveyard for #", pilot: "can drive #", station_power: "charges #", undefend: "lets # attack" };
  const listAnd = l => l.length < 2 ? l.join("") : l.length === 2 ? l.join(" and ") : l.slice(0, -1).join(", ") + ", and " + l[l.length - 1];
  // what one job is, as the rest of a sentence that starts with the card
  // a sentence in brackets has its own subject: "and Gollum gives it something to sacrifice"
  function doing(j, r) {
    const H = j.core.record, name = shortOf(H), w = j.want || {};
    if (j.invert && (j.dir === "invert" || j.dir === "feeds_me")) return j.invert === "pickup" ? "works a second time once it is back in your hand for " + name : j.invert === "sacrifice" ? (j.link && j.link.by && (j.link.by.kind === "tokens" || r && /^(?:Instant|Sorcery)/.test(r.typeLine)) || !j.link && j.tokens ? "makes tokens to sacrifice to " + name : "leaves something behind when sacrificed to " + name) : j.invert === "discard" ? "is still useful once it is discarded to " + name : j.invert === "tap" ? "can be tapped for " + name + " on the turn it arrives" : "wins back the life that " + name + " costs";
    if (j.dir === "invert_back") return j.invert === "pickup" ? "can pick up " + name + " for a second use" : j.invert === "sacrifice" ? "turns " + name + " into fuel when it is done" : j.invert === "discard" ? "gets " + name + " into the graveyard, where it still works" : j.invert === "tap" ? "taps " + name + " for value" : "spends the life that " + name + " brings";
    if (j.dir === "feeds_me") {
      if (w.kind === "opponent_life_loss") return j.planB ? "costs an opponent life for " + name + " even when every attacker is blocked" : j.id === "easy_hit" ? "lands an early hit for " + name : "costs an opponent life for " + name + " when you attack";
      if (w.kind === "slip") return slipsIn(H) ? "gets through early for " + name + " to take its place" : "gets past blockers and hits for " + name;
      if (w.kind === "subtype_bodies" && w.sub && w.sub.length) return BASIC[w.sub[0]] ? "brings " + name + " another " + w.sub[0] : "gives " + name + " one more " + w.sub[0];
      return "gives " + name + " " + (ASKS[w.kind] || "what it asks for");
    }
    if (j.dir === "fixes_me") return /^haste/.test(j.id) ? "gives " + name + " haste" : (CURE[j.id] || "helps # past its weak spot").replace("#", name);
    if (j.dir === "i_feed_it") return "(" + name + " gives it " + (w.kind === "opponent_life_loss" ? "its life loss" : w.kind === "subtype_bodies" && w.sub && w.sub.length ? "one more " + w.sub[0] : ASKS[w.kind] || "what it asks for") + ")";
    if (j.dir === "i_fix_it") return "(" + name + " covers a weak spot of it)"; if (j.dir === "co_pilot") return "runs on the same fuel as " + name;
    return j.dir === "key_to_me" || j.dir === "i_am_the_key" ? "has a rules trick with " + name : "works with " + name;
  }
  function tell(who, parts) {
    const own = parts.filter(t => t[0] !== "("), more = parts.filter(t => t[0] === "(").map(t => t.slice(1, -1)); if (!own.length) return listAnd(more.map((t, i) => i ? t : t.replace(" gives it ", " gives " + who + " ").replace(" of it", " of " + who))) + ".";
    return who + " " + listAnd(own) + (more.length ? ", and " + listAnd(more) : "") + ".";
  }
  // several jobs: one sentence that names each. One job: the Codex's own sentence about the pair
  function blurb(it, alone) {
    const J = it.jobs.filter((j, i) => i < 4 && (i === 0 || j.v >= 0.22 && !j.link || j.v >= 0.22 && !j.link.idle)), seen = {}, parts = []; J.forEach(j => { const t = doing(j, it.r), name = shortOf(j.core.record), same = t.split(name).join("#"); if (!seen[same]) { seen[same] = [t, name]; parts.push(same); } else if (seen[same].indexOf(name) < 0) seen[same].push(name); });
    parts.forEach((q, i) => { parts[i] = q.split("#").join(listAnd(seen[q].slice(1))).replace(/^\((.* and .*?) gives it /, "($1 give it "); });
    // "gives June extra cards and something to sacrifice" instead of naming June twice
    for (let i = 0; i < parts.length; i++) { const m = /^gives (.+?) ((?:an?|one|another|something|extra|life|tokens|counters|counts|cards|creatures|mana|scry|cards) ?.*)$/.exec(parts[i]); if (m) for (let k = parts.length - 1; k > i; k--) if (parts[k].indexOf("gives " + m[1] + " ") === 0 && parts[k].indexOf("gives " + m[1] + " and ") !== 0) { const rest = parts[k].slice(7 + m[1].length); parts[i] += " and " + rest; parts.splice(k, 1); } }
    const first = it.jobs[0]; if (first.why && (parts.length + (it.answer ? 1 : 0) < 2 || first.hand)) { const t = first.why(), H = first.core, name = shortOf(H.record), word = name.split(" ").pop(); return (alone && !H.pilot || !first.hand || t.indexOf(word) >= 0 || t.indexOf(name.split(" ")[0]) >= 0 ? "" : "For " + name + ": ") + t; }   // a hand-written "he" needs a name when several cards lead the deck
    if (it.answer) parts.push("removes a blocker or a threat"); return tell(shortOf(it.r), parts);
  }
  // why this engine sits beside your pins
  function pilotWhy(p, seeds) {
    const names = listAnd(seeds.map(H => shortOf(H.record))), both = p.shared.map(shortOf), lead = p.jobs.filter(j => j.v >= 0.3)[0], line = lead ? doing(lead, p.record) : "", top = line && line[0] !== "(" ? [line] : [], fed = line[0] === "(" ? line.slice(1, -1) : "", at = seeds[0].record.mv, own = p.record.mv, curve = isLand(seeds[0].record) ? "" : own < at ? ", and it comes down before " + shortOf(seeds[0].record) : own > at ? ", and it comes down after " + shortOf(seeds[0].record) : "";
    if (!both.length && fed) return "Co-Pilot for " + names + ": " + fed + curve + ".";
    return "Co-Pilot for " + names + ": it " + (both.length ? (both.length > 1 ? "lives on the same cheap cards (" + both.join(", ") + ")" : "shares " + both[0] + " with " + names) + (top.length ? " and " + top[0] : "") : top.length ? top[0] : "runs on the same fuel") + (fed ? ", and " + fed : "") + curve + ".";
  }

  function complete(o) {
    const lib = prepare(o.engine, o.pool), stop = text => ({ ok: false, problem: text }), notes = [], recOf = {}; o.records.forEach(r => { recOf[r.name] = r; });
    const pins = (o.pins || []).map((p, i) => { const r = p.record || recOf[p.name]; return { card: lib.byName[p.name], record: r, name: p.name, copies: Math.max(1, Math.round(p.copies || 1)), tier: r ? r.telemetry.ceilingTier : 0, at: i }; });
    const unknown = pins.filter(p => !p.card || !p.record); if (unknown.length) return stop(unknown.map(p => p.name).join(", ") + " is not in the card pool. Remove it and try again.");
    const out = pins.filter(p => p.card.standard === false); if (out.length) return stop(out.map(p => p.name).join(", ") + " is not legal in Standard. Remove it and try again.");
    const many = pins.filter(p => p.copies > o.match.util.copyLimit(p.record)); if (many.length) return stop("A deck holds at most 4 copies of " + many.map(p => p.name).join(", ") + ".");
    const held = r => sum(pins.filter(p => p.card.rarity === r), p => p.copies), all = o.rarity === "all";
    if (!all && (held("rare") > CAP.rare || held("mythic") > CAP.mythic)) return stop("The limit is 4 rare and 4 mythic copies. You have " + held("rare") + " rare and " + held("mythic") + " mythic.");
    const spells = pins.filter(p => !isLand(p.card)), landPins = pins.filter(p => isLand(p.card)), nSpells = sum(spells, p => p.copies), nLandPins = sum(landPins, p => p.copies);
    if (nSpells > SIZE - FEWEST_LANDS) return stop(plural(nSpells, "nonland card") + " pinned, and a deck needs at least " + FEWEST_LANDS + " lands. Remove " + (nSpells - (SIZE - FEWEST_LANDS)) + ".");
    if (nLandPins > 28) return stop(plural(nLandPins, "land") + " pinned, which leaves too little room for spells. Keep 28 or fewer.");
    const landCount = Math.max(nLandPins, Math.min(LANDS, SIZE - nSpells)), need = SIZE - landCount - nSpells, room = Math.max(0, Math.min(PARTNER_SLOTS, need - KEEP_FOR_ENGINE));

    // colors: yours plus those of the pins. With pins of one color and no choice of yours, the color that brings the best partners joins in. Without any color, openColors() chooses
    const hue = {}; String(o.colors || "").split("").forEach(x => { if (WUBRG.indexOf(x) >= 0) hue[x] = true; }); const wish = spells.map(p => needs(p.card)); wish.forEach(n => n.firm.forEach(x => { hue[x] = true; }));
    // hybrid symbols that these colors do not pay yet: both halves, as long as that makes two colors. Otherwise the fewest colors that pay for all of them
    const firm = Object.keys(hue), unpaid = [].concat.apply([], wish.map(n => n.either)).filter(l => !l.some(x => hue[x])), both = WUBRG.split("").filter(x => unpaid.some(l => l.indexOf(x) >= 0));
    if (unpaid.length) { let pick = both; if (o.colors || firm.length + both.length > 2) for (let bits = 1; bits < 1 << both.length; bits++) { const set = both.filter((x, i) => bits >> i & 1); if (set.length < pick.length && unpaid.every(l => l.some(x => set.indexOf(x) >= 0))) pick = set; } pick.forEach(x => { hue[x] = true; }); }
    // A land next to a colored pin has a say as well: Temporal Anomaly costs green mana to use, so beside a white card the deck is white and green. Colors that you chose yourself stay as they are
    const mine = Object.keys(hue).join(""), dyers = spells.some(p => p.card.colors) ? pins.map(p => dye(p, mine)).filter(t => t.pays) : [], asked = o.colors ? [] : dyers.filter(t => t.pays.split("").some(x => !hue[x])), news = WUBRG.split("").filter(x => !hue[x] && asked.some(t => t.pays.indexOf(x) >= 0)); news.forEach(x => { hue[x] = true; });
    // "Whenever another Shrine you control enters" does nothing in a deck without Shrines, however well the engine prices it. A card that lives on a subtype joins
    // only when a pin has, makes or asks for that subtype. One that lives on artifacts, enchantments or tokens joins when the list holds enough of them.
    // The same goes for what has to happen: exhaust, explore or a dilemma comes from a pin or not at all, while crimes, cheap second spells, a filled graveyard,
    // creatures with power 4 and colorless, multicolored or X spells may also come from six copies in the list.
    const own = pins.map(p => p.record), leans = {}, kindOf = name => leans[name] !== undefined ? leans[name] : (leans[name] = recOf[name] && !/Land/.test(recOf[name].typeLine) ? o.match.leansOn(recOf[name], own) : null);
    const deal = { never: name => { const g = kindOf(name); return !!g && (!!g.sub && !g.either || !!g.act && !o.match.isBroad(g)); },
      joins: (c, rows) => { const g = kindOf(c.name); return !g || !deal.never(c.name) && sum(rows.filter(x => x.card.name !== c.name && recOf[x.card.name] && o.match.isKind(g, recOf[x.card.name])), x => x.copies) >= ENOUGH; } };
    // whose partners come along? Those of the spells. When no pin has a colored mana cost, the lands speak, too
    const open = pins.length > 0 && !spells.some(p => p.card.colors), guests = open ? pins : spells;
    const traps = {}, reach = guests.length ? reachOut(o, guests, traps, open) : [], value = {}; reach.forEach(f => { value[f.name] = f.value; }); const link = {}; reach.forEach(f => { link[f.name] = f.best; });
    // a partner also has to fit with its abilities: the engine never picks a card whose ability costs a color that the deck does not have
    const payable = (f, cols) => canPay(recOf[f.name], cols), castable = (f, cols) => { const c = played(lib, lib.byName[f.name], cols); return !!c && low(c) && !isLand(c) && !traps[f.name] && c.colors.split("").every(x => cols.indexOf(x) >= 0) && payable(f, cols); };
    const choose = cols => choosePartners(reach.filter(f => payable(f, cols)), lib, cols, traps, room, spells, deal).map(x => Object.assign(x, { value: value[x.card.name] }));
    const auto = open && !o.colors ? openColors(pins, reach, choose, castable) : null; let colors = auto ? auto.cols : WUBRG.split("").filter(x => hue[x]), partners = auto ? auto.partners : choose(colors);
    if (news.length) { const who = asked.filter(t => news.some(x => t.pays.indexOf(x) >= 0)), names = who.map(t => t.name).join(", ").replace(/, ([^,]*)$/, " and $1"), halves = who.filter(t => t.half).length;
      notes.push("Added " + inWords(news) + ", because " + (who.length > 1 ? !halves ? "the abilities of " + names + " cost" : halves === who.length ? "the other halves of " + names + " cost" : names + " need" : who[0].half ? "the other half of " + who[0].name + " costs" : "an ability of " + who[0].name + " costs") + " that mana. Choose the deck colors yourself to change that."); }
    if (!auto) {
      const T = open ? pins.map(tint) : dyers.map(t => ({ name: t.name, need: t.pays })), none = WUBRG.split("").filter(x => colors.indexOf(x) < 0 && T.some(t => t.need.indexOf(x) >= 0)), who = T.filter(t => none.some(x => t.need.indexOf(x) >= 0));
      if (none.length) notes.push((who.length > 1 ? "Some of your pins need " : who[0].name + " needs ") + inWords(none) + " mana, and your colors have none.");
    }
    if (colors.length === 1 && !o.colors && !open) {
      const strength = P => sum(P, x => x.copies * x.value), mono = strength(partners); let best = null;
      WUBRG.split("").forEach(x => { if (hue[x]) return; const cols = WUBRG.split("").filter(y => y === x || hue[y]), P = choose(cols), s = strength(P); if (!best || s > best.s) best = { x: x, s: s, cols: cols, partners: P }; });
      if (best && best.s > mono * 1.04) { notes.push("Added " + NAMES[best.x] + ", the color with the best partners for your pins. Choose the deck colors yourself to change that."); colors = best.cols; partners = best.partners; }
    }
    spells.forEach(p => { p.card = played(lib, p.card, colors); });
    if (colors.length >= 4) notes.push("These pins need " + colors.length + " colors. With mostly basic lands the deck will often be short of one.");

    // ---- v2.3: the core, its Co-Pilots, and one list that serves all of them. See the part above complete() ------------------------------------------
    const pinned = {}; pins.forEach(p => { pinned[p.name] = p; }); const allowed = c => all || low(c), eng = lib.ctx, scored = c => c.score && c.scoreCtx === eng ? c.score : o.engine.scoreCard(c, eng, {});
    const field = lib.field || (lib.field = fieldOf(lib.pool, recOf)), recordOf = r => (o.full && o.full(r)) || null;
    const seat = (p, voice) => ({ name: p.name, record: p.record, tier: p.tier, voice: voice, need: parasitism(p.record), copies: p.copies });
    const loud = p => (p.tier >= 3 ? 1 : p.tier === 2 ? 0.94 : 0.84) * (0.76 + 0.06 * Math.min(4, p.copies)), voices = guests.map(loud), loudest = voices.length ? Math.max.apply(null, voices) : 1, core = guests.map((p, i) => seat(p, voices[i] / loudest));
    // Nothing speaks for a color, as beside a land for three colors: then the deck engine takes its favorite pair, as it always did
    if (!colors.length && open && !o.colors) { const D0 = o.engine.buildLedgerDeck({ pool: lib.pool.filter(c => pinned[c.name] || c.standard !== false && (allowed(c) || c.basic) && !traps[c.name] && !(auto && auto.among && c.colors.split("").some(x => auto.among.indexOf(x) < 0))), full: lib.ctx }, { intensity: "giant_killer", pairSeed: false, seed: spells.map(p => p.name) }); colors = WUBRG.split("").filter(x => (D0.colors || []).indexOf(x) >= 0); }
    // "As an additional cost, behold a Kithkin or pay {2}": such a card is cheap only in a deck with that kind, so it waits for six of them like the others
    const beholds = {}, waits = name => { if (beholds[name] === undefined) { const r = recOf[name], w = r && r.facts && r.facts.extra && r.signals.wants.find(q => q.behold && q.sub); beholds[name] = kindOf(name) || (w ? { on: "have", sub: w.sub } : null); } return beholds[name]; };
    // every nonland card these colors can cast, with abilities they can pay for
    const pool = [], elite = []; lib.pool.forEach(c0 => {
      if (pinned[c0.name] || isLand(c0) || c0.standard === false || c0.mv > 6 || !allowed(c0) && !(core.length && c0.mv <= 6)) return; const r = recOf[c0.name]; if (!r || !r.cost && c0.mv === 0) return; const c = colors.length ? played(lib, c0, colors) : c0;
      if (!c.colors.split("").every(y => colors.indexOf(y) >= 0) || !canPay(r, colors) || traps[c.name]) return; const it = { c: c, c0: c0, r: r }; if (allowed(c0)) pool.push(it); else if (r.telemetry.ceilingTier >= 2) elite.push(it);
    });
    const dyeing = colors.join(""), records = pool.concat(elite).map(q => q.r), links = {}, linkOf = H => links[H.name] || (links[H.name] = o.match.findLinks(H.record, H.pilot ? pool.map(q => q.r).concat(H.mates) : records, { colors: dyeing || undefined })); if (!dyeing) records.length = 0, pool.concat(elite).forEach(q => { if (!q.r.colors) records.push(q.r); });
    const priced = q => { const s = scored(q.c0); if (q.c.score !== s) q.c.score = s; q.q = s.q; return q; }, plain = pool.map(priced), rareOne = r => !low(r);
    // near misses. What the Codex warns about by hand and the eight traps on a pin's page never join (traps). The others cost a card most of its credit with that partner
    const silent = (A, B) => offers(A, "etb_silencer").some(s => (s.types || []).some(t => offers(B, "enters_value").some(v => (v.types || B.types).indexOf(t) >= 0) || t === "creature" && wants(B, "creature_enters").length || t === "artifact" && wants(B, "artifact_enters").length));
    const warns = (A, B) => { const f = recordOf(A) || A; return ((f.partners || {}).avoid || []).some(p => p.name === B.name); }, missing = {}, clash = (r, H) => silent(r, H.record) || silent(H.record, r) || warns(H.record, r);
    const snagged = r => core.some(H => { const e = linkOf(H).get(r.name); return !!e && e.snags.some(s => s.mine && s.tempt >= 0.55) && !e.jobs.some(j => j.s > 0.45); }), bars = r => core.some(H => clash(r, H)) || snagged(r);
    const free = { rare: all ? 99 : CAP.rare - held("rare"), mythic: all ? 99 : CAP.mythic - held("mythic") };
    elite.forEach(priced);
    // Stage 1. The chosen Co-Pilot's own page is asked, too: a card that warns about your pin there is not the one. Its set file may still have to be loaded (o.full, build() below)
    const no = {}; (o.skip || []).forEach(n => { no[n] = true; }); let pilots = []; if (core.length) for (;;) {
      const ask = { core: core, cands: plain, stars: all ? [] : elite, room: need >= 12, linkOf: linkOf, field: field, match: o.match, recOf: recOf, dye: dyeing || undefined, free: free, trace: o.traceTop, alien: r => deal.never(r.name), rare: r => !all && rareOne(r), bars: r => !!no[r.name] || bars(r) }; ask.again = r => draftPilots(Object.assign({}, ask, { again: null, only: 1, core: core.concat([Object.assign(seat({ name: r.name, record: r, tier: r.telemetry.ceilingTier, copies: 3 }, 0.8))]), bars: q => q.name === r.name || !!no[q.name] || bars(q) })); pilots = draftPilots(ask);
      const bad = pilots.filter(p => { const f = o.full ? o.full(p.record) : p.record; if (!f) { missing[p.record.set] = true; return false; } return core.some(H => warns(f, H.record)) || pilots.some(q => q !== p && warns(f, q.record)); }); if (!bad.length) break; bad.forEach(p => { no[p.name] = true; });
    }
    const seedNames = core.map(H => H.name), steep = core.length ? Math.max.apply(null, core.map(H => H.need)) : 0;
    pilots.forEach(p => { p.card = played(lib, lib.byName[p.name], colors); p.copies = Math.min(p.card.legendary ? 3 : p.card.mv >= 5 ? 2 : p.card.mv === 4 ? 3 : 4, rareOne(p.record) && !all ? free[p.record.rarity] : 4); });
    const mates = pilots.map(p => p.record).concat(core.map(H => H.record)), wide = core.concat(pilots.map(p => Object.assign(seat({ name: p.name, record: (o.full && o.full(p.record)) || p.record, tier: p.record.telemetry.ceilingTier, copies: p.copies }, PILOT_VOICE), { pilot: true, mates: mates })));

    // the engine's own deck around the core. It names the plan of the list, and its picks and sentences fill the seats that need no link to the core
    const joined = {}; partners.concat(pilots).forEach(p => { joined[p.card ? p.card.name : p.name] = p; });
    // It gets the lands, the core and the best spells by its own prices, 350 of all and 200 of the plans that the core has a part in: enough to know the plan, and it keeps even the biggest colors fast
    const laneOf = {}, known = {}; guests.map(p => p.record).concat(pilots.map(p => p.record)).forEach(r => r.telemetry.archetypeLanes.forEach(l => { laneOf[l.laneId] = true; }));
    const byPrice = plain.slice().sort((a, b) => b.q - a.q || (a.r.name < b.r.name ? -1 : 1)); byPrice.slice(0, 350).concat(byPrice.filter(q => q.r.telemetry.archetypeLanes.some(l => laneOf[l.laneId])).slice(0, 200)).forEach(q => { known[q.r.name] = true; });
    const sub = lib.pool.filter(c => pinned[c.name] || joined[c.name] || known[c.name] || c.basic || c.standard !== false && allowed(c) && isLand(c) && !traps[c.name]).map(c => colors.length ? played(lib, c, colors) : c).filter(c => !(auto && !colors.length && auto.among && c.colors.split("").some(x => auto.among.indexOf(x) < 0)));
    // the strongest pin leads. Only as many pins are handed over as fill the same number of slots, because the engine deals its own playsets
    const ranked = list => list.slice().sort((a, b) => b.tier - a.tier || b.copies - a.copies || a.at - b.at), order = ranked(spells), lead = ranked(guests)[0], seeds = []; let slots = 0;
    order.forEach(p => { const n = seedCopies(p.card); if (!seeds.length || slots + n <= nSpells) { seeds.push(p.name); slots += n; } }); pilots.forEach(p => seeds.push(p.name)); partners.slice(0, 3).forEach(p => { if (seeds.indexOf(p.card.name) < 0) seeds.push(p.card.name); });
    const opts = { seed: seeds, intensity: "giant_killer", pairSeed: false }, build = lane => o.engine.buildLedgerDeck({ pool: sub, full: lib.ctx }, Object.assign({}, opts, lane ? { cluster: { type: "archetype", key: lane } } : {})); if (colors.length) opts.colors = colors;
    // the plan is the one your pins star in, if these colors can support it; otherwise the engine's own pick
    const stars = {}; ranked(guests).forEach(p => p.record.telemetry.archetypeLanes.forEach((l, i) => { if (l.seat === "hero" || l.seat === "amplifier") stars[l.laneId] = (stars[l.laneId] || 0) + p.copies * (p.tier || 1) * (l.seat === "hero" ? 1 : 0.5) / (1 + 0.3 * i); }));
    if (!Object.keys(stars).length) pilots.forEach(p => p.record.telemetry.archetypeLanes.forEach((l, i) => { if (l.seat === "hero" || l.seat === "amplifier") stars[l.laneId] = (stars[l.laneId] || 0) + p.copies * (l.seat === "hero" ? 1 : 0.5) / (1 + 0.3 * i); }));   // lanesOfPilots: your pins star in no plan, so the Co-Pilots name it
    const lanes = Object.keys(stars).sort((a, b) => stars[b] - stars[a] || (a < b ? -1 : 1));
    // a land or a plain artifact seldom stars in a plan. Then the plans follow in which it plays a smaller part, and after them those of its partners. The partners' copies rank both
    if (open) {
      const rest = {}, seat = (p, l, i, own) => { if (stars[l.laneId] || l.laneId.indexOf("tribal:") === 0) return; const x = rest[l.laneId] = rest[l.laneId] || { own: 0, votes: 0 }; if (own) x.own = 1; else if (l.seat === "hero" || l.seat === "amplifier") x.votes += p.copies * (l.seat === "hero" ? 1 : 0.5) / (1 + 0.3 * i); };
      pins.forEach(p => p.record.telemetry.archetypeLanes.forEach((l, i) => seat(p, l, i, true))); partners.forEach(p => recOf[p.card.name].telemetry.archetypeLanes.forEach((l, i) => seat(p, l, i, false)));
      lanes.push.apply(lanes, Object.keys(rest).filter(id => rest[id].own || rest[id].votes).sort((a, b) => rest[b].own - rest[a].own || rest[b].votes - rest[a].votes || (a < b ? -1 : 1)));
    }
    let D = build(lanes[0]);
    if (lanes.length && (!D.primary || D.primary.id !== lanes[0])) { const next = lanes.find(id => D.lanes.some(l => l.id === id)); D = build(next); }

    // The engine knows that a card takes something out of the graveyard, but not what. Its sentences about that are checked with the Codex: "Reanimation target for Aftermath Analyst" is wrong, because she only returns lands
    const back = o.match.util.putsBack, what = o.match.util.bringsBack, bestPart = c => { const t = c.score.parts.slice().sort((a, b) => b.v - a.v)[0]; return t ? t.label : "a body"; }, plainReason = c => { const top = c.score.parts.slice().sort((a, b) => b.v - a.v)[0]; return (c.score.q >= 0 ? "Above-rate for its cost: " : "Fills the " + c.mv + "-mana slot: ") + (top ? top.label : "body") + " for " + c.mv + " mana."; };
    const told = d => {
      const t = String(d.blurb || ""), m = /^(Reanimation target|Fills the graveyard) for (.+?)(?:: a [\d.]+-mana body brought back|, which then brings a big creature back)/.exec(t), W = m ? recOf[m[2]] : /^Brings back the deck's biggest creatures/.test(t) ? recOf[d.card.name] : null; if (!W || !what || !what(W)) return short(t);   // an older codex_match.js, still in the browser's cache, can't answer
      if (m && m[1] === "Reanimation target") return back(W, recOf[d.card.name]) ? short(t) : plainReason(d.card);
      return back(W) ? short(t) : m ? "Fills the graveyard for " + m[2] + ", which brings back " + what(W) + "." : "Brings back " + what(W) + " from your graveyard.";
    };

    // ---- Stage 2 --------------------------------------------------------------------------------------------------------------------------------
    // how exposed is the core? A creature for three to five mana without ward, hexproof or a way back wants shields, and a core of spells, planeswalkers or enchantments wants answers
    const covered = r => has(r, "hexproof") || has(r, "indestructible") || has(r, "ward") || !!(r.facts && r.facts.ward) || r.signals.offers.some(x => x.kind === "recursion" && x.self || x.kind === "cast_elsewhere" && x.zone === "graveyard"), risk = H => (body(H.record) ? 1 : 0.2) * (H.record.mv >= 3 && H.record.mv <= 5 ? 1 : H.record.mv > 5 ? 0.75 : 0.4) * (covered(H.record) ? 0.3 : 1) * Math.min(1.25, field.removal / 0.06) * (H.pilot ? 0.7 : 1);
    const exposed = wide.length ? Math.max.apply(null, wide.map(risk)) : 0, calm = wide.length ? sum(wide, H => body(H.record) ? 0 : H.copies) / Math.max(1, sum(wide, H => H.copies)) : 0, shields = Math.round(2 + 3 * exposed), goal = Math.min(ANSWERS + 1, Math.round(ANSWERS - (steep >= 0.7 ? 1 : 0) + 2 * calm));
    const seats = need - sum(pilots, p => p.copies), rowsOf = spells.map(p => ({ card: p.card, copies: p.copies, r: p.record })).concat(pilots.map(p => ({ card: p.card, copies: p.copies, r: p.record }))), n0 = f => sum(rowsOf.filter(f), x => x.copies), spellCore = wide.some(H => H.record.signals.wants.some(w => /^(?:noncreature_spell|instant_or_sorcery)$/.test(w.kind) && w.weight >= 2)), bodyCore = wide.some(H => H.record.signals.wants.some(w => COMBAT[w.kind] && w.group || /^(?:creature_enters|creature_dies|creature_bodies|sac_fodder|host|tappers)$/.test(w.kind) || w.kind === "subtype_bodies" && w.counts && !(w.sub || []).every(s => BASIC[s])));
    const bodies0 = n0(x => x.card.types.indexOf("creature") >= 0), answer = c => !!c.score && c.score.role === "interaction", price = c => Math.min(c.score.q, 3) + (c.mv <= 2 ? 1 : c.mv >= 4 ? -0.5 : 0) - 0.3 * Math.max(0, Math.max.apply(null, WUBRG.split("").map(x => c.pips[x])) - 1);
    const chosen = {}, spoken = {}; D.deck.forEach((d, i) => { chosen[d.card.name] = 0.1; spoken[d.card.name] = d; (d.runnerUps || []).forEach(u => { if (!chosen[u.card.name]) chosen[u.card.name] = 0.04; }); });
    const capOf = {}; wide.forEach(H => H.record.signals.wants.forEach(w => { if (w.counts || w.kind === "counter_threshold" || MASS_WANTS[w.kind]) capOf[H.name + "|for." + w.kind + (w.sub ? "." + w.sub[0] : "")] = 14 + 16 * H.need; else if (w.weight >= 3) capOf[H.name + "|for." + w.kind] = 14; }));
    // Two or three cards of the core that live on one trigger are enough. From then on a card has to bring that trigger, guard the core or do another job for it
    const eaters = {}; wide.forEach(H => { if (H.tier >= 2) ((H.record.signals.squad || {}).engines || []).forEach(e => { if (e.weight >= 2 && o.match.util.wantsOf && o.match.util.wantsOf(e.id).length) eaters[e.id] = (eaters[e.id] || 0) + 1; }); }); Object.keys(eaters).forEach(id => { capOf["squad|" + id] = eaters[id] >= 2 ? 2 : 5; });
    const crowds = jobs => { const j = jobs.find(q => q.dir === "co_pilot" && eaters[q.id] >= 2); if (!j) return 0; const fuel = o.match.util.wantsOf(j.id); return jobs.some(q => q.dir === "feeds_me" && q.want && fuel.indexOf(q.want.kind) >= 0 && q.v > 0.2 || q.dir === "fixes_me" && q.v > 0.2 || q.hand) ? 0 : CROWD * (eaters[j.id] >= 3 ? 1.3 : 1); };
    const items = plain.filter(q => !joined[q.r.name] || !pilots.some(p => p.name === q.r.name)).map(q => {
      const c = q.c, r = q.r; const jobs = allJobs(r, wide, linkOf, field), x = /\{X\}/.test(r.cost), a = answer(c) && !x && !narrow(r) && !(c.score.sweepOwn > 0 && bodies0 >= 4), early = firstTurn(r) <= 2, go = body(r) && (r.bottlenecks.all || []).some(f => f.flag === "combat_damage_player_gate" || f.flag === "chump_blocked_no_evasion") ? passes(field, r, Math.max(3, Math.min(5, c.mv + 1))) : 1;
      const dilutes = steep >= 0.7 && !jobs.some(j => /\|(?:for|hand)\./.test(j.key)) && !a ? 0.12 * steep : 0, half = c === q.c0 ? 0 : 0.03;
      return { name: r.name, c: c, r: r, mv: c.mv, copies: pickCopies(c), legend: c.legendary, base: (jobs.some(j => j.hand) ? Math.max(0, 0.13 * Math.min(2.2, q.q)) : 0.13 * Math.max(-2, Math.min(2.2, q.q))) - (a ? 0.08 * Math.max(0, q.q) : 0) - 0.25 * (1 - go) - ((r.bottlenecks.all || []).some(f => f.flag === "combat_restriction") ? 0.15 : 0) + (chosen[r.name] || 0) - dilutes - half - crowds(jobs) - 0.02 * c.mv, answer: a ? Math.max(0.3, Math.min(1, 0.45 + 0.17 * price(c))) : 0, early: early, body: body(r), leans: null, hand: jobs.some(j => j.hand && pinned[j.core.name]), swift: jobs.some(j => /\|fix\.haste$/.test(j.key) || j.link && /^haste_/.test(j.link.id)), pay: jobs.map((j, i) => ({ key: j.key, v: j.v * Math.pow(GAMMA, i) * (i && c.mv <= 2 ? GLUE : 1) })), jobs: jobs, sum: packed(jobs, c.mv) };
    }).filter(it => !(/\{X\}/.test(it.r.cost) && it.sum < 0.5) && !(wide.length && (bars(it.r) || pilots.some(p => { const H = wide.find(h => h.name === p.name); return clash(it.r, H); }))) && !(it.c.legendary && it.c.mv > 5 && it.sum < 0.5));
    const top = (f, v, n) => items.filter(f).sort((a, b) => v(b) - v(a) || (a.name < b.name ? -1 : 1)).slice(0, n), few = {}; [top(it => it.sum > 0.2, it => it.sum + it.base, 110), top(it => it.answer, it => it.answer + it.base + 0.5 * it.sum, 24), top(it => true, it => it.base, 36), items.filter(it => chosen[it.name])].forEach(l => l.forEach(it => { if (few[it.name] === undefined) { it.leans = waits(it.name); few[it.name] = deal.never(it.name) ? null : it; } }));
    const kindCache = new Map(), F = fillDeck({
      items: Object.keys(few).sort().map(n => few[n]).filter(Boolean), need: seats, capOf: capOf, shields: shields, answers: goal, early: 15, bodies: spellCore && !bodyCore ? 9 : 14, fixed: rowsOf.map(x => ({ r: x.r, n: x.copies })),
      start: { early: n0(x => firstTurn(x.r) <= 2), dear: n0(x => x.card.mv >= 4), top: n0(x => x.card.mv >= 5), three: n0(x => x.card.mv === 3), bodies: bodies0, answers: sum(rowsOf, x => answer(x.card) ? x.copies : 0) },
      isKind: (g, r) => { let m = kindCache.get(g); if (!m) kindCache.set(g, m = {}); return m[r.name] === undefined ? (m[r.name] = !!o.match.isKind(g, r)) : m[r.name]; }
    });
    if (o.trace) o.trace({ pilots: pilots, core: wide, items: items, rows: F, goal: goal, shields: shields, exposed: exposed, field: field, steep: steep });
    // a Co-Pilot that waits for a kind of card, such as creatures with power 4, has to find six of them in the finished list, like every other card. Otherwise the list is made without it
    const idle = pilots.filter(p => { const g = waits(p.name); return g && sum(rowsOf.concat(F.rows.map(q => ({ r: q.it.r, copies: q.n }))).filter(q => q.r.name !== p.name && o.match.isKind(g, q.r)), q => q.copies) < ENOUGH; }); if (idle.length) return complete(Object.assign({}, o, { skip: (o.skip || []).concat(idle.map(p => p.name)) }));
    if (pilots.length) notes.push((pilots.length > 1 ? "Co-Pilots: " : "Co-Pilot: ") + listAnd(pilots.map(p => shortOf(p.record))) + "." + (!all && pilots.some(p => rareOne(p.record)) ? " No common or uncommon engine shares enough with " + (core.length > 1 ? "your pins" : shortOf(core[0].record)) + ", and your pins leave its copies free." : ""));
    else if (core.length === 1 && core[0].need >= 0.55 && need >= 12) notes.push("No Co-Pilot: " + shortOf(core[0].record) + " counts cards of one kind, and no other engine in these colors counts the same.");
    let left = F.left; const linked = it => it.jobs.length > 0 && it.jobs[0].v > 0.3, listed = F.rows.map(q => ({ card: q.it.c, copies: q.n, it: q.it, r: q.it.r })).sort((a, b) => (linked(b.it) ? 1 : 0) - (linked(a.it) ? 1 : 0) || b.it.sum - a.it.sum || (a.card.name < b.card.name ? -1 : 1));
    // the cards of this very list that work for a pin and for the Co-Pilot
    pilots.forEach(p => { p.shared = listed.filter(x => x.it.early && x.it.jobs.some(j => j.core.name === p.name && j.v > 0.2) && x.it.jobs.some(j => pinned[j.core.name] && j.v > 0.2)).slice(0, 2).map(x => x.r); });
    const onList = {}; rowsOf.concat(listed).forEach(x => { onList[x.card.name] = true; }); const plainWhy = it => { if (spoken[it.name] && !/^Next in line/.test(spoken[it.name].blurb || "") && !D.deck.some(d => !onList[d.card.name] && String(spoken[it.name].blurb).indexOf(d.card.face) >= 0)) { const d = spoken[it.name]; return !/Aura|Equipment/.test(it.r.typeLine) && /^Goes on one of your creatures/.test(d.blurb) ? "Makes your creatures better, and the deck has plenty of them." : told(d); } return it.answer ? short("Answer: " + bestPart(it.c) + " for " + it.mv + " mana.") : plainReason(it.c); };
    const helpers = listed.filter(x => linked(x.it)).map(x => ({ card: x.card, copies: x.copies, why: blurb(x.it, core.length < 2), pins: new Set(x.it.jobs.map(j => j.core.name)).size, jobs: x.it.jobs })), fill = listed.filter(x => !linked(x.it)).map(x => ({ card: x.card, copies: x.copies, why: plainWhy(x.it) }));
    const rows = spells.map(p => ({ card: p.card, copies: p.copies })).concat(pilots, helpers, fill), lands = [], spare = landCount - nLandPins + Math.max(0, left);
    if (left > 0) notes.push("The engine ran out of good cards in these colors, so " + plural(left, "extra land") + " fill the deck. Add a color to get better cards.");
    // the lands are dealt by the mana symbols in the list. Without a colored cost on your pins, the colors of their abilities count as well, and so do those of a pinned land, of the abilities of any other pin and of an Adventure or Omen half
    const mana = rows.concat((open ? pins.map(p => [p, tint(p)]) : pins.map(p => [p, dye(p, colors.join(""))]).filter(x => isLand(x[0].card) || x[1].pays)).map(x => ({ card: { pips: WUBRG.split("").reduce((a, c) => { a[c] = colors.indexOf(c) >= 0 && x[1].pays.indexOf(c) >= 0 ? 1 : 0; return a; }, {}) }, copies: x[0].copies })));
    // a core that is paid for each land gets up to eight lands that fetch another one, in the place of basic lands. They are common or uncommon, and no color loses its last four basics
    const fetches = wide.filter(H => H.tier >= 2 && H.record.signals.wants.some(w => w.kind === "land_enters" && w.weight >= 3 && !w.once)).slice(0, 1).map(H => { const L = o.match.findLinks(H.record, sub.filter(c => isLand(c) && !c.basic && low(c) && c.standard !== false && !pinned[c.name] && recOf[c.name]).map(c => recOf[c.name]), { colors: dyeing || undefined }), out = []; L.forEach((e, name) => { const j = e.jobs.find(l => l.dir === "feeds_me" && l.want.kind === "land_enters" && l.s >= 0.75 && !useMana(l.by) && !l.idle); if (j) out.push({ name: name, s: j.s, why: j.say() }); }); return out.sort((a, b) => b.s - a.s || (a.name < b.name ? -1 : 1)); })[0] || [];
    if (spare > 0) o.engine.allocateLands(mana, sub.filter(c => !pinned[c.name]), spare, all ? "balanced" : "giant_killer").lands.forEach(l => lands.push({ name: l.basic || l.card.name, copies: l.copies, basic: !!l.basic, rarity: l.card ? l.card.rarity : "common", why: short(l.why) }));
    // in a deck of two colors four of them, and they take the place of other lands that may enter tapped: no more than eight such lands in all
    const taps = () => sum(lands.filter(l => !l.basic), l => l.copies); let sent = 0; fetches.filter(f => !lands.some(l => l.name === f.name)).slice(0, 2).forEach(f => { let n = 0; for (; n < 4; n++) { const full8 = taps() + n >= 8, from = full8 ? sent + n < 4 ? lands.filter(l => !l.basic && !l.fetch).sort((a, b) => (a.rarity === "rare" ? 1 : 0) - (b.rarity === "rare" ? 1 : 0) || a.copies - b.copies || (a.name < b.name ? 1 : -1))[0] : null : lands.filter(l => l.basic && l.copies > 4).sort((a, b) => b.copies - a.copies || (a.name < b.name ? -1 : 1))[0]; if (!from) break; from.copies--; if (!from.copies) lands.splice(lands.indexOf(from), 1); } sent += n; if (n) lands.unshift({ name: f.name, copies: n, basic: false, fetch: true, rarity: lib.byName[f.name].rarity, why: short(f.why) }); });

    const row = (x, part, more) => Object.assign({ name: x.card.name, copies: x.copies, rarity: x.card.rarity, mv: x.card.mv, part: part }, more);
    const cards = spells.map(p => row(p, "pin")).concat(pilots.map(p => row(p, "partner", { why: pilotWhy(p, core), copilot: true })), helpers.map(p => row(p, "partner", { why: p.why })), fill.map(f => row(f, "engine", { why: f.why })), landPins.map(p => row(p, "pin", { land: true })),
      lands.map(l => ({ name: l.name, copies: l.copies, rarity: l.rarity, mv: 0, part: "land", land: true, basic: l.basic, why: l.why })));
    const hues = WUBRG.split("").filter(x => mana.some(r => r.card.pips[x] > 0)), about = auto ? aboutColors(auto, hues) : ""; if (about) notes.unshift(about);
    const n = r => sum(cards.filter(x => x.rarity === r && !x.basic), x => x.copies), counts = { total: sum(cards, x => x.copies), lands: sum(cards.filter(x => x.land), x => x.copies), rare: n("rare"), mythic: n("mythic") };
    counts.low = counts.total - counts.rare - counts.mythic; counts.nonland = counts.total - counts.lands;
    if (counts.total !== SIZE || !all && (counts.rare > CAP.rare || counts.mythic > CAP.mythic)) return stop("The list came out at " + counts.total + " cards with " + counts.rare + " rares and " + counts.mythic + " mythics, so it was thrown away.");
    return { ok: true, list: cards, counts: counts, colors: hues.join(""), lead: lead ? lead.name : D.hero ? D.hero.name : null, plan: D.primary ? { id: D.primary.id, title: D.primary.title } : null, plan2: D.secondary ? { id: D.secondary.id, title: D.secondary.title } : null, notes: notes, copilots: pilots.map(p => p.name), missing: Object.keys(missing).sort() };
  }

  // The page: the set files of the Co-Pilots are loaded before the list is final, because their hand-written partners and warnings stand there. load(set) gives a promise.
  // So the list never depends on which pages you opened before
  function build(o, load) {
    const full = r => { const s = (root.CODEX_SETS || {})[r.set]; return s && s[r.key] || null; }, step = left => { const R = complete(Object.assign({}, o, { full: full })); return R.ok && R.missing.length && left ? Promise.all(R.missing.map(load)).then(() => step(left - 1)) : R; };
    return Promise.resolve(step(4));
  }

  // the text MTG Arena imports. A card with a second face is listed by its front name; a Room or another split card keeps both halves.
  const arenaName = (name, backType) => name.indexOf(" // ") < 0 || /Room|Split/.test(backType || "") ? name : name.split(" // ")[0];
  const arenaText = rows => "Deck\n" + rows.filter(r => r.copies > 0).map(r => r.copies + " " + arenaName(r.name, r.backType)).join("\n") + "\n";

  const API = { VERSION: "v2.3.1-mana-flow-efficiency", math: { entry: entry, readyFrom: readyFrom, firstTurn: firstTurn, soon: soon, passes: passes, fieldOf: fieldOf, parasitism: parasitism, inversions: inversions, jobsOf: jobsOf, packed: packed, GAMMA: GAMMA }, complete: complete, build: build, prepare: prepare, arenaText: arenaText, arenaName: arenaName, SIZE: SIZE, LANDS: LANDS, CAP: CAP };
  if (typeof module !== "undefined" && module.exports) module.exports = API; else root.CodexShell = API;
})(typeof globalThis !== "undefined" ? globalThis : this);
