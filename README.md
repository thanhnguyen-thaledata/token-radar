# thanhnguyen-thaledata/token-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/thanhnguyen-thaledata/token-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/thanhnguyen-thaledata/token-radar/reward.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar that prices the protocols which record no token yet by how the market already prices the ones that do. The model (peerfit-1, in lib/model.ts) fits a least-squares curve of log market cap on log TVL to the snapshot's own traded protocols, shifts it per category by that category's shrunk median residual, then adjusts each pre-token protocol for seven-day momentum, time listed with no token, and chain reach — and prints the fit's measured error range beside every implied value. The board ranks every launch candidate in the snapshot (the house watchlist covered in full, and every candidate below and beside it), each with a seven-step farm plan whose capital, gas and time follow the protocol's own category, chains, size and age. The dashboard is a static offline page: a sortable, filterable board, a detail view for every protocol with the model's full working, the live-token set the curve was fitted on, and the method with its peer evidence.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <path-to-snapshot.json>
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=d4cwrxfn&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
