/* Brewer's Codex: fills a sketchpad up to a legal 60-card list.                                                          spec v2.4-payout-per-mana-clock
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
 *    v2.4: every list is also played on paper from turn 1 to turn 6 (stage, run): the average number of lands and cards by each turn, the mana spent, triggers, counters,
 *    tokens and doubled power, against the blockers, the removal and the sweepers of an average Standard deck. It is a closed formula without dice. The damage by turns 3 to 6,
 *    the turn of the win and what is still there after one removal spell count for the Co-Pilots, for the list and for the last swaps. Costs are the ones you really pay
 *    in this deck (affinity, convoke, "costs {1} less"). Three quarters of the free seats belong to cards that work with your pins, as far as there are enough of them.
 *    The result also has win, two sentences on how the list wins, and bench, five or six cards that just missed it, each with the card it would replace.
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
  // against half of all decks a removal spell for two colors does nothing at all, so the engine's price for it does not count
  const dead = r => narrow(r) && r.signals.offers.every(x => x.kind !== "removal" || /that(?:'s| is| are) (?:white|blue|black|red|green|multicolored|monocolored|colorless)\b/.test(x.what || ""));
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
    if (!used.length) return "";                                   // 40 colorless spells and no color at all
    if (!A.cols.length) return "No color has better partners for " + your + " than another, so the deck engine chose " + inWords(used) + "." + end;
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
  const HANDKEEP = 0.25;                                           // v2.4: what each copy of a hand-picked partner of your pin is worth on top, because the clock cannot see every reason why it is there
  const TEMPO = 8, DRAFT = 3.2;                                    // v2.4: what a full point of the clock is worth in a list, and in the draft of the Co-Pilots
  const SEED_FLOOR = 0.74, SEED_PRICE = 0.9;                       // v2.4: this share of the free seats works for your pin, and what each missing copy costs
  const TOP_K = 22, GLUE_CARDS = 16;                               // Co-Pilot candidates that are compared pair by pair, and the cheap helpers that say who shares fuel with whom
  const PILOT_BAR = 0.58, THIRD_BAR = 0.7, PILOT_VOICE = 0.7;                         // what a first and a second Co-Pilot must be worth
  const CHEAT = { cheat_into_play: 1, free_cast: 1 }, CHEATED = { big_target: 1, graveyard_fuel: 1, free_spells: 1 }, COMBAT = { attackers: 1, connect: 1, small_attackers: 1 }, MASS_WANTS = { subtype_bodies: 1, creature_bodies: 1, artifact_bodies: 1, legendary_bodies: 1, land_names: 1, land_count: 1, creature_types: 1 };
  const ANYTHING = { any_spell: 0.55, creature_spell: 0.6, creature_enters: 0.75, draw: 0.85, tappers: 0.6 };   // engines that nearly every cheap card feeds share nothing special with your pins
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
  const asPaid = r => r.facts && r.facts.cut && cost ? Math.min(r.mv, Math.max(1, Math.round(cost(r)))) : r.mv;   // v2.4: with affinity, convoke and the like it is the price in this deck
  function firstTurn(r) {
    let n = r.facts && r.facts.how === "cast" && r.facts.acc < r.mv && r.facts.acc > 0 ? r.facts.acc : asPaid(r); if (r.facts && r.facts.warp) n = Math.min(n, r.facts.warp);   // the first time from your hand. What stands with the offer is the price of the second cast, from exile
    r.signals.offers.forEach(x => { if (x.kind === "noncreature_spell" && x.face && x.mv > 0) n = Math.min(n, x.mv); if (x.kind === "cast_elsewhere" && /^(?:plot|foretell)$/.test(x.how) && x.mana > 0) n = Math.min(n, x.mana); if (x.kind === "impending" && x.mana) n = Math.min(n, x.mana); });
    r.signals.wants.forEach(x => { if (x.kind === "mana_sink" && x.zone === "hand" && /cycling/.test(x.called || "") && x.amount > 0) n = Math.min(n, x.amount); }); return Math.max(1, n);
  }
  // ninjutsu, sneak and web-slinging put a card into play for less, from turn 2 on, once an attacker or a tapped creature can go back to your hand
  // warp and impending are cheaper ways in as well
  function entry(r, printed) { const cheap = r.signals.offers.filter(x => x.kind === "impending" && x.mana > 0).reduce((n, x) => Math.min(n, x.mana), r.facts && r.facts.warp || (printed ? r.mv : asPaid(r))), w = r.signals.wants.find(x => x.zone === "hand" && x.window === "instant_or_combat" && x.amount > 0 && acts(r, "pick_up") || x.kind === "creature_to_pick_up" && x.mana > 0 && /cheaper cost/.test(x.effect || "")), n = w ? w.amount || w.mana : 0; return w ? Math.min(cheap, Math.max(2, n)) : cheap; }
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
  // lines and cost: what the matcher knows about payouts, and the price of a card in this deck (v2.4). Without them everything is as before
  let lines = null, cost = null;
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
    // v2.4. An amplifier: it doubles the power of an attacker that you choose, or of all of them, or gives another combat. Next to a creature that grows or is big, that doubles what the whole deck
    // has built up, as long as the damage gets past a chump blocker. A backup: bodies turn after turn off the fuel of a card that puts everything into one body, so an edict or a sweeper does not end the game
    if (lines) {
      const mine = lines(r).filter(e => !(e[4] || {}).v && e[0] !== "late"), theirs = lines(R), price = (r.facts && r.facts.warp ? Math.min(r.mv, r.facts.warp + 0.5) : cost ? cost(r) : r.mv) + (r.facts && r.facts.how === "equip" ? r.facts.equipCost || 0 : 0), fee = 0.6 + 0.4 * Math.max(0, Math.min(1, 1.35 - 0.2 * price)), grows = theirs.some(e => e[3] === "s" && /^(?:counters|x2counters|x2power|power)$/.test(e[1]) && !/^(?:etb|cast|dies|late)$/.test(e[0]) && !(e[4] || {}).v), tall = body(R) && (grows || (R.pt || [0])[0] >= 4), past = has(R, "trample") || has(R, "flying") || has(R, "menace") || offers(R, "grant").some(g => g.to === "self" && g.kw === "unblockable" && !g.gate);
      const amp = tall ? mine.find(e => (e[1] === "x2power" || e[1] === "x2counters" || e[1] === "keywords" && (e[4] || {}).k === "double strike") && e[3] !== "s" && !((e[4] || {}).f) || e[1] === "x2damage" || e[1] === "combat") : null; if (amp && !best.amplify) { const own = mine.some(e => e[1] === "keywords" && e[3] !== "s" && /^(?:trample|flying|unblockable)$/.test((e[4] || {}).k)), often1 = !/^(?:etb|cast|dies)$/.test(amp[0]) && !((amp[4] || {}).c >= 4); put({ tag: "amplify", need: "amplify", v: (often1 ? 0.84 : 0.46) * (past || own ? 1 : 0.55) * fee, dir: "amplify", id: "amplify", want: {}, planB: false, invert: "", core: H }); }
      const kinds = R.signals.wants.filter(w => w.weight >= 2 && !w.once).map(w => w.kind), bred = tall && grows ? mine.find(e => e[1] === "tokens" && !(e[4] || {}).q && kinds.indexOf(e[0]) >= 0 && !(e[4] || {}).e && (e[4] || {}).p > 0) : null; if (bred) put({ tag: "backup", need: "backup", v: 0.52 * Math.min(1.3, 0.55 + 0.2 * bred[4].p) * fee, dir: "backup", id: "backup", want: {}, planB: false, invert: "", core: H });
    }
    return Object.keys(best).map(k => Object.assign(best[k], { v: best[k].v * H.voice, key: best[k].once ? best[k].once.split("|")[0] === "squad" ? best[k].once : "|back" : H.name + "|" + best[k].need, mark: best[k].once || H.name + "|" + best[k].need }));
  }
  // jobs for the whole core, the strongest first. One need of one member is met once per card
  function allJobs(r, core, linkOf, field) {
    const best = {}; core.forEach(H => { if (H.name !== r.name) jobsOf(r, H, linkOf(H).get(r.name), field).forEach(j => { if (!best[j.mark] || best[j.mark].v < j.v) best[j.mark] = j; }); });
    return Object.keys(best).map(k => best[k]).filter(j => j.v > 0.1).sort((a, b) => b.v - a.v || (a.mark < b.mark ? -1 : 1));
  }
  const packed = (jobs, mv) => jobs.reduce((n, j, i) => n + j.v * Math.pow(GAMMA, i) * (i && mv <= 2 ? GLUE : 1), 0);

  /* ================================================================== */
  /* v2.4: THE CLOCK. WHAT DOES THIS LIST DO ON TURNS 1 TO 6?            */
  /* ================================================================== */
  // Expected values only: no dice, no simulation. Seven cards and one draw a turn, a land drop when a land is there, mana spent on what you hold, and the fuel that your cards make for each
  // other. On the other side stand as many blockers as the pool gives them, a removal spell now and then, and a sweeper once in a while. The card you build around counts as drawn: the
  // question is what the deck does with it. All of it comes from the signals, the sizes and the prices of the pool. No card and no tribe is named here.
  const TURNS = 6, LIFE = 20, LIBRARY = 53, MANY = 64, CAP_P = 20;                // one attacker never has to deal more than 20
  // the chance to hold at least k lands among the first n cards of 60, by the hypergeometric distribution
  const TAILS = {};
  function tails(lands) {
    if (TAILS[lands]) return TAILS[lands]; const T = []; for (let n = 0; n <= 32; n++) { const p = []; let q = 1; for (let i = 0; i < n; i++) q *= (SIZE - lands - i) / (SIZE - i); p.push(Math.max(0, q)); for (let k = 1; k <= 12; k++) { const was = p[k - 1]; p.push(k > n || !(SIZE - lands - n + k > 0) ? 0 : was * (n - k + 1) * (lands - k + 1) / (k * (SIZE - lands - n + k))); } const t = [1]; let sum = 0; for (let k = 0; k < 12; k++) { sum += p[k]; t.push(Math.max(0, 1 - sum)); } T.push(t); } return (TAILS[lands] = T);
  }
  const atLeast = (T, seen, k) => { if (k <= 0) return 1; const n = Math.min(31, Math.floor(seen)), f = Math.min(1, seen - n), a = Math.min(12, Math.floor(k)), g = k - a, at = q => T[n][q] * (1 - f) + T[n + 1][q] * f; return g < 1e-9 ? at(a) : at(a) * (1 - g) + at(Math.min(12, a + 1)) * g; };
  // what one line of a card gives, as a number for the loop below
  const GIVES = { counters: 1, x2counters: 2, power: 3, x2power: 4, keywords: 5, tokens: 6, draw: 7, damage: 8, mana: 9, land: 10, drop: 11, gyland: 12, life: 13, answer: 14, combat: 15, mill: 16, fill: 17, x2tokens: 18, x2more: 19, x2damage: 20, x2trig: 21, cheat: 9 };
  const KW = { trample: 1, flying: 2, menace: 3, unblockable: 4, haste: 5, hexproof: 6, indestructible: 7, "double strike": 8, protection: 6, clears_a_blocker: 9, lifelink: 10, undefend: 0 };
  // on: 0 as it is cast or enters, 1 always, 2 each turn, 3 attack, 4 hit, 5 each creature that connects, 6 now and then, 7 as it dies, 8 paid for once, 9 paid for each turn, 10 and up a fuel
  const WHEN = { etb: 0, cast: 0, always: 1, turn: 2, attack: 3, hit: 4, connect: 5, sometimes: 6, dies: 7, late: 7, pay: 8 };

  // Every reading, every line and every row has the same fields in the same order. A browser speeds up a loop over things of one shape, and run() is called about a thousand times per list
  const blank = more => Object.assign({ r: null, name: "", mv: 2, land: false, body: false, p: 0, t: 0, start: 0, crew: false, legend: false, spell: false, stays: true, late: false, brief: false, changeling: false, kw: 0, floor: 0, crewed: 0, station: 0, fade: 0, cut: null, eases: null, price: 2, lines: [], emits: {}, tok: null, mode: "", shield: 0, answers: 0, eats: 0, slow: 1 }, more);
  function Line(l, ch) { this.on = l.on; this.g = l.g; this.n = l.n; this.to = l.to; this.c = l.c; this.o = l.o; this.s = l.s; this.e = l.e; this.h = l.h; this.k = l.k; this.y = l.y; this.f = l.f; this.p = l.p; this.t = l.t; this.a = l.a; this.z = l.z; this.w = l.w; this.x = l.x; this.i = l.i; this.d = l.d; this.fuel = l.fuel; this.ch = ch; }
  function Row(A, n, first, lead, sure) { this.A = A; this.n = n; this.first = !!first; this.lead = !!lead; this.sure = sure || 0; }
  // One card, read once: its body, its lines, what it feeds, what it saves
  const KNOWN = new WeakMap();
  function reading(match, r) {
    let P = KNOWN.get(r); if (P) return P; const is = t => r.types.indexOf(t) >= 0, pt = r.ptEnters || r.pt || [0, 0], kw = r.kw || [], f = r.facts || {}, U = match.util, L = U.physOf ? U.physOf(r) : [], crew = r.sub.indexOf("Vehicle") >= 0 || r.sub.indexOf("Spacecraft") >= 0;
    P = blank({ r: r, name: r.name, mv: r.mv, land: is("land"), body: is("creature") || crew, p: r.ptVaries ? Math.max(2, +pt[0] || 0) : +pt[0] || 0, t: +pt[1] || 0, crew: crew, legend: !!r.legendary, spell: is("instant") || is("sorcery"), stays: !(is("instant") || is("sorcery")), changeling: !!r.changeling, floor: U.pipOptions ? U.pipOptions(r.cost).length : 0, cut: f.cut || null, eases: f.eases || null, price: f.warp ? (f.warp + r.mv) / 2 : f.equipCost && f.acc > r.mv ? f.acc : Math.min(entry(r, true), r.mv), eats: is("instant") || is("sorcery") ? f.extra && r.signals.offers.some(o => o.kind === "sac_outlet") ? 0.8 : 0 : 0, lines: [], emits: {} });
    const T = U.traitsOf ? U.traitsOf(r) : "", as = /B(\d+)\/(\d+)/.exec(T); const saga = /S(\d)/.exec(T); if (saga) P.fade = +saga[1] - 1; r.signals.wants.forEach(w => { if (w.kind === "tappers" && w.form === "crew") P.crewed = w.power || 1; else if (w.kind === "tappers" && w.form === "station") P.station = w.threshold || 8; });   // a Saga that is a creature is gone when its last chapter comes
    if (crew && f.equipCost) P.price = r.mv; if (T.indexOf("E") >= 0) P.brief = true; if (T.indexOf("M") >= 0) P.kw |= 1 << 3; if (as) { P.body = true; P.p = +as[1]; P.t = +as[2]; P.kw |= 1 << 6; }   // a planeswalker that fights on your turn is a planeswalker again on theirs
    if (f.extra && !P.eats) P.price += 1;                          // an extra cost with a choice, such as revealing a card or paying two more: now and then you pay
    const xs = (String(r.cost).match(/\{X\}/g) || []).length, x1 = xs > 1 ? 1 : 2; if (xs) P.price += xs * x1;   // two for X, or one if X costs double
    kw.forEach(k => { if (KW[k]) P.kw |= 1 << KW[k]; }); if (f.ward || kw.indexOf("ward") >= 0) P.kw |= 1 << 11; if (kw.indexOf("defender") >= 0) P.kw |= 1 << 12;
    r.signals.offers.forEach(o => { if (o.kind === "enters_with_counters" && o.counter === "+1/+1" && !o.maybe) P.start += typeof o.n === "number" ? o.n : xs ? x1 : 3; else if (o.kind === "enters_with_counters" && o.counter === "stun") P.late = true; });
    const flags = {}, B0 = r.bottlenecks || {}; Object.keys(B0).forEach(k => (B0[k] || []).forEach(x => { flags[x.flag] = 1; })); P.slow = (flags.enters_tapped_lag || P.late ? 0.55 : 1) * (flags.combat_restriction || flags.attack_condition ? 0.6 : 1) * (T.indexOf("H") >= 0 ? kw.indexOf("haste") >= 0 ? 0.8 : 0.55 : 1);
    const emit = (k, b, s) => { const e = P.emits[k] || (P.emits[k] = [0, 0]); e[0] += b; e[1] += s; };
    if (!P.land) { emit("any_spell", 1, 0); if (is("creature")) { emit("creature_spell", 1, 0); emit("creature_enters", 1, 0); emit("subtype_bodies", 1, 0); } else emit("noncreature_spell", 1, 0); if (P.spell) emit("instant_or_sorcery", 1, 0); if (is("artifact")) emit("artifact_enters", 1, 0); if (is("enchantment")) emit("enchantment_enters", 1, 0); }
    r.signals.offers.forEach(o => { const again = often(o.repeat) && !o.gate ? 1 : often(o.repeat) ? 0.5 : 0, cost = o.mana || o.act || 0, b = again ? 0 : 1, s = again / (1 + 0.5 * cost);
      if (o.kind === "noncreature_spell" && o.face) { emit("noncreature_spell", 0.6, 0); if (o.spell) emit("instant_or_sorcery", 0.6, 0); } else if (o.kind === "sac_outlet") { emit("creature_dies", 0.8 * b, 0.8 * s); emit("creature_died", 0.8 * b, 0.8 * s); } else if (o.kind === "discard_outlet") emit("discard_outlet", b, s); else if (o.kind === "recursion" || o.kind === "discard_fodder" && o.returns) emit("leaves_graveyard", 0.7 * b, 0.7 * s);
      else if (o.kind === "tap_outlet") emit("be_tapped", 0, 0.8 * s); else if ((o.kind === "grant" || o.kind === "pump" || o.kind === "counters") && /^target/.test(o.to || o.on || "") && P.spell) emit("targeted_by_you", 1, 0); else if (o.kind === "modal_choice") emit("modal_choice", b, s); else if (o.kind === "graveyard_fill") { emit("library_to_graveyard", b, s); emit("permanents_to_graveyard", 0.5 * b, 0.5 * s); if (o.how === "surveil") emit("scry_or_surveil", b, s); } else if (o.kind === "pick_up") emit("bounced_permanent", b, s); else if (o.kind === "removal" && !P.land) emit("creature_died", 0.5 * b, 0.5 * s); });
    if (kw.indexOf("lifelink") >= 0) emit("life_gain", 0, 0.6);
    L.forEach(e => {
      const g = GIVES[e[1]], m = e[4] || {}; if (!g || m.b || m.v || m.m && P.mode && P.mode !== m.m) return; if (m.m) P.mode = P.mode || m.m;   // the far side of a card that first has to turn over does not count, nor a later level of a Class, and of two modes only the first
      if (e[0] === "late" && !(e[1] === "land" && r.mv <= 2)) return; const on = e[0] === "use" ? m.u ? 8 : 9 : WHEN[e[0]] !== undefined ? WHEN[e[0]] : 10, one = on === 0 || on === 8 || on === 7, n = e[2] * (m.g ? 0.5 : 1) * (m.r ? 0.35 : 1) * (m.j || 1) * (m.l ? 1 / (1 + m.l) : is("planeswalker") && on === 2 ? 0.75 : 1), s = one ? 0 : (on >= 10 ? 0.6 : on === 6 ? 0.4 : on === 5 ? 1 : on === 3 || on === 4 ? 0.6 : 1) / (1 + 0.5 * (m.c || 0)), b = on === 7 ? 0.4 : one ? 1 / (1 + 0.3 * (m.c || 0)) : 0;
      const line = new Line({ on: on, fuel: on === 10 ? e[0] : "", g: g, n: n, to: e[3] || "", c: m.c || 0, o: m.o ? 1 : 0, s: m.s || 0, e: m.e ? 1 : 0, h: m.h ? 1 : 0, k: 0, y: m.y || null, f: m.f || null, p: m.p || 0, t: m.t || 0, a: m.a ? 1 : 0, z: m.z ? 1 : 0, w: m.w || "", x: m.x || 0, i: m.i ? 1 : 0, d: m.d || 0 }, -1); if (crew && f.equipCost && on === 1 && line.to === "a") line.c = f.equipCost;   // a Vehicle that is also an Equipment: the body costs its price, the bonus one equip on top
      if (g === 5) line.k = KW[m.k] || 0; if (g === 6) { line.k = 0; (m.k || []).forEach(k => { if (KW[k]) line.k |= 1 << KW[k]; }); emit("creature_enters", n * b, n * s); emit("token_enters", n * b, n * s); emit("tokens_made", n * b, n * s); emit("subtype_bodies", n * b, n * s); if (!P.tok || line.p > P.tok.p) P.tok = { p: line.p, t: line.t, kw: line.k, hasty: line.a, safe: line.z }; }
      if (g === 1) emit("counters_placed", b, s); if (g === 7) emit("draw", n * b, n * s); if (g === 13) emit("life_gain", b, s); if (g === 8) emit("opponent_life_loss", b, s); if (g === 14) { const v = n * (b + 1.6 * s); P.answers = Math.max(P.answers, v) + 0.25 * Math.min(P.answers, v); }
      if (g === 5 && (line.k === 6 || line.k === 7) && on === 0 && line.to !== "s" && P.spell) P.shield = Math.max(P.shield, line.k === 6 ? 1 : 0.8); if (g === 5 && (line.k === 6 || line.k === 7) && on !== 0 && line.to !== "s") P.shield = Math.max(P.shield, 0.6);
      if (!(P.spell && on !== 0 && e[0] !== "pay")) P.lines.push(line);
    });
    r.signals.offers.forEach(o => { if (o.kind === "flicker" && P.spell && o.own !== false) P.shield = Math.max(P.shield, 0.6); });
    KNOWN.set(r, P); return P;
  }
  // An actor is a reading in the setting of this deck: its lines and what it feeds point at numbered fuels. A fuel is a kind of event (a land enters, a creature dies). A card of the core with
  // a narrower taste ("another creature with power 2 or less") gets a fuel of its own, which only the cards feed that the matcher links to that line
  function stage() {
    const ids = {}, names = [], id = k => ids[k] === undefined ? (ids[k] = names.push(k) - 1) : ids[k]; id("land_enters");
    return { ids: ids, names: names, id: id,
      actor: function (P, own) {                                   // own: the core card itself, with the test that says whether a card feeds one of its wants
        const lines = P.lines.map(l => { if (l.on < 10) return l; const q = new Line(l, id(own && l.fuel !== "land_enters" ? own + "|" + l.fuel : l.fuel)); if (!own && l.i) q.n *= 0.4; return q; });   // "whenever a legendary creature enters": outside of the core nobody checks which ones are
        return { P: P, lines: lines, feeds: null, live: lines.filter(l => l.on !== 0), hello: lines.filter(l => l.on === 0 || l.on === 8 || l.on === 7), later: lines.some(l => l.d > 0), trick: P.spell && !P.shield && lines.length > 0 && lines.every(l => (l.g === 3 || l.g === 4 || l.g === 5) && l.e || l.g === 7 || l.g === 13), guard: P.spell && P.shield > 0 };
      },
      // what a card feeds, for the fuels that the lines in this deck ask for. asks: { fuel id: { want, link } }
      feeds: function (A, linked) { const out = []; names.forEach((k, ch) => { const cut = k.indexOf("|"), kind = cut < 0 ? k : k.slice(cut + 1), e = A.P.emits[kind]; if (!e || !(e[0] || e[1])) return; const q = cut < 0 ? 1 : linked(k.slice(0, cut), kind); if (q) out.push([ch, e[0] * q, e[1] * q]); }); A.feeds = out; return A; } };
  }
  const F64 = n => new Float64Array(n), M = F64(MANY), C = F64(MANY), K = F64(MANY), D = F64(MANY), GOT = F64(MANY), NEW = F64(MANY), COST = F64(MANY), WANT = F64(MANY), SEEN = F64(MANY), TICK = F64(MANY), PART = F64(MANY), UP = F64(MANY), TWICE = F64(MANY), SPENT = F64(MANY), FUEL = F64(96), DBL = F64(96), TK = F64(16), TA = F64(16), AP = F64(2 * MANY), AN = F64(2 * MANY), AK = new Int32Array(2 * MANY), AI = new Int32Array(2 * MANY), CUM = F64(TURNS + 1), HIT = F64(TURNS + 1), LIB = F64(TURNS + 1), CAMEAT = F64(MANY * (TURNS + 1)), CHARGE = F64(MANY);   // CAMEAT: how many copies came down on which turn
  const OLDK = F64(MANY), QK = F64(MANY), GONE = F64(MANY), bit = (k, b) => (k >> b) & 1;
  // the list as rows { A, n, sure }: sure is the least chance that a copy is there on its turn (the seed counts as drawn). env: lands, fetch lands, shares of the basic land types, and the other side
  function run(rows, env, tell) {
    const R = rows.length, T = env.tail, fetchShare = env.fetch / env.lands; let cum = 0, draws = 0, drops = 0, ramp = 0, before = 0, kills = 0, once = 0, debt = 0, shieldUsed = 0, milled = 0, loops = 0, carry = 0, gone = 0, saved = 0, lost = 0, life = 0, theirs = 0, fallsAll = 0, spentAll = 0, manaAll = 0;
    const savers = []; for (let i = 0; i < R; i++) { M[i] = C[i] = K[i] = D[i] = GOT[i] = TICK[i] = PART[i] = SPENT[i] = OLDK[i] = CHARGE[i] = 0; if (rows[i].A.P.eases) savers.push(i); }
    let topShare = 0, wide = 0, spells = 0, fallen = 0;
    for (let t = 1; t <= TURNS; t++) {
      const seen = Math.min(29, 6.5 + t + draws); let extra = 0, gy = 0, rocks = 0, lord = 0, lordT = 0, x2dmg = 0, x2burn = 0, x2tok = 0, x2more = 0, bodies = 0, toks = 0, core0 = 0; TK.fill(0); TA.fill(0); FUEL.fill(0, 0, env.fuels); DBL.fill(0, 0, env.fuels);
      // ---- what already stands. A creature that is a Saga leaves with its last chapter
      for (let i = 0; i < R; i++) {
        const A = rows[i].A, L = A.live; if (A.P.fade && t > A.P.fade && M[i] > 0) { const y = Math.max(0, M[i] - CAMEAT[i * 7 + t - A.P.fade]); C[i] *= y / M[i]; M[i] = y; }
        const m = M[i]; UP[i] = TWICE[i] = QK[i] = GONE[i] = 0; if (A.P.body && !A.P.crew) bodies += m; bodies += K[i]; toks += K[i]; if (rows[i].first) core0 += K[i] + (A.P.body ? m : 0); if (m < 0.01) continue; const q = Math.min(1.6, m), land0 = before + ramp;
        for (let j = 0; j < L.length; j++) { const l = L[j]; if (l.on !== 1 && l.on !== 2 && l.on !== 9 || l.x && land0 + 1 < l.x) continue; const g = l.g;
          if (g === 11) extra += Math.min(1, m) * l.n; else if (g === 12) gy += m; else if (g === 9) rocks += (A.P.legend ? Math.min(1, m) : m) * l.n; else if (l.on !== 1) continue;
          else if (g === 3) { const n = l.y ? l.n * countOn(env, l.y, bodies, before + ramp) : l.n; if (l.to === "t") lord += q * n * (l.f ? kinShare(rows, l.f) : 1); else if (l.to === "s") UP[i] += n; else lordT += Math.min(1, m) * n * (l.c ? 0.4 : 1); }
          else if (g === 5 && l.to === "t" && l.k) TK[l.k] = 1 - (1 - TK[l.k]) * (1 - Math.min(1, m) * (l.f ? kinShare(rows, l.f) : 1)); else if (g === 5 && l.to === "a" && l.k) TA[l.k] = Math.max(TA[l.k], (l.c ? 0.4 : 0.9) * Math.min(1, m)); else if (g === 20) { if (l.w) x2burn += Math.min(1, m); else x2dmg += Math.min(1, m); } else if (g === 18) x2tok += Math.min(1, m); else if (g === 19) x2more += Math.min(1, m) * (l.n - 1); else if (g === 21) { const e = env.ids[l.w]; if (e !== undefined) DBL[e] += Math.min(1, m); } }
      }
      // ---- lands. Drops from the hand stop when the hand has no more lands; a land that can be played from the graveyard does not come from the hand. carry: lands that came with an attack
      // or a trigger after the payoffs of the turn before
      drops += extra; const allowed = t + drops, whole = Math.floor(allowed); let base = 0; for (let k = 1; k <= whole && k <= 12; k++) base += atLeast(T, seen + 0.8, k); base += (allowed - whole) * atLeast(T, seen + 0.8, Math.min(12, whole + 1)); const fresh = Math.max(0, base - before); before = Math.max(before, base);
      let falls = fresh * (1 + fetchShare) + carry, again = 0; carry = 0; if (gy > 0.01) { const g = Math.min(1, gy), found = 1 - Math.pow(1 - (env.fetch + 0.35 * milled * env.lands / SIZE) / SIZE, seen), turn = (1 + Math.min(2, extra)); again = g * Math.max(0, turn * found - fresh * 0.4); falls = falls + again * (1 + (env.fetch > 0 ? 1 : 0)); ramp += again; loops += again; }
      const lands = before + ramp, mana = Math.max(0, lands - 0.4 * fetchShare * fresh + rocks + once - debt); once = 0; debt = 0; manaAll += mana;
      // ---- casting. The core first, then everything else by the mana that is left
      let need0 = 0, need1 = 0; for (let i = 0; i < R; i++) {
        const row = rows[i], P = row.A.P; NEW[i] = 0; let c = P.price; if (P.cut) c = priceNow(env, P, rows, t, bodies, lands, spells);
        for (let j = 0; j < savers.length; j++) { const s = savers[j], m = M[s]; if (m > 0.01 && s !== i) { const n = savesOn(rows[s].A.P, P); if (n) c = Math.max(P.floor || 0, c - n * Math.min(1, m)); } }
        COST[i] = c; let have = row.n * seen / SIZE; if (row.sure && t >= Math.floor(c)) have = Math.max(have, row.sure); if (P.legend) have = Math.min(have, 1.15); SEEN[i] = have; if (row.A.guard || row.A.trick && core0 < 0.6 && bodies < 1.5) { WANT[i] = 0; continue; }
        const short = c - (rocks + ramp); WANT[i] = c > t + drops + rocks + ramp + 0.25 ? 0 : Math.max(0, have - GOT[i]) * atLeast(T, seen + 0.8, Math.max(0, short)); if (row.first) need0 += WANT[i] * c; else need1 += WANT[i] * c;
      }
      const purse = 0.92 * mana, f0 = need0 > purse ? purse / need0 : 1, left0 = Math.max(0, purse - f0 * need0), f1 = need1 > left0 ? left0 / need1 : 1; let spare = left0 - f1 * need1 + 0.04 * mana; let plus = 0, plusT = 0, burst = 1, feed0 = 0, cards = 0, straight = 0, trickUp = 0, cast = 0;
      for (let i = 0; i < R; i++) { const row = rows[i], P = row.A.P, x = NEW[i] = CAMEAT[i * 7 + t] = WANT[i] * (row.first ? f0 : f1); if (x < 1e-4 && !row.A.later) continue; GOT[i] += x; SPENT[i] += x * COST[i]; spentAll += x * COST[i]; cast += x; if (P.start) C[i] += x * P.start * (1 + x2more); if (P.answers && P.spell) kills += x * Math.min(1.5, P.answers); if (P.eats) feed0 += x * P.eats;
        const H = row.A.hello; for (let j = 0; j < H.length; j++) { const l = H[j], part = l.f && l.to === "t" ? kinShare(rows, l.f) : 1; let q = x * part; if (l.d) q = t > l.d ? 0.95 * CAMEAT[i * 7 + t - l.d] * part : 0; else if (l.on === 7) q = 0.35 * x; else if (l.on === 8) { q = l.c > spare ? 0 : Math.min(x, l.c ? spare / l.c : x); spare -= q * l.c; } if (q < 1e-4) continue; const n = q * l.n;
          switch (l.g) { case 1: if (l.to === "s") C[i] += n * (1 + x2more); else if (l.to === "t") plusT += n; else plus += n * (1 + x2more); break; case 3: if (l.to === "t") lord += n * 0.8; else trickUp += n; break; case 4: burst *= 1 + Math.min(1, q); break; case 5: if (l.k && l.to !== "s") { const Z = l.to === "t" ? TK : TA; Z[l.k] = 1 - (1 - Z[l.k]) * (1 - Math.min(1, q)); } break; case 6: { const y = n * (1 + x2tok); K[i] += y; D[i] += y * l.p; if (l.a) QK[i] += y; if (l.e) GONE[i] += y; break; } case 7: cards += n; break; case 8: straight += n; break; case 9: once += n; break; case 10: if (l.h) { drops += n; } else { ramp += n; falls += n; } break; case 11: drops += n; break; case 13: life += n; break; case 14: if (!P.spell) kills += n; break; case 16: gone += n; break; case 17: milled += n; break; } }
      }
      spells += cast; for (let i = 0; i < R; i++) if (rows[i].A.P.stays) M[i] += NEW[i];
      // a creature that a spell takes as its price: the smallest one goes
      while (feed0 > 0.02) { let at = -1, v = 99; for (let i = 0; i < 2 * R; i++) { const tok = i >= R, r = tok ? i - R : i; if (!tok && (!rows[r].A.P.body || rows[r].lead)) continue; const all = tok ? K[r] : M[r]; if (all < 0.05) continue; const p = tok ? D[r] / all : rows[r].A.P.p + C[r] / all + (rows[r].first ? 3 : 0.5); if (p < v) { v = p; at = i; } } if (at < 0) break; const tok = at >= R, r = tok ? at - R : at, x = Math.min(feed0, tok ? K[r] : M[r]); if (tok) { D[r] *= 1 - x / K[r]; K[r] -= x; } else { C[r] *= 1 - x / M[r]; M[r] -= x; } feed0 -= x; }
      // ---- the fuel of this turn: what was cast now, and what the cards in play bring each turn
      FUEL[0] = falls; fallsAll += falls; for (let i = 0; i < R; i++) { const f = rows[i].A.feeds, x = NEW[i], m = Math.min(1.5, Math.max(0, M[i] - NEW[i])); if (!f || x < 1e-4 && m < 0.01) continue; for (let j = 0; j < f.length; j++) { const e = f[j]; if (e[0] === 0) FUEL[0] += 0; else FUEL[e[0]] += x * e[1] + m * e[2]; } } for (let i = 0; i < env.fuels; i++) if (DBL[i] > 0) FUEL[i] *= 1 + Math.min(1, DBL[i]);
      // ---- the payoffs. A card that came down this turn has missed most of it
      for (let i = 0; i < R; i++) {
        const row = rows[i], A = row.A, L = A.live, m = Math.max(0, M[i] - NEW[i]) + (COST[i] < t ? 0.35 : 0.12) * (A.P.stays ? NEW[i] : 0); if (m < 0.01) continue;
        for (let j = 0; j < L.length; j++) { const l = L[j]; if (l.on < 2 || l.on === 3 || l.on === 4 || l.on === 5 || l.on === 7 || l.on === 8) continue;
          let e = l.on >= 10 ? FUEL[l.ch] : l.on === 6 ? 0.4 : 1; if (l.on === 9 && l.c) { e = Math.min(l.o ? 1 : 3, spare / l.c / Math.max(1, m)); spare -= e * l.c * Math.min(1, m); } else if (l.o) e = Math.min(1, e); if (l.c && l.on !== 9) { e = Math.min(e, spare / l.c / Math.max(0.5, m)); spare -= e * l.c * m; } if (l.x) e *= t + ramp + drops < l.x ? 0 : atLeast(T, seen + 0.8, Math.max(0, l.x - ramp)); if (e < 1e-4) continue;
          if (l.s) { if (j === 0 || L[j - 1].s !== l.s) TICK[i] += e; e *= Math.max(0, Math.min(1, (TICK[i] - l.s + 1) / 1.5)); if (e < 1e-4) continue; }
          if (l.f && l.to === "t") e *= kinShare(rows, l.f); const w = (A.P.legend ? Math.min(1, m) : m), n = w * e * l.n;
          switch (l.g) {
            case 1: if (l.to === "s") C[i] += n * (1 + x2more); else if (l.to === "t") plusT += n; else plus += n * (1 + x2more); break;
            case 2: if (l.to === "s") { const old = Math.max(0, M[i] - NEW[i]) / Math.max(0.01, M[i]); C[i] = C[i] * (old * Math.pow(2, e) + (1 - old) * Math.pow(2, 0.25 * e)); } else { const f = Math.pow(2, Math.min(1, w) * Math.min(1.5, e)); for (let q = 0; q < R; q++) C[q] *= f; } break;
            case 3: if (l.to === "s") UP[i] += e * l.n; else if (l.to === "t") lord += n; else trickUp += n; break; case 4: if (l.to === "s") TWICE[i] += e; else burst *= 1 + Math.min(1, w) * (Math.pow(2, Math.min(3, e)) - 1); break;
            case 5: if (l.k && l.to === "t") TK[l.k] = 1 - (1 - TK[l.k]) * (1 - Math.min(1, w * e)); else if (l.k && l.to === "a") TA[l.k] = Math.max(TA[l.k], 0.9 * Math.min(1, w * e)); break;
            case 6: { const y = (l.w ? Math.min(12, w + K[i]) * e * l.n : n) * (1 + x2tok); K[i] += y; D[i] += y * l.p; if (l.a) QK[i] += y; if (l.e) GONE[i] += y; break; }
            case 7: cards += n; break; case 8: straight += n; break; case 9: if (l.on >= 10) once += n; break; case 10: if (l.h) drops += n; else { ramp += n; carry += n; } break; case 13: life += n; break; case 14: kills += n; break; case 16: gone += n; break; case 17: milled += n; break;
          } }
      }
      // ---- the attack. Every kind of attacker with its average power, the strongest first. Creatures that came this turn cannot attack yet, so they crew and station first: a Vehicle needs that
      // power each turn, a Spacecraft fills up over the turns. What they cannot give the smallest attackers have to
      let idle = 0, crews = 0; for (let i = 0; i < R; i++) { const P = rows[i].A.P; if (P.body && !P.crew && !bit(P.kw, 5)) idle += NEW[i] * (P.p + P.start); const y = K[i] - OLDK[i] - QK[i]; if (y > 0.01 && P.tok) idle += y * P.tok.p; if (P.crewed) crews += Math.max(0, M[i] - NEW[i]) * P.crewed; }
      let press = Math.max(0, crews - idle); idle = Math.max(0, idle - crews); for (let i = 0; i < R; i++) { const P = rows[i].A.P; if (P.station && M[i] > 0.01) { TICK[i] += idle / Math.max(1, M[i]); CHARGE[i] = Math.max(0, Math.min(1, (TICK[i] - P.station + 2) / 3)); idle *= 0.3; } }
      let k = 0, best = -1, bestV = 0, came = 0; for (let i = 0; i < R; i++) came += (rows[i].A.P.body ? NEW[i] : 0) + Math.max(0, K[i] - OLDK[i] - QK[i]); const hasteT = Math.max(TK[5], TA[5] / Math.max(1, came)), trampT = TK[1], flyT = TK[2], menT = TK[3], unbT = TK[4], dblT = TK[8];
      for (let i = 0; i < 2 * R; i++) {
        const tok = i >= R, r = tok ? i - R : i, row = rows[r], P = row.A.P; if (!tok && !P.body) continue; const all = tok ? K[r] : M[r]; if (all < 0.02) continue; const kw = tok ? (P.tok || 0).kw || 0 : P.kw; if (bit(kw, 12)) continue;
        const ready = tok ? OLDK[r] + (bit(kw, 5) ? all : QK[r]) + hasteT * Math.max(0, all - OLDK[r] - QK[r]) : Math.max(0, all - NEW[r]) + (bit(kw, 5) ? NEW[r] : NEW[r] * hasteT); let n = Math.min(all, ready); if (!tok) n *= P.slow * (P.station ? CHARGE[r] : 1); if (n < 0.02) continue;
        const up = tok ? 0 : UP[r], p = Math.min(CAP_P, Math.max(0, (tok ? D[r] / all : P.p + C[r] / all) + up + lord) * (tok ? 1 : Math.pow(2, Math.min(3, TWICE[r])))); if (p <= 0) continue; AI[k] = i; AN[k] = n; AP[k] = p; AK[k] = kw; const v = Math.min(1, n + 0.15) * (p + 1) * (bit(kw, 1) || bit(kw, 4) || trampT > 0.5 || TA[1] > 0.5 ? 1.5 : bit(kw, 2) || bit(kw, 3) ? 1.35 : 1); if (v > bestV) { bestV = v; best = k; } k++;
      }
      // counters and pumps that go where you want them, and the power that doubles there
      if (best >= 0) { const i = AI[best], n = Math.max(0.35, AN[best]), put = plus + plusT; if (put > 0) { if (i < R) C[i] += plus + plusT * Math.min(1, M[i]); else D[i - R] += plus; AP[best] += (plus + plusT) / Math.max(1, n); } if (plusT > 0) for (let q = 0; q < R; q++) if (q !== i) { C[q] += plusT * Math.min(1.5, M[q]); D[q] += plusT * K[q]; } AP[best] = Math.min(CAP_P, (AP[best] + (trickUp + lordT) / Math.max(1, AN[best])) * (1 + (Math.min(12, burst) - 1) / Math.max(1, AN[best]))); }
      for (let a = 1; a < k; a++) { const n = AN[a], p = AP[a], w = AK[a], i = AI[a]; let b = a - 1; while (b >= 0 && AP[b] < p) { AN[b + 1] = AN[b]; AP[b + 1] = AP[b]; AK[b + 1] = AK[b]; AI[b + 1] = AI[b]; b--; } AN[b + 1] = n; AP[b + 1] = p; AK[b + 1] = w; AI[b + 1] = i; }
      if (press > 0.01) { let ride = 0; for (let a = 0; a < k; a++) if (AI[a] < R && rows[AI[a]].A.P.crewed) ride = Math.max(ride, AP[a]); for (let a = k - 1; a >= 0 && press > 0.01; a--) { if (AI[a] < R && rows[AI[a]].A.P.crew || AP[a] > ride) continue; const x = Math.min(AN[a], press / Math.max(1, AP[a])); AN[a] -= x; press -= x * Math.max(1, AP[a]); } if (press > 0.01) for (let a = 0; a < k; a++) if (AI[a] < R && rows[AI[a]].A.P.crewed) AN[a] *= Math.max(0, 1 - press / Math.max(0.01, crews)); }
      const stand = Math.max(0.2, env.block[t] - 0.8 * kills - 0.9 * fallen - 0.5 * Math.max(TK[9], TA[9])); let wall = stand, dmg = 0, connect = 0, tall = 0, count = 0;
      for (let a = 0; a < k; a++) {
        const n = AN[a], p = AP[a], w = AK[a], i = AI[a], r = i < R ? i : i - R; if (n < 1e-6) continue; const z = a ? 0 : Math.min(1, 1 / n), free = Math.max(bit(w, 4), unbT, z * TA[4]), fly = Math.max(bit(w, 2), flyT, z * TA[2]), men = Math.max(bit(w, 3), menT, z * TA[3]), tr = Math.max(bit(w, 1), trampT, z * TA[1]), two = 1 + Math.max(bit(w, 8), dblT, z * TA[8]);   // z: what goes to one creature goes to the strongest
        const can = (1 - free) * (1 - fly * (1 - env.air)) * (1 - 0.55 * men), stopped = Math.min(n, wall * can); wall = Math.max(0, wall - stopped); fallen += stopped * (p >= env.tough[t] ? 1 : 0.4 * p / env.tough[t]);   // a bigger attacker gets through or takes the blocker with it, so their side runs out of blockers
        const got = (n * p - stopped * (tr * Math.min(p, env.tough[t]) + (1 - tr) * p)) * two; dmg += got; connect += n - stopped * (1 - tr); PART[r] += got; const single = got / Math.max(1, n); if (single > tall) tall = single; count += n;
        // attack and hit triggers
        const L = i < R ? rows[r].A.live : null; if (L) for (let j = 0; j < L.length; j++) { const l = L[j]; if (l.on !== 3 && l.on !== 4) continue; const e = l.on === 3 ? n : (n - stopped * (1 - tr)); if (e > 0.01) reward(l, e, r); }
      }
      function reward(l, e, r) { if (l.f && l.to === "t") e *= kinShare(rows, l.f); const cost = l.c ? Math.min(1, spare / l.c) : 1; if (l.c) spare -= cost * l.c * e; const n = e * l.n * cost; switch (l.g) { case 1: if (l.to === "s") C[r] += n; else if (l.to === "t") { for (let q = 0; q < R; q++) C[q] += n * Math.min(1.5, M[q]); } else C[r] += n; break; case 2: C[r] *= Math.pow(2, Math.min(1, e)); break; case 3: dmg += 0.6 * n * (l.to === "t" ? count : 1); PART[r] += 0.6 * n; break; case 4: dmg += 0.5 * tall * Math.min(1, e); break; case 6: K[r] += n; D[r] += n * l.p; break; case 7: cards += n; break; case 8: straight += n; PART[r] += n; break; case 9: once += 0.6 * n; break; case 10: ramp += n; carry += n; break; case 13: life += n; break; case 14: kills += 0.8 * n; break; case 15: dmg += 0.8 * dmg * Math.min(1, e); break; case 16: gone += n; break; } }
      for (let i = 0; i < R; i++) { const L = rows[i].A.live, m = Math.min(1.5, M[i]); if (m < 0.01) continue; for (let j = 0; j < L.length; j++) { const l = L[j]; if (l.on === 5) reward(l, connect * Math.min(1, m), i); else if ((l.on === 3) && !rows[i].A.P.body && count > 0.3) reward(l, Math.min(1, m), i); } }
      dmg = Math.min(60, dmg * (1 + Math.min(1, x2dmg))); straight *= 1 + Math.min(1, x2dmg + x2burn); cum += dmg + straight; HIT[t] = dmg; CUM[t] = cum; LIB[t] = gone; if (t <= 5) { topShare += tall; wide += dmg; } draws += cards; if (tell) tell.turns.push({ dmg: dmg, straight: straight, falls: falls, mana: mana, count: count, tall: tall, draws: draws, kills: kills });
      theirs += Math.max(0, env.race[t] * (1 - Math.min(0.85, 0.3 * kills + 0.07 * bodies)));
      // ---- their turn: a removal spell for the biggest threat, unless you can answer it, and now and then a sweeper
      let aim = env.remove[t]; if (aim > 0) {
        let held = -shieldUsed, price = 0; for (let i = 0; i < R; i++) if (rows[i].A.P.shield) { const P = rows[i].A.P; held += (rows[i].A.guard ? SEEN[i] : Math.min(1, M[i])) * P.shield; price += P.price; }
        for (let turn = 0; turn < 3 && aim > 0.01; turn++) {
          let at = -1, v = 0; for (let i = 0; i < 2 * R; i++) { const tok = i >= R, r = tok ? i - R : i, P = rows[r].A.P; if (!tok && !P.body) continue; const all = tok ? K[r] : M[r]; if (all < 0.05 || row1(tok, P)) continue; const p = tok ? D[r] / all : P.p + C[r] / all + UP[r] + (P.lines.length && rows[r].first ? 3 : P.lines.length ? 1.2 : 0), hex = bit(tok ? (P.tok || 0).kw || 0 : P.kw, 6) || bit(tok ? 0 : P.kw, 11) * 0.6, q = p * (1 - 0.85 * hex) * Math.min(1, all + 0.3); if (q > v) { v = q; at = i; } } if (at < 0) break;
          const tok = at >= R, r = tok ? at - R : at, all = tok ? K[r] : M[r], x = Math.min(aim, all), stop = Math.min(x, Math.max(0, held) * 0.8); if (stop > 0) { shieldUsed += stop; held -= stop; debt += stop * 1.3; saved += stop * (tok ? D[r] / all : rows[r].A.P.p + C[r] / all); } const y = x - stop; if (y > 0) { if (tok) { lost += y * D[r] / all; D[r] -= y * D[r] / all; K[r] -= y; } else { lost += y * (rows[r].A.P.p + C[r] / all); C[r] -= y * C[r] / all; M[r] -= y; } } aim -= x;
        }
      }
      const w = env.sweep[t]; if (w > 0) for (let i = 0; i < R; i++) { const P = rows[i].A.P, a = 1 - w * (bit(P.kw, 7) ? 0 : 1), b = 1 - w * (P.tok && (bit(P.tok.kw, 7) || P.tok.safe) ? 0 : 1); if (P.body && !P.crew) { M[i] *= a; C[i] *= a; } K[i] *= b; D[i] *= b; }
      for (let i = 0; i < R; i++) { if (rows[i].A.P.brief) M[i] = C[i] = 0; if (GONE[i] > 0 && K[i] > 0) { const g = Math.min(K[i], GONE[i]); D[i] *= 1 - g / K[i]; K[i] -= g; } OLDK[i] = K[i]; }
    }
    const hits = over(CUM, false), empty = gone > 0 ? over(LIB, true) : 99, kill = Math.min(hits, empty), go = t => Math.min(1, Math.max(CUM[t] / LIFE, LIB[t] / (LIBRARY - t))), speed = 0.18 * go(3) + 0.3 * go(4) + 0.32 * go(5) + 0.2 * go(6) + 0.02 * Math.max(0, 10 - kill), stand = Math.max(0, Math.min(1, (LIFE + Math.min(8, life) - theirs) / LIFE)); if (tell) Object.assign(tell, { kill: kill, mills: empty < hits, mill: Array.from(LIB).slice(1), cum: Array.from(CUM).slice(1), falls: fallsAll, draws: draws, loops: loops, saved: saved, lost: lost, tall: wide > 0 ? topShare / wide : 0, parts: rows.map((q, i) => PART[i]), spent: spentAll, mana: manaAll, stand: stand, kills: kills });
    return speed + 0.12 * stand + 0.01 * Math.min(8, draws);   // cards in hand win the turns after the sixth, which this clock does not see
  }
  // the turn on which 20 damage are through, or on which their library is empty: they draw a card each turn, so 53 - t cards are left to mill. Beyond turn 6 each turn brings what the last one did,
  // and most of the step before it again
  function over(A, library) {
    for (let t = 1; t <= TURNS; t++) { const goal = library ? LIBRARY - t : LIFE; if (A[t] >= goal) return t - (A[t] - goal) / Math.max(0.01, A[t] - A[t - 1]); }
    const a = A[TURNS] - A[TURNS - 1], b = A[TURNS - 1] - A[TURNS - 2], more = 0.8 * Math.max(0, a - b); let h = Math.max(a, 0.5 * (a + b)), c = A[TURNS]; for (let t = TURNS + 1; t <= 14; t++) { const goal = library ? LIBRARY - t : LIFE; h += more; if (c + h >= goal) return t - 1 + (goal - c) / h; c += h; } return 14;
  }
  const row1 = (tok, P) => tok && P.tok && P.tok.safe;   // a land that comes back is no target worth a card
  // ---- the other side of the table, read off the pool: blockers, how big and how many of them fly, spot removal, a sweeper. race: what they would do to you if you did nothing
  function arena(field) {
    const mid = l => l.length ? l.slice().sort((a, b) => a - b)[l.length >> 1] : 2, tough = [0, 1], by = field.by, heat = Math.min(1.25, field.removal / 0.06); let air = 0, all = 0;
    for (let t = 2; t <= TURNS; t++) tough.push(mid([].concat.apply([], by.slice(1, Math.min(5, t - 1) + 1).map(l => l.map(b => b.t))))); by.slice(1, 5).forEach(l => l.forEach(b => { all++; if (b.air) air++; }));
    return { tough: tough, air: air / Math.max(1, all), block: [0, 0, 1, 2, 3, 4, 5].map(n => 0.8 * n * field.share), remove: [0, 0.12, 0.28, 0.34, 0.34, 0.3, 0.3].map(x => x * heat), sweep: [0, 0, 0, 0.02, 0.06, 0.07, 0.05], race: [0, 0, 1, 2.2, 3.4, 4.4, 5] };
  }
  // two cards that every deck could play instead: a 2/2 for two mana, and removal for two mana. What a real card does is measured against them
  const dummy = (types, more) => blank(Object.assign({ r: { name: "", types: types, sub: [], colors: "", mv: 2, signals: { offers: [], wants: [] } }, stays: true, emits: { any_spell: [1, 0] } }, more));
  const PLAIN_BODY = dummy(["creature"], { body: true, p: 2, t: 2, emits: { any_spell: [1, 0], creature_spell: [1, 0], creature_enters: [1, 0] } }), PLAIN_ANSWER = dummy(["instant"], { spell: true, stays: false, answers: 1, emits: { any_spell: [1, 0], noncreature_spell: [1, 0], instant_or_sorcery: [1, 0] } });
  const subOf = (P, list) => P.r.changeling || list.some(q => P.r.sub.indexOf(q) >= 0), tokOf = (P, list) => P.tok && P.r.signals.offers.some(o => o.kind === "tokens" && (o.sub || []).some(q => list.indexOf(q) >= 0));
  // what a discount or a count finds on the table: lands of a type, creatures of a kind, permanents of a type
  const landOf = (env, list) => { let n = 0; for (const q of list) if (BASIC[q]) n += env.hues[BASIC[q]] || 0; return n; };
  function kinOn(rows, list) { let n = 0; for (let i = 0; i < rows.length; i++) { const P = rows[i].A.P; if (P.body && subOf(P, list)) n += Math.min(2, M[i]); if (P.tok && tokOf(P, list)) n += K[i]; } return n; }
  function typeOn(rows, t) { let n = 0; for (let i = 0; i < rows.length; i++) { const P = rows[i].A.P; if (P.stays && P.r && P.r.types.indexOf(t) >= 0) n += Math.min(2, M[i]); } return n; }
  // the part of the team that a line speaks of: creatures of some kinds, tokens, those with flying, those of the type that you choose, those that came this turn
  function kinShare(rows, f) {
    if (f === "counter") return 0.6; if (f === "fresh") return 0.3; let a = 0, b = 0; if (f === "token") { for (let i = 0; i < rows.length; i++) { a += K[i]; b += K[i] + (rows[i].A.P.body ? M[i] : 0); } return b > 0.05 ? a / b : 0; }
    if (f === "chosen") { const n = {}; let top = 0; for (let i = 0; i < rows.length; i++) { const P = rows[i].A.P; if (!P.body) continue; b += rows[i].n; for (const q of P.r ? P.r.sub : []) { n[q] = (n[q] || 0) + rows[i].n; if (n[q] > top) top = n[q]; } } return b ? top / b : 0; }
    if (!Array.isArray(f)) { const k = KW[f]; for (let i = 0; i < rows.length; i++) { const P = rows[i].A.P; if (!P.body && !P.tok) continue; b += rows[i].n; if (f === "legendary" ? P.legend : k && bit(P.body ? P.kw : P.tok.kw, k)) a += rows[i].n; } return b ? a / b : 0; } for (let i = 0; i < rows.length; i++) { const P = rows[i].A.P; if (!P.body && !P.tok) continue; b += rows[i].n; if (P.body && subOf(P, f) || tokOf(P, f)) a += rows[i].n; } return b ? a / b : 0;
  }
  function countOn(env, y, bodies, land) { return typeof y === "string" ? /land/.test(y) ? land : /artifact/.test(y) ? 0.5 * bodies + 0.5 : bodies : Array.isArray(y) ? y.some(q => BASIC[q]) ? land * landOf(env, y) : 0.7 * bodies : 2; }
  function priceNow(env, P, rows, t, bodies, land, spells) {
    let c = P.mv; for (const k of P.cut) { const p = k.per || {}, n = typeof k.n === "number" ? k.n : 1; let x; if (k.how === "if") x = 0.6 * n; else if (k.how === "color") { x = 0; for (const q of k.of) if (env.hues[q] > 0.1) x++; } else if (k.how === "convoke") x = bodies; else if (k.how === "improvise") x = typeOn(rows, "artifact"); else if (p.on === "control" && p.sub) x = n * (p.sub.some(q => BASIC[q]) ? land * landOf(env, p.sub) : kinOn(rows, p.sub)); else if (p.on === "control" && p.types) x = n * (p.types.indexOf("creature") >= 0 ? bodies * (p.powerMin ? 0.4 : 1) : typeOn(rows, p.types[0])); else if (p.on === "graveyard") x = n * (p.types && p.types.indexOf("creature") < 0 ? 0.45 : 0.3) * spells; else x = P.mv - env.effective(P.mv, k, 0.8, t); c = Math.min(c, Math.max(k.least || 0, P.mv - x)); } return Math.min(c, P.price);
  }
  // what S saves on P: "Elf spells", "noncreature spells", "green spells"
  function savesOn(S, P) {
    if (P.land || !P.r) return 0; let best = 0; const r = P.r; for (const c of S.eases) { if (c.offTurn || c.zone || c.faceDown) continue; const n = typeof c.n === "number" ? c.n : 1.5; if (c.sub && !subOf(P, c.sub) || c.types && !c.types.some(q => r.types.indexOf(q) >= 0) || c.notTypes && c.notTypes.some(q => r.types.indexOf(q) >= 0) || c.colors && !c.colors.some(q => r.colors.indexOf(q) >= 0) || c.legendary && !r.legendary || c.mvMin > r.mv) continue; const f = (c.nth ? 0.5 : 1) * (c.gate ? 0.4 : 1) * (c.thisTurn ? 0.3 : 1) * (c.chosen ? 0.8 : 1); if (n * f > best) best = n * f; } return best;
  }
  // the other side, the lands of this deck and its fuels
  const table = (side, lands, fetch, hues, st, match) => ({ tough: side.tough, air: side.air, block: side.block, remove: side.remove, sweep: side.sweep, race: side.race, tail: tails(lands), lands: lands, fetch: fetch, hues: hues, fuels: st.names.length, ids: st.ids, effective: match.util.effective });

  // ---- Stage 1: the Co-Pilots ------------------------------------------------------------------------------------------------------------------
  // A Co-Pilot is a second engine (ceilingTier 2 or 3) that lives on the same cheap cards as your pins. glue: those cheap cards. Each of them is asked which engines it
  // feeds, so sharing is measured card by card and not guessed from a label.
  function draftPilots(x) {
    const seeds = x.core, most = seeds.reduce((n, H) => n + (H.tier >= 2 ? 1 : 0), 0), one = seeds.length === 1, want = x.only || one ? x.only || 2 : most < 3 && seeds.length < 5 ? 1 : 0; if (!want || !x.room) return [];
    const steep = Math.max.apply(null, seeds.map(H => H.need)), counts = Object.assign.apply(null, [{}].concat(seeds.map(H => counted(H.record)))), narrow = steep >= 0.55;
    const jobs = {}; x.cands.concat(x.stars.filter(c => c.r.signals.squad)).forEach(c => { const j = allJobs(c.r, seeds, x.linkOf, x.field); jobs[c.r.name] = j; });
    // an engine that makes cards, bodies, damage or removal again and again is worth more than one that only grows
    const gain = r => r.signals.offers.some(q => /^(?:draw|tokens|token_copy|face_damage|removal|recursion|cheat_into_play|extra_combat)$/.test(q.kind) && often(q.repeat) && q.window !== "always");
    const isPilot = c => c.r.telemetry.ceilingTier >= 2 && !isLand(c.r) && (c.r.mv <= 6 || x.cheap && x.cheap(c.r) <= 5) && c.r.signals.squad && (c.r.signals.squad.threat || x.makes && x.makes(c.r)) && c.r.signals.wants.some(w => (w.weight || 0) >= 2);
    const glue = x.cands.filter(c => firstTurn(c.r) <= 2).map(c => ({ c: c, u: packed(jobs[c.r.name].filter(j => j.dir !== "i_feed_it" && j.dir !== "invert_back" && j.dir !== "co_pilot"), c.r.mv) })).filter(g => g.u > 0.3).sort((a, b) => b.u - a.u || (a.c.r.name < b.c.r.name ? -1 : 1)).filter((g, i, l) => (g.n = i ? l[i - 1].n : 0) < GLUE_CARDS && !x.alien(g.c.r) && ++g.n), total = sum(glue, g => g.u * g.u) || 1, loose = glue.length < 4;   // loose: your pin asks for nothing, it only gives. Then the engine that it feeds best is its partner
    const field = x.cands.concat(x.stars).filter(c => isPilot(c) && !x.alien(c.r)), shares = {}; field.forEach(c => { shares[c.r.name] = glue.map(() => 0); });
    const helpers = field.map(c => c.r); glue.forEach((g, i) => { x.match.findLinks(g.c.r, helpers, { colors: x.dye }).forEach((e, name) => { if (!shares[name] || name === g.c.r.name) return; const H = { name: name, record: x.recOf[name], voice: 1 }, v = Math.max.apply(null, [0].concat(e.jobs.filter(l => l.dir === "i_feed_it" || l.dir === "i_fix_it" || l.dir === "i_am_the_key").map(l => l.s * soon(g.c.r, H.record, l) * (ANYTHING[(l.want || {}).kind] || 1)))), pay = Math.max.apply(null, [0].concat(inversions(g.c.r, H.record).map(q => 0.8 * q.v))); shares[name][i] = Math.min(1, Math.max(v, pay)); }); field.forEach(c => { const s = getsThrough(g.c.r, c.r, x.field); if (s > shares[c.r.name][i] && c.r !== g.c.r) shares[c.r.name][i] = s; }); });
    const fits = v => Math.min(1, v / 0.55), guard = glue.map(g => jobs[g.c.r.name].some(j => /\|fix\.shield$/.test(j.key || ""))), overlap = name => { const still = !body(x.recOf[name]); return sum(glue.map((g, i) => ({ v: g.u * g.u * Math.max(fits(shares[name][i]), still && guard[i] ? 0.8 : 0) })), q => q.v) / total; };   // v2.4: a removal spell for creatures does not hit an engine that is no creature. That is worth as much as a shield
      // how much of the best glue feeds that engine as well. Glue with several jobs for your pins counts more
    const kin = r => { const mine = counted(r); return Object.keys(mine).some(k => counts[k]) || Object.keys(counts).length > 0 && jobs[r.name].some(j => j.dir === "feeds_me" && steepWant(j.want)); };
    // v2.4: how much sooner does the deck win with it? A Co-Pilot that does nothing for your pin and does not run on its fuel is just a fast card, so its speed counts for less than half
    const missed = []; const pace = x.pace ? x.pace(glue.slice(0, 5).map(g => g.c.r)) : null, haste = (v, direct) => DRAFT * v * (v < 0 ? 0.3 : 0.4 + 0.6 * Math.min(1, direct / 0.5));   // and what an expensive engine costs in the first turns counts for a third, because it wins the turns that this clock does not see
    const rate = c => {
      const r = c.r, J = jobs[r.name] || allJobs(r, seeds, x.linkOf, x.field), direct = Math.min(1.4, packed(J, 3)), both = overlap(r.name), paid = x.cheap ? Math.min(r.mv, x.cheap(r)) : r.mv, dear = 0.05 * Math.max(0, paid - 3), same = entry(r) === r.mv && seeds.some(H => entry(H.record) === entry(r) && !has(H.record, "flash")), clash = same && !has(r, "flash") ? 0.16 : 0;   // a card with flash comes down on their turn, so it takes no turn away from your pin
      const squad = J.find(j => j.dir === "co_pilot"), gives = squad && x.match.util.payout ? x.match.util.payout(seeds[0].record, r, squad.id) : null, stays = gives && gives.rate !== null ? gives.rate * gives.lift : x.match.util.lasts ? x.match.util.lasts(r, squad ? squad.id : "") : 1, grows = stays > 1 ? 0.8 * (stays - 1) : 0.45 * (stays - 1);   // a one-mana engine that keeps what it gets has a turn's lead. Power until end of turn is gone tomorrow
      const top = sum(seeds.filter(H => H.record.mv >= 5), () => 1) && paid >= 5 ? 0.25 : paid >= 6 ? 0.2 : 0, thin = steep * (1 - both) * (kin(r) ? 0 : 0.5), sameKind = narrow && kin(r) ? 0.25 : 0;
      return { c: c, jobs: J, share: both, direct: direct, v: (loose ? 0.95 * direct : 0.35 * direct + 0.7 * both) + sameKind + 0.05 * Math.max(-2, Math.min(2, c.q)) + (gain(r) ? 0.1 : 0) + grows - clash - top - thin + (pace ? haste(pace(r), direct) : -dear), ok: !narrow || kin(r) };
    };
    const order = (a, b) => b.v - a.v || (a.c.r.name < b.c.r.name ? -1 : 1), bar = PILOT_BAR + 0.08 * steep + (one || x.only ? 0 : 0.1), allowed = c => !x.bars(c.r);
    const choose = list => {
      const ranked = list.map(rate).filter(q => q.ok && allowed(q.c)).sort(order), top = ranked.slice(0, TOP_K); if (x.trace) x.trace(ranked, bar); if (!missed.length) top.forEach(q => { if (q.v >= bar && q.direct >= 0.35) missed.push(q); }); if (!top.length || top[0].v < bar) return [];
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
    const chosen1 = picked.map(q => q.c.r.name), said = picked.map(q => ({ name: q.c.r.name, record: q.c.r, share: q.share, direct: q.direct, jobs: q.jobs, glue: q.glue || glue.map((g, i) => ({ r: g.c.r, v: Math.min(g.u, shares[q.c.r.name][i]) })).filter(g => g.v > 0.3).sort((a, b) => b.v - a.v).map(g => g.r), v: q.v }));
    said.next = missed.filter(q => chosen1.indexOf(q.c.r.name) < 0).slice(0, 8).map(q => q.c.r); return said;   // v2.4: the engines that just missed the seat
  }

  // ---- Stage 2: every other nonland card, judged by the whole list ------------------------------------------------------------------------------
  // The worth of a list is a sum of needs. Each need of each core card fills up: the first copies that meet it count in full, later ones less and less. So a card with
  // two jobs beats two cards with one, and the ninth card for the same job loses to the first card for another.
  function fillDeck(x) {
    const cap = key => { const n = key.slice(key.lastIndexOf("|") + 1); return x.capOf[key] || (n.indexOf("for.") === 0 ? 11 : n === "fix.shield" ? x.shields : n === "fix.haste" ? 4 : n.indexOf("fix.") === 0 ? 6 : n === "back" ? 9 : n === "hand.loophole_key" ? 9 : n.indexOf("hand.") === 0 ? 14 : /loophole_key$/.test(n) ? 5 : 7); };
    // every need has a number, and S.sums holds how far the list has filled it. So adding or taking out a playset costs a few additions, not a new count
    const items = x.items, id = {}, caps = []; items.forEach(it => { it.ids = it.pay.map(p => { if (id[p.key] === undefined) { id[p.key] = caps.length; caps.push(cap(p.key)); } return id[p.key]; }); });
    const fresh = () => ({ v: 0, sums: new Float64Array(caps.length), n: [x.start.answers, x.start.early, x.start.dear, x.start.top, x.start.three, x.start.bodies, x.start.kills || 0, x.start.paint[0], x.start.paint[1]], swift: 0 });
    // removal first, then a curve: enough plays for one or two mana, but also about seven for three and five for four or more, because 23 lands want to be used
    let strict = 0; const shape = n => FLOOR * Math.min(n[0], 6) + (0.4 + strict) * Math.min(n[6], 6) + 0.35 * (Math.min(n[7], 8) + Math.min(n[8], 8)) + 0.62 * Math.min(n[0], x.answers) + 0.12 * Math.max(0, Math.min(n[0], x.answers + 6) - x.answers) + 0.16 * Math.min(n[1], x.early) + 0.12 * Math.min(n[5], x.bodies) + 0.22 * Math.min(n[4], 7) + 0.3 * Math.min(n[2], 5) - 0.3 * Math.max(0, n[2] - 9) - 0.35 * Math.max(0, n[3] - 5) - 0.1 * Math.max(0, n[4] - 12);
    const count = (n, it, k) => [n[0] + k * it.answer, n[1] + (it.early ? k : 0), n[2] + (it.mv >= 4 ? k : 0), n[3] + (it.mv >= 5 ? k : 0), n[4] + (it.mv === 3 ? k : 0), n[5] + (it.body ? k : 0), n[6] + (it.answer ? k : 0), n[7] + (it.paint & 1 ? k : 0), n[8] + (it.paint & 2 ? k : 0)];
    const alone = (it, n) => n * it.base - (n < 3 && !it.legend ? 0.25 : 0) + (it.hand && (n > 1 || it.legend) ? 0.9 + HANDKEEP * n : 0);
    // what the list gains by k copies of this card (k < 0: loses without them)
    const gains = (S, it, k) => { let v = (k > 0 ? alone(it, k) : -alone(it, -k)) + shape(count(S.n, it, k)) - shape(S.n); for (let i = 0; i < it.ids.length; i++) { const c = caps[it.ids[i]], was = S.sums[it.ids[i]]; v += c * (Math.exp(-was / c) - Math.exp(-(was + k * it.pay[i].v) / c)); } return v; };
    const put = (S, it, k) => { S.v += gains(S, it, k); S.n = count(S.n, it, k); it.ids.forEach((d, i) => { S.sums[d] += k * it.pay[i].v; }); if (it.swift) S.swift += k; };
    const helped = (q, rows) => sum(rows.concat(x.fixed).filter(o => o !== q && x.isKind(q.it.leans, o.it ? o.it.r : o.r)), o => o.n) >= ENOUGH, joins = rows => rows.every(q => !q.it.leans || helped(q, rows));
    // greedy: the best next playset, again and again
    // v2.4. Beside the sum of needs stands the clock: how soon this very list wins, card by card and turn by turn. The first draft goes by what each card does for the clock of a plain deck
    const T0 = x.tempo, floorGain = (seed, it, k) => !x.floor || !it.seed ? 0 : SEED_PRICE * (Math.min(x.floor, seed + k) - Math.min(x.floor, seed));
    const make = barred => {
      const rows = [], used = {}, S = fresh(); let left = x.need, seed = x.seedStart || 0;
      while (left > 0) {
        let best = null; items.forEach(it => { if (used[it.name] || barred[it.name]) return; const n = Math.min(it.copies, left, it.swift ? SWIFT - S.swift : 9); if (n < 1) return; const v = (gains(S, it, n) + floorGain(seed, it, n)) / n + (T0 ? it.tempo : 0); if (!best || v > best.v + 1e-9) best = { it: it, n: n, v: v }; });
        if (!best) break; used[best.it.name] = true; rows.push({ it: best.it, n: best.n }); put(S, best.it, best.n); left -= best.n; if (best.it.seed) seed += best.n;
        if (left > 0 && left < 3) rows.forEach(q => { const more = Math.min(left, 4 - q.n); if (more > 0 && !q.it.legend && !q.it.swift && q.it.mv <= 3) { put(S, q.it, -q.n); q.n += more; put(S, q.it, q.n); left -= more; } });
      }
      return { rows: rows, left: left, S: S };
    };
    const barred = {}; let D = make(barred); for (let i = 0; i < 12 && !joins(D.rows); i++) { D.rows.filter(q => q.it.leans && !helped(q, D.rows)).forEach(q => { barred[q.it.name] = true; }); D = make(barred); }
    // Shields are worth what they save. When one or two big creatures do the work, a removal spell takes the game with it, and when many small ones share it, one of them is gone. So once the first
    // draft is known, the value of a shield follows the share of the damage that hangs on the biggest attacker
    const rowsNow = () => x.tempo.fixed.concat(D.rows.map(q => new Row(q.it.actor, q.n))), look = () => { const tell = { turns: [] }; x.tempo.run(rowsNow(), tell); return tell; }; let risk = null;
    if (T0) { risk = look(); const f = Math.max(0.35, Math.min(1.25, 0.2 + 1.7 * risk.tall)); items.forEach(it => it.pay.forEach(p => { if (/\|fix\.shield$/.test(p.key)) p.v *= f; })); const S = fresh(); D.rows.forEach(q => { put(S, q.it, q.n); }); D.S = S; }
    // 2-opt: swap one row for a card outside the list as long as the whole list gets better
    strict = 0.5; let swaps = 0, last = []; const pool = items.filter(it => !barred[it.name]);
    for (let round = 0; round < 24; round++) {
      const inside = {}, S = D.S; D.rows.forEach(q => { inside[q.it.name] = true; }); let best = null;
      if (!T0) {
        D.rows.forEach((q, i) => {
          const was = q.it, loss = gains(S, was, -q.n), T = { v: 0, sums: S.sums.slice(), n: S.n, swift: S.swift }; put(T, was, -q.n);
          pool.forEach(it => { if (inside[it.name] || it.copies < q.n || it.swift && T.swift + q.n > SWIFT) return; const v = loss + gains(T, it, q.n); if (v > (best ? best.v : 0.02)) { q.it = it; if (joins(D.rows)) best = { i: i, it: it, v: v }; q.it = was; } });
        });
      } else {
        // what each row does for the clock now, and what each card outside would do in the place of the weakest row. The best pairs by that sum are then played out for real
        const L = rowsNow(), at0 = x.tempo.fixed.length, now = x.tempo.run(L), seed = (x.seedStart || 0) + sum(D.rows, q => q.it.seed ? q.n : 0), with1 = (i, A) => { const was = L[at0 + i]; L[at0 + i] = new Row(A, was.n); const v = x.tempo.run(L); L[at0 + i] = was; return v; };
        const mine = D.rows.map((q, i) => now - with1(i, x.tempo.plain)), weak = mine.reduce((b, v, i) => v < mine[b] ? i : b, 0), base = now - mine[weak], per = D.rows[weak].n, tries = [], would = new Map(); pool.forEach(it => { if (!inside[it.name]) would.set(it, (with1(weak, it.actor) - base) / per); });
        D.rows.forEach((q, i) => {
          const was = q.it, loss = gains(S, was, -q.n), T = { v: 0, sums: S.sums.slice(), n: S.n, swift: S.swift }; put(T, was, -q.n);
          pool.forEach(it => { if (inside[it.name] || it.copies < q.n || it.swift && T.swift + q.n > SWIFT) return; const v = loss + gains(T, it, q.n) + (was.seed === it.seed ? 0 : it.seed ? floorGain(seed, it, q.n) : -floorGain(seed - q.n, was, q.n)), guess = v + TEMPO * (would.get(it) * q.n - mine[i]); if (guess > -4) tries.push({ i: i, it: it, v: v, guess: guess }); });
        });
        tries.sort((a, b) => b.guess - a.guess || a.i - b.i || (a.it.name < b.it.name ? -1 : 1)); last = tries; let n = 0;
        for (const y of tries) { if (n++ > 44 || best && y.guess < best.v - 0.5) break; const q = D.rows[y.i], was = q.it, v = y.v + TEMPO * (with1(y.i, y.it.actor) - now); y.real = v; if (v > (best ? best.v : 0.02)) { q.it = y.it; if (joins(D.rows)) best = { i: y.i, it: y.it, v: v }; q.it = was; } }
      }
      if (!best) break; const q = D.rows[best.i]; put(S, q.it, -q.n); q.it = best.it; put(S, q.it, q.n); swaps++;
    }
    // v2.4: the cards that just missed the list, each against the row that it would replace, with the clock played for real. Different ideas first
    const bench = []; if (T0 && x.angle) {
      const L = rowsNow(), at0 = x.tempo.fixed.length, before = look(), now = x.tempo.run(L), seen = {}, kinds = {}, list = []; const full = D.rows.some(q => q.n > 1); for (const y of last) { if (seen[y.it.name] || D.rows[y.i].it.hand && !y.it.hand || full && D.rows[y.i].n < 2) continue; seen[y.it.name] = true; if (list.length > 26) break; const tell = { turns: [] }, q = D.rows[y.i], was = q.it; L[at0 + y.i] = new Row(y.it.actor, q.n); const v = y.v + TEMPO * (x.tempo.run(L, tell) - now); L[at0 + y.i] = new Row(was.actor, q.n); q.it = y.it; const ok = joins(D.rows); q.it = was; if (ok) list.push({ it: y.it, out: was, at: at0 + y.i, n: q.n, v: v + (y.it.r.telemetry.ceilingTier >= 2 ? 0.8 : 0), tell: tell, before: before }); }
      // engines that almost became a Co-Pilot stand in for the Co-Pilot whose loss hurts the clock least
      const first = []; (x.rivals || []).forEach(it => { if (!it.actor || D.rows.some(q => q.it.name === it.name)) return; let best = null; x.seats.forEach(p => { const tell = { turns: [] }, was = L[p.at], n = Math.min(p.n, Math.max(it.copies, p.n)); L[p.at] = new Row(it.actor, n, true); const v = x.tempo.run(L, tell); L[p.at] = was; if (!best || v > best.v + 1e-9) best = { it: it, out: p, at: p.at, n: n, v: v, tell: tell, before: before, engine: true }; }); if (best) first.push(best); });
      list.sort((a, b) => b.v - a.v || (a.it.name < b.it.name ? -1 : 1)); const add = (l, end, most) => l.forEach(b => { if (bench.length >= end || bench.indexOf(b) >= 0 || bench.some(q => q.it.name === b.it.name)) return; b.say = b.say || x.angle(b.it, b.before, b.tell, b.engine, b.it.actor.P.eases ? sum(L.filter((o, i) => i !== b.at && savesOn(b.it.actor.P, o.A.P) > 0), o => o.n) : 0); if ((kinds[b.say[0]] || 0) >= most) return; kinds[b.say[0]] = (kinds[b.say[0]] || 0) + 1; bench.push(b); });
      add(first, 3, 1); add(list, 6, 1); add(first, 6, 2); add(list, 6, 2); add(list, 6, 9);
    }
    return { bench: bench, rows: D.rows, left: D.left, swaps: swaps, worth: D.S.v, near: last, first: risk, tell: T0 ? look() : null };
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
    if (j.dir === "amplify") return "multiplies the damage of " + name; if (j.dir === "backup") return "makes bodies off the same fuel as " + name + ", so one removal spell does not end the plan";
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
    return "Co-Pilot for " + names + ": it " + (both.length ? (both.length > 1 ? "lives on the same cheap cards (" + both.join(", ") + ")" : "shares " + both[0] + " with " + names) + (top.length ? " and " + top[0] : "") : top.length ? top[0] : "is an engine of its own") + (fed ? ", and " + fed : "") + curve + ".";
  }

  // ---- v2.4: how this deck wins, in two sentences ----------------------------------------------------------------------------------------------
  // The first says what does the damage, what feeds it and when it is over, the second what keeps the plan alive and what clears the way. Everything comes from the clock and from the lines
  // of the cards: nobody wrote a sentence for a card or a deck.
  const SETS_OFF = { land_enters: "whenever a land enters", noncreature_spell: "with each noncreature spell", instant_or_sorcery: "with each instant or sorcery", any_spell: "with the spells you cast", creature_spell: "with each creature spell", creature_enters: "whenever a creature enters", artifact_enters: "whenever an artifact enters", enchantment_enters: "whenever an enchantment enters", token_enters: "whenever a token enters", tokens_made: "whenever you make tokens", creature_dies: "whenever a creature dies", creature_died: "when a creature has died", life_gain: "whenever you gain life", draw: "when you draw extra cards", discard_outlet: "whenever you discard", leaves_graveyard: "when cards leave your graveyard", permanents_to_graveyard: "when cards go to your graveyard", library_to_graveyard: "when you mill", be_tapped: "whenever it gets tapped", targeted_by_you: "whenever you target it", exhaust_activation: "with each exhaust ability", modal_choice: "with each choice you make", opponent_life_loss: "when an opponent loses life", scry_or_surveil: "whenever you scry or surveil", bounced_permanent: "when a permanent returns to your hand", recursion_enters: "when a creature comes back", counters_placed: "whenever you place counters", subtype_bodies: "with each new card of its kind", attack: "each time it attacks", hit: "each time it hits", connect: "whenever your creatures hit", turn: "every turn", use: "with its own ability", sometimes: "now and then", always: "" };
  const TURNWORD = k => k < 4.6 ? "around turn 4" : k < 5.6 ? "around turn 5" : k < 6.6 ? "around turn 6" : k < 7.8 ? "around turn 7" : k < 9 ? "around turn 8" : "in a long game";
  const cap1 = t => t.charAt(0).toUpperCase() + t.slice(1);
  // the part of the team that a line speaks of
  const whom = f => Array.isArray(f) ? f.length > 4 ? "your creatures of certain types" : "each " + listAnd(f).replace(/ and ([^ ]+)$/, " or $1").replace(/, or /, " or ") + " of yours" : f === "token" ? "your tokens" : f === "counter" ? "your creatures with counters" : f === "fresh" ? "the creatures that came this turn" : f === "legendary" ? "your legendary creatures" : f === "chosen" ? "your creatures of the type that you choose" : f ? "your creatures with " + f : "your whole team";
  function does(e, name) {                                         // [on, gives, n, to, more] as the rest of a sentence that starts with the card
    const n = Math.round(e[2]), m = e[4] || {}, k = (n || 1) + 1, some = (a, b) => n > 1 ? n + " " + b : a; switch (e[1]) { case "counters": return m.w === "army" ? "grows an Army" : e[3] === "s" ? "grows" : e[3] === "t" ? "makes " + whom(m.f) + " grow" : "makes a creature of your choice grow"; case "x2counters": return e[3] === "s" ? "doubles its counters" : "doubles the counters on " + (e[3] === "t" ? whom(m.f).replace("whole ", "") : "one of your creatures"); case "x2power": return e[3] === "s" ? "doubles its power" : "doubles the power of an attacker"; case "power": return m.w === "plus" ? "adds to the damage that you deal" : e[3] === "s" ? m.y ? "is as big as your board" : "gets bigger" : e[3] === "t" ? "makes " + whom(m.f) + " bigger" : "makes an attacker bigger"; case "cheat": return "puts a card into play for free"; case "tokens": return m.q ? "puts another card into play" : "makes " + (n > 1 ? "new bodies" : "a new body"); case "damage": return "deals damage without a fight"; case "draw": return m.any ? "finds cards" : "finds " + some("a card", "cards"); case "mana": return "makes mana"; case "combat": return "brings a second combat"; case "x2damage": return "doubles your damage"; case "x2tokens": return m.w === "plus" ? "adds one more token each time you make tokens" : m.w ? "puts bigger tokens in the place of yours" : "doubles your tokens"; case "x2more": return "makes every counter that you place count for more"; case "land": case "drop": return "brings lands"; case "gyland": return "plays lands from your graveyard"; case "answer": return "removes creatures"; case "life": return "gains life"; case "mill": return "mills the opponent"; } return "";
  }
  const STATE = /\b(?:this|last) turn$|^there (?:is|are)\b|^you (?:control|have)\b|^(?:it|he|she) ha[sd]\b|\bof yours has\b/;   // "if you control another Elf", but "when another Elf enters"
  const whenOf = (e, r) => { const w = (e[4] || {}).when, still = r.types.indexOf("creature") < 0 && !r.sub.some(s => s === "Vehicle" || s === "Spacecraft"); return w ? (STATE.test(w) ? "if " : "when ") + w : still && e[0] === "attack" ? "whenever you attack" : still && e[0] === "hit" ? SETS_OFF.connect : SETS_OFF[e[0]] || ""; };   // a trigger that takes only special ones of its fuel says which
  const FIRST = { x2counters: 9, x2power: 8, x2damage: 8, combat: 7.5, tokens: 7, cheat: 6.8, counters: 6.5, damage: 6, power: 5, draw: 4.5, mana: 4, drop: 3, gyland: 3, answer: 2, mill: 5, x2tokens: 7.2, x2more: 5.5, life: 1 };
  const mainLine = (r, kin) => (lines && !r.types.some(t => t === "instant" || t === "sorcery") ? lines(r) : []).filter(e => FIRST[e[1]] && e[2] > 0 && !(e[1] === "answer" && e[2] < 0.3) && !(Array.isArray((e[4] || {}).f) && kin && !kin(e[4].f)) && !(e[4] || {}).r && !((e[4] || {}).l > 3) && !(e[4] || {}).v && !(e[4] || {}).b && !/^(?:etb|cast|dies|late)$/.test(e[0]) && !(e[1] === "power" && e[3] === "s" && !(e[4] || {}).y && e[0] === "always")).sort((a, b) => FIRST[b[1]] - FIRST[a[1]])[0] || null;
  const PAST = r => has(r, "trample") ? "tramples over blockers" : has(r, "flying") ? "flies past blockers" : has(r, "menace") ? "is hard to block" : "attacks", GIVEN = j => /\|fix\.shield$/.test(j.key || "");
  function winPlan(x) {                                            // rows: { r, n, jobs, land }, tell: the clock of the finished list
    const T = x.tell, rows = x.rows, total = sum(T.parts, v => v) || 1, breeds = r => (lines ? lines(r) : []).some(e => e[1] === "tokens");
    const big = rows.map((q, i) => ({ r: q.r, share: T.parts[i] / total, land: q.land })).filter(b => !b.land && (body(b.r) || breeds(b.r))).sort((a, b) => b.share - a.share), lead = isLand(x.lead) && big.length ? big[0].r : x.lead, own = shortOf(lead), mine = (big.find(b => b.r === lead) || { share: 0 }).share, name = r => (body(r) ? "" : "the tokens of ") + shortOf(r);
    const at5 = T.turns[Math.min(5, Math.max(3, Math.round(T.kill)) - 1)], bodies = at5 ? Math.max(1, Math.round(at5.count)) : 1, direct = sum(T.turns, t => t.straight) / Math.max(1, sum(T.turns, t => t.straight + t.dmg)) >= 0.45, tall = !direct && T.tall >= 0.5 && big.length > 0 && big[0].share >= 0.3, star = tall ? big[0].r : null;
    const leads = !body(lead) ? " is the card that this deck is built around" : mine > 0.03 ? " leads the attack" : " is there for a long game", end = TURNWORD(T.kill), ends = T.kill < 9 ? "ends the game " + end : "wins a long game", end1 = T.kill < 9 ? "end the game " + end : "win a long game", help = big.filter(b => b.r !== lead && b.share > 0.08).slice(0, 2).map(b => name(b.r));
    // what the lead card does, and what feeds it
    const line0 = mainLine(lead, f => sum(rows, q => q.r !== lead && f.some(k => q.r.sub.indexOf(k) >= 0) ? q.n : 0) >= 6), line = line0 && isLand(x.lead) && /^(?:answer|life|mana)$/.test(line0[1]) ? null : line0, fuel = line && (line[1] === "x2tokens" ? "tokens_made" : line[1] === "x2more" ? "counters_placed" : SETS_OFF[line[0]] !== undefined && line[0]), feed = [];
    if (fuel) rows.forEach(q => { if (q.r === lead) return; const j = q.land ? fuel === "land_enters" ? { v: 0.8 } : null : (q.jobs || []).find(j => j.core && j.core.name === lead.name && j.dir === "feeds_me" && j.want && j.want.kind === fuel); if (j) feed.push({ r: q.r, v: j.v * q.n + (q.land ? 1 : 0) }); }); feed.sort((a, b) => b.v - a.v || (a.r.name < b.r.name ? -1 : 1));
    const from = feed.slice(0, 3).map(f => shortOf(f.r)), when = line ? whenOf(line, lead) : "", says = line ? own + " " + does(line, own) + (when ? " " + when : "") + (from.length ? ", and " + listAnd(from) + (from.length > 1 ? " make" : " makes") + " that happen more often" : "") : "", glue = from.length ? "; " : ", and ";
    let s1; if (T.mills) s1 = (says || own + leads) + glue + "their library is empty " + end; else if (direct) s1 = (says || own + leads) + glue + "damage outside of combat " + ends;
    else if (star === lead) s1 = (says ? says + glue + "it " : own + " ") + PAST(lead) + " and " + ends;
    else if (star) s1 = (says || own + leads.replace("leads the", "joins the")) + glue + (body(star) ? shortOf(star) + " " + PAST(star) + " and " : "what " + shortOf(star) + " puts into play ") + ends;
    else if (bodies >= 3) s1 = (says || own + leads) + glue + "about " + bodies + " attackers a turn" + (help.length ? ", with " + listAnd(help) + " among them," : "") + " " + end1;
    else if (mine > 0.08) s1 = says ? says + glue + (help.length ? "together with " + listAnd(help) + " it " : "it ") + ends : help.length ? listAnd([own].concat(help)) + " do the damage and " + end1 : own + " does the damage and " + ends;
    else s1 = (says || own + " is the card that this deck is built around") + glue + (help.length > 1 ? listAnd(help) + " do the damage and " + end1 : help.length ? help[0] + " does the damage and " + ends : "small attackers " + end1);
    // what keeps it alive, and what clears the way
    const spells = rows.filter(q => !q.land), lead1 = q => q.r !== lead, pick = (f, n) => spells.filter(f).slice(0, n).map(q => shortOf(q.r)), shield = spells.filter(q => (q.jobs || []).some(GIVEN)).sort((p, q) => q.n - p.n).slice(0, 2).map(q => shortOf(q.r)), J = (d, v) => q => (q.jobs || []).some(j => j.dir === d && j.v > v);
    const backup = pick(J("backup", 0), 1), amp = pick(J("amplify", 0.3), 2), refill = pick(q => lead1(q) && (lines ? lines(q.r) : []).some(e => e[1] === "draw" && !/^(?:etb|cast|dies|late|sometimes|pay)$/.test(e[0]) && !((e[4] || {}).c > 3) && !(e[4] || {}).v), 1), s = l => l.length > 1 ? "" : "s", parts = [];
    if (shield.length) parts.push(listAnd(shield) + " protect" + s(shield) + (tall ? " it" : " the ones that matter")); if (backup.length) parts.push(backup[0] + " makes more bodies off the same fuel"); else if (amp.length) parts.push(listAnd(amp) + (amp.length > 1 ? " multiply" : " multiplies") + " the damage"); else if (refill.length) parts.push(refill[0] + " refills your hand");
    parts.push(plural(x.answers, "removal spell") + (x.answers === 1 ? " clears" : " clear") + " the way");
    const s2 = direct || T.mills ? "Blockers do not stop that: " : tall ? "Most of the damage hangs on one creature, " + (shield.length ? "so " : "so watch out for removal: ") : bodies >= 3 ? "The damage is spread over several creatures, so one removal spell does not stop you: " : "No single card carries the plan alone: ";
    return s1 + ". " + s2 + listAnd(parts) + ".";
  }
  // ---- v2.4: the cards that just missed the list ------------------------------------------------------------------------------------------------
  // angle: what kind of deck you get with it. The clock plays the list with the card in the place of the row that it would replace
  function angleOf(it, was, now, engine, core, saves) {               // saves: how many cards of the list it makes cheaper
    const L = (lines ? lines(it.r) : []).filter(e => !(e[4] || {}).v && !(e[4] || {}).g && !(e[4] || {}).i && e[0] !== "late"), again = e => !/^(?:etb|cast|dies|late|always|sometimes)$/.test(e[0]) && !(e[4] || {}).u, J = d => it.jobs.some(j => j.dir === d && j.v > 0.2), main = core ? shortOf(core.record) : "your pin", sooner = was.kill - now.kill, me = shortOf(it.r), l = mainLine(it.r);
    const tempo = was.kill > 9 && now.kill > 9 ? "" : sooner > 0.75 ? " It wins about a turn sooner." : sooner > 0.35 ? " It wins about half a turn sooner." : sooner < -0.75 ? " It wins about a turn later." : sooner < -0.35 ? " It wins about half a turn later." : "", act = (want, tail) => { const e = want || l, say = e ? does(e, me) : "", when = e ? whenOf(e, it.r) : ""; return say ? cap1(say) + (when ? " " + when : "") + (tail ? ", " + tail : "") + "." : ""; }, story = () => { const t = it.jobs.length ? blurb(it, true) : ""; return t.length < 150 ? t : ""; };
    const gy = L.find(e => e[1] === "gyland"), bred = L.find(e => e[1] === "tokens" && again(e) && !(e[4] || {}).q), card = L.find(e => e[1] === "draw" && again(e)), twice = L.find(e => /^(?:x2power|x2counters|x2damage|combat)$/.test(e[1]) || e[1] === "keywords" && (e[4] || {}).k === "double strike");
    if (J("amplify") && twice) return ["Explosive", (act(twice[1] === "keywords" ? null : twice) || "Gives " + main + " double strike.").replace(/\.$/, "") + ": one big turn can end the game." + tempo];
    if ((lines ? lines(it.r) : []).some(e => e[1] === "x2trig") && it.jobs.some(j => /loophole_key$/.test(j.key || ""))) return ["Explosive", (story() || "Makes a trigger of yours happen twice.") + tempo];
    if (gy) return ["Endless fuel", "Plays lands from your graveyard, so a land that sacrifices itself comes back turn after turn and costs no card." + tempo];
    if (bred) return ["Resilient", act(bred, "so one removal spell or a sweeper does not end the plan") + tempo];
    if (it.actor && it.actor.P.shield > 0 && (it.actor.P.spell || it.jobs.some(GIVEN) && L.some(e => e[1] === "keywords" && /^(?:hexproof|indestructible|protection)$/.test((e[4] || {}).k)))) return ["Protection", "One more answer to their removal spell." + tempo];
    if (saves > 7) return ["Cheaper spells", "Makes " + saves + " of your cards cheaper, so more of them come down early." + tempo];
    if (it.answer) return ["Interaction", "Removal instead of another piece of the engine." + tempo];
    if (card) return ["Card flow", act(card, "so your hand stays full in a long game") + tempo];
    if (it.pay.some(p => /\|fix\.evasion$/.test(p.key))) return ["Reach", "Gets the damage past blockers." + tempo];
    if (J("feeds_me")) return ["More fuel", (story() || "One more way to set off " + main + ".") + tempo];
    // an engine of its own. "It runs on ..." stands there only if the core does what sets it off
    const runs = l && it.jobs.some(j => j.v > 0.15 && (j.dir === "i_feed_it" && j.want && j.want.kind === l[0] || /^squad\|/.test(j.key || "")));
    if (it.r.telemetry.ceilingTier >= 2 && l) return ["Second engine", act(l) + (runs ? " It runs on what the deck does anyway." : "") + tempo];
    const once = L.find(e => /^(?:etb|cast)$/.test(e[0]) && e[1] === "tokens" && !(e[4] || {}).q);
    return [body(it.r) ? "Solid body" : "Solid card", (story() || l && act(l) || once && (once[0] === "etb" ? "As it enters, it " : "It ") + does(once, me) + "." || "A good card for its mana.") + tempo];
  }

  function complete(o) { const R = compose(o); cost = null; return R; }   // what a card costs is worked out for one deck and forgotten with it
  function compose(o) {
    lines = o.match.util.physOf || null; cost = null; const lib = prepare(o.engine, o.pool), stop = text => ({ ok: false, problem: text }), notes = [], recOf = {}; o.records.forEach(r => { recOf[r.name] = r; });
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
    const pinned = {}; pins.forEach(p => { pinned[p.name] = p; }); const allowed = c => all || low(c), eng = lib.ctx, marks = lib.marks || (lib.marks = new Map()), scored = c => { let s = marks.get(c); if (!s) marks.set(c, s = o.engine.scoreCard(c, eng, {})); return s; };   // v2.4: a price list of its own, so a list never depends on what was built before it
    const field = lib.field || (lib.field = fieldOf(lib.pool, recOf)), recordOf = r => (o.full && o.full(r)) || null;
    const seat = (p, voice) => ({ name: p.name, record: p.record, tier: p.tier, voice: voice, need: parasitism(p.record), copies: p.copies });
    const loud = p => (p.tier >= 3 ? 1 : p.tier === 2 ? 0.94 : 0.84) * (0.76 + 0.06 * Math.min(4, p.copies)), voices = guests.map(loud), loudest = voices.length ? Math.max.apply(null, voices) : 1, core = guests.map((p, i) => seat(p, voices[i] / loudest));
    // Nothing speaks for a color, as beside a land for three colors: then the deck engine takes its favorite pair, as it always did
    if (!colors.length && open && !o.colors) { const D0 = o.engine.buildLedgerDeck({ pool: lib.pool.filter(c => pinned[c.name] || c.standard !== false && (allowed(c) || c.basic) && !traps[c.name] && !(auto && auto.among && c.colors.split("").some(x => auto.among.indexOf(x) < 0))), full: lib.ctx }, { intensity: "giant_killer", pairSeed: false, seed: spells.map(p => p.name) }); colors = WUBRG.split("").filter(x => (D0.colors || []).indexOf(x) >= 0); }
    // "As an additional cost, behold a Kithkin or pay {2}": such a card is cheap only in a deck with that kind, so it waits for six of them like the others
    const beholds = {}, waits = name => { if (beholds[name] === undefined) { const r = recOf[name], w = r && r.facts && r.facts.extra && r.signals.wants.find(q => q.behold && q.sub); beholds[name] = kindOf(name) || (w ? { on: "have", sub: w.sub } : null); } return beholds[name]; };
    // v2.4: a card with affinity for a basic land type costs what is left of it in a deck of these colors
    const hueShare = {}; colors.forEach(x => { hueShare[x] = colors.length === 1 ? 1 : 0.8 / colors.length; }); const eff = o.match.util.effective, cuts = r => r && r.facts && r.facts.cut, priceHere = r => !r ? 99 : cuts(r) && eff ? cuts(r).reduce((n, k) => { const sub = (k.per || {}).sub || [], land = sub.filter(q => BASIC[q]); return Math.min(n, eff(r.mv, k, k.how === "color" ? sum(k.of.split(""), q => colors.indexOf(q) >= 0 ? 1 : 0) / k.of.length : land.length ? sum(land, q => hueShare[BASIC[q]] || 0) : sub.length ? 0.35 : 0.7)); }, r.mv) : r.mv; cost = priceHere;
    // a pinned land for two colors, or a colorless card whose abilities cost two colors, belongs in a deck that really has both
    const paints = auto ? auto.need.slice(0, 2) : [];
    // the deck engine judges a card at its printed price. What a discount saves makes it that much better
    const priceOf = r => cuts(r) ? priceHere(r) : r.mv, worthAt = (r, v) => { const save = r.mv - priceOf(r); return save > 0.3 ? Math.max(v, Math.min(1.2, v + 1.15 * save)) : v; }, copiesAt = (c, r) => { const p = priceOf(r); return !cuts(r) || c.legendary ? pickCopies(c) : p >= 4.6 ? 2 : p >= 3.6 ? 3 : 4; };
    // every nonland card these colors can cast, with abilities they can pay for
    const pool = [], elite = []; lib.pool.forEach(c0 => {
      if (pinned[c0.name] || isLand(c0) || c0.standard === false || c0.mv > 6 && !(priceHere(recOf[c0.name]) <= 6) || !allowed(c0) && !core.length) return; const r = recOf[c0.name]; if (!r || !r.cost && c0.mv === 0) return; const c = colors.length ? played(lib, c0, colors) : c0;
      if (!c.colors.split("").every(y => colors.indexOf(y) >= 0) || !canPay(r, colors) || traps[c.name]) return; const it = { c: c, c0: c0, r: r }; if (allowed(c0)) pool.push(it); else if (r.telemetry.ceilingTier >= 2) elite.push(it);
    });
    const dyeing = colors.join(""), records = pool.concat(elite).map(q => q.r), links = {}, linkOf = H => links[H.name] || (links[H.name] = o.match.findLinks(H.record, H.pilot ? pool.map(q => q.r).concat(H.mates) : records, { colors: dyeing || undefined })); if (!dyeing) records.length = 0, pool.concat(elite).forEach(q => { if (!q.r.colors) records.push(q.r); });
    const priced = q => { const s = scored(q.c0); q.c.score = s; q.c.scoreCtx = null; q.q = worthAt(q.r, s.q); return q; }, plain = pool.map(priced), rareOne = r => !low(r);
    // near misses. What the Codex warns about by hand and the eight traps on a pin's page never join (traps). The others cost a card most of its credit with that partner
    const silent = (A, B) => offers(A, "etb_silencer").some(s => (s.types || []).some(t => offers(B, "enters_value").some(v => (v.types || B.types).indexOf(t) >= 0) || t === "creature" && wants(B, "creature_enters").length || t === "artifact" && wants(B, "artifact_enters").length));
    const warns = (A, B) => { const f = recordOf(A) || A; return ((f.partners || {}).avoid || []).some(p => p.name === B.name); }, missing = {}, clash = (r, H) => silent(r, H.record) || silent(H.record, r) || warns(H.record, r);
    const snagged = r => core.some(H => { const e = linkOf(H).get(r.name); return !!e && e.snags.some(s => s.mine && s.tempt >= 0.55) && !e.jobs.some(j => j.s > 0.45); }), bars = r => core.some(H => clash(r, H)) || snagged(r);
    const free = { rare: all ? 99 : CAP.rare - held("rare"), mythic: all ? 99 : CAP.mythic - held("mythic") };
    elite.forEach(priced);
    // v2.4: the clock of this deck. Pins and Co-Pilots are the core: they are cast first, and each of them watches for its own fuel. The lead pin counts as drawn
    const side = lib.side || (lib.side = arena(field)), paidForLands = l => l.some(H => H.tier >= 2 && H.record.signals.wants.some(w => w.kind === "land_enters" && w.weight >= 2 && !w.once)), known1 = r => recOf[r.name] || r, chief = ranked0(guests);
    function ranked0(l) { return l.slice().sort((a, b) => b.tier - a.tier || b.copies - a.copies || a.at - b.at)[0]; }
    const setting = (H0, others) => {                              // H0: the core. others: every card that may join it
      const st = stage(), hearts = {}, all = {}, coreRows = H0.map(H => { hearts[H.name] = H; const A = all[H.name] = st.actor(reading(o.match, known1(H.record)), H.name), lead = !!chief && H.name === chief.name; return new Row(A, H.copies, true, lead, H.pilot ? 0 : lead ? 1 : 0.6); });
      others.forEach(r => { if (!all[r.name]) all[r.name] = st.actor(reading(o.match, r), ""); }); const body = st.actor(PLAIN_BODY, ""), answer = st.actor(PLAIN_ANSWER, ""), test = A => (name, kind) => { if (A.P.name === name) return 0; const e = linkOf(hearts[name]).get(A.P.name); return e && e.jobs.some(j => j.dir === "feeds_me" && j.want && j.want.kind === kind) ? 1 : 0; };
      Object.keys(all).forEach(n => st.feeds(all[n], test(all[n]))); [body, answer].forEach(A => st.feeds(A, () => 0)); const env = table(side, landCount, paidForLands(H0) ? 8 : 0, hueShare, st, o.match); return { all: all, core: coreRows, body: body, answer: answer, run: (rows, tell) => run(rows, env, tell) };
    };
    const seatsLeft = Math.max(0, need), pace = (seeds, cards) => glue => { const S = setting(seeds, glue.concat(cards)), taken = {}, rows = S.core.concat(glue.map(r => { taken[r.name] = true; return new Row(S.all[r.name], 3); }), [new Row(S.answer, Math.min(8, seatsLeft))]), rest = Math.max(4, seatsLeft - 8 - 3 * glue.length), base = S.run(rows.concat([new Row(S.body, rest)])); return r => { const c = lib.byName[r.name], n = Math.min(rest, c.legendary ? 3 : c.mv >= 5 ? 2 : c.mv === 4 ? 3 : 4), A = S.all[r.name] || null; if (!A || taken[r.name]) return A ? base - S.run(rows.map(q => q.A === A ? new Row(S.body, 3) : q).concat([new Row(S.body, rest)])) : 0; return S.run(S.core.concat([new Row(A, n, true)], rows.slice(S.core.length), [new Row(S.body, rest - n)])) - base; }; };
    const makesBodies = r => !!o.match.util.physOf && o.match.util.physOf(r).some(e => e[1] === "tokens" && !/^(?:etb|cast|dies|late|always|sometimes)$/.test(e[0]) && !(e[4] || {}).e && !(e[4] || {}).v && !(e[4] || {}).q && !((e[4] || {}).c > 3));
    // Stage 1. The chosen Co-Pilot's own page is asked, too: a card that warns about your pin there is not the one. Its set file may still have to be loaded (o.full, build() below)
    const no = {}; (o.skip || []).forEach(n => { no[n] = true; }); let pilots = []; if (core.length) for (;;) {
      const ask = { core: core, cands: plain, stars: all ? [] : elite, room: need >= 12, linkOf: linkOf, field: field, match: o.match, recOf: recOf, dye: dyeing || undefined, pace: o.match.util.physOf ? pace(core, plain.concat(elite).map(q => q.r).filter(r => r.telemetry.ceilingTier >= 2)) : null, cheap: priceHere, makes: makesBodies, free: free, trace: o.traceTop, alien: r => deal.never(r.name), rare: r => !all && rareOne(r), bars: r => !!no[r.name] || bars(r) }; ask.again = r => draftPilots(Object.assign({}, ask, { again: null, only: 1, core: core.concat([Object.assign(seat({ name: r.name, record: r, tier: r.telemetry.ceilingTier, copies: 3 }, 0.8))]), pace: null, bars: q => q.name === r.name || !!no[q.name] || bars(q) })); pilots = draftPilots(ask);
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
    const crowds = jobs => { const j = jobs.find(q => q.dir === "co_pilot" && eaters[q.id] >= 2); if (!j) return 0; const fuel = o.match.util.wantsOf(j.id); return jobs.some(q => q.dir === "feeds_me" && q.want && fuel.indexOf(q.want.kind) >= 0 && q.v > 0.2 || (q.dir === "fixes_me" || q.dir === "amplify" || q.dir === "backup") && q.v > 0.2 || q.hand) ? 0 : CROWD * (eaters[j.id] >= 3 ? 1.3 : 1); };
    const items = plain.filter(q => !joined[q.r.name] || !pilots.some(p => p.name === q.r.name)).map(q => {
      const c = q.c, r = q.r; const jobs = allJobs(r, wide, linkOf, field), x = /\{X\}/.test(r.cost), a = answer(c) && !x && !narrow(r) && !(c.score.sweepOwn > 0 && bodies0 >= 4), early = firstTurn(r) <= 2, go = body(r) && (r.bottlenecks.all || []).some(f => f.flag === "combat_damage_player_gate" || f.flag === "chump_blocked_no_evasion") ? passes(field, r, Math.max(3, Math.min(5, c.mv + 1))) : 1;
      const dilutes = steep >= 0.7 && !jobs.some(j => /\|(?:for|hand)\./.test(j.key)) && !a ? 0.12 * steep : 0, half = c === q.c0 ? 0 : 0.03;
      return { name: r.name, c: c, r: r, mv: Math.round(priceOf(r)), copies: copiesAt(c, r), paint: (paints[0] && c.pips[paints[0]] > 0 ? 1 : 0) + (paints[1] && c.pips[paints[1]] > 0 ? 2 : 0), legend: c.legendary, base: (jobs.some(j => j.hand) ? Math.max(0, 0.13 * Math.min(2.2, q.q)) : 0.13 * Math.max(-2, Math.min(2.2, q.q))) - (a ? 0.08 * Math.max(0, q.q) : 0) - 0.25 * (1 - go) - ((r.bottlenecks.all || []).some(f => f.flag === "combat_restriction") ? 0.15 : 0) + (chosen[r.name] || 0) - dilutes - half - crowds(jobs) - 0.02 * priceOf(r) - (dead(r) ? 0.13 * Math.max(0, Math.min(2.2, q.q)) + 0.15 : 0), answer: a ? Math.max(0.3, Math.min(1, 0.45 + 0.17 * price(c))) : 0, early: early, body: body(r), leans: null, hand: jobs.some(j => j.hand && pinned[j.core.name]), swift: jobs.some(j => /\|fix\.haste$/.test(j.key) || j.link && /^haste_/.test(j.link.id)), pay: jobs.map((j, i) => ({ key: j.key, v: j.v * Math.pow(GAMMA, i) * (i && c.mv <= 2 ? GLUE : 1) })), jobs: jobs, sum: packed(jobs, priceOf(r)) };
    }).filter(it => !(/\{X\}/.test(it.r.cost) && it.sum < 0.5) && !(wide.length && (bars(it.r) || pilots.some(p => { const H = wide.find(h => h.name === p.name); return clash(it.r, H); }))) && !(it.c.legendary && it.c.mv > 5 && it.sum < 0.5));
    const top = (f, v, n) => items.filter(f).sort((a, b) => v(b) - v(a) || (a.name < b.name ? -1 : 1)).slice(0, n), few = {}; [top(it => it.sum > 0.2, it => it.sum + it.base, 110), top(it => it.answer, it => it.answer + it.base + 0.5 * it.sum, 24), top(it => true, it => it.base, 36), items.filter(it => chosen[it.name])].forEach(l => l.forEach(it => { if (few[it.name] === undefined) { it.leans = waits(it.name); few[it.name] = deal.never(it.name) ? null : it; } }));
    // v2.4: engines that almost got the seat of a Co-Pilot. They stand on the bench, against the Co-Pilot that they would replace
    const rivals = (pilots.next || []).map(r => items.find(it => it.name === r.name)).filter(it => it && !deal.never(it.name) && !pilots.some(p => { const H = wide.find(h => h.name === p.name); return clash(it.r, H); }));
    // v2.4: every candidate as the clock sees it, and what a playset of it does in a deck of plain cards around the core
    const board = o.match.util.physOf && !o.still ? setting(wide, Object.keys(few).map(n => few[n]).filter(Boolean).map(it => it.r).concat(rivals.map(it => it.r))) : null, linked0 = name => core.some(H => { const e = linkOf(H).get(name); return !!e && e.jobs.some(j => j.s > 0.3) || ((H.record.partners || {}).pin || []).some(p => p.name === name); });
    if (board) { const a = Math.min(goal, seats), whole = board.run(board.core.concat([new Row(board.answer, a), new Row(board.body, Math.max(0, seats - a))])); Object.keys(few).forEach(n => { const it = few[n]; if (!it) return; const k = Math.min(it.copies, Math.max(1, seats)); it.actor = board.all[n]; it.tempo = TEMPO * (board.run(board.core.concat([new Row(board.answer, it.answer ? Math.max(0, a - k) : a), new Row(board.body, Math.max(0, seats - a - (it.answer ? 0 : k))), new Row(it.actor, k)])) - whole) / k; it.seed = linked0(n); }); }
    rivals.forEach(it => { it.actor = board ? board.all[it.name] : null; });
    // The seed's own axis has a floor: Co-Pilots may add to what works for your pin, and they may not push it out
    const pilotSeeds = sum(pilots, p => linked0(p.name) ? p.copies : 0), stockBy = {}; Object.keys(few).map(n => few[n]).filter(it => it && it.seed && it.sum + it.base > 0.3).forEach(it => { const p = it.pay.filter(q => core.some(H => q.key.indexOf(H.name + "|") === 0) || q.key.indexOf("squad|") === 0).sort((a, b) => b.v - a.v)[0], k = p ? p.key : it.hand ? "hand" : "|other"; stockBy[k] = (stockBy[k] || 0) + it.copies; });
    // four cards that give haste are enough, and the tenth does nothing more. Fuel is another matter: there is hardly ever too much of it
    const useful = k => { const n = k.slice(k.lastIndexOf("|") + 1); return n.indexOf("for.") === 0 ? 1.6 * (capOf[k] || 11) : n === "fix.haste" ? 4 : n === "fix.shield" ? shields : n.indexOf("fix.") === 0 ? 6 : n.indexOf("hand") === 0 ? 24 : 7; }, stock = sum(Object.keys(stockBy), k => Math.min(useful(k), stockBy[k])), seedFloor = board && core.length ? Math.round(Math.min(SEED_FLOOR * need, pilotSeeds + 0.8 * stock)) : 0;
    const at = x => Math.round(priceOf(known1(x.r))), kindCache = new Map(), F = fillDeck({ tempo: board && { fixed: board.core, run: board.run, plain: board.body }, floor: seedFloor, seedStart: pilotSeeds, rivals: rivals, seats: pilots.map(p => ({ name: p.name, n: p.copies, at: spells.length ? wide.findIndex(H => H.name === p.name) : -1 })).filter(p => p.at >= 0), angle: (it, a, b, engine, saves) => angleOf(it, a, b, engine, core.find(H => H.name === (chief || {}).name) || core[0], saves),
      items: Object.keys(few).sort().map(n => few[n]).filter(Boolean), need: seats, capOf: capOf, shields: shields, answers: goal, early: 15, bodies: spellCore && !bodyCore ? 9 : 14, fixed: rowsOf.map(x => ({ r: x.r, n: x.copies })),
      start: { early: n0(x => firstTurn(x.r) <= 2), dear: n0(x => at(x) >= 4), top: n0(x => at(x) >= 5), three: n0(x => at(x) === 3), bodies: bodies0, answers: sum(rowsOf, x => answer(x.card) ? x.copies : 0), kills: sum(rowsOf, x => answer(x.card) ? x.copies : 0), paint: [0, 1].map(i => paints[i] ? n0(x => x.card.pips[paints[i]] > 0) : 0) },
      isKind: (g, r) => { let m = kindCache.get(g); if (!m) kindCache.set(g, m = {}); return m[r.name] === undefined ? (m[r.name] = !!o.match.isKind(g, r)) : m[r.name]; }
    });
    if (o.trace) o.trace({ pilots: pilots, core: wide, items: items, rows: F, goal: goal, shields: shields, exposed: exposed, field: field, steep: steep, clock: F.tell, floor: seedFloor, side: side });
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
    // v2.4: a land that fetches a basic needs one of each color to find. So the lighter color of such a deck keeps four basics as well
    if (sent) for (;;) { const b = lands.filter(l => l.basic).sort((a, c) => a.copies - c.copies || (a.name < c.name ? -1 : 1)); if (b.length !== 2 || b[0].copies >= 4 || b[1].copies < 6) break; b[0].copies++; b[1].copies--; }

    // v2.4: how this list wins, and which cards just missed it
    const leader = chief && known1(chief.record), readable = !!F.tell && !!leader && core.some(H => H.name === leader.name), seen1 = it => ({ r: it.r, jobs: it.jobs.map(j => Object.assign({ key: j.key }, j)), kill: it.answer ? 1 : 0 });
    const rows1 = rowsOf.filter(x => wide.some(H => H.name === x.card.name)).map(x => ({ r: known1(x.r), n: x.copies, jobs: [], kill: answer(x.card) ? 1 : 0 })).concat(F.rows.map(q => Object.assign(seen1(q.it), { n: q.n })), lands.filter(l => !l.basic && l.fetch).map(l => ({ r: recOf[l.name], n: l.copies, land: true, kill: 0 }))), story = (tell, rows) => readable ? winPlan({ tell: tell, lead: leader, answers: sum(rows, q => q.kill * q.n), rows: rows }) : "";
    const win = story(F.tell, rows1), bench = (F.bench || []).map(b => ({ name: b.it.name, copies: b.n, out: b.out.name, engine: !!b.engine, rarity: b.it.c.rarity, mv: b.it.c.mv, angle: b.say[0], why: b.say[1], win: story(b.tell, rows1.map((q, i) => i === b.at ? Object.assign(seen1(b.it), { n: b.n }) : q)) }));
    const row = (x, part, more) => Object.assign({ name: x.card.name, copies: x.copies, rarity: x.card.rarity, mv: x.card.mv, part: part }, more);
    const cards = spells.map(p => row(p, "pin")).concat(pilots.map(p => row(p, "partner", { why: pilotWhy(p, core), copilot: true })), helpers.map(p => row(p, "partner", { why: p.why })), fill.map(f => row(f, "engine", { why: f.why })), landPins.map(p => row(p, "pin", { land: true })),
      lands.map(l => ({ name: l.name, copies: l.copies, rarity: l.rarity, mv: 0, part: "land", land: true, basic: l.basic, why: l.why })));
    const hues = WUBRG.split("").filter(x => mana.some(r => r.card.pips[x] > 0)), about = auto ? aboutColors(auto, hues) : ""; if (about) notes.unshift(about);
    const n = r => sum(cards.filter(x => x.rarity === r && !x.basic), x => x.copies), counts = { total: sum(cards, x => x.copies), lands: sum(cards.filter(x => x.land), x => x.copies), rare: n("rare"), mythic: n("mythic") };
    counts.low = counts.total - counts.rare - counts.mythic; counts.nonland = counts.total - counts.lands;
    if (counts.total !== SIZE || !all && (counts.rare > CAP.rare || counts.mythic > CAP.mythic)) return stop("The list came out at " + counts.total + " cards with " + counts.rare + " rares and " + counts.mythic + " mythics, so it was thrown away.");
    return { ok: true, list: cards, counts: counts, colors: hues.join(""), lead: lead ? lead.name : D.hero ? D.hero.name : null, plan: D.primary ? { id: D.primary.id, title: D.primary.title } : null, plan2: D.secondary ? { id: D.secondary.id, title: D.secondary.title } : null, notes: notes, copilots: pilots.map(p => p.name), win: win, bench: bench, clock: F.tell ? { kill: F.tell.kill, cum: F.tell.cum, tall: F.tell.tall, saved: F.tell.saved } : null, missing: Object.keys(missing).sort() };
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

  const API = { VERSION: "v2.4-payout-per-mana-clock", math: { reading: reading, stage: stage, run: run, arena: arena, table: table, Row: Row, tails: tails, atLeast: atLeast, PLAIN_BODY: PLAIN_BODY, PLAIN_ANSWER: PLAIN_ANSWER, TURNS: TURNS, entry: entry, readyFrom: readyFrom, firstTurn: firstTurn, soon: soon, passes: passes, fieldOf: fieldOf, parasitism: parasitism, inversions: inversions, jobsOf: jobsOf, packed: packed, GAMMA: GAMMA }, complete: complete, build: build, prepare: prepare, arenaText: arenaText, arenaName: arenaName, SIZE: SIZE, LANDS: LANDS, CAP: CAP };
  if (typeof module !== "undefined" && module.exports) module.exports = API; else root.CodexShell = API;
})(typeof globalThis !== "undefined" ? globalThis : this);
