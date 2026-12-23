/* Brewer's Codex: fills a sketchpad up to a legal 60-card Giant-Killer list.
 *
 *   CodexShell.complete({ engine, pool, match, records, pins: [{ name, copies, record }], colors: "WU" })
 *
 * 1. Your pins stay, with the copies you chose. If none of them has a colored mana cost (artifacts, Spacecraft, lands) and you chose no colors, the list
 *    gets the two colors that bring the best partners along. A pin that needs green mana for its ability, or makes it, always gets a deck with green in it.
 *    A land next to a colored pin adds the colors that its abilities cost, unless you chose the colors. So does any other card with such an ability
 *    (Mardu Monument, Koya with her {2}{W}{B}), and a card whose Adventure or Omen half has a color that its own cost lacks (Twining Twins).
 *    Hybrid mana needs one of its two colors. A {B/R} card beside a black pin does not make the deck red, and it may join a deck with only one of the two.
 * 2. The commons and uncommons that reach out to your pins on the four channels come next (codex_match.js, the same partners the page shows). A card whose
 *    ability costs a color that the deck does not have stays out.
 * 3. The frozen deck engine (event_ledger_v06_2.js, used exactly as it is) fills the rest: removal, card flow and the curve. Its allocateLands() deals the lands.
 *
 * Always true for the result: 60 cards, at most 4 rare and 4 mythic copies (lands included), at most 4 copies of a card, and every card that
 * you did not pin yourself is a common or an uncommon. Near-miss traps of your pins are never added, and neither is a card that lives on
 * something your pins do not bring: a subtype (a Shrine payoff without Shrines) or a rare mechanic (exhaust, explore, turning cards face up).
 * What many decks do (crimes, a second spell, big creatures, multicolored spells, {X}) has to be in the list often enough first. No randomness, no network.
 * The same file runs in Node, in a page and in Apps Script.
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

  function complete(o) {
    const lib = prepare(o.engine, o.pool), stop = text => ({ ok: false, problem: text }), notes = [], recOf = {}; o.records.forEach(r => { recOf[r.name] = r; });
    const pins = (o.pins || []).map((p, i) => { const r = p.record || recOf[p.name]; return { card: lib.byName[p.name], record: r, name: p.name, copies: Math.max(1, Math.round(p.copies || 1)), tier: r ? r.telemetry.ceilingTier : 0, at: i }; });
    const unknown = pins.filter(p => !p.card || !p.record); if (unknown.length) return stop(unknown.map(p => p.name).join(", ") + " is not in the card pool. Remove it and try again.");
    const out = pins.filter(p => p.card.standard === false); if (out.length) return stop(out.map(p => p.name).join(", ") + " is not legal in Standard. Remove it and try again.");
    const many = pins.filter(p => p.copies > o.match.util.copyLimit(p.record)); if (many.length) return stop("A deck holds at most 4 copies of " + many.map(p => p.name).join(", ") + ".");
    const held = r => sum(pins.filter(p => p.card.rarity === r), p => p.copies);
    if (held("rare") > CAP.rare || held("mythic") > CAP.mythic) return stop("The limit is 4 rare and 4 mythic copies. You have " + held("rare") + " rare and " + held("mythic") + " mythic.");
    const spells = pins.filter(p => !isLand(p.card)), landPins = pins.filter(p => isLand(p.card)), nSpells = sum(spells, p => p.copies), nLandPins = sum(landPins, p => p.copies);
    if (nSpells > SIZE - FEWEST_LANDS) return stop(plural(nSpells, "nonland card") + " pinned, and a deck needs at least " + FEWEST_LANDS + " lands. Remove " + (nSpells - (SIZE - FEWEST_LANDS)) + ".");
    if (nLandPins > 28) return stop(plural(nLandPins, "land") + " pinned, which leaves too little room for spells. Keep 28 or fewer.");
    const landCount = Math.max(nLandPins, Math.min(LANDS, SIZE - nSpells)), need = SIZE - landCount - nSpells, room = Math.max(0, Math.min(PARTNER_SLOTS, need - KEEP_FOR_ENGINE));

    // colors: yours plus those of the pins. With pins of one color and no choice of yours, the color that brings the best partners joins in. Without any color, openColors() chooses
    const has = {}; String(o.colors || "").split("").forEach(x => { if (WUBRG.indexOf(x) >= 0) has[x] = true; }); const wish = spells.map(p => needs(p.card)); wish.forEach(n => n.firm.forEach(x => { has[x] = true; }));
    // hybrid symbols that these colors do not pay yet: both halves, as long as that makes two colors. Otherwise the fewest colors that pay for all of them
    const firm = Object.keys(has), unpaid = [].concat.apply([], wish.map(n => n.either)).filter(l => !l.some(x => has[x])), both = WUBRG.split("").filter(x => unpaid.some(l => l.indexOf(x) >= 0));
    if (unpaid.length) { let pick = both; if (o.colors || firm.length + both.length > 2) for (let bits = 1; bits < 1 << both.length; bits++) { const set = both.filter((x, i) => bits >> i & 1); if (set.length < pick.length && unpaid.every(l => l.some(x => set.indexOf(x) >= 0))) pick = set; } pick.forEach(x => { has[x] = true; }); }
    // A land next to a colored pin has a say as well: Temporal Anomaly costs green mana to use, so beside a white card the deck is white and green. Colors that you chose yourself stay as they are
    const mine = Object.keys(has).join(""), dyers = spells.some(p => p.card.colors) ? pins.map(p => dye(p, mine)).filter(t => t.pays) : [], asked = o.colors ? [] : dyers.filter(t => t.pays.split("").some(x => !has[x])), news = WUBRG.split("").filter(x => !has[x] && asked.some(t => t.pays.indexOf(x) >= 0)); news.forEach(x => { has[x] = true; });
    // "Whenever another Shrine you control enters" does nothing in a deck without Shrines, however well the engine prices it. A card that lives on a subtype joins
    // only when a pin has, makes or asks for that subtype. One that lives on artifacts, enchantments or tokens joins when the list holds enough of them.
    // The same goes for what has to happen: exhaust, explore or a dilemma comes from a pin or not at all, while crimes, cheap second spells, a filled graveyard,
    // creatures with power 4 and colorless, multicolored or X spells may also come from six copies in the list.
    const core = pins.map(p => p.record), leans = {}, kindOf = name => leans[name] !== undefined ? leans[name] : (leans[name] = recOf[name] && !/Land/.test(recOf[name].typeLine) ? o.match.leansOn(recOf[name], core) : null);
    const deal = { never: name => { const g = kindOf(name); return !!g && (!!g.sub && !g.either || !!g.act && !o.match.isBroad(g)); },
      joins: (c, rows) => { const g = kindOf(c.name); return !g || !deal.never(c.name) && sum(rows.filter(x => x.card.name !== c.name && recOf[x.card.name] && o.match.isKind(g, recOf[x.card.name])), x => x.copies) >= ENOUGH; } };
    // whose partners come along? Those of the spells. When no pin has a colored mana cost, the lands speak, too
    const open = pins.length > 0 && !spells.some(p => p.card.colors), guests = open ? pins : spells;
    const traps = {}, reach = guests.length ? reachOut(o, guests, traps, open) : [], value = {}; reach.forEach(f => { value[f.name] = f.value; }); const link = {}; reach.forEach(f => { link[f.name] = f.best; });
    // a partner also has to fit with its abilities: the engine never picks a card whose ability costs a color that the deck does not have
    const payable = (f, cols) => canPay(recOf[f.name], cols), castable = (f, cols) => { const c = played(lib, lib.byName[f.name], cols); return !!c && low(c) && !isLand(c) && !traps[f.name] && c.colors.split("").every(x => cols.indexOf(x) >= 0) && payable(f, cols); };
    const choose = cols => choosePartners(reach.filter(f => payable(f, cols)), lib, cols, traps, room, spells, deal).map(x => Object.assign(x, { value: value[x.card.name] }));
    const auto = open && !o.colors ? openColors(pins, reach, choose, castable) : null; let colors = auto ? auto.cols : WUBRG.split("").filter(x => has[x]), partners = auto ? auto.partners : choose(colors);
    if (news.length) { const who = asked.filter(t => news.some(x => t.pays.indexOf(x) >= 0)), names = who.map(t => t.name).join(", ").replace(/, ([^,]*)$/, " and $1"), halves = who.filter(t => t.half).length;
      notes.push("Added " + inWords(news) + ", because " + (who.length > 1 ? !halves ? "the abilities of " + names + " cost" : halves === who.length ? "the other halves of " + names + " cost" : names + " need" : who[0].half ? "the other half of " + who[0].name + " costs" : "an ability of " + who[0].name + " costs") + " that mana. Choose the deck colors yourself to change that."); }
    if (!auto) {
      const T = open ? pins.map(tint) : dyers.map(t => ({ name: t.name, need: t.pays })), none = WUBRG.split("").filter(x => colors.indexOf(x) < 0 && T.some(t => t.need.indexOf(x) >= 0)), who = T.filter(t => none.some(x => t.need.indexOf(x) >= 0));
      if (none.length) notes.push((who.length > 1 ? "Some of your pins need " : who[0].name + " needs ") + inWords(none) + " mana, and your colors have none.");
    }
    if (colors.length === 1 && !o.colors && !open) {
      const strength = P => sum(P, x => x.copies * x.value), mono = strength(partners); let best = null;
      WUBRG.split("").forEach(x => { if (has[x]) return; const cols = WUBRG.split("").filter(y => y === x || has[y]), P = choose(cols), s = strength(P); if (!best || s > best.s) best = { x: x, s: s, cols: cols, partners: P }; });
      if (best && best.s > mono * 1.04) { notes.push("Added " + NAMES[best.x] + ", the color with the best partners for your pins. Choose the deck colors yourself to change that."); colors = best.cols; partners = best.partners; }
    }
    spells.forEach(p => { p.card = played(lib, p.card, colors); });
    if (colors.length >= 4) notes.push("These pins need " + colors.length + " colors. With mostly basic lands the deck will often be short of one.");

    // what the engine may pick from: Standard commons and uncommons without the traps and without cards that would find nothing to live on. Pins and partners are
    // handed over as the cards to build around.
    const pinned = {}, joined = {}; pins.forEach(p => { pinned[p.name] = p; }); partners.forEach(p => { joined[p.card.name] = p; });
    const base = spells.concat(partners), sub = (colors.length ? lib.pool.map(c => played(lib, c, colors)) : lib.pool).filter(c => pinned[c.name] || joined[c.name] || c.standard !== false && (low(c) || c.basic) && !traps[c.name] && deal.joins(c, base) && !(auto && !colors.length && auto.among && c.colors.split("").some(x => auto.among.indexOf(x) < 0)));
    // the strongest pin leads. Only as many pins are handed over as fill the same number of slots, because the engine deals its own playsets
    const ranked = list => list.slice().sort((a, b) => b.tier - a.tier || b.copies - a.copies || a.at - b.at), order = ranked(spells), lead = ranked(guests)[0], seeds = []; let slots = 0;
    order.forEach(p => { const n = seedCopies(p.card); if (!seeds.length || slots + n <= nSpells) { seeds.push(p.name); slots += n; } }); partners.forEach(p => seeds.push(p.card.name));
    const opts = { seed: seeds, intensity: "giant_killer", pairSeed: false }, build = lane => o.engine.buildLedgerDeck({ pool: sub, full: lib.ctx }, Object.assign({}, opts, lane ? { cluster: { type: "archetype", key: lane } } : {})); if (colors.length) opts.colors = colors;
    // the plan is the one your pins star in, if these colors can support it; otherwise the engine's own pick
    const stars = {}; ranked(guests).forEach(p => p.record.telemetry.archetypeLanes.forEach((l, i) => { if (l.seat === "hero" || l.seat === "amplifier") stars[l.laneId] = (stars[l.laneId] || 0) + p.copies * (p.tier || 1) * (l.seat === "hero" ? 1 : 0.5) / (1 + 0.3 * i); }));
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
    const back = o.match.util.putsBack, what = o.match.util.bringsBack, plainReason = c => { const top = c.score.parts.slice().sort((a, b) => b.v - a.v)[0]; return (c.score.q >= 0 ? "Above-rate for its cost: " : "Fills the " + c.mv + "-mana slot: ") + (top ? top.label : "body") + " for " + c.mv + " mana."; };
    const told = d => {
      const t = String(d.blurb || ""), m = /^(Reanimation target|Fills the graveyard) for (.+?)(?:: a [\d.]+-mana body brought back|, which then brings a big creature back)/.exec(t), W = m ? recOf[m[2]] : /^Brings back the deck's biggest creatures/.test(t) ? recOf[d.card.name] : null; if (!W || !what || !what(W)) return short(t);   // an older codex_match.js, still in the browser's cache, can't answer
      if (m && m[1] === "Reanimation target") return back(W, recOf[d.card.name]) ? short(t) : plainReason(d.card);
      return back(W) ? short(t) : m ? "Fills the graveyard for " + m[2] + ", which brings back " + what(W) + "." : "Brings back " + what(W) + " from your graveyard.";
    };

    // the copy counts of pins and partners go back in, and the engine's picks fill what is left: first enough removal, then the rest of its list, best first
    const fill = [], used = {}, usable = c => !used[c.name] && !pinned[c.name] && !joined[c.name] && low(c) && !narrow(recOf[c.name]) && deal.joins(c, base); let left = need - sum(partners, p => p.copies);
    const add = (c, n, why) => { n = Math.min(n, left); if (n <= 0 || !usable(c)) return 0; used[c.name] = true; fill.push({ card: c, copies: n, why: why }); left -= n; return n; };
    const bodies = sum(spells.concat(partners).filter(p => p.card.types.indexOf("creature") >= 0), p => p.copies), answer = c => c.score && c.score.role === "interaction" && !(c.score.sweepOwn > 0 && bodies >= 6);
    let answers = sum(spells.concat(partners).filter(p => answer(p.card)), p => p.copies);
    D.deck.forEach(d => { if (answer(d.card)) answers += add(d.card, d.copies, told(d)); });
    const price = c => Math.min(c.score.q, 3) + (c.mv <= 2 ? 1 : c.mv >= 4 ? -0.5 : 0) - 0.3 * Math.max(0, Math.max.apply(null, WUBRG.split("").map(x => c.pips[x])) - 1);
    if (answers < ANSWERS) D.cands.filter(c => answer(c) && usable(c) && c.mv <= 4 && !c.legendary).map(c => ({ c: c, v: price(c) })).sort((a, b) => b.v - a.v || (a.c.name < b.c.name ? -1 : 1)).slice(0, 4).forEach(x => { if (answers < ANSWERS) answers += add(x.c, pickCopies(x.c), "Removal: one of the best-priced answers in these colors."); });
    D.deck.forEach(d => add(d.card, d.copies, link[d.card.name] ? link[d.card.name].why : !/Aura|Equipment/.test((recOf[d.card.name] || {}).typeLine || "Aura") && /^Goes on one of your creatures/.test(d.blurb) ? "Makes your creatures better, and the deck has plenty of them." : told(d)));   // when a pick also shakes hands with a pin, that sentence says more than the engine's
    const more = cheap => { if (left > 0) fill.forEach(f => { if (left <= 0 || f.card.legendary || cheap && f.card.mv > 3) return; const n = Math.min(4 - f.copies, left); if (n > 0) { f.copies += n; left -= n; } }); };
    more(true);                                                    // still short: full playsets of the cheap cards,
    if (left > 0) D.deck.forEach(d => (d.runnerUps || []).forEach(r => add(r.card, pickCopies(r.card), "Next in line for the same job as " + d.card.face.split(",")[0] + ".")));   // then the cards that just missed the cut,
    more(false);                                                   // then more copies of the rest
    const rows = spells.map(p => ({ card: p.card, copies: p.copies })).concat(partners, fill), lands = [], spare = landCount - nLandPins + Math.max(0, left);
    if (left > 0) notes.push("The engine ran out of good cards in these colors, so " + plural(left, "extra land") + " fill the deck. Add a color to get better cards.");
    // the lands are dealt by the mana symbols in the list. Without a colored cost on your pins, the colors of their abilities count as well, and so do those of a pinned land, of the abilities of any other pin and of an Adventure or Omen half
    const mana = rows.concat((open ? pins.map(p => [p, tint(p)]) : pins.map(p => [p, dye(p, colors.join(""))]).filter(x => isLand(x[0].card) || x[1].pays)).map(x => ({ card: { pips: WUBRG.split("").reduce((a, c) => { a[c] = colors.indexOf(c) >= 0 && x[1].pays.indexOf(c) >= 0 ? 1 : 0; return a; }, {}) }, copies: x[0].copies })));
    if (spare > 0) o.engine.allocateLands(mana, sub.filter(c => !pinned[c.name]), spare, "giant_killer").lands.forEach(l => lands.push({ name: l.basic || l.card.name, copies: l.copies, basic: !!l.basic, rarity: l.card ? l.card.rarity : "common", why: short(l.why) }));

    const row = (x, part, more) => Object.assign({ name: x.card.name, copies: x.copies, rarity: x.card.rarity, mv: x.card.mv, part: part }, more);
    const cards = spells.map(p => row(p, "pin")).concat(partners.map(p => row(p, "partner", { why: p.why })), fill.map(f => row(f, "engine", { why: f.why })), landPins.map(p => row(p, "pin", { land: true })),
      lands.map(l => ({ name: l.name, copies: l.copies, rarity: l.rarity, mv: 0, part: "land", land: true, basic: l.basic, why: l.why })));
    const hues = WUBRG.split("").filter(x => mana.some(r => r.card.pips[x] > 0)), about = auto ? aboutColors(auto, hues) : ""; if (about) notes.unshift(about);
    const n = r => sum(cards.filter(x => x.rarity === r && !x.basic), x => x.copies), counts = { total: sum(cards, x => x.copies), lands: sum(cards.filter(x => x.land), x => x.copies), rare: n("rare"), mythic: n("mythic") };
    counts.low = counts.total - counts.rare - counts.mythic; counts.nonland = counts.total - counts.lands;
    if (counts.total !== SIZE || counts.rare > CAP.rare || counts.mythic > CAP.mythic) return stop("The list came out at " + counts.total + " cards with " + counts.rare + " rares and " + counts.mythic + " mythics, so it was thrown away.");
    return { ok: true, list: cards, counts: counts, colors: hues.join(""), lead: lead ? lead.name : D.hero ? D.hero.name : null, plan: D.primary ? { id: D.primary.id, title: D.primary.title } : null, plan2: D.secondary ? { id: D.secondary.id, title: D.secondary.title } : null, notes: notes };
  }

  // the text MTG Arena imports. A card with a second face is listed by its front name; a Room or another split card keeps both halves.
  const arenaName = (name, backType) => name.indexOf(" // ") < 0 || /Room|Split/.test(backType || "") ? name : name.split(" // ")[0];
  const arenaText = rows => "Deck\n" + rows.filter(r => r.copies > 0).map(r => r.copies + " " + arenaName(r.name, r.backType)).join("\n") + "\n";

  const API = { complete: complete, prepare: prepare, arenaText: arenaText, arenaName: arenaName, SIZE: SIZE, LANDS: LANDS, CAP: CAP };
  if (typeof module !== "undefined" && module.exports) module.exports = API; else root.CodexShell = API;
})(typeof globalThis !== "undefined" ? globalThis : this);
