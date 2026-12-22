# Sharp-book props (optional)

Player props from Pinnacle, BetOnline and Bookmaker tune each player's simulations so his median follows the books.
They come from an odds service in the build (once a key is set up) or from CSV files dropped in this folder.

CSV columns (American odds; leave `under` blank for a yes-only anytime TD price):

```
player,team,stat,book,line,over,under
Jaxon Smith-Njigba,SEA,receiving yards,Pinnacle,79.5,-115,-105
Jaxon Smith-Njigba,SEA,anytime td,BetOnline,0.5,-110,
```

Stats: passing yards, passing touchdowns, interceptions, rushing yards, receiving yards, receptions, anytime td.
Books other than the three are ignored. Players with no props stay on the model.
