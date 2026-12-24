# Brewer's Codex

Every Standard card as a one-page reference sheet, and the cards that reach out to it. Phase 3. Shelves, Sketchpad and card data follow spec v2.4-payout-per-mana-clock. New in the data: how an offer grows (`scale`, `target`, `persist`, `delivery`), what makes spells cheaper (`costReduce`), and lands from the graveyard, extra land drops and earthbend as fuels of their own.
Plain JavaScript, no packages to install, no cost. The only outside data is the printed card text and card facts from your own sheet. Card pictures come from Scryfall when you are online.

On your own computer, double-click `codex.html` and keep the other files next to it. To use it anywhere, and to open cards from your Google Sheet, put it online:

## Publish in 2 minutes

You need a free GitHub account. On a free account, GitHub Pages only works with a public repository. That is fine here: prices, popularity ranks and your Owned column are not in these files.

1. **Create the repository.** On github.com press **+**, then **New repository**. Name it `brewers-codex`, choose **Public**, leave the rest as it is, press **Create repository**.
2. **Upload the files in two drags.** GitHub takes up to 100 files at a time, and the folder `data` alone has a few more. So put its folder `sets` on your desktop for a moment.
   - On the new page click **uploading an existing file**. Drag everything from this folder into the window, `data` without `sets` included. Wait until the list is complete, press **Commit changes**.
   - On GitHub open the folder `data`. Press **Add file**, then **Upload files**, drag the folder `sets` in and press **Commit changes**. Then put `sets` back into `data` on your computer.
3. **Switch the page on.** Open **Settings**, then **Pages** on the left. Under **Build and deployment** keep **Deploy from a branch**, choose the branch **main** and the folder **/ (root)**, press **Save**.
4. **Open it.** A minute or two later your Codex is at `https://<github-user>.github.io/brewers-codex/codex.html`, with your GitHub name in place of `<github-user>`.
5. **Link your Google Sheet.** Press **Sheet Link** at the top of the online page, then **Copy Standard_Cards!S1 formula**. In the tab `Standard_Cards`, right-click the letter **R** above the last column, choose **Insert 1 column right**, click the new cell **S1** and paste. Every row now has a link to its page. More about it: `sheets/google_sheets_setup.md`.

`.nojekyll` is an empty file that tells GitHub to publish everything as it is. Computers like to hide it: on a Mac press Cmd + Shift + . in the Finder. If it did not arrive, press **Add file**, **Create new file**, type `.nojekyll` as the name and commit. The page also works without it.

If you use git, this does the same as steps 1 and 2, once the empty repository exists:

```
git init -b main
git add -A
git commit -m "Brewer's Codex"
git remote add origin https://github.com/<github-user>/brewers-codex.git
git push -u origin main
```

## Add hand-written sheets, set by set

Star Trek is done: 110 of its 306 cards have a hand-written sheet, and `node curate_codex.js status TRK` shows which. With the commands below you can go through a color again, or start on another set. Reality Fracture is done as well, with 124 of its 279 cards, and so is The Hobbit, with 92 of 188: `node curate_codex.js status HOB` shows the map. The program needs Node 18 or newer (nodejs.org). Open a terminal in this folder.

| Star Trek | Cards | Start with |
| --- | --- | --- |
| White | #001 to #045 | `node curate_codex.js scan TRK 1-45` |
| Blue | #046 to #090 | `node curate_codex.js scan TRK 46-90` |
| Black | #091 to #136 | `node curate_codex.js scan TRK 91-136` |
| Red | #137 to #181 | `node curate_codex.js scan TRK 137-181` |
| Green | #182 to #225 | `node curate_codex.js scan TRK 182-225` |
| Multicolor | #226 to #258 | `node curate_codex.js scan TRK 226-258` |
| Spacecraft and artifacts | #259 to #274 | `node curate_codex.js scan TRK 259-274` |
| Lands | #275 to #306 | `node curate_codex.js scan TRK 275-306` |

Reality Fracture counts its colors twice: the main set is #001 to #194, the echoed pairs are #195 to #280. One command takes both parts.

| Reality Fracture | Cards | Start with |
| --- | --- | --- |
| White | #002 to #024, #195 to #210 | `node curate_codex.js scan FRA 2-24,195-210` |
| Blue | #025 to #047, #211 to #226 | `node curate_codex.js scan FRA 25-47,211-226` |
| Black | #048 to #071, #227 to #241 | `node curate_codex.js scan FRA 48-71,227-241` |
| Red | #072 to #096, #242 to #256 | `node curate_codex.js scan FRA 72-96,242-256` |
| Green | #097 to #120, #257 to #269 | `node curate_codex.js scan FRA 97-120,257-269` |
| Multicolor | #121 to #165, #270 to #278 | `node curate_codex.js scan FRA 121-165,270-278` |
| Colorless | #001, #166 to #174, #279 and #280 | `node curate_codex.js scan FRA 1,166-174,279-280` |
| Lands | #175 to #194 | `node curate_codex.js scan FRA 175-194` |

**1. Scan.** The list shows each card with its text, ceiling tier, seats and best partners. Build-arounds of tier 2 and 3 come first, then cards whose wording may hide a rules trick. The rest are one-time effects and plain bodies: leave those, their automatic sheets are enough. To keep the list, add `> red.txt` at the end.

**2. Write.** Put the new sheets into one file, for example `red.json`. Every card in the list ends with a `patch:` line, and that is how its entry begins. You can also give the list and this chapter to Claude or Gemini and ask for the file. A complete entry looks like this one for Elim Garak:

```json
{
  "cards": {
    "TRK-106": {
      "name": "Elim Garak, Simple Tailor",
      "oracleHash": "5b9dc677",
      "telemetry": {
        "ceilingReason": "Every choice of modes drains for 2. A card that asks you to choose each turn makes him a clock.",
        "turnPlan": [
          { "step": "Turn 3", "play": "Cast him. Test of Loyalty on turn 4 already drains for 2." },
          { "step": "Every turn after", "play": "One modal card a turn. Keep two back for the last 4 life." }
        ]
      },
      "clauses": [
        { "abIndex": 2, "strategicRole": "The engine. It triggers as you choose, not as the spell resolves." }
      ],
      "techAndTraps": [
        { "kind": "loophole", "title": "A countered spell still drains", "explanation": "You choose the mode while you cast. The drain happens even if the spell is countered.", "rules": ["601.2b", "700.17"] },
        { "kind": "nonbo_trap", "title": "Two modes, one dilemma", "explanation": "Choosing two modes of one spell is still a single dilemma.", "rules": ["700.17"] }
      ],
      "partners": {
        "pin": [
          { "channel": "fuel_timing", "direction": "feeds_me", "name": "Test of Loyalty", "score": 91, "reason": "One black mana for a card and 2 life from each opponent.", "rules": ["700.17"] },
          { "channel": "fuel_timing", "direction": "feeds_me", "name": "Tal Shiar Operative", "score": 86, "reason": "A common that asks you to choose in every attack.", "rules": ["700.17"] }
        ],
        "avoid": [
          { "name": "Highly Illogical", "title": "Kicker is not a mode", "reason": "Paying kicker chooses nothing from a list, so he stays silent.", "rules": ["702.33a"] }
        ]
      }
    }
  }
}
```

**3. Check.** `node curate_codex.js merge red.json --dry-run` writes nothing. Every mistake gets its own line: a card name that does not exist, a wrong channel or seat, a rule number that is not in the rulebook, a card listed as its own partner, a card text that has changed since.

**4. Add.** `node curate_codex.js merge red.json` puts the sheets into `data/curated/TRK_overrides.json`, builds again, and names the files that changed. If anything is wrong, nothing is written at all.

**5. Look.** `node curate_codex.js status TRK` shows a map of the set and what is still open. Reload `codex.html` to read the new sheets.

**6. Put it online, in two drags.** GitHub takes up to 100 files at a time, so the folder `data` goes up in two parts. On GitHub open the folder `data` first.

- Drag 1: press **Add file**, **Upload files**, drag the folder `sets` in and commit.
- Drag 2: open `data` once more, press **Add file**, **Upload files**, drag in everything else that lies in `data` on your computer (`curated`, `source` and the single files) and commit.

GitHub keeps only what changed. If you still see the old sheets, press Ctrl + F5 (Mac: Cmd + Shift + R). The browser may keep old files for ten minutes.

Other sets work the same way: `node curate_codex.js scan BLB`. A single card: `node curate_codex.js scan TRK Scotty`. All sets at a glance: `node curate_codex.js status`.

### What an entry can hold

| Field | Meaning |
| --- | --- |
| `name`, `oracleHash` | Always needed. The second is a fingerprint of the printed text. The scan prints both |
| `telemetry` | `ceilingTier` 0 to 3 with its `ceilingReason`. `archetypeLanes` with `laneId` and `seat`: hero, enabler, amplifier, interaction or finisher. `turnPlan` with `step` and `play`. `modes` lists what you can pay for besides the mana cost. `activationMana` adds up what the card needs on the battlefield before it does its job: an equip, a level, an exhaust. Rows with `worksFrom` (from your hand or graveyard), `optional` (spare mana on a card that already works) or `perTrigger` ("you may pay {1}" in a trigger) are listed and not counted. Of the rows marked `either` only the cheapest counts. `remove` takes a row out |
| `clauses` | A note on one line of the text. `abIndex` is the number of the line |
| `techAndTraps` | `kind` is loophole, hidden_mode or nonbo_trap |
| `bottlenecks` | `survivalRisks`, `combatBlockers`, `tempoLag`, `resourceTaxes` and `extraHazards`, each with `flag`, `severity` 1 to 3 and `note` |
| `partners.pin` | `channel` and `direction`: fuel_timing (feeds_me, i_feed_it), bottleneck_rescue (fixes_me, i_fix_it), loophole_key (key_to_me, i_am_the_key) or shared_fuel_squad (co_pilot). `score` goes from 1 to 99. `flaw` names the bottleneck that a rescue fixes |
| `partners.avoid` | Near-miss traps: they look right and are not |
| `signals` | What the matcher reads on the card. `scale` on an offer says how it grows: `double`, `per_board` or `flat`. `costReduce` lists what makes this card or your other cards cheaper. Both are worked out from the text, also for lines that you add by hand. `gate` on an offer names what that ability waits for: a special kind of card, a size such as power 4 or greater, or a deed such as committing a crime. `acts` lists the deeds that the card does itself, 1 once and 2 again and again. Change signals only when the automatic reading is wrong |

- Write only what you want to change. Everything else stays automatic.
- A patch adds and changes. It never drops a note that it does not name.
- Lists are matched item by item: clauses by `abIndex`, bottlenecks by `flag`, rules notes by `title`, seats by `laneId`, turn steps by `step`, partners by `name` and `channel`, signals by `kind` and `src`. If one line gives two signals of the same kind, `"nth": 2` means the second one.
- `"remove": true` takes an item out. `"replaces": "<id>"` puts your rules note in the place of an automatic one. The scan lists the ids as "automatic notes".
- A card of tier 0 or 1 can't be a hero.

## Using the page

Every card has an address: `codex.html#TRK-005`, or `codex.html#TLA-mai-jaded-edge` when the collector number is not in the data. The set and the printed name work too, like `codex.html#BLB-Artist%27s%20Talent`. Back and Forward work.

| On the page | What it does |
| --- | --- |
| Search box, or press `/` | Finds cards by name, creature type, keyword, set code or number. Words combine: `trk officer` |
| Sheet Link | The two formulas that open any card from your Google Sheet, ready to paste |
| Set explorer | Any set, with filters for tier 2 and 3, commons and uncommons, curated cards and colors |
| Left and right arrow keys | The previous and next card of the set |
| Pop-off mana | The mana cost plus the abilities that the card needs on the battlefield. Next to it stands every ability with its price. The ones marked (optional), (from hand) or (from graveyard) are not in the number, nor is "you may pay" in a trigger. Of those marked (one of 3) only the cheapest is |
| A bottleneck with rescues | Click it and channel 2 shows only the cards that fix it |
| Giant-Killer low-rarity mode | On from the start. Commons and uncommons fill the lists, the two best rares or mythics of each channel stand apart |
| + | Pins a card to the sketchpad at the bottom. It stays there when you close the page |
| Complete 60-card Giant-Killer shell | Fills the list around your pins, with at most 4 rares and 4 mythics. First it looks for one or two Co-Pilots, see below. If your pins have no colored mana cost (artifacts, Spacecraft, lands), the list gets the two colors with the best partners for them, and always the color that a pin needs for its ability. Next to a colored card, an ability that costs another color adds that color, on a land and on any other pin. A hybrid symbol such as {B/R} is content with one of its two colors. Press the deck colors first if you want others. A partner whose ability costs a color that the deck does not have stays out. A card that lives on something your pins do not bring stays out: a Shrine payoff, for example, or one that waits for exhaust abilities. If it waits for something common, such as life gain or a creature with power 4, it may join when at least six cards in the list take care of that |

| How this deck wins | Two sentences above the finished list: what does the damage, what feeds it, around which turn it is over, and what protects the plan. If you change the list by hand, the page tells you that the text is older than the list |
| Flex bench | Five or six cards below the list that just missed it, each with one line about the direction it takes the deck in. **Swap in** puts one into the list, in the place of the card named in its line. **Swap back** takes it out again. **+** pins it for the next build |

| Channel | Question it answers |
| --- | --- |
| `fuel_timing` | Who feeds this card, in a window where it can use the fuel? And whom does it feed? |
| `bottleneck_rescue` | Who cures its printed weakness cheaply? And whose weakness does it cure? |
| `loophole_key` | Which card turns one of its rules quirks into an advantage? |
| `shared_fuel_squad` | Which second threat runs on the same engine? |

### Giant-Killer or all rarities

The first line of the open Sketchpad has a switch. **Giant-Killer** is how it starts: commons and uncommons, and at most 4 rare and 4 mythic copies. With **All rarities** any card may join, and the two limits are gone. The Sketchpad remembers your choice. If a list is there already, the switch builds it anew at once.

### How the Sketchpad builds a deck

1. **Your pins and their Co-Pilots.** With one pin the deck gets one or two Co-Pilots by itself: second engines of tier 2 or 3 that live on the same cheap cards as your pin. With several pins it is one at most, and none if you already pinned three engines. Commons and uncommons come first. A rare or mythic Co-Pilot joins only if none of them fits and your pins leave its copies free. Under every Co-Pilot stands why it is there. Do you want another one? Pin a card of your own, and complete again.
2. **No mixed soup.** An engine that counts cards of one kind (each Halfling, each Mountain, six counters) only takes a Co-Pilot that counts the same kind. If there is none, it stays alone, and the page says so.
3. **Every other card is judged by all its jobs for the whole core.** A second and a third job count 55% and 30%, and a little more on cards for one or two mana. Two sentences about the same ability are one job.
4. **Time and mana.** A helper that is ready before the card it helps counts more than one for the same turn or later. Ready means that you can pay for the card and for the ability that makes the link: a two-mana card whose ability costs {4}{W} is ready on turn 5. Ninjutsu, sneak and web-slinging count with the mana they cost, from turn 2 on, and so do warp and impending. A Co-Pilot with flash does not fight with your pin for the same turn. A creature that has to attack or tap first needs one turn more (rule 302.6), unless it has haste or flash. An Adventure half, warp, plot or cycling can make a card early.
5. **Costs that pay.** Does a card return a creature to your hand, sacrifice, discard, tap something or cost life? Then cards that like that count more: a creature with an enters ability, tokens, a card that works from the graveyard.
6. **Blockers and removal.** How often an attacker gets through is worked out from the sizes of all Standard creatures by mana value. Attackers that are stopped count less, and cards that work against a full board count more. Fragile creatures for three to five mana get more shields, and cores without creatures get more removal.
7. **What an ability costs, and what stays.** A link through an ability that costs mana each time counts less than a free one. From four mana on it also has to beat the engine's own fuel: if a land drop or a cheap spell does the same for less, it falls behind that. Counters, tokens and cards stay, power until end of turn does not, so an engine that only grows for a turn counts less. One for a single mana that keeps what it gets counts a little more.
8. **Enough of the same.** Once two or three cards of the core live on one trigger, the list wants cards that bring that trigger, protect the core or do another job. One more card that only lives on the trigger counts less. A core that is paid for lands also gets up to eight lands that fetch another land, in place of basic lands.
9. **Curve and last check.** The first six removal cards come before everything that is merely good. The list wants enough plays for one or two mana, about seven cards for three and five for four or more. At the end it swaps single cards as long as the whole list gets better.
10. **The clock.** Every list is also played on paper from turn 1 to turn 6, with averages and without dice: seven cards and one draw a turn, a land when there is one, the mana spent on what you hold. Against it stand the blockers that Standard has on those turns, a removal spell now and then, and a sweeper once in a while. Whoever crews a Vehicle does not attack, a Spacecraft fills up over the turns, and the later chapters of a Saga come later. The clock says how much damage is through on each turn, and it also sees a deck that mills the other library. It counts next to the points above, for the Co-Pilots, for the list and for the last swaps.
11. **What a card really costs.** Affinity, "costs {1} less for each", convoke, symbols such as {2/R} and cards that make others cheaper are worked out for this very deck. An eight-mana card with affinity for Forests is a four-mana card in a deck of Forests, and it is judged like one.
12. **What a trigger pays.** Doubling is not the same as +1/+1. Power that doubles turns 4 into 8 and 16, so it counts in full even when it ends with the turn, but only if the damage gets past a chump blocker: with trample, flying, menace or an unblockable attack. A bonus for the whole team counts with the number of bodies that the deck has by then, and a bonus for one creature type only with those of that type.
13. **Fuel that lasts.** An extra land drop needs a land in your hand, and your hand runs out of lands around turn 4. So such cards count less, unless they also draw cards or play lands from the graveyard. A land that sacrifices itself for another one and comes back from the graveyard is two lands each turn for no card.
14. **What a removal spell would take.** If one or two big creatures do most of the damage, protection for one or two mana counts more. If the damage is spread over many small ones, it counts less. A card that makes bodies off the same fuel as your one big threat counts as a second plan. An engine that is not a creature counts as protected, because most removal does not hit it.
15. **Your pin comes first.** Three quarters of the free seats go to cards that work with your pin, as far as there are enough of them. Co-Pilots may add to that, and they may not push it out.

All of this reads the signals of the Codex, costs, colors, types and sizes. No card and no creature type has a rule of its own, and no prices, popularity or tournament results are used.

Some abilities wait for something special. It can be a kind of card ("Whenever another Shrine you control enters"), a size ("creatures you control with power 4 or greater") or something you have to do ("Whenever you commit a crime", "Whenever you expend 4"). Such an ability counts as an engine only when one of the two cards takes care of that, or when the card on the page is built around the same thing. Otherwise only the part that always works is scored, the card moves far down the list, and the sentence says what is missing: "That only works when you commit a crime, and neither card targets an opponent or something of theirs."

A creature that is paid when it attacks, or that has a {T} ability, has to wait a turn. Cards that give it haste are rated by the mana they ask for on that very turn: none, one or two. Among the first eight cures at most two give haste for nothing and two for mana, as long as there is other help.

## After you sync new cards

1. In the Google Sheet, download the Standard_Cards tab and the Card_Abilities tab as CSV.
2. Run `node build_codex_signals.js --cards path/to/Standard_Cards.csv --abilities path/to/Card_Abilities.csv`.
3. Upload the folder `data` again in the same two drags, as in step 6 above: first `sets`, then `curated`, `source` and the single files.

This copies both tabs into `data/source` and rebuilds everything. The columns USD, Popularity Rank and Owned are left out of the copy: the Codex never uses them, and your collection should not end up in a public repository. Later rebuilds need only `node build_codex_signals.js`.

Your notes survive. If a card you wrote about got a new text or left Standard, the build tells you and keeps the note. If the sync rewrites the whole Standard_Cards tab, paste the formula into S1 again.

## What is in here

| File | What it is |
| --- | --- |
| `codex.html`, `codex_fonts.css` | The page and its two typefaces |
| `index.html`, `.nojekyll` | For GitHub: the first passes visitors on to `codex.html`, the second says "publish as it is" |
| `sheets/google_sheets_setup.md` | The two formulas for your Google Sheet, step by step |
| `curate_codex.js` | Scan, merge and status, for adding hand-written sheets |
| `build_codex_signals.js` | Compiles the cards and adds your notes |
| `codex_match.js` | The four channels and the near-miss traps. The page and the build use the same file |
| `codex_shell.js` | Completes a sketchpad to 60 cards, with Co-Pilots, and writes the list for MTG Arena |
| `event_ledger_v06_2.js` | The frozen v0.6.2 engine, unchanged. It prices the cards, names the plan and deals the lands for the 60-card list |
| `codex_schema.json` | The exact shape of the set files and the notes |
| `data/curated/*.json` | Hand-written notes. `curate_codex.js merge` adds to them. Your set files win over `seed_overrides.json` |
| `data/source/*.csv` | Your Standard_Cards and Card_Abilities tabs, without the price, popularity and Owned columns |
| `data/sets/<SET>.json` | Generated, without the notes. Never edit, safe to delete |
| `data/sets/<SET>.js` | Generated, with the notes merged in. The page loads one when you open a card of that set |
| `data/codex_manifest.js` | Generated. One line of facts for each card: enough for search, the set explorer and all four channels |
| `data/engine_pool.js` | Generated. The card pool for the engine. It loads only when you complete a list |
| `data/collector_numbers.json` | Collector numbers, because the sheet has no column for them |
| `data/rules_index.json` | Every rule number of the Comprehensive Rules of November 6, 2026, to check citations. Numbers only, no text |
| `tests/` | The three audits. `sheets_links.json` holds what a real Google Sheet made of the formulas, `haste_tables.json` a hand reading of every attack trigger and every haste card, `v24_changes.json` what v2.4 changed in the older files |

## Look something up without the page

```
node build_codex_signals.js --partners "Mai, Jaded Edge"
node build_codex_signals.js --partners "Mai, Jaded Edge" --low-rarity
node build_codex_signals.js --partners "Brad Boimler" --colors WU
node build_codex_signals.js --card "Conquest Mission"
node build_codex_signals.js --check
```

In a page of your own, two script tags are enough, and they also work from your disk:

```html
<meta charset="utf-8">
<script src="codex_match.js"></script>
<script src="data/codex_manifest.js"></script>
<script>
  const pool = CodexMatch.unpack(CODEX_MANIFEST), card = CodexMatch.findKey(pool, "TRK-005");
  const result = CodexMatch.findCardPartners(card, pool, { giantKillerRarity: true, colors: "WG", views: true });
</script>
```

## Check everything

`node tests/audit_c3.js` runs all three audits in 25 to 40 minutes and writes `milestone_c3_results.txt`. After adding sheets, `node tests/audit_c3.js --quick` is enough: about seven minutes, and nothing is written. Both need Node 22 or newer and Chrome. If Chrome is in an unusual place, put its path in front: `CHROME=/path/to/chrome node tests/audit_c3.js`.

## Good to know

- Cards are keyed `<SET>-<number>` or `<SET>-<name>`, never by STD number. Those are row numbers and shift with every sync.
- The automatic layer reads printed text and is not perfect. In the last hand check 38 of 40 random suggestions were right, and the two wrong ones are fixed now. Cards with a star are checked line by line.
- The sketchpad lives in your browser, not in the repository. Another browser starts with an empty one. The same goes for the address you typed into Sheet Link.
- The typefaces are Montserrat and Roboto, both under the SIL Open Font License 1.1.
