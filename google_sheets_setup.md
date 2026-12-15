# Link your Google Sheet to the Codex

One formula in one cell turns every row of `Standard_Cards` into a link to that card's page. A second, optional formula opens the seed card of `Deck_Builder`. No new tabs, no script, nothing to keep in sync.

The links open your online copy, so publish it first (see "Publish in 2 minutes" in the README).

## The quick way

1. Open your online `codex.html` and press **Sheet Link** at the top. The address is filled in already.
2. In `Standard_Cards`, right-click the letter **R** above the last column and choose **Insert 1 column right**. The tab ends at column R, so this makes column S.
3. Back in the Codex, press **Copy Standard_Cards!S1 formula**. Click cell **S1**, paste, and press Enter.

Column S now says "Codex Dossier" at the top and holds a blue card name in every row. Click one to open its page.

If you press Sheet Link in a copy on your own disk, type your GitHub name over `<github-user>` first. A spreadsheet can't open files on your computer.

## By hand

Replace `<github-user>` with your GitHub name, and `brewers-codex` if your repository has another name.

**Cell S1 of `Standard_Cards`**

```
={"Codex Dossier"; ARRAYFORMULA(IF(D2:D="",, HYPERLINK("https://<github-user>.github.io/brewers-codex/codex.html#"&F2:F&"-"&ENCODEURL(D2:D), E2:E)))}
```

**Optional: cell G1 of `Deck_Builder`**, next to the seed card in C1

```
=IF($C$1="",, LET(card, XLOOKUP($C$1, Standard_Cards!$E:$E, Standard_Cards!$D:$D, $C$1), set, XLOOKUP(card, Standard_Cards!$D:$D, Standard_Cards!$F:$F, ""), IF(set="", "Not in the Codex", HYPERLINK("https://<github-user>.github.io/brewers-codex/codex.html#"&set&"-"&ENCODEURL(card), "Open dossier"))))
```

It finds the card the same way your other Deck_Builder formulas do: by the name in C1, front or back, in upper or lower case.

## What the formula reads

| Column | Used for |
| --- | --- |
| F, Set | The first part of the link: `TRK` |
| D, Full Card Name | The second part, with spaces and special characters encoded: `I%27m%20a%20Doctor%2C%20Not%20a%20.%20.%20.` |
| E, Card Name | The words you see and click. A back row shows the name of the back |
| B, Face and C, Linked Face | Not needed. The front row and the back row of a card hold the same full name in column D, so both open the same page. A back name alone would not be enough: "Soul Tether" is on three cards |

Rows without a name stay empty. New rows get their link by themselves. Sorting and filtering keep working, because the formula sits in the header row.

## If something looks wrong

| You see | What to do |
| --- | --- |
| `#REF!` in S1, "would overwrite data" | Something is typed below S1. Clear column S from S2 down |
| There is no column S | Do step 2 above |
| The column is gone after a card refresh | The refresh emptied the tab. Paste the formula into S1 again |
| A link opens "404, File not found" | The address in the formula is not the address of your page, or GitHub is still publishing. The first time takes a minute or two |
| The page says "No card in the pool has the address" | Your sheet knows newer cards than your online copy. Build again from fresh CSV files and upload (README, "After you sync new cards") |
| "Not in the Codex" in G1 | The name in C1 is not in `Standard_Cards`. Check the spelling |
| `#ERROR!` right after pasting | Your spreadsheet uses a region that separates with `;` instead of `,`. Choose United States under File, Settings, Locale |

## How this was checked

On December 15, 2026 both formulas ran in a real Google Sheet with all 5,720 rows of the tab: 5,200 single cards, 260 fronts and 260 backs. Every row gave a link. All 5,720 links were read back and lead to the right card, also after sorting and with a filter on. `node tests/audit_c3.js` repeats the check without Google.
