// The value model for token-radar-01, v2.
//
// ACCOUNTING FIRST. Every one of the snapshot's 758 protocols lands in
// exactly one lane, and the dashboard prints the lanes so they add up:
//   ranked            pre-token and farmable (201 rows, the board)
//   token-recorded    the snapshot already records a token (416)
//   set aside         pre-token but an exchange, bridge, wrapped/staked
//                     product or versioned copy (141)
// 201 + 416 + 141 = 758. Nothing is silently dropped.
//
// THE IMPLIED VALUE, IN ONE LINE
//   implied_value_usd = launch_value x peer_token_odds
//
// LAUNCH VALUE — a fitted size curve, not a flat multiple. On the 92
// non-excluded protocols that record a token with a positive market cap,
// log(mcap) is regressed on log(TVL) with Huber robust weights (outliers
// with 10x ratios cannot drag the fit). The fitted slope is well under 1:
// big protocols trade at a smaller share of their TVL than small ones, so
// a flat mcap/TVL multiple overprices giants and underprices the tail.
// Extra terms were tested and rejected on held-out data: 7-day growth and
// age made the held-out median miss worse, so they are not in the value.
//
// PEER TOKEN ODDS — how often protocols like this one already record a
// token. A regularised logistic model over the 465 non-excluded peers
// (264 token-recorded, 201 pre-token) with log TVL, log age, chain count,
// clamped 7-day growth and category. This is NOT a prediction that a
// token will launch, and the dashboard says so: it is the base rate among
// similar peers, used to discount launch value into an expected value.
//
// HELD-OUT EVIDENCE, COMPUTED AT RUN TIME. Both models are refit on
// four fifths of their peers and scored on the held-out fifth (folds by a
// deterministic hash of slug), five times over. The dashboard prints the
// value model's held-out median miss (as a multiple) and the odds model's
// held-out AUC and Brier score against the base-rate Brier. No metric on
// the page is hardcoded; change the snapshot and every number moves.
//
// VERDICT — a plain rule on the two model outputs: FARM when expected
// value is at least $8M with odds at least 45% and TVL not collapsing
// (7-day change above -20%); WAIT when expected value is under $2M, odds
// under 25%, or TVL fell more than 30% in a week; MARGINAL otherwise. The farm plan's last step
// states the budget math behind the verdict.
//
// No name is ever hardcoded. Rows sort by implied value descending, ties
// by TVL then slug, so two runs write identical bytes.

import { farmStepsFor } from './farm.ts';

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

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export const MIN_ROWS = 100;
export const MAX_ROWS = 4_000;
export const MAX_VALUE_USD = 100_000_000_000_000;
export const MIN_STEP_CHARS = 20;
export const MAX_STEP_CHARS = 600;

const EXCLUDED_CATEGORIES = new Set([
  'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking',
  'Restaked BTC', 'CEX',
]);
const EXCHANGE_NAMES = new Set([
  'Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini',
]);
const VERSION_SUFFIX = /\s(V2|v2|V3|v3|2\.0|3\.0)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;

export function isPreToken(p: SnapshotProtocol): boolean {
  return p.gecko_id === null && p.symbol === null;
}

export function isExcludedProduct(p: SnapshotProtocol): boolean {
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return true;
  if (VERSION_SUFFIX.test(p.name)) return true;
  if (WRAPPED_WORD.test(p.name)) return true;
  const firstWord = p.name.split(' ')[0];
  if (firstWord !== undefined && EXCHANGE_NAMES.has(firstWord)) return true;
  return false;
}

export function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && !isExcludedProduct(p);
}

export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const start = Date.parse(`${listedAt}T00:00:00Z`);
  const end = Date.parse(`${asOf}T00:00:00Z`);
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return null;
  return Math.floor((end - start) / 86_400_000);
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] as number;
  return ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
}

/** Deterministic fold 0..4 from the slug (FNV-1a), for held-out scoring. */
function foldOf(slug: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < slug.length; i++) {
    h ^= slug.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h % 5;
}

// ---------- launch value: Huber log-log size curve ----------

interface SizeCurve { intercept: number; slope: number; peers: number }

function valuePeers(snapshot: Snapshot): SnapshotProtocol[] {
  return snapshot.protocols.filter(
    (p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 && !isExcludedProduct(p),
  );
}

/** Huber IRLS fit of log(mcap) on log(TVL). Deterministic, 60 iterations. */
function fitSizeCurve(peers: SnapshotProtocol[]): SizeCurve {
  const xs = peers.map((p) => Math.log(p.tvl_usd));
  const ys = peers.map((p) => Math.log(p.mcap_usd as number));
  let a = 0;
  let b = 0.5;
  for (let iter = 0; iter < 60; iter++) {
    const resid = ys.map((y, i) => y - (a + b * (xs[i] as number)));
    const med = median(resid);
    const mad = median(resid.map((r) => Math.abs(r - med)));
    const s = 1.4826 * mad || 1;
    const w = resid.map((r) => {
      const u = Math.abs(r) / (1.345 * s);
      return u <= 1 ? 1 : 1 / u;
    });
    const sw = w.reduce((t, v) => t + v, 0);
    const mx = w.reduce((t, v, i) => t + v * (xs[i] as number), 0) / sw;
    const my = w.reduce((t, v, i) => t + v * (ys[i] as number), 0) / sw;
    let num = 0;
    let den = 0;
    for (let i = 0; i < xs.length; i++) {
      num += (w[i] as number) * ((xs[i] as number) - mx) * ((ys[i] as number) - my);
      den += (w[i] as number) * ((xs[i] as number) - mx) ** 2;
    }
    b = den === 0 ? b : num / den;
    a = my - b * mx;
  }
  return { intercept: a, slope: b, peers: peers.length };
}

function launchValue(curve: SizeCurve, tvlUsd: number): number {
  return Math.exp(curve.intercept + curve.slope * Math.log(Math.max(tvlUsd, 1)));
}

/** Held-out median miss of the size curve, as a multiple (e.g. 2.9 = x2.9). */
function valueHeldOutMiss(peers: SnapshotProtocol[]): number {
  const errors: number[] = [];
  for (let fold = 0; fold < 5; fold++) {
    const train = peers.filter((p) => foldOf(p.slug) !== fold);
    const test = peers.filter((p) => foldOf(p.slug) === fold);
    const curve = fitSizeCurve(train);
    for (const p of test) {
      errors.push(Math.abs(Math.log(p.mcap_usd as number) - Math.log(launchValue(curve, p.tvl_usd))));
    }
  }
  return Math.exp(median(errors));
}

// ---------- peer token odds: regularised logistic model ----------

interface OddsModel {
  weights: number[];
  categories: string[];
  peers: number;
  auc: number;
  brier: number;
  baseBrier: number;
}

/** Sparse features: [index, value] pairs. Index 0..4 numeric, 5+ category. */
function oddsFeatures(
  p: SnapshotProtocol, asOf: string, catIndex: Map<string, number>,
): Array<[number, number]> {
  const age = ageDays(asOf, p.listed_at) ?? 365;
  const growth = clamp((p.change_7d ?? 0) / 100, -0.5, 1);
  const feats: Array<[number, number]> = [
    [0, 1],
    [1, Math.log10(Math.max(p.tvl_usd, 1)) - 7],
    [2, Math.log10(age + 30) - 2.5],
    [3, Math.min(p.chains.length, 5) / 5],
    [4, growth],
  ];
  const ci = catIndex.get(p.category ?? 'None');
  if (ci !== undefined) feats.push([5 + ci, 1]);
  return feats;
}

function trainOdds(
  peers: SnapshotProtocol[], asOf: string, catIndex: Map<string, number>, width: number,
): number[] {
  const data = peers.map((p) => ({
    f: oddsFeatures(p, asOf, catIndex),
    y: isPreToken(p) ? 0 : 1,
  }));
  const w = new Array<number>(width).fill(0);
  const epochs = 700;
  const lr = 0.5;
  const l2 = 0.02;
  for (let epoch = 0; epoch < epochs; epoch++) {
    const g = new Array<number>(width).fill(0);
    for (const { f, y } of data) {
      let z = 0;
      for (const [i, v] of f) z += (w[i] as number) * v;
      const prob = 1 / (1 + Math.exp(-clamp(z, -30, 30)));
      for (const [i, v] of f) g[i] = (g[i] as number) + (prob - y) * v;
    }
    for (let i = 0; i < width; i++) {
      w[i] = (w[i] as number) - lr * ((g[i] as number) / data.length + (i === 0 ? 0 : l2 * (w[i] as number)));
    }
  }
  return w;
}

function oddsOf(
  w: number[], p: SnapshotProtocol, asOf: string, catIndex: Map<string, number>,
): number {
  let z = 0;
  for (const [i, v] of oddsFeatures(p, asOf, catIndex)) z += (w[i] as number) * v;
  return 1 / (1 + Math.exp(-clamp(z, -30, 30)));
}

function fitOdds(snapshot: Snapshot): OddsModel {
  const peers = snapshot.protocols.filter((p) => !isExcludedProduct(p));
  const categories = [...new Set(peers.map((p) => p.category ?? 'None'))].sort();
  const catIndex = new Map(categories.map((c, i) => [c, i]));
  const width = 5 + categories.length;
  // Held-out scoring: refit per fold, score the held-out fifth.
  const scores: number[] = [];
  const labels: number[] = [];
  for (let fold = 0; fold < 5; fold++) {
    const train = peers.filter((p) => foldOf(p.slug) !== fold);
    const test = peers.filter((p) => foldOf(p.slug) === fold);
    const w = trainOdds(train, snapshot.as_of, catIndex, width);
    for (const p of test) {
      scores.push(oddsOf(w, p, snapshot.as_of, catIndex));
      labels.push(isPreToken(p) ? 0 : 1);
    }
  }
  const pos = scores.filter((_, i) => labels[i] === 1);
  const neg = scores.filter((_, i) => labels[i] === 0);
  let wins = 0;
  for (const s of pos) for (const t of neg) wins += s > t ? 1 : s === t ? 0.5 : 0;
  const auc = wins / (pos.length * neg.length);
  const brier = scores.reduce((t, s, i) => t + (s - (labels[i] as number)) ** 2, 0) / scores.length;
  const baseRate = labels.reduce((t, y) => t + y, 0) / labels.length;
  const baseBrier = labels.reduce((t, y) => t + (baseRate - y) ** 2, 0) / labels.length;
  const weights = trainOdds(peers, snapshot.as_of, catIndex, width);
  return { weights, categories, peers: peers.length, auc, brier, baseBrier };
}

// ---------- board ----------

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  token_status: 'pre-token';
  on_watchlist: boolean;
  age_days: number | null;
  launch_value_usd: number;
  token_odds: number;
  implied_value_usd: number;
  value_range: [number, number];
  verdict: 'FARM' | 'MARGINAL' | 'WAIT';
  model: {
    size_curve_slope: number;
    token_odds: number;
  };
  farm_steps: string[];
}

export interface LiveComparable {
  slug: string;
  name: string;
  category: string | null;
  tvl_usd: number;
  mcap_usd: number;
  multiple: number;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  board_size: number;
  watchlist_size: number;
  base_multiple: number;
  base_measured_over: number;
  total_implied_usd: number;
  lanes: {
    total: number;
    ranked: number;
    token_recorded: number;
    set_aside: number;
    pre_token_set_aside: number;
  };
  model: {
    formula: string;
    value_peers: number;
    huber_intercept: number;
    huber_slope: number;
    value_heldout_miss_x: number;
    odds_peers: number;
    odds_auc: number;
    odds_brier: number;
    odds_base_brier: number;
    verdict_counts: { FARM: number; MARGINAL: number; WAIT: number };
  };
  rows: BoardRow[];
  live: LiveComparable[];
}

/** Kept for compatibility: median mcap/TVL over large token protocols. */
export function baseMultiple(snapshot: Snapshot): { multiple: number; measuredOver: number } {
  const ratios: number[] = [];
  for (const p of snapshot.protocols) {
    if (p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd >= snapshot.floor_usd) {
      ratios.push(p.mcap_usd / p.tvl_usd);
    }
  }
  if (ratios.length === 0) return { multiple: 0.08, measuredOver: 0 };
  return { multiple: median(ratios), measuredOver: ratios.length };
}

export function liveComparables(snapshot: Snapshot): LiveComparable[] {
  return valuePeers(snapshot)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd as number,
      multiple: (p.mcap_usd as number) / p.tvl_usd,
    }))
    .sort((a, b) => b.tvl_usd - a.tvl_usd)
    .slice(0, 16);
}

function verdictFor(
  odds: number, launch: number, change7d: number | null,
): BoardRow['verdict'] {
  const change = change7d ?? 0;
  const expected = launch * odds;
  if (expected >= 8_000_000 && odds >= 0.45 && change > -20) return 'FARM';
  if (expected < 2_000_000 || odds < 0.25 || change < -30) return 'WAIT';
  return 'MARGINAL';
}

function money(n: number): string {
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `$${Math.round(n / 1e3)}K`;
  return `$${Math.round(n)}`;
}

/** The costed budget step appended to every farm plan. */
function budgetStep(
  p: SnapshotProtocol, launch: number, odds: number, expected: number,
  verdict: BoardRow['verdict'],
): string {
  const pct = Math.round(odds * 100);
  const size = p.tvl_usd >= 500_000_000 ? '$500-$2,000'
    : p.tvl_usd >= 100_000_000 ? '$200-$1,000' : '$100-$500';
  const advice = verdict === 'FARM'
    ? `Verdict FARM: budget ${size} plus about $10-$30 total gas, spread over 60-90 days of real use.`
    : verdict === 'MARGINAL'
      ? `Verdict MARGINAL: keep it small, ${size} at most plus about $10-$20 gas, and re-check in 90 days.`
      : `Verdict WAIT: spend $0 for now beyond a watchlist entry; revisit only if its odds or TVL trend improves.`;
  return `Budget check: fitted launch value ${money(launch)} x ${pct}% peer token odds = ${money(expected)} expected value. ${advice} No distribution is confirmed; treat any future token as a bonus, never the plan.`;
}

export function buildBoard(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const peers = valuePeers(snapshot);
  const curve = fitSizeCurve(peers);
  const missX = valueHeldOutMiss(peers);
  const oddsModel = fitOdds(snapshot);
  const catIndex = new Map(oddsModel.categories.map((c, i) => [c, i]));
  const watchlist = new Set(snapshot.watchlist);

  const scored = snapshot.protocols.filter(isRankable).map((p) => {
    const launch = launchValue(curve, p.tvl_usd);
    const odds = oddsOf(oddsModel.weights, p, snapshot.as_of, catIndex);
    const expected = launch * odds;
    return { p, launch, odds, expected };
  });
  scored.sort((a, b) => {
    if (b.expected !== a.expected) return b.expected - a.expected;
    if (b.p.tvl_usd !== a.p.tvl_usd) return b.p.tvl_usd - a.p.tvl_usd;
    return a.p.slug < b.p.slug ? -1 : 1;
  });

  const verdictCounts = { FARM: 0, MARGINAL: 0, WAIT: 0 };
  const board: BoardRow[] = scored.map(({ p, launch, odds, expected }, i) => {
    const verdict = verdictFor(odds, launch, p.change_7d);
    verdictCounts[verdict] += 1;
    const implied = Math.max(1, Math.min(MAX_VALUE_USD, Math.round(expected)));
    return {
      rank: i + 1,
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      change_7d: p.change_7d,
      listed_at: p.listed_at,
      token_status: 'pre-token' as const,
      on_watchlist: watchlist.has(p.slug),
      age_days: ageDays(snapshot.as_of, p.listed_at),
      launch_value_usd: Math.round(launch),
      token_odds: round3(odds),
      implied_value_usd: implied,
      value_range: [
        Math.max(1, Math.round(expected / missX)),
        Math.round(expected * missX),
      ] as [number, number],
      verdict,
      model: { size_curve_slope: round3(curve.slope), token_odds: round3(odds) },
      farm_steps: [...farmStepsFor(p), budgetStep(p, launch, odds, expected, verdict)],
    };
  });

  const tokenRecorded = snapshot.protocols.filter((p) => !isPreToken(p)).length;
  const preTokenSetAside = snapshot.protocols.filter(
    (p) => isPreToken(p) && isExcludedProduct(p),
  ).length;
  const { multiple: base, measuredOver } = baseMultiple(snapshot);
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    board_size: board.length,
    watchlist_size: snapshot.watchlist.length,
    base_multiple: base,
    base_measured_over: measuredOver,
    total_implied_usd: board.reduce((t, r) => t + r.implied_value_usd, 0),
    lanes: {
      total: snapshot.protocols.length,
      ranked: board.length,
      token_recorded: tokenRecorded,
      set_aside: preTokenSetAside,
      pre_token_set_aside: preTokenSetAside,
    },
    model: {
      formula: 'implied value = fitted launch value (Huber size curve on log TVL) x peer token odds',
      value_peers: curve.peers,
      huber_intercept: round3(curve.intercept),
      huber_slope: round3(curve.slope),
      value_heldout_miss_x: round3(missX),
      odds_peers: oddsModel.peers,
      odds_auc: round3(oddsModel.auc),
      odds_brier: round3(oddsModel.brier),
      odds_base_brier: round3(oddsModel.baseBrier),
      verdict_counts: verdictCounts,
    },
    rows: board,
    live: liveComparables(snapshot),
  };
  return { board, radar };
}

function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}

export function parseSnapshot(text: string): Snapshot {
  const data = JSON.parse(text) as Snapshot;
  if (!Array.isArray(data.protocols) || !Array.isArray(data.watchlist)) {
    throw new Error('snapshot: expected protocols and watchlist arrays');
  }
  return data;
}

export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < MIN_ROWS) return `board holds ${board.length} rows, fewer than ${MIN_ROWS}`;
  if (board.length > MAX_ROWS) return `board holds ${board.length} rows, more than ${MAX_ROWS}`;
  const slugs = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  let previous = Number.POSITIVE_INFINITY;
  for (const row of board) {
    if (row.rank < 1 || row.rank > board.length) return `row ${row.slug}: rank ${row.rank} out of range`;
    if (!slugs.has(row.slug)) return `row ${row.slug}: not a snapshot protocol`;
    if (seen.has(row.slug)) return `row ${row.slug}: listed twice`;
    seen.add(row.slug);
    if (row.implied_value_usd < 1 || row.implied_value_usd > MAX_VALUE_USD) {
      return `row ${row.slug}: implied value ${row.implied_value_usd} out of range`;
    }
    if (row.implied_value_usd > previous) return `row ${row.slug}: value rises above the row before it`;
    previous = row.implied_value_usd;
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) {
      return `row ${row.slug}: ${row.farm_steps.length} farm steps, need 3 to 12`;
    }
    for (const step of row.farm_steps) {
      const trimmed = step.trim();
      if (trimmed.length < MIN_STEP_CHARS || trimmed.length > MAX_STEP_CHARS) {
        return `row ${row.slug}: a farm step is ${trimmed.length} characters, need ${MIN_STEP_CHARS} to ${MAX_STEP_CHARS}`;
      }
    }
  }
  for (const slug of snapshot.watchlist) {
    if (!seen.has(slug)) return `watchlist slug ${slug} is missing from the board`;
  }
  const values = new Set(board.map((row) => row.implied_value_usd));
  if (board.length > 1 && values.size === 1) return 'every row has the same implied value';
  return null;
}

export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
