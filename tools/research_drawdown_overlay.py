"""
Research: which drawdown overlay and which "big day" marker should the heat map use?

Run:  python3 tools/research_drawdown_overlay.py
Data: docs/data/dashboard_data.json (full split-adjusted daily history, all 6 ETFs).
Out:  tools/drawdown_overlay_results.json  plus printed tables.

Everything is causal: a value shown on day i uses closes up to and including day i;
forward outcomes (used only for evaluation) start the day after.

PART A - drawdown state (the bar at the bottom of each cell)
  raw63      ETF drawdown from its 63-day closing high, tiers 10 / 25 / 40 %   (current)
  unlev63    same drawdown converted to its unlevered equivalent (1+dd)^(1/L)-1, tiers 10/25/40
  unlev21 / unlev126   window variants of unlev
  volunit63  drawdown in volatility units: dd / (sigma_daily * sqrt(63)), tiers 0.5 / 1.0 / 1.5
  pctl63     causal percentile of today's dd63 within the ETF's previous 756 days, tiers 50/80/95

  Judged on:
   1. Occupancy entropy  - is the display spread across tiers or stuck in one colour (0..1)
   2. Cross-ETF consistency - does a tier mean the same on a 2x and a 3x ETF
      (spread of the share of days in the deepest tier, across the 6 ETFs)
   3. Information - rank separation (epsilon^2 of Kruskal-Wallis) of forward 21-day return
      and forward 21-day realized volatility across tiers, pooled across ETFs and per period
   4. Stability - tier changes per 100 sessions (flicker)

PART B - big-day marker (the corner arrow)
  fix5_down  close-to-close <= -5 %               (current pip: drops only)
  fix5_both  |move| >= 5 %
  fixlev     |move| >= 2.5 % x leverage
  z21 / z63 / z252   |log return| >= 2 x stdev of the previous 21 / 63 / 252 daily log returns
  ewma       |log return| >= 2 x EWMA(0.94) stdev (RiskMetrics), previous days only

  Judged on: overall flag rate (an "unusual day" should be rare), stability of that rate
  across calendar years (coefficient of variation), the same rate on 2x and 3x ETFs,
  up/down balance, and what followed (next-5-day return after up vs down flags).

Caveat on independence: BOIL/HNU/3NGL track the same futures, as do KOLD/HND/3NGS, so the
six series are closer to two independent ones. Results count as robust only if they hold
on every ETF and in every period, not because pooled n is large.
"""
import json
import math
import os
from collections import defaultdict

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, 'docs', 'data', 'dashboard_data.json')
OUT = os.path.join(ROOT, 'tools', 'drawdown_overlay_results.json')

LEV = {'BOIL': 2, 'HNU.TO': 2, '3NGL.L': 3, 'KOLD': 2, 'HND.TO': 2, '3NGS.L': 3}
PERIODS = [('2008-2013', '2008-01-01', '2013-12-31'),
           ('2014-2019', '2014-01-01', '2019-12-31'),
           ('2020-2026', '2020-01-01', '2026-12-31')]
TIERS = ['near', 'pullback', 'deep', 'severe']
FWD = 21


def load():
    d = json.load(open(DATA))['etfs']
    out = {}
    for t, m in d.items():
        h = [r for r in m['history'] if r.get('close') and r['close'] > 0]
        out[t] = ([r['date'] for r in h], [float(r['close']) for r in h])
    return out


def roll_max(x, w):
    return [max(x[max(0, i - w + 1):i + 1]) for i in range(len(x))]


def std_prev(lr, i, w):
    """Population stdev of lr[i-w .. i-1] (previous w returns, today excluded)."""
    win = [r for r in lr[max(1, i - w):i] if r is not None]
    if len(win) < max(15, w // 3):
        return None
    m = sum(win) / len(win)
    v = sum((r - m) ** 2 for r in win) / len(win)
    return math.sqrt(v) if v > 0 else None


def rank(vals):
    order = sorted(range(len(vals)), key=lambda k: vals[k])
    r = [0.0] * len(vals)
    i = 0
    while i < len(order):
        j = i
        while j + 1 < len(order) and vals[order[j + 1]] == vals[order[i]]:
            j += 1
        for k in range(i, j + 1):
            r[order[k]] = (i + j) / 2 + 1
        i = j + 1
    return r


def epsilon_sq(groups):
    """Kruskal-Wallis H / (n-1): share of rank variance explained by the grouping (0..1)."""
    allv = [v for g in groups for v in g]
    n = len(allv)
    if n < 30 or sum(1 for g in groups if len(g) >= 5) < 2:
        return None
    r = rank(allv)
    pos, H = 0, 0.0
    for g in groups:
        if not g:
            continue
        rs = r[pos:pos + len(g)]
        pos += len(g)
        H += len(g) * (sum(rs) / len(g) - (n + 1) / 2) ** 2
    H *= 12 / (n * (n + 1))
    return H / (n - 1)


def entropy(counts):
    n = sum(counts)
    if n == 0:
        return 0.0
    ps = [c / n for c in counts if c > 0]
    return -sum(p * math.log(p) for p in ps) / math.log(len(TIERS))


def tier_from(mag, cuts):
    if mag < cuts[0]:
        return 0
    if mag < cuts[1]:
        return 1
    if mag < cuts[2]:
        return 2
    return 3


def build(series):
    rows = []  # one dict per (ticker, day) with all variant tiers + forward outcomes
    for t, (dates, cl) in series.items():
        L = LEV[t]
        n = len(cl)
        lr = [None] + [math.log(cl[i] / cl[i - 1]) for i in range(1, n)]
        pk = {w: roll_max(cl, w) for w in (21, 63, 126)}
        dd63_hist = []
        for i in range(n):
            dd = {w: 1 - cl[i] / pk[w][i] for w in pk}               # 0..1, positive = below high
            un = {w: (1 - (1 - dd[w]) ** (1 / L)) for w in pk}       # unlevered equivalent
            s63 = std_prev(lr, i, 63)
            volunit = (dd[63] / (s63 * math.sqrt(63))) if s63 else None
            prev = dd63_hist[-756:]
            pctl = (100 * sum(1 for v in prev if v < dd[63]) / len(prev)) if len(prev) >= 252 else None
            dd63_hist.append(dd[63])
            if i + FWD >= n or i < 63:
                continue
            fwd_ret = math.log(cl[i + FWD] / cl[i])
            fr = lr[i + 1:i + FWD + 1]
            mu = sum(fr) / len(fr)
            fwd_vol = math.sqrt(sum((r - mu) ** 2 for r in fr) / len(fr)) * math.sqrt(252)
            rows.append(dict(
                t=t, date=dates[i], fwd_ret=fwd_ret, fwd_vol=fwd_vol,
                raw63=tier_from(100 * dd[63], (10, 25, 40)),
                unlev63=tier_from(100 * un[63], (10, 25, 40)),
                unlev21=tier_from(100 * un[21], (10, 25, 40)),
                unlev126=tier_from(100 * un[126], (10, 25, 40)),
                volunit63=tier_from(volunit, (0.5, 1.0, 1.5)) if volunit is not None else None,
                pctl63=tier_from(pctl, (50, 80, 95)) if pctl is not None else None,
            ))
    return rows


def part_a(rows):
    variants = ['raw63', 'unlev63', 'unlev21', 'unlev126', 'volunit63', 'pctl63']
    res = {}
    for v in variants:
        rr = [r for r in rows if r[v] is not None]
        occ = [sum(1 for r in rr if r[v] == k) for k in range(4)]
        # cross-ETF: share of days in the deepest tier, per ETF
        sev_share = {}
        ent_by_t = {}
        flips = {}
        for t in LEV:
            tr = [r for r in rr if r['t'] == t]
            if not tr:
                continue
            sev_share[t] = round(100 * sum(1 for r in tr if r[v] == 3) / len(tr), 1)
            ent_by_t[t] = round(entropy([sum(1 for r in tr if r[v] == k) for k in range(4)]), 3)
            ch = sum(1 for a, b in zip(tr, tr[1:]) if a[v] != b[v])
            flips[t] = round(100 * ch / max(1, len(tr) - 1), 1)
        info = {}
        for name, lo, hi in [('all', '0000', '9999')] + PERIODS:
            pr = [r for r in rr if lo <= r['date'] <= hi]
            info[name] = dict(
                ret=epsilon_sq([[r['fwd_ret'] for r in pr if r[v] == k] for k in range(4)]),
                vol=epsilon_sq([[r['fwd_vol'] for r in pr if r[v] == k] for k in range(4)]),
            )
        # per-ETF information (does it hold on every ETF?)
        per_t = {}
        for t in LEV:
            tr = [r for r in rr if r['t'] == t]
            per_t[t] = dict(
                ret=epsilon_sq([[r['fwd_ret'] for r in tr if r[v] == k] for k in range(4)]),
                vol=epsilon_sq([[r['fwd_vol'] for r in tr if r[v] == k] for k in range(4)]),
            )
        # forward 21d median return and vol by tier (pooled), for the narrative
        by_tier = {}
        for k in range(4):
            g = sorted(r['fwd_ret'] for r in rr if r[v] == k)
            gv = sorted(r['fwd_vol'] for r in rr if r[v] == k)
            if g:
                by_tier[TIERS[k]] = dict(n=len(g), med_ret_pct=round(100 * (math.exp(g[len(g) // 2]) - 1), 1),
                                         med_vol_pct=round(100 * gv[len(gv) // 2], 0),
                                         p_up=round(100 * sum(1 for x in g if x > 0) / len(g), 1))
        sev_vals = list(sev_share.values())
        res[v] = dict(
            occupancy_pct={TIERS[k]: round(100 * occ[k] / sum(occ), 1) for k in range(4)},
            entropy=round(entropy(occ), 3),
            entropy_by_etf=ent_by_t,
            severe_share_by_etf=sev_share,
            severe_share_range=round(max(sev_vals) - min(sev_vals), 1),
            flips_per_100=flips,
            info=info,
            info_by_etf=per_t,
            by_tier=by_tier,
        )
    return res


def part_b(series):
    res = {}
    defs = ['fix5_down', 'fix5_both', 'fixlev', 'z21', 'z63', 'z252', 'ewma']
    for v in defs:
        per_t = {}
        year_rates_all = []
        for t, (dates, cl) in series.items():
            L = LEV[t]
            n = len(cl)
            lr = [None] + [math.log(cl[i] / cl[i - 1]) for i in range(1, n)]
            ew = None
            flags, ups, downs, fwd_up, fwd_dn = 0, 0, 0, [], []
            by_year = defaultdict(lambda: [0, 0])
            for i in range(1, n):
                r = lr[i]
                pc = math.exp(r) - 1
                if v == 'ewma':
                    sd = math.sqrt(ew) if ew else None
                    ew = (r * r) if ew is None else (0.94 * ew + 0.06 * r * r)
                    if i < 64:
                        sd = None
                elif v in ('z21', 'z63', 'z252'):
                    sd = std_prev(lr, i, int(v[1:]))
                else:
                    sd = 1.0
                if sd is None or i < 253:
                    continue
                if v == 'fix5_down':
                    f = pc <= -0.05
                elif v == 'fix5_both':
                    f = abs(pc) >= 0.05
                elif v == 'fixlev':
                    f = abs(pc) >= 0.025 * L
                else:
                    f = abs(r) >= 2 * sd
                y = dates[i][:4]
                by_year[y][1] += 1
                if f:
                    flags += 1
                    by_year[y][0] += 1
                    nxt = (math.log(cl[i + 5] / cl[i])) if i + 5 < n else None
                    if r > 0:
                        ups += 1
                        if nxt is not None:
                            fwd_up.append(nxt)
                    else:
                        downs += 1
                        if nxt is not None:
                            fwd_dn.append(nxt)
            total = sum(b for _, b in by_year.values())
            yr = [100 * a / b for a, b in by_year.values() if b >= 100]
            year_rates_all += yr
            m = sum(yr) / len(yr)
            sd_y = math.sqrt(sum((x - m) ** 2 for x in yr) / len(yr))
            med = lambda g: round(100 * (math.exp(sorted(g)[len(g) // 2]) - 1), 2) if g else None
            per_t[t] = dict(rate_pct=round(100 * flags / max(1, total), 2),
                            year_cv=round(sd_y / m, 2) if m > 0 else None,
                            year_min=round(min(yr), 1), year_max=round(max(yr), 1),
                            up_share=round(100 * ups / max(1, flags), 1),
                            next5_med_after_up=med(fwd_up), next5_med_after_down=med(fwd_dn))
        rates = [p['rate_pct'] for p in per_t.values()]
        cvs = [p['year_cv'] for p in per_t.values() if p['year_cv'] is not None]
        res[v] = dict(per_etf=per_t,
                      mean_rate_pct=round(sum(rates) / len(rates), 2),
                      rate_range_across_etfs=round(max(rates) - min(rates), 2),
                      mean_year_cv=round(sum(cvs) / len(cvs), 2))
    return res


def main():
    series = load()
    rows = build(series)
    a = part_a(rows)
    b = part_b(series)
    json.dump({'drawdown_state': a, 'big_day_marker': b}, open(OUT, 'w'), indent=1)

    print('\nPART A - drawdown state (pooled, all ETFs, all years)')
    print(f"{'variant':10} {'entropy':>7} {'sevRange':>8} {'eps2 ret':>9} {'eps2 vol':>9}  occupancy near/pull/deep/sev  severe% by ETF")
    for v, r in a.items():
        o = r['occupancy_pct']
        print(f"{v:10} {r['entropy']:7.3f} {r['severe_share_range']:8.1f} {r['info']['all']['ret'] or 0:9.4f} {r['info']['all']['vol'] or 0:9.4f}  "
              f"{o['near']:5.1f}/{o['pullback']:5.1f}/{o['deep']:5.1f}/{o['severe']:5.1f}  {r['severe_share_by_etf']}")
    print('\nInformation by period (eps2 forward 21d return | forward vol):')
    for v, r in a.items():
        print(f"  {v:10} " + '  '.join(f"{p}: {r['info'][p]['ret'] or 0:.4f}|{r['info'][p]['vol'] or 0:.4f}" for p, _, _ in PERIODS))
    print('\nForward 21d by tier (pooled): median return %, median annualized vol %, % of windows up')
    for v in ('raw63', 'unlev63', 'volunit63', 'pctl63'):
        print(f"  {v:10} " + '  '.join(f"{k}: n={x['n']} ret={x['med_ret_pct']} vol={x['med_vol_pct']} up={x['p_up']}" for k, x in a[v]['by_tier'].items()))
    print('\nFlicker (tier changes per 100 sessions):')
    for v, r in a.items():
        print(f"  {v:10} {r['flips_per_100']}")

    print('\nPART B - big-day marker')
    print(f"{'variant':10} {'rate%':>6} {'rangeETF':>8} {'yearCV':>7}   per ETF: rate% [year min-max] up% next5 after up/down")
    for v, r in b.items():
        print(f"{v:10} {r['mean_rate_pct']:6.2f} {r['rate_range_across_etfs']:8.2f} {r['mean_year_cv']:7.2f}   " +
              '; '.join(f"{t.split('.')[0]} {p['rate_pct']}[{p['year_min']}-{p['year_max']}] up{p['up_share']} {p['next5_med_after_up']}/{p['next5_med_after_down']}"
                        for t, p in r['per_etf'].items()))
    print('\nwrote', OUT)


if __name__ == '__main__':
    main()
