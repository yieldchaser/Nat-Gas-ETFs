# Heat map drawdown overlay: what was tested and what was chosen

Script: `tools/research_drawdown_overlay.py` (reproduce with `python3 tools/research_drawdown_overlay.py`).
Raw numbers: `tools/drawdown_overlay_results.json`.
Data: full split-adjusted daily history of all six ETFs. HNU/HND go back to 2008, BOIL/KOLD to 2011 and the LSE pair to 2012, about 24,000 ETF-days in total.
Every value is causal: the value shown for a day uses closes up to that day only.

## What the overlay is for

The bar at the bottom of a cell shows **where the ETF is**: how far below its recent high. The arrow in the corner shows **what that day did**. These are separate questions, so they get separate marks. Before this change, a −24% day and a +48% day two sessions later both drew the same full pink bar. Both sat deep below the 63-day high, which is correct. But the up day had no mark of its own, and the down day had only a small pip.

## Part A: the drawdown bar

| Variant | Days in "Severe", by ETF | Spread of that share | Forward-vol information per ETF (ε²) | Tier flips per 100 days |
|---|---|---|---|---|
| raw63, the old version: ETF drawdown, tiers 10/25/40% | 22% (KOLD) to 55% (3NGL) | 33 pts | 0.07 – 0.14 | 14 – 19 |
| **unlev63, the new version: unlevered-equivalent drawdown, tiers 10/25/40%** | **5% to 10%** | **4.6 pts** | **0.11 – 0.16** | **10 – 12** |
| unlev21 | 0.3 – 0.6% | 0.3 pts | lower | 9 – 11 |
| unlev126 | 11% to 34% | 23 pts | lower | 8 – 10 |
| volunit63: drawdown in volatility units | 0.4 – 4% | 3.7 pts | ≈ 0 | 8 – 12 |
| pctl63: percentile vs its own last 3 years | 5 – 7% | 2.3 pts | 0.05 – 0.08 | 10 – 11 |

The unlevered equivalent of a drawdown is (1 + dd)^(1/L) − 1. A 2x ETF down 44% and a 3x ETF down 58% both equal a 25% unlevered fall.

Findings:

- **Raw tiers are miscalibrated for leveraged ETFs.** 3NGL was "Severe" on 55% of all days and BOIL on a third of them, so the colour mostly showed which ETF you were looking at. On every ETF, the raw "Pullback" tier was followed by *lower* volatility than "Near high". The ladder runs backwards in the middle.
- **Unlevered tiers fix both problems.** The same colour now means the same underlying move on a 2x and a 3x ETF, which matters in the ALL view, where the cell's lead ETF changes day to day. Forward volatility now rises step by step: near ≈ pullback, then deep, then severe. For example, KOLD's median forward 21-day annualised volatility is 67, 74, 92 and 132%, and BOIL's is 67, 66, 91 and 118%. The tiers also flicker less.
- **The 63-day window is the right length.** At 21 days, Severe almost never occurs, so the bar is uninformative. At 126 days, leverage decay builds up and long ETFs read deep far more often than short ones (27–34% vs 11–17% Severe).
- **The percentile and volatility-unit versions were rejected.** The percentile version is self-referential: after a long bear market, a −60% ETF reads "normal". The volatility-unit version divides out exactly the risk the bar should show.
- **No variant predicts direction.** Forward 21-day return differences across tiers are tiny (ε² < 0.01) and change sign between periods. The bar is a **risk and location** gauge, not a buy or sell signal. Deeper tiers mean bigger swings ahead in both directions.

## Part B: the big-day marker

| Variant | Days flagged | Spread across ETFs | Year-to-year stability (CV) | Recall of each ETF's top 1% moves |
|---|---|---|---|---|
| fixed ≤ −5% drop, the old version (drops only) | 19% | 11 pts | 0.34 | 69% |
| fixed ±5% | 38% | 18 pts | 0.33 | – |
| fixed ±2.5% × leverage | 32% | 3 pts | 0.37 | – |
| ±2σ of the previous 21 days | 6.9% | 0.9 pts | **0.14** | 86% |
| **±2σ of the previous 63 days, the new version** | **6.0%** | **1.1 pts** | 0.23 | **92%** |
| ±2σ, EWMA (0.94) | 5.5% | 1.1 pts | 0.19 | 87% |
| ±2σ of the previous 252 days | 5.1% | 0.8 pts | 0.53 | 99% |

Findings:

- **The old pip was background noise.** It fired on one day in five (up to 38% of days in volatile years) and ignored up days entirely.
- **σ of the previous 63 days is the best balance.** It flags about 6% of days on every ETF and stays reasonably steady from year to year. It also catches 92% of each ETF's truly extreme days. The 21-day and EWMA versions are a little steadier, but they inflate right after a shock and then miss the next huge day. The 252-day version catches almost everything, but it flags anywhere from 0.4% to 11.5% of days depending on the year, so the arrow would stop meaning "unusual right now".
- The marker is **▲ or ▼ at 2σ, and larger and glowing at 3σ**. The tooltip shows the σ value, for example "+48.5% +3.9σ".

## Caveats

- BOIL/HNU/3NGL track the same futures, as do KOLD/HND/3NGS. The six series behave more like two independent ones. Conclusions above are only drawn where they hold on every ETF and in every period (2008–13, 2014–19, 2020–26).
- The LSE products had many zero-volume days with stale prices in early years. Rank-based statistics keep those few bars from moving the results.
- The browser's tiers, σ values and markers were cross-checked against an independent Python calculation on 1,512 cells (252 days × 6 ETFs): 0 mismatches.
