# Two-game Classic slates (draft, not live)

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
10. 5 to 150 lineups

Picks in one game filter only that game's sims; the two games are then paired. A quarterback from one game still
works with a lean to the other: his stack plus 5 or more from the lean game.

## Not done
- `.github/workflows/build.yml` does not run `fetch_dk_slates.py`. Merging as is would deploy the page without
  `slates.json`, and it would only show a load error.
- The page ran in a browser without script errors, but its layout has not been reviewed by eye.
- WAS @ JAX had no line in the nflverse schedule on Dec 28, so that game stays unprojected until one appears.
- No if/then stacking rules beyond questions 7 and 8. The showdown rules are about captains.
