// peerfit-1: a token launch radar model fitted to the snapshot itself.
//
// The starter prices every protocol with one flat multiple of TVL. This model instead learns how the
// market already prices the protocols whose tokens trade, then applies that pricing to the ones that
// record no token yet:
//
//   fit        least squares of log(mcap) on log(TVL) over the snapshot's live-token protocols
//   offset     each category's median log residual, shrunk toward zero by n / (n + SHRINK_K), so a
//              category with two traded names barely moves the curve and one with thirty moves it fully
//   base       exp(intercept + slope x log(TVL) + offset) — what a launch would be worth if the
//              protocol priced exactly like its traded peers of the same size and kind
//   implied    base x momentum x maturity x reach, every factor computed from the snapshot's own
//              figures (seven-day TVL change, days listed with no token, number of chains)
//   range      implied x exp(-sigma) .. implied x exp(+sigma), sigma the median absolute residual of
//              the fit: the model's own measured error, printed on every row instead of hidden
//
// No protocol name is ever special-cased. The same code fits any snapshot it is handed, which is the
// point of a radar: run it on a fresher snapshot and protocols that have since launched graduate off
// the board on their own, because they then record a token and join the fitting set.

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;

/** The model's version label: the dashboard names it and the board carries it. */
export const MODEL_VERSION = 'peerfit-1';

/** The model's constants, stated on the dashboard's method panel and open to the sandbox. */
export interface ModelConstants {
  shrink_k: number;
  momentum_weight: number;
  momentum_floor: number;
  momentum_cap: number;
  maturity_floor: number;
  maturity_span: number;
  maturity_days: number;
  unknown_age_factor: number;
  reach_per_chain: number;
  reach_max_extra: number;
}

export const MODEL: ModelConstants = {
  shrink_k: 6,
  momentum_weight: 0.35,
  momentum_floor: -50,
  momentum_cap: 100,
  maturity_floor: 0.7,
  maturity_span: 0.3,
  maturity_days: 1095,
  unknown_age_factor: 0.85,
  reach_per_chain: 0.02,
  reach_max_extra: 5,
};

/** A whole day count from `from` to `to`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** Whether a protocol records no token at all in the snapshot. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** Categories that are a wrapped, staked or bridged product of a token that already trades. */
const PRODUCT_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);

/** Names carrying a whole word that marks a wrapped or staked product. */
const PRODUCT_WORD = /\b(wrapped|staked|staking)\b/i;

/** Exchange names a product may begin with: its book is not a launch candidate. */
const EXCHANGE_HEADS = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

/**
 * Whether a pre-token protocol is a launch candidate in its own right: the watchlist's own exclusion
 * rule, applied to the whole snapshot rather than only above the floor. A protocol the house's list
 * keeps out because DefiLlama names a parent for it cannot be told apart here (the snapshot carries
 * no parent field), so the board says "records no token", never "has none".
 */
export function isLaunchCandidate(p: SnapshotProtocol): boolean {
  if (!isPreToken(p)) return false;
  if (p.category !== null && PRODUCT_CATEGORIES.has(p.category)) return false;
  if (VERSIONED.test(p.name)) return false;
  if (PRODUCT_WORD.test(p.name)) return false;
  if (EXCHANGE_HEADS.some((head) => p.name.startsWith(head))) return false;
  return true;
}

/** The median of a non-empty list of numbers. */
function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;
const round2 = (n: number): number => Math.round(n * 100) / 100;

/** The fitted pricing curve and everything the dashboard states about it. */
export interface PeerFit {
  live_n: number;
  intercept: number;
  slope: number;
  sigma: number;
  /** Category -> shrunk log offset (absent when the category has no traded peer). */
  offsets: Map<string, number>;
  /** Category -> how many traded protocols fitted that offset. */
  offset_counts: Map<string, number>;
  /** Category -> the raw median market-cap/TVL multiple of its traded protocols. */
  raw_multiples: Map<string, number>;
  global_multiple: number;
}

/**
 * Fit the pricing curve to the snapshot's traded protocols: those with a recorded market cap and a
 * positive TVL. Deterministic: the same snapshot always fits the same curve.
 */
export function fitPeerModel(snapshot: Snapshot): PeerFit {
  const live = snapshot.protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
  if (live.length < 8) throw new SnapshotError(`only ${live.length} traded protocols carry both a market cap and a TVL: too few to fit`);
  const xs = live.map((p) => Math.log(p.tvl_usd));
  const ys = live.map((p) => Math.log(p.mcap_usd!));
  const n = live.length;
  const meanX = xs.reduce((a, b) => a + b, 0) / n;
  const meanY = ys.reduce((a, b) => a + b, 0) / n;
  let sxy = 0;
  let sxx = 0;
  for (let i = 0; i < n; i++) {
    sxy += (xs[i]! - meanX) * (ys[i]! - meanY);
    sxx += (xs[i]! - meanX) * (xs[i]! - meanX);
  }
  const slope = sxx > 0 ? sxy / sxx : 1;
  const intercept = meanY - slope * meanX;

  // Per-category offsets: the median log residual of the category's traded protocols, shrunk to zero.
  const residuals = new Map<string, number[]>();
  live.forEach((p, i) => {
    const key = p.category ?? 'Uncategorised';
    const list = residuals.get(key) ?? [];
    list.push(ys[i]! - (intercept + slope * xs[i]!));
    residuals.set(key, list);
  });
  const offsets = new Map<string, number>();
  const offsetCounts = new Map<string, number>();
  const rawMultiples = new Map<string, number>();
  for (const [category, list] of residuals) {
    offsets.set(category, median(list) * (list.length / (list.length + MODEL.shrink_k)));
    offsetCounts.set(category, list.length);
    rawMultiples.set(category, median(live.filter((p) => (p.category ?? 'Uncategorised') === category).map((p) => p.mcap_usd! / p.tvl_usd)));
  }

  // Sigma: the median absolute residual of the full model (curve + offset), the honest error bar.
  const absResiduals = live.map((p) => {
    const offset = offsets.get(p.category ?? 'Uncategorised') ?? 0;
    return Math.abs(Math.log(p.mcap_usd!) - (intercept + slope * Math.log(p.tvl_usd) + offset));
  });
  return {
    live_n: n,
    intercept,
    slope,
    sigma: median(absResiduals),
    offsets,
    offset_counts: offsetCounts,
    raw_multiples: rawMultiples,
    global_multiple: median(live.map((p) => p.mcap_usd! / p.tvl_usd)),
  };
}

/** The three adjustment factors and the fitted base for one protocol. */
export interface Pricing {
  base: number;
  base_multiple: number;
  category_offset: number;
  momentum: number;
  maturity: number;
  reach: number;
  implied: number;
  implied_low: number;
  implied_high: number;
}

/** Price one pre-token protocol under the fitted model. */
export function priceProtocol(p: SnapshotProtocol, asOf: string, fit: PeerFit, model: ModelConstants = MODEL): Pricing {
  const offset = fit.offsets.get(p.category ?? 'Uncategorised') ?? 0;
  const base = Math.exp(fit.intercept + fit.slope * Math.log(Math.max(1, p.tvl_usd)) + offset);
  const growth = p.change_7d === null ? 0 : Math.min(model.momentum_cap, Math.max(model.momentum_floor, p.change_7d));
  const momentum = 1 + (growth / 100) * model.momentum_weight;
  const age = ageDays(asOf, p.listed_at);
  const maturity = age === null
    ? model.unknown_age_factor
    : model.maturity_floor + (Math.min(age, model.maturity_days) / model.maturity_days) * model.maturity_span;
  const reach = 1 + model.reach_per_chain * Math.min(Math.max(p.chains.length - 1, 0), model.reach_max_extra);
  const raw = base * momentum * maturity * reach;
  return {
    base,
    base_multiple: base / Math.max(1, p.tvl_usd),
    category_offset: Math.exp(offset),
    momentum: round4(momentum),
    maturity: round4(maturity),
    reach: round4(reach),
    implied: Math.max(1, Math.round(raw)),
    implied_low: Math.max(1, Math.round(raw * Math.exp(-fit.sigma))),
    implied_high: Math.round(raw * Math.exp(fit.sigma)),
  };
}

/** Percentile of `value` within `sorted` (ascending), in 0..1: ties share the mean rank. */
function percentile(sorted: number[], value: number): number {
  if (sorted.length === 0) return 0;
  let lo = 0;
  let hi = 0;
  for (const v of sorted) {
    if (v < value) lo++;
    if (v <= value) hi++;
  }
  return ((lo + hi) / 2) / sorted.length;
}

/** A farm step: the action, what it costs, and how long it takes. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** How dear gas is on a chain, in dollars per transaction: the plan's costs follow the chain's class. */
function gasPerTx(chain: string): number {
  if (chain === 'Ethereum') return 12;
  if (chain === 'Solana') return 0.05;
  if (['Arbitrum', 'Base', 'Optimism', 'zkSync Era', 'Linea', 'Scroll', 'Mantle', 'Blast', 'Mode', 'Taiko', 'Zora', 'Fraxtal', 'Soneium', 'Ink', 'World Chain', 'Unichain', 'Abstract'].includes(chain)) return 0.6;
  return 0.5;
}

const gasText = (n: number): string => (n < 1 ? 'under $1' : `about $${Math.round(n)}`);

/** How much capital one farm position needs, from the protocol's own TVL. */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 1_000_000_000) return 500;
  if (p.tvl_usd >= 250_000_000) return 250;
  if (p.tvl_usd >= 50_000_000) return 150;
  if (p.tvl_usd >= 10_000_000) return 100;
  return 50;
}

/** How long to stay active, from the protocol's age: a younger record needs a longer footprint. */
function holdWeeksFor(age: number | null): number {
  if (age === null) return 6;
  if (age < 180) return 10;
  if (age < 365) return 8;
  if (age < 730) return 6;
  return 4;
}

/** The first chain a protocol names, or a neutral phrase. */
function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** The category's main action and its paired second action, in words a farmer can follow. */
function actionsFor(p: SnapshotProtocol, capital: number, chain: string): { main: string; second: string } {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) {
    return {
      main: `Supply $${capital} of USDC as collateral to ${name} on ${chain} and leave the position open.`,
      second: `Borrow about 30% against that collateral and re-supply it once, so the wallet shows both sides of the market, then repay to a safe health factor.`,
    };
  }
  if (c.includes('perpetual') || c.includes('derivative') || c.includes('options')) {
    return {
      main: `Deposit $${capital} of USDC as margin on ${name} and open one small position hedged on a second venue.`,
      second: `Trade a small amount each week rather than in one burst, so the volume builds as steady activity instead of a single spike.`,
    };
  }
  if (c.includes('dex') || c.includes('liquidity')) {
    return {
      main: `Provide $${capital} of liquidity to ${name}'s deepest pool on ${chain}, split evenly across both assets.`,
      second: `Route two or three ordinary swaps a week through ${name} itself, so the wallet is both a liquidity provider and a trader there.`,
    };
  }
  if (c.includes('bridge')) {
    return {
      main: `Bridge $${capital} of USDC to ${chain} through ${name} and hold the bridged balance on the far side.`,
      second: `Make one real transaction a week on the far side with the bridged funds, so the wallet is an active user of both ends of the route.`,
    };
  }
  if (c.includes('staking') || c.includes('restaking') || c.includes('restak')) {
    return {
      main: `Stake $${capital} of the chain's native staking asset through ${name} and keep the receipt token in the same wallet.`,
      second: `Restake or deposit the receipt token in one partner protocol ${name} names, so the position counts in two places at once.`,
    };
  }
  if (c.includes('curator') || c.includes('allocator') || c.includes('yield') || c.includes('farm') || c.includes('manager')) {
    return {
      main: `Deposit $${capital} into a ${name} vault on ${chain} and keep the vault shares untouched.`,
      second: `Split a second, smaller deposit into a different ${name} vault after two weeks, so the wallet holds more than one strategy there.`,
    };
  }
  if (c.includes('rwa') || c.includes('stable') || c.includes('basis')) {
    return {
      main: `Mint or deposit $${capital} of the protocol's yield-bearing asset through ${name} on ${chain} and hold it.`,
      second: `Use the minted asset in one partner money market as collateral, so it earns in two places while it waits.`,
    };
  }
  if (c.includes('prediction')) {
    return {
      main: `Fund the farm wallet with $${capital} and take one small position in an active ${name} market.`,
      second: `Take a position in a different market each week, favouring ones that settle within the month.`,
    };
  }
  if (c.includes('launchpad')) {
    return {
      main: `Stake or commit $${capital} through ${name} to qualify for its next sale allocation.`,
      second: `Take part in one live sale at the smallest tier rather than skipping it: participation, not size, is what a snapshot usually counts.`,
    };
  }
  if (c.includes('chain')) {
    return {
      main: `Bridge $${capital} of USDC onto ${name} and hold a working balance there.`,
      second: `Use two of the chain's own native apps each week, so the wallet reads as a resident of the chain and not a passer-by.`,
    };
  }
  if (c.includes('insurance')) {
    return {
      main: `Buy $${capital} of cover from ${name} on ${chain} against a position you actually hold.`,
      second: `Renew the cover once before it lapses, so the wallet shows a full season of membership.`,
    };
  }
  if (c.includes('privacy')) {
    return {
      main: `Deposit $${capital} through ${name}'s shielded pool on ${chain} and leave it for the full anonymity window.`,
      second: `Withdraw to a fresh address only after the window the protocol recommends, never in the same session as the deposit.`,
    };
  }
  if (c.includes('payment') || c.includes('card')) {
    return {
      main: `Open the ${name} account or card if it is offered in your country and route $${capital} of ordinary spending through it.`,
      second: `Keep the account active with one small payment a week rather than a single large one.`,
    };
  }
  return {
    main: `Deposit $${capital} of USDC into ${name}'s main product on ${chain} and keep the position open.`,
    second: `Add one smaller follow-up deposit after two weeks, so the wallet's history is a pattern of use and not a single touch.`,
  };
}

/** A step as one string: its action, then its cost and time, within the gate's 20..600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

/** A protocol's plan totals: the capital in the position, the gas across the plan, and its span. */
export interface PlanTotals {
  capital: number;
  gas_usd: number;
  weeks: number;
}

/**
 * A protocol's farm plan: seven steps, each an action with a cost and a time, derived from the
 * protocol's own record (category, chains, TVL, age) — never from a hand-written list of names. Gas
 * follows the class of the protocol's first chain, so the same plan costs more on Ethereum than on
 * an L2, as it would in life.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): { steps: FarmStep[]; totals: PlanTotals } {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const weeks = holdWeeksFor(age);
  const gas = gasPerTx(chain);
  const acts = actionsFor(p, capital, chain);
  const secondChain = p.chains.length > 1 ? p.chains[1]! : null;
  const steps: FarmStep[] = [
    {
      text: `Set up one fresh wallet for this farm alone, write its seed phrase down offline, and fund it with the position capital plus a gas float.`,
      cost: `${gasText(gas)} of gas to receive and approve`,
      time: '10 minutes',
    },
    {
      text: acts.main,
      cost: `$${capital} of capital and ${gasText(gas * 3)} of gas`,
      time: '20 minutes to set up',
    },
    {
      text: acts.second,
      cost: `${gasText(gas * 2)} of gas`,
      time: '15 minutes',
    },
    {
      text: `Repeat one qualifying action every week for ${weeks} weeks — a deposit, a borrow, a swap or a vote — at roughly the same time each week.`,
      cost: `${gasText(gas)} of gas a week, ${gasText(gas * weeks)} across the plan`,
      time: `10 minutes a week for ${weeks} weeks`,
    },
    secondChain !== null
      ? {
          text: `Bridge a quarter of the position to ${secondChain}, where ${p.name} also runs, and repeat the main action there: multi-chain activity is the footprint most snapshots reward.`,
          cost: `${gasText(gas * 2)} of bridge and gas fees`,
          time: '20 minutes',
        }
      : {
          text: `Deepen the position by a quarter halfway through the window, so the balance grows the way a real user's would instead of sitting flat.`,
          cost: `$${Math.round(capital / 4)} more capital and ${gasText(gas * 2)} of gas`,
          time: '10 minutes',
        },
    {
      text: `Each week, check ${p.name}'s own points or rewards page from the link the protocol itself publishes, and claim only from that link — never from a message or a search ad.`,
      cost: 'nothing to check, and never pay anyone to claim',
      time: '5 minutes a week',
    },
    {
      text: `Keep a farm log — wallet, dates, amounts, transaction hashes — and review the position monthly: extend it, rotate it to the next protocol on this board, or unwind it in full.`,
      cost: 'nothing but the log itself',
      time: '10 minutes a month',
    },
  ];
  const gasUsd = Math.round((gas * (1 + 3 + 2 + weeks + 2)) * 100) / 100;
  return { steps, totals: { capital, gas_usd: gasUsd, weeks } };
}

/** One row of board.json: the ranked board's row. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  watchlist: boolean;
  implied_value_usd: number;
  implied_low_usd: number;
  implied_high_usd: number;
  radar_score: number;
  farm_steps: string[];
}

/** The dashboard's view of one row: the board row's figures plus the model's working and the plan. */
export interface RadarRow extends BoardRow {
  base_multiple: number;
  category_offset: number;
  momentum_factor: number;
  maturity_factor: number;
  reach_factor: number;
  tier: string;
  steps: FarmStep[];
  plan: PlanTotals;
}

/** A live-token protocol: it already trades, so the board shows the market's own value. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
  multiple: number | null;
}

/** One category's peer evidence: how its traded protocols price against the fitted curve. */
export interface CategoryPeer {
  category: string;
  live_n: number;
  raw_multiple: number | null;
  offset: number;
  board_n: number;
}

/** Everything the dashboard renders, from the snapshot. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  model: ModelConstants & { live_n: number; fit_intercept: number; fit_slope: number; fit_sigma: number; shrink_k: number };
  stats: {
    scanned: number;
    live_count: number;
    candidate_count: number;
    watchlist_size: number;
    board_size: number;
    total_tvl_usd: number;
    total_implied_usd: number;
  };
  rows: RadarRow[];
  live: LiveRow[];
  categories: CategoryPeer[];
}

function tierFor(score: number): string {
  if (score >= 75) return 'Priority';
  if (score >= 55) return 'Watch';
  if (score >= 35) return 'Early';
  return 'Speculative';
}

/** The protocols the board ranks, strongest implied value first, with ranks 1..n. */
export function buildBoard(snapshot: Snapshot, fit: PeerFit, model: ModelConstants = MODEL): RadarRow[] {
  const watch = new Set(snapshot.watchlist);
  const candidates = snapshot.protocols.filter(isLaunchCandidate);
  const tvls = candidates.map((p) => p.tvl_usd).sort((a, b) => a - b);
  const changes = candidates.map((p) => p.change_7d ?? 0).sort((a, b) => a - b);
  const ages = candidates.map((p) => ageDays(snapshot.as_of, p.listed_at)).filter((a): a is number => a !== null).sort((a, b) => a - b);
  const medianAge = ages.length > 0 ? median(ages) : 365;

  const scored = candidates.map((p) => {
    const pricing = priceProtocol(p, snapshot.as_of, fit, model);
    const age = ageDays(snapshot.as_of, p.listed_at);
    const score = Math.round(
      100 * (
        0.35 * percentile(tvls, p.tvl_usd) +
        0.25 * percentile(changes, p.change_7d ?? 0) +
        0.2 * percentile(ages, age ?? medianAge) +
        0.2 * (Math.min(p.chains.length, 6) / 6)
      ),
    );
    const { steps, totals } = farmSteps(p, age);
    return { p, pricing, age, score, steps, totals };
  });
  scored.sort((a, b) => b.pricing.implied - a.pricing.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    listed_at: s.p.listed_at,
    age_days: s.age,
    watchlist: watch.has(s.p.slug),
    implied_value_usd: s.pricing.implied,
    implied_low_usd: s.pricing.implied_low,
    implied_high_usd: s.pricing.implied_high,
    radar_score: s.score,
    farm_steps: s.steps.map(stepText),
    base_multiple: round4(s.pricing.base_multiple),
    category_offset: round4(s.pricing.category_offset),
    momentum_factor: s.pricing.momentum,
    maturity_factor: s.pricing.maturity,
    reach_factor: s.pricing.reach,
    tier: tierFor(s.score),
    steps: s.steps,
    plan: s.totals,
  }));
}

/** The board.json rows: the ranked rows without the dashboard's working papers. */
export function boardRows(rows: RadarRow[]): BoardRow[] {
  return rows.map((r) => ({
    rank: r.rank,
    slug: r.slug,
    name: r.name,
    category: r.category,
    chains: r.chains,
    tvl_usd: r.tvl_usd,
    change_7d: r.change_7d,
    listed_at: r.listed_at,
    age_days: r.age_days,
    watchlist: r.watchlist,
    implied_value_usd: r.implied_value_usd,
    implied_low_usd: r.implied_low_usd,
    implied_high_usd: r.implied_high_usd,
    radar_score: r.radar_score,
    farm_steps: r.farm_steps,
  }));
}

/** The live-token protocols, by market cap, for the dashboard's Live token view. */
export function liveRows(snapshot: Snapshot, limit = 40): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p))
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1))
    .slice(0, limit)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
      multiple: p.mcap_usd !== null && p.tvl_usd > 0 ? round4(p.mcap_usd / p.tvl_usd) : null,
    }));
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const fit = fitPeerModel(snapshot);
  const rows = buildBoard(snapshot, fit, model);
  const board = boardRows(rows);
  const boardCount = new Map<string, number>();
  for (const r of rows) boardCount.set(r.category ?? 'Uncategorised', (boardCount.get(r.category ?? 'Uncategorised') ?? 0) + 1);
  const categories: CategoryPeer[] = [...fit.offsets.keys()]
    .map((category) => ({
      category,
      live_n: fit.offset_counts.get(category) ?? 0,
      raw_multiple: fit.raw_multiples.has(category) ? round4(fit.raw_multiples.get(category)!) : null,
      offset: round4(Math.exp(fit.offsets.get(category) ?? 0)),
      board_n: boardCount.get(category) ?? 0,
    }))
    .sort((a, b) => b.live_n - a.live_n || (a.category < b.category ? -1 : 1));
  const liveCount = snapshot.protocols.filter((p) => !isPreToken(p)).length;
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    model: {
      ...model,
      live_n: fit.live_n,
      fit_intercept: round4(fit.intercept),
      fit_slope: round4(fit.slope),
      fit_sigma: round4(fit.sigma),
      shrink_k: model.shrink_k,
    },
    stats: {
      scanned: snapshot.protocols.length,
      live_count: liveCount,
      candidate_count: rows.length,
      watchlist_size: snapshot.watchlist.length,
      board_size: board.length,
      total_tvl_usd: rows.reduce((a, r) => a + r.tvl_usd, 0),
      total_implied_usd: rows.reduce((a, r) => a + r.implied_value_usd, 0),
    },
    rows,
    live: liveRows(snapshot),
    categories,
  };
  return { board, radar };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, values, farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `the board holds ${board.length} rows, outside 100..4000`;
  const slugs = new Set(board.map((r) => r.slug));
  if (slugs.size !== board.length) return 'a slug appears on the board twice';
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  for (const r of board) if (!known.has(r.slug)) return `${r.slug} is not one of the snapshot's protocols`;
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  const byRank = [...board].sort((a, b) => a.rank - b.rank);
  for (let i = 1; i < byRank.length; i++) if (byRank[i]!.implied_value_usd > byRank[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && byRank[0]!.implied_value_usd === byRank[byRank.length - 1]!.implied_value_usd) return 'every row shares one implied value: not a ranking';
  for (const r of board) {
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) {
      const t = s.trim();
      if (t.length < 20 || t.length > 600) return `${r.slug} has a farm step of ${t.length} characters`;
    }
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
