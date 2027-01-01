# Two-game Classic slates

A DraftKings Classic page for two-game slates, built from the Showdown Sim idea. Nothing in Showdown Sim changed.

## Files
- `site/dfs/`: page (`index.html`, `style.css`, `ui.js`) and lineup engine (`engine.js`, uses `site/opt.js`).
- `pipeline/fetch_dk_slates.py`: finds two-game slates and Classic salaries, writes `site/dfs/slates.json`.
- `tests/slate_engine.test.js`: checks the engine on real build output.

Projections and sims are the ones Showdown Sim already builds, so both tools show the same numbers.

## Run
    pip install -r requirements.txt
    python pipeline/build_projections.py --refresh
    python pipeline/fetch_dk_slates.py
    node tests/slate_engine.test.js
    cd site && python -m http.server 8000     # http://localhost:8000/dfs/

## Format (DraftKings rules feed, game type 1)
QB, 2 RB, 3 WR, TE, FLEX (RB/WR/TE), DST. $50,000 cap, players from at least two games, no kicker, no captain.

## Quick build questions
1. Over, under or no lean, per game
2. Side of the spread or no lean, per game
3. Up to 3 RB/WR/TE you like (each in 50%+ of lineups)
4. 1-2 upper-tier fades, or none (15% max)
5. Up to 3 quarterbacks (replaces the captain picks)
6. Quarterback pool: only my picks, or my picks lead at about 70%
7. Stack: QB + 1 or more, QB + 2 or more, or indifferent
8. Bring-back from the opponent: yes, no or indifferent
9. Which game most players come from (5+ of 9), or indifferent; replaces the flex-team question
10. Optional: players per team (exactly, at least or at most) and your own locked stacks
11. 5 to 150 lineups

Question 10 is also in the Optimizer and shares one saved set of rules per slate. Each stack gets its own set of
lineups with every piece locked; a stack beats other picks it conflicts with, but not a team rule. A stack
with a quarterback replaces the general stacking answer. Rules that can't
work together are refused with the reason (`SLATE.check`).

Picks in one game filter only that game's sims; the two games are then paired. A quarterback from one game still
works with a lean to the other: his stack plus 5 or more from the lean game.

When picks conflict, the more specific one wins: a player you like can face your quarterback even with no
bring-back. Quick build never pairs a quarterback with the opposing defense. If the count still can't be reached, lineups may differ by one player instead of two.

## Notes
- The build runs `fetch_dk_slates.py` after the salary step, so `slates.json` is generated, not committed.
- A slate appears once at least one game has a line; the builder opens when both do and salaries are posted.
- Salary fallback: a DraftKings Classic CSV in `salaries/` that lists exactly the slate's four teams.
- No if/then stacking rules beyond questions 7 and 8. The showdown rules are about captains.
