# Showdown Sim

DraftKings showdown (single-game) projections for every island game (TNF, Saturday,
SNF, MNF, holiday games): median and 90th-percentile ceiling for every player, in the
Flex and Captain (1.5x) slots. Built from free nflverse data (play-by-play, schedules
with spread and total, weekly rosters, injury reports, snap counts). No prop lines.

## How it works
`pipeline/build_projections.py` simulates each game 20,000 times:
- Vegas total and spread give each team's implied points; each sim draws a total and margin.
- Pass and rush volume come from each team's recency-weighted averages, adjusted for implied
  points and simulated game script (trailing teams pass more).
- Targets and carries are split by each player's share over his last six games played (Dirichlet noise for role variance).
- Yards are resampled from the player's own 2025-26 plays, blended with his position, scaled by opponent defense.
- Touchdowns follow the simulated score, split pass/rush by team tendency, then by red-zone/goal-line share.
- Kickers and DSTs use the same simulated scores, sacks and interceptions.

Backtest (`pipeline/backtest.py 10 11 12 13 14`): actual DK points beat the median ~50% of the
time and the ceiling ~11% (target 10%).

## Run locally
    pip install -r requirements.txt
    python pipeline/build_projections.py            # next 8 days of island games
    python pipeline/build_projections.py --games 2026_15_SF_LAC --sims 50000
    cd site && python -m http.server 8000           # open http://localhost:8000

Data is cached in `data/` (set SHOWDOWN_DATA to move it); `--refresh` re-downloads.

## Hosting (GitHub Pages)
`.github/workflows/build.yml` rebuilds daily and on game days and deploys `site/` to Pages.
One-time setup: repo Settings > Pages > Source: **GitHub Actions**. Run it now from the Actions tab
(Build and deploy projections > Run workflow).

## Optimizer
Two modes on the page, both using the same engine (`site/opt.js`, UI in `site/ui-opt.js`):
- **Quick build**: six questions (over or under the total, which side of the spread,
  up to 3 skill players they like (QB/RB/WR/TE), 1-2 upper-salary-tier fades or none, up to three captains they want to see, captain pool size (1-3 / 3-5 / more than 5 different captains; picks lead), how many lineups from 5 to 150). Fades = sims where each faded player finishes below his median, and at most 15% exposure. As each pick is made, a
  "Your projections" panel recomputes every player's median and ceiling from only the matching simulations and
  shows the change from baseline. It builds the chosen number of lineups using only the simulated
  games where all the picks hit (liked players' combined score at or above its median), each liked player in 50%+ of lineups, each
  captain capped at 40%, 10% randomness, 2+ unique players, 75% max exposure.
  Shootout = sims where the game goes over and both QBs reach their median (passing-led scoring lifts pass
  catchers and receiving backs). Grind = sims under the total with neither team more than 3 over its number; every
  lineup has a K or DST, or else one RB from each team, and lineups are ranked by simulated median (floor) instead of 90th percentile.
- **Optimizer**: lineup count, objective (simulated 90th-percentile lineup score, median, ceiling, or a blend),
  randomness, min unique players, global and per-player min/max exposure, salary range, max per team,
  game script (over/under, side that covers), captain positions, QB-stack and no-opposing-DST rules, team rules, locks (any/CPT/FLEX), excludes and
  your own projections.
The engine enumerates every valid 1 CPT + 5 FLEX lineup with branch-and-bound, keeps the best 5,000, scores
them against 16,000 correlated game sims (optionally only the ones matching the game script) (`site/sims/*.json`, written by the build), then picks lineups
greedily under exposure and uniqueness limits. Each lineup card is labelled with its build style: players from the captain's team (captain included) - players from the other team, e.g. 4-2; a summary of styles sits above the cards. "Copy DK upload CSV" gives DraftKings' bulk upload format.

## Kickers and defenses (Quick build)
"I would like to see kickers and defenses": at least 75% of lineups have 1+ K/DST and 25% have 2+ (35% when the user takes the under). "Stick to offensive players mostly": 20% or fewer have any K/DST, picked where the simulations favor them; this answer switches off stacking rule 3 (RB-captain 5-1s carrying their DST).

## Flex team (Quick build)
"Which team do you want most of your flex players from?" With a team picked, every lineup has 3+ of its 5 flex from that team, and 4+ (a 2-4, or 1-5) when the captain is from the other team. With that pick, rule 1 asks a QB captain from the other team for 1 pass catcher instead of 2 (a 2-4 has room for one). Indifferent changes nothing.

## Stacking rules (Quick build always; Optimizer checkbox)
1. QB captain: at least 80% of those lineups have 2+ of his own pass catchers (WR, TE or RB) in the flex.
2. WR/TE captain: at least 80% of those lineups have his QB in the flex.
3. RB captain in a 5-1: at least 50% of those lineups have his team's DST in the flex.
4. WR/TE captain: every lineup has at most 1 other WR/TE from his team in the flex (RBs don't count).
5. 5-1 lineups: the lone run-back player is a QB in at most 20% of them.
6. 5-1 lineups: the run-back is a WR/TE in more than 50% of them.

## Sharp-book props
When Pinnacle, BetOnline or Bookmaker post a player prop (pass/rush/rec yards, receptions, pass TDs, INTs, anytime TD), `pipeline/props.py`:
1. removes the vig from each book's over/under pair,
2. finds, per book, the setting of that player's own simulated stat that hits the book's line and fair probability (a scale on yards; for counts like receptions and TDs, the smallest one-step move that hits the fair probability),
3. averages that setting over the books that posted it, and
4. moves the player's draws to it in place and recomputes DK points from the changed stats.

Draws keep their order, so a sim where the game shoots out is still that player's big game: correlations, exported sims, medians and ceilings stay consistent. Players without props, kickers and DSTs stay on the model. Props come from `props/*.csv` (see props/README.md) or `site/props_raw.json` from an odds-service step. With neither, the build is the pure model. `--no-props` forces that.

## Manual overrides
`overrides.json` covers lineup news the weekly nflverse roster hasn't caught yet: `qb` (team -> starting QB), `active` (project a player listed inactive), `out` (drop a player; his targets, carries and red-zone shares go to teammates at his position). It is ignored after its `until` date. Overridden players are marked "manual" in the Check column.

## Salaries
The build pulls DraftKings showdown salaries automatically (`pipeline/fetch_dk_salaries.py`) and the site preloads them.

**Fallback when the pull misses a game:** drop DraftKings' salary CSV into the `salaries/` folder. In the browser:
open the repo on GitHub, click into `salaries`, then Add file > Upload files, drag in the CSV, and click Commit changes.
The site rebuilds in about 3 minutes and that game's salaries come from your CSV. Get the CSV on DraftKings by
opening a Showdown contest for the game, Draft Team, then Export to CSV.

The per-viewer CSV upload on the page is hidden (the code is still in index.html: remove `hidden` from `#sb-btn` and uncomment the localStorage line to bring it back).

## Limits
No weather, no news after the latest nflverse weekly roster/injury report, starting QB =
most dropbacks last game among active QBs. Rows flagged "missed last game" or with an injury
status need a manual check.
