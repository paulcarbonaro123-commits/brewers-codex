/* Brewer's Codex: fills a sketchpad up to a legal 60-card Giant-Killer list.
 *
 *   CodexShell.complete({ engine, pool, match, records, pins: [{ name, copies, record }], colors: "WU" })
 *
 * 1. Your pins stay, with the copies you chose.
 * 2. The commons and uncommons that reach out to your pins on the four channels come next (codex_match.js, the same partners the page shows).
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
  const ENOUGH = 6;                                                // so many artifacts, token makers, crimes or creatures of that size have to be in the list before a card that lives on them may join
  const WORTH = { "fuel_timing.feeds_me": 1, "fuel_timing.i_feed_it": 0.8, "bottleneck_rescue.fixes_me": 0.75, "bottleneck_rescue.i_fix_it": 0.45, loophole_key: 1, shared_fuel_squad: 0.9 };
  const sum = (list, f) => list.reduce((a, x) => a + f(x), 0), isLand = c => c.types.indexOf("land") >= 0, low = c => c.rarity === "common" || c.rarity === "uncommon";
  const plural = (n, w) => n + " " + w + (n === 1 ? "" : "s"), NAMES = { W: "white", U: "blue", B: "black", R: "red", G: "green" };
  // how many copies the engine gives a card it builds around, and how many a card that is merely good
  const seedCopies = c => c.legendary ? 3 : c.mv >= 5 ? 2 : c.mv === 4 ? 3 : 4, pickCopies = c => c.legendary ? 2 : c.mv >= 5 ? 2 : c.mv === 4 ? 3 : 4;
  // "Exile target creature that's black or red" is a sideboard card. The engine prices it as full removal, so it is kept out by the Codex's own reading.
  function narrow(r) { const a = r ? r.signals.offers.filter(x => x.kind === "removal") : []; return a.length > 0 && a.every(x => x.what && (/that(?:'s| is| are) |with (?:power|toughness|flying|mana value)/.test(x.what) || !/creature|permanent/.test(x.what))); }
  // the engine's notes, without the bookkeeping at the end of the sentence
  const short = t => String(t || "").replace(/, and about \d+ cards here [^.]*/, "").replace(/,? (?:priced against this pool's own creature curve|scored [+-][\d.]+ mana against this pool's prices)/, "").replace(/,? \d+% of the time(?= for)/, "").replace(/ is [+-][\d.]+ mana against this pool's prices/, "").replace(/^Seed card: .*$/, "The engine's starting point.").replace(/, which wants undefined/, "").replace(/colour/g, "color").replace(/^Answer: body (\S+)([^.]*?) for (\d+) mana/, "Removal on a $1$2 body for $3 mana").replace(/^Answer: answers/, "Removal: deals with").replace(/^Answer: /, "Removal: ");
  let ready = null;                                                // the engine's pool with its fitted prices, worked out once

  function prepare(engine, pool) {
    if (ready && ready.pool === pool) return ready;
    pool.forEach(c => { c.usd = Infinity; c.owned = 0; });        // prices and your collection play no part here
    const byName = {}; pool.forEach(c => { byName[c.name] = c; });
    return (ready = { pool: pool, ctx: engine.preparePool(pool), byName: byName });
  }

  // every common and uncommon that shakes hands with at least one pin, best first, with the sentence that explains it
  function reachOut(o, pins, traps) {
    const found = {}, pinned = {}; pins.forEach(p => { pinned[p.name] = true; });
    pins.forEach(p => {
      const weight = (p.tier >= 3 ? 1 : p.tier === 2 ? 0.9 : 0.6) * (0.6 + 0.1 * Math.min(4, p.copies));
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
      const best = Object.keys(per).map(k => per[k]).sort((a, b) => b.s - a.s || (a.pin < b.pin ? -1 : 1)); f.best = best[0]; f.value = best.reduce((a, l, i) => a + l.s * Math.pow(0.5, i), 0); f.pins = best.length; return f;
    }).sort((a, b) => b.value - a.value || (a.name < b.name ? -1 : 1));
  }
  // a partner that lives on artifacts, enchantments or tokens is judged by the finished list: if that holds too few of them, the list is made again without it
  function choosePartners(list, lib, colors, traps, room, spells, deal) {
    for (const out = {}; ;) { const L = partnerList(list.filter(f => !out[f.name] && !deal.never(f.name)), lib, colors, traps, room, spells), lost = L.find(x => !deal.joins(x.card, spells.concat(L))); if (!lost) return L; out[lost.card.name] = true; }
  }
  function partnerList(list, lib, colors, traps, room, spells) {
    const out = [], kinds = {}; let slots = 0, shields = 0, dear = sum(spells.filter(p => p.card.mv >= 4), p => p.copies);
    const fits = c => c && low(c) && !isLand(c) && c.standard !== false && c.mv <= 5 && !traps[c.name] && c.colors.split("").every(x => colors.indexOf(x) >= 0), pool = list.filter(f => fits(lib.byName[f.name]));
    while (slots < room && pool.length) {
      let at = -1, top = 0.42;
      pool.forEach((f, i) => { const c = lib.byName[f.name], n = pickCopies(c); if (c.mv >= 4 && dear + n > 8 || f.best.kind === "protection" && shields >= 4) return; const v = f.value * Math.pow(0.93, kinds[f.best.kind] || 0); if (v > top) { top = v; at = i; } });
      if (at < 0) break;
      const f = pool.splice(at, 1)[0], c = lib.byName[f.name], n = Math.min(pickCopies(c), room - slots); kinds[f.best.kind] = (kinds[f.best.kind] || 0) + 1;
      if (n < 2 && !c.legendary) continue; slots += n; if (c.mv >= 4) dear += n; if (f.best.kind === "protection") shields += n;
      out.push({ card: c, copies: n, why: f.best.why, pins: f.pins });
    }
    return out;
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

    // colors: yours plus those of the pins. With pins of one color and no choice of yours, the color that brings the best partners joins in
    const has = {}; String(o.colors || "").split("").forEach(x => { if (WUBRG.indexOf(x) >= 0) has[x] = true; }); spells.forEach(p => p.card.colors.split("").forEach(x => { has[x] = true; }));
    // "Whenever another Shrine you control enters" does nothing in a deck without Shrines, however well the engine prices it. A card that lives on a subtype joins
    // only when a pin has, makes or asks for that subtype. One that lives on artifacts, enchantments or tokens joins when the list holds enough of them.
    // The same goes for what has to happen: exhaust, explore or a dilemma comes from a pin or not at all, while crimes, cheap second spells, a filled graveyard,
    // creatures with power 4 and colorless, multicolored or X spells may also come from six copies in the list.
    const core = pins.map(p => p.record), leans = {}, kindOf = name => leans[name] !== undefined ? leans[name] : (leans[name] = recOf[name] && !/Land/.test(recOf[name].typeLine) ? o.match.leansOn(recOf[name], core) : null);
    const deal = { never: name => { const g = kindOf(name); return !!g && (!!g.sub && !g.either || !!g.act && !o.match.isBroad(g)); },
      joins: (c, rows) => { const g = kindOf(c.name); return !g || !deal.never(c.name) && sum(rows.filter(x => x.card.name !== c.name && recOf[x.card.name] && o.match.isKind(g, recOf[x.card.name])), x => x.copies) >= ENOUGH; } };
    const traps = {}, reach = spells.length ? reachOut(o, spells, traps) : [], value = {}; reach.forEach(f => { value[f.name] = f.value; }); const link = {}; reach.forEach(f => { link[f.name] = f.best; });
    let colors = WUBRG.split("").filter(x => has[x]), partners = choosePartners(reach, lib, colors, traps, room, spells, deal);
    if (colors.length === 1 && !o.colors) {
      const strength = P => sum(P, x => x.copies * value[x.card.name]), mono = strength(partners); let best = null;
      WUBRG.split("").forEach(x => { if (has[x]) return; const cols = WUBRG.split("").filter(y => y === x || has[y]), P = choosePartners(reach, lib, cols, traps, room, spells, deal), s = strength(P); if (!best || s > best.s) best = { x: x, s: s, cols: cols, partners: P }; });
      if (best && best.s > mono * 1.04) { notes.push("Added " + NAMES[best.x] + ", the color with the best partners for your pins. Choose the deck colors yourself to change that."); colors = best.cols; partners = best.partners; }
    }
    if (colors.length >= 4) notes.push("These pins need " + colors.length + " colors. With mostly basic lands the deck will often be short of one.");

    // what the engine may pick from: Standard commons and uncommons without the traps and without cards that would find nothing to live on. Pins and partners are
    // handed over as the cards to build around.
    const pinned = {}, joined = {}; pins.forEach(p => { pinned[p.name] = p; }); partners.forEach(p => { joined[p.card.name] = p; });
    const base = spells.concat(partners), sub = lib.pool.filter(c => pinned[c.name] || joined[c.name] || c.standard !== false && (low(c) || c.basic) && !traps[c.name] && deal.joins(c, base));
    // the strongest pin leads. Only as many pins are handed over as fill the same number of slots, because the engine deals its own playsets
    const order = spells.slice().sort((a, b) => b.tier - a.tier || b.copies - a.copies || a.at - b.at), seeds = []; let slots = 0;
    order.forEach(p => { const n = seedCopies(p.card); if (!seeds.length || slots + n <= nSpells) { seeds.push(p.name); slots += n; } }); partners.forEach(p => seeds.push(p.card.name));
    const opts = { seed: seeds, intensity: "giant_killer", pairSeed: false }, build = lane => o.engine.buildLedgerDeck({ pool: sub, full: lib.ctx }, Object.assign({}, opts, lane ? { cluster: { type: "archetype", key: lane } } : {})); if (colors.length) opts.colors = colors;
    // the plan is the one your pins star in, if these colors can support it; otherwise the engine's own pick
    const stars = {}; order.forEach(p => p.record.telemetry.archetypeLanes.forEach((l, i) => { if (l.seat === "hero" || l.seat === "amplifier") stars[l.laneId] = (stars[l.laneId] || 0) + p.copies * (p.tier || 1) * (l.seat === "hero" ? 1 : 0.5) / (1 + 0.3 * i); }));
    const lanes = Object.keys(stars).sort((a, b) => stars[b] - stars[a] || (a < b ? -1 : 1)); let D = build(lanes[0]);
    if (lanes.length && (!D.primary || D.primary.id !== lanes[0])) { const next = lanes.find(id => D.lanes.some(l => l.id === id)); D = build(next); }

    // the copy counts of pins and partners go back in, and the engine's picks fill what is left: first enough removal, then the rest of its list, best first
    const fill = [], used = {}, usable = c => !used[c.name] && !pinned[c.name] && !joined[c.name] && low(c) && !narrow(recOf[c.name]) && deal.joins(c, base); let left = need - sum(partners, p => p.copies);
    const add = (c, n, why) => { n = Math.min(n, left); if (n <= 0 || !usable(c)) return 0; used[c.name] = true; fill.push({ card: c, copies: n, why: why }); left -= n; return n; };
    const bodies = sum(spells.concat(partners).filter(p => p.card.types.indexOf("creature") >= 0), p => p.copies), answer = c => c.score && c.score.role === "interaction" && !(c.score.sweepOwn > 0 && bodies >= 6);
    let answers = sum(spells.concat(partners).filter(p => answer(p.card)), p => p.copies);
    D.deck.forEach(d => { if (answer(d.card)) answers += add(d.card, d.copies, short(d.blurb)); });
    const price = c => Math.min(c.score.q, 3) + (c.mv <= 2 ? 1 : c.mv >= 4 ? -0.5 : 0) - 0.3 * Math.max(0, Math.max.apply(null, WUBRG.split("").map(x => c.pips[x])) - 1);
    if (answers < ANSWERS) D.cands.filter(c => answer(c) && usable(c) && c.mv <= 4 && !c.legendary).map(c => ({ c: c, v: price(c) })).sort((a, b) => b.v - a.v || (a.c.name < b.c.name ? -1 : 1)).slice(0, 4).forEach(x => { if (answers < ANSWERS) answers += add(x.c, pickCopies(x.c), "Removal: one of the best-priced answers in these colors."); });
    D.deck.forEach(d => add(d.card, d.copies, link[d.card.name] ? link[d.card.name].why : !/Aura|Equipment/.test((recOf[d.card.name] || {}).typeLine || "Aura") && /^Goes on one of your creatures/.test(d.blurb) ? "Makes your creatures better, and the deck has plenty of them." : short(d.blurb)));   // when a pick also shakes hands with a pin, that sentence says more than the engine's
    const more = cheap => { if (left > 0) fill.forEach(f => { if (left <= 0 || f.card.legendary || cheap && f.card.mv > 3) return; const n = Math.min(4 - f.copies, left); if (n > 0) { f.copies += n; left -= n; } }); };
    more(true);                                                    // still short: full playsets of the cheap cards,
    if (left > 0) D.deck.forEach(d => (d.runnerUps || []).forEach(r => add(r.card, pickCopies(r.card), "Next in line for the same job as " + d.card.face.split(",")[0] + ".")));   // then the cards that just missed the cut,
    more(false);                                                   // then more copies of the rest
    const rows = spells.map(p => ({ card: p.card, copies: p.copies })).concat(partners, fill), lands = [], spare = landCount - nLandPins + Math.max(0, left);
    if (left > 0) notes.push("The engine ran out of good cards in these colors, so " + plural(left, "extra land") + " fill the deck. Add a color to get better cards.");
    if (spare > 0) o.engine.allocateLands(rows, sub.filter(c => !pinned[c.name]), spare, "giant_killer").lands.forEach(l => lands.push({ name: l.basic || l.card.name, copies: l.copies, basic: !!l.basic, rarity: l.card ? l.card.rarity : "common", why: short(l.why) }));

    const row = (x, part, more) => Object.assign({ name: x.card.name, copies: x.copies, rarity: x.card.rarity, mv: x.card.mv, part: part }, more);
    const cards = spells.map(p => row(p, "pin")).concat(partners.map(p => row(p, "partner", { why: p.why })), fill.map(f => row(f, "engine", { why: f.why })), landPins.map(p => row(p, "pin", { land: true })),
      lands.map(l => ({ name: l.name, copies: l.copies, rarity: l.rarity, mv: 0, part: "land", land: true, basic: l.basic, why: l.why })));
    const n = r => sum(cards.filter(x => x.rarity === r && !x.basic), x => x.copies), counts = { total: sum(cards, x => x.copies), lands: sum(cards.filter(x => x.land), x => x.copies), rare: n("rare"), mythic: n("mythic") };
    counts.low = counts.total - counts.rare - counts.mythic; counts.nonland = counts.total - counts.lands;
    if (counts.total !== SIZE || counts.rare > CAP.rare || counts.mythic > CAP.mythic) return stop("The list came out at " + counts.total + " cards with " + counts.rare + " rares and " + counts.mythic + " mythics, so it was thrown away.");
    return { ok: true, list: cards, counts: counts, colors: WUBRG.split("").filter(x => rows.some(r => r.card.pips[x] > 0)).join(""), lead: order.length ? order[0].name : D.hero ? D.hero.name : null, plan: D.primary ? { id: D.primary.id, title: D.primary.title } : null, plan2: D.secondary ? { id: D.secondary.id, title: D.secondary.title } : null, notes: notes };
  }

  // the text MTG Arena imports. A card with a second face is listed by its front name; a Room or another split card keeps both halves.
  const arenaName = (name, backType) => name.indexOf(" // ") < 0 || /Room|Split/.test(backType || "") ? name : name.split(" // ")[0];
  const arenaText = rows => "Deck\n" + rows.filter(r => r.copies > 0).map(r => r.copies + " " + arenaName(r.name, r.backType)).join("\n") + "\n";

  const API = { complete: complete, prepare: prepare, arenaText: arenaText, arenaName: arenaName, SIZE: SIZE, LANDS: LANDS, CAP: CAP };
  if (typeof module !== "undefined" && module.exports) module.exports = API; else root.CodexShell = API;
})(typeof globalThis !== "undefined" ? globalThis : this);
