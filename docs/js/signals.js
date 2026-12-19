/* ============================================
   Signal Command Center Rendering
   ============================================ */

const Signals = {

    computeTrimmedMean21(buf) {
        const sorted = Array.from(buf).sort((a, b) => a - b);
        let sum = 0.0;
        const start = 3;
        const end = 18;
        for (let i = start; i < end; i++) {
            sum += sorted[i];
        }
        return sum / 15;
    },

    computeEtfMicrostructure(history, mode = 'share') {
        const EPS = 1e-9;
        const WINDOW_LAG = 21;
        const KAPPA_PEAK = 1.35;
        const KAPPA_VALLEY = 1.60;
        const T = history.length;

        const turnover = new Float64Array(T);
        const dollarTurnover = new Float64Array(T);
        const trueRange = new Float64Array(T);
        const typPrice = new Float64Array(T);
        const abdiSpread = new Float64Array(T);

        for (let t = 0; t < T; t++) {
            const b = history[t];
            const h = b.high != null ? b.high : b.close;
            const l = b.low != null ? b.low : b.close;
            const c = b.close;
            const v = b.volume || 0;
            const tp = (h + l + 2.0 * c) * 0.25;
            typPrice[t] = tp;
            dollarTurnover[t] = v * tp;
            turnover[t] = mode === 'dollar' ? (v * tp) : v;

            const prevClose = t > 0 ? history[t - 1].close : (b.open != null ? b.open : c);
            const trHigh = Math.max(h, prevClose);
            const trLow = Math.min(l, prevClose);
            trueRange[t] = trHigh - trLow;

            if (t > 0) {
                const prevB = history[t - 1];
                const prevH = prevB.high != null ? prevB.high : prevB.close;
                const prevL = prevB.low != null ? prevB.low : prevB.close;
                const prevC = prevB.close;
                const cPrev = Math.log(Math.max(prevC, EPS));
                const etaPrev = 0.5 * (Math.log(Math.max(prevH, EPS)) + Math.log(Math.max(prevL, EPS)));
                const etaCurr = 0.5 * (Math.log(Math.max(h, EPS)) + Math.log(Math.max(l, EPS)));
                const s2 = 4.0 * (cPrev - etaPrev) * (cPrev - etaCurr);
                abdiSpread[t] = s2 > 0.0 ? Math.sqrt(s2) : 0.0;
            }
        }

        const peakScores = new Float64Array(T);
        const valleyScores = new Float64Array(T);
        const rvolArr = new Float64Array(T);
        const trimDollarTurnover = new Float64Array(T);

        const scratchTurnover = new Float64Array(WINDOW_LAG);
        const scratchDollar = new Float64Array(WINDOW_LAG);
        const scratchTR = new Float64Array(WINDOW_LAG);
        const scratchSpread = new Float64Array(WINDOW_LAG);

        for (let t = 0; t < T; t++) {
            if (t < WINDOW_LAG) {
                let sumD = 0.0;
                let sumDollar = 0.0;
                for (let i = 0; i <= t; i++) {
                    sumD += turnover[i];
                    sumDollar += dollarTurnover[i];
                }
                trimDollarTurnover[t] = sumDollar / (t + 1);
                rvolArr[t] = 1.0;
                continue;
            }

            for (let i = 0; i < WINDOW_LAG; i++) {
                const idx = t - WINDOW_LAG + i;
                scratchTurnover[i] = turnover[idx];
                scratchDollar[i] = dollarTurnover[idx];
                scratchTR[i] = trueRange[idx];
                scratchSpread[i] = abdiSpread[idx];
            }

            const trimMeanD = this.computeTrimmedMean21(scratchTurnover);
            const trimMeanDollar = this.computeTrimmedMean21(scratchDollar);
            const trimMeanTR = this.computeTrimmedMean21(scratchTR);
            const trimMeanSpread = this.computeTrimmedMean21(scratchSpread);

            trimDollarTurnover[t] = trimMeanDollar;
            if (trimMeanD <= 0.0 || turnover[t] <= 0.0) {
                rvolArr[t] = trimMeanD > 0.0 ? 0.0 : 1.0;
                peakScores[t] = 0.0;
                valleyScores[t] = 0.0;
                continue;
            }
            const rvol = turnover[t] / (trimMeanD + EPS);
            rvolArr[t] = rvol;

            let maxH22 = -Infinity;
            let minL22 = Infinity;
            for (let j = t - WINDOW_LAG; j <= t; j++) {
                const barH = history[j].high != null ? history[j].high : history[j].close;
                const barL = history[j].low != null ? history[j].low : history[j].close;
                if (barH > maxH22) maxH22 = barH;
                if (barL < minL22) minL22 = barL;
            }

            // 1. Peak (Capitulation Climax) Intensity & Algebraic Sigmoid
            const curL = history[t].low != null ? history[t].low : history[t].close;
            const curC = history[t].close;
            const volElasticity = Math.pow(1.0 + rvol, 0.55) - 1.0;
            const rangePos = Math.min(1.0, Math.max(0.0, (maxH22 - curC) / (maxH22 - minL22 + EPS)));
            const rawDownShock = Math.max(0.0, typPrice[t - 1] - curL) / (trimMeanTR + EPS);
            const shockTerm = Math.tanh(0.35 * rawDownShock);

            const isNewLow = curL <= minL22 + EPS ? 1.0 : 0.0;
            const lowerWickRatio = Math.min(1.0, Math.max(0.0, (curC - curL) / (trueRange[t] + EPS)));
            const absorptionMult = 1.0 + 0.20 * lowerWickRatio * isNewLow;

            const priceDrawdownFactor = (0.70 * Math.pow(rangePos, 1.25) + 0.30 * shockTerm) * absorptionMult;
            const peakIntensity = volElasticity * priceDrawdownFactor;
            peakScores[t] = (100.0 * peakIntensity) / Math.sqrt(peakIntensity * peakIntensity + KAPPA_PEAK * KAPPA_PEAK);

            // 2. Valley (Liquidity Drought) Intensity & Algebraic Sigmoid
            const rDrought = trimMeanD / (turnover[t] + EPS);
            const droughtBase = Math.max(0.0, Math.pow(rDrought, 0.60) - 0.85);
            const rangeComp = Math.exp(-trueRange[t] / (2.0 * trimMeanTR + EPS));
            const rawSpreadRatio = abdiSpread[t] / (trimMeanSpread + EPS);
            const spreadMult = Math.min(2.0, Math.max(0.75, rawSpreadRatio));

            const valleyIntensity = droughtBase * rangeComp * spreadMult;
            valleyScores[t] = (100.0 * valleyIntensity) / Math.sqrt(valleyIntensity * valleyIntensity + KAPPA_VALLEY * KAPPA_VALLEY);
        }

        return {
            peakScores,
            valleyScores,
            rvolArr,
            trimDollarTurnover
        };
    },

    _rollingWindowMax(values, windowLen) {
        const n = values ? values.length : 0;
        const out = new Array(n).fill(null);
        const deque = [];
        for (let i = 0; i < n; i++) {
            const v = values[i];
            while (deque.length > 0 && deque[0] <= i - windowLen) {
                deque.shift();
            }
            if (Number.isFinite(v) && v > 0) {
                while (deque.length > 0 && values[deque[deque.length - 1]] <= v) {
                    deque.pop();
                }
                deque.push(i);
            }
            out[i] = deque.length > 0 ? values[deque[0]] : null;
        }
        return out;
    },

    _rollingWindowMin(values, windowLen) {
        const n = values ? values.length : 0;
        const out = new Array(n).fill(null);
        const deque = [];
        for (let i = 0; i < n; i++) {
            const v = values[i];
            while (deque.length > 0 && deque[0] <= i - windowLen) {
                deque.shift();
            }
            if (Number.isFinite(v) && v > 0) {
                while (deque.length > 0 && values[deque[deque.length - 1]] >= v) {
                    deque.pop();
                }
                deque.push(i);
            }
            out[i] = deque.length > 0 ? values[deque[0]] : null;
        }
        return out;
    },

    _computeCloseContext(etfMetric) {
        const map = new Map();
        if (!etfMetric) return map;
        const hm = Array.isArray(etfMetric.heatmapData) ? etfMetric.heatmapData : [];
        const histArr = Array.isArray(etfMetric.history) ? etfMetric.history : [];
        if (hm.length === 0 && histArr.length === 0) return map;

        const lastDate = (hm.length > 0 && hm[hm.length - 1] && hm[hm.length - 1].date) ? hm[hm.length - 1].date : null;
        const rawHist = (histArr.length >= hm.length && histArr.length > 0)
            ? histArr
            : hm;

        const dedup = new Map();
        for (let i = 0; i < rawHist.length; i++) {
            const row = rawHist[i];
            if (!row) continue;
            const date = row.date || row[0];
            const close = row.close != null ? Number(row.close) : (row[1] != null ? Number(row[1]) : null);
            if (!date) continue;
            if (lastDate && date > lastDate) continue;
            dedup.set(date, { date, close: (Number.isFinite(close) && close > 0) ? close : null });
        }
        const bars = Array.from(dedup.values()).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

        const source = bars.length >= hm.length
            ? bars
            : hm.map(row => ({
                date: row.date,
                close: (row.close != null && Number.isFinite(Number(row.close)) && Number(row.close) > 0) ? Number(row.close) : null
            }));

        const closes = source.map(b => b.close);
        const peak63 = this._rollingWindowMax(closes, 63);
        const peak252 = this._rollingWindowMax(closes, 252);
        const trough63 = this._rollingWindowMin(closes, 63);
        const trough252 = this._rollingWindowMin(closes, 252);

        // Volatility-scaled day move: today's log return divided by the standard deviation of
        // the previous 63 daily log returns (today excluded). A 2x/3x ETF swings 5-10% on an
        // ordinary day, so a fixed % cut-off flags a quarter of all sessions; scaling by the
        // ETF's own recent volatility marks only the days that were unusual for that ETF.
        const logRet = closes.map((c, i) => (i > 0 && c != null && closes[i - 1] != null && closes[i - 1] > 0 && c > 0)
            ? Math.log(c / closes[i - 1]) : null);
        const moveZ = new Array(closes.length).fill(null);
        for (let i = 1; i < closes.length; i++) {
            if (logRet[i] == null) continue;
            let n = 0, sum = 0, sumSq = 0;
            for (let j = Math.max(1, i - 63); j < i; j++) {
                const r = logRet[j];
                if (r == null) continue;
                n++; sum += r; sumSq += r * r;
            }
            if (n < 20) continue;
            const mean = sum / n;
            const sd = Math.sqrt(Math.max(0, sumSq / n - mean * mean));
            if (sd > 0) moveZ[i] = logRet[i] / sd;
        }

        for (let i = 0; i < source.length; i++) {
            const c = closes[i];
            const prevC = i > 0 ? closes[i - 1] : null;
            const chg1dPct = (c != null && prevC != null && prevC > 0)
                ? ((c - prevC) / prevC) * 100
                : null;
            const p63 = peak63[i];
            const p252 = peak252[i];
            const t63 = trough63[i];
            const t252 = trough252[i];
            const dd63Pct = (c != null && p63 != null && p63 > 0)
                ? Math.min(0, ((c - p63) / p63) * 100)
                : null;
            const dd252Pct = (c != null && p252 != null && p252 > 0)
                ? Math.min(0, ((c - p252) / p252) * 100)
                : null;
            const ru63Pct = (c != null && t63 != null && t63 > 0)
                ? Math.max(0, ((c - t63) / t63) * 100)
                : null;
            const ru252Pct = (c != null && t252 != null && t252 > 0)
                ? Math.max(0, ((c - t252) / t252) * 100)
                : null;

            map.set(source[i].date, {
                close: c,
                chg1dPct,
                moveZ: moveZ[i],
                dd63Pct,
                dd252Pct,
                ru63Pct,
                ru252Pct
            });
        }
        return map;
    },

    computeHeatGlobalPercentiles(allMetrics, mode = 'share', side = 'all') {
        const WINDOW_LAG = 21;
        const W_LOCAL = 252;
        const W_MACRO = 756;
        const MIN_CAUSAL_WARMUP = 21;
        const MACRO_TOP_PCT = 0.02;
        const MIN_HIGHLIGHT_SCORE = {
            PEAKS: 25.0,
            VALLEYS: 22.0
        };

        const emptyResult = () => ({
            wLocal: W_LOCAL,
            wMacro: W_MACRO,
            minCausalWarmup: MIN_CAUSAL_WARMUP,
            macroTopPct: MACRO_TOP_PCT,
            minHighlightScore: MIN_HIGHLIGHT_SCORE,
            series: []
        });

        const allTickers = Object.keys(allMetrics || {}).filter(t => allMetrics[t] != null);
        if (allTickers.length === 0) {
            return emptyResult();
        }

        let activeTickers = allTickers;
        if (side === 'long') {
            activeTickers = allTickers.filter(t => typeof CONFIG !== 'undefined' && CONFIG.etfs && CONFIG.etfs[t] && CONFIG.etfs[t].side === 'long');
        } else if (side === 'short') {
            activeTickers = allTickers.filter(t => typeof CONFIG !== 'undefined' && CONFIG.etfs && CONFIG.etfs[t] && CONFIG.etfs[t].side === 'short');
        } else if (allTickers.includes(side)) {
            activeTickers = [side];
        }

        if (activeTickers.length === 0) {
            return emptyResult();
        }

        const sources = {};
        const etfMetrics = {};
        const closeCtx = {};
        const indexMaps = {};
        const validVol = {};
        const dateSet = new Set();
        let longestDates = [];

        for (const t of activeTickers) {
            const metricObj = allMetrics[t];
            const hm = Array.isArray(metricObj.heatmapData) ? metricObj.heatmapData : [];
            const rawHist = Array.isArray(metricObj.history) ? metricObj.history : [];
            const lastHmDate = (hm.length > 0 && hm[hm.length - 1] && hm[hm.length - 1].date)
                ? hm[hm.length - 1].date
                : null;
            // Full history: every displayed day is still ranked only against earlier days, so a
            // longer series adds older cells without changing any newer cell's value.
            const maxBars = Infinity;

            let src;
            if (rawHist.length >= hm.length && rawHist.length > 0) {
                const dedup = new Map();
                for (let i = 0; i < rawHist.length; i++) {
                    const h = rawHist[i];
                    if (!h) continue;
                    const date = h.date || h[0];
                    if (!date) continue;
                    if (lastHmDate && date > lastHmDate) continue;
                    const clRaw = h.close != null ? h.close : h[1];
                    const cl = clRaw != null ? Number(clRaw) : null;
                    if (cl == null || !Number.isFinite(cl)) continue;
                    const voRaw = h.volume != null ? h.volume : h[2];
                    const vo = (voRaw != null && Number.isFinite(Number(voRaw))) ? Number(voRaw) : 0;
                    const opRaw = h.open != null ? h.open : h[3];
                    const hiRaw = h.high != null ? h.high : h[4];
                    const loRaw = h.low != null ? h.low : h[5];
                    const op = (opRaw != null && Number.isFinite(Number(opRaw))) ? Number(opRaw) : cl;
                    const hi = (hiRaw != null && Number.isFinite(Number(hiRaw))) ? Number(hiRaw) : cl;
                    const lo = (loRaw != null && Number.isFinite(Number(loRaw))) ? Number(loRaw) : cl;
                    const dvRaw = h.dollarVolume != null ? h.dollarVolume : h.dollar_volume;
                    const dv = (dvRaw != null && Number.isFinite(Number(dvRaw))) ? Number(dvRaw) : (cl * vo);
                    dedup.set(date, {
                        date,
                        open: op,
                        high: hi,
                        low: lo,
                        close: cl,
                        volume: vo,
                        dollarVolume: dv
                    });
                }
                const sorted = Array.from(dedup.values()).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
                src = sorted.length > maxBars ? sorted.slice(-maxBars) : sorted;
            } else {
                src = hm.length > maxBars ? hm.slice(-maxBars) : hm;
            }

            if (!src || src.length === 0) continue;

            sources[t] = src;
            // Volume is usable on a day only if that day traded and at most 5% of the trailing 63
            // sessions show zero volume. Early London history (3NGL/3NGS before ~2021) carries no
            // volume at all; without this those days would rank as droughts or inflate the ranks
            // of the first real days. Trailing-only, so the mask is causal too.
            const vv = new Uint8Array(src.length);
            let zeros = 0;
            for (let i = 0; i < src.length; i++) {
                if (!(src[i].volume > 0)) zeros++;
                if (i >= 63 && !(src[i - 63].volume > 0)) zeros--;
                vv[i] = (i >= 62 && src[i].volume > 0 && zeros <= 3) ? 1 : 0;
            }
            validVol[t] = vv;
            etfMetrics[t] = this.computeEtfMicrostructure(src, mode);
            closeCtx[t] = this._computeCloseContext(metricObj);

            const map = new Map();
            const dates = [];
            for (let i = 0; i < src.length; i++) {
                if (src[i] && src[i].date) {
                    map.set(src[i].date, i);
                    dates.push(src[i].date);
                    if (validVol[t][i]) dateSet.add(src[i].date);
                }
            }
            indexMaps[t] = map;
            if (dates.length > longestDates.length) {
                longestDates = dates;
            }

        }

        // Basket calendar = union of the member ETFs' usable trading days (US, Toronto and London
        // holidays differ); taking one ETF's calendar dropped the others' sessions.
        longestDates = Array.from(dateSet).sort();
        const T = longestDates.length;
        const LAMBDA = 0.75;
        const fullRecords = [];
        const toLead = c => c ? {
            ticker: c.ticker,
            side: c.side,
            close: c.close,
            chg1dPct: c.chg1dPct,
            moveZ: c.moveZ,
            dd63Pct: c.dd63Pct,
            dd252Pct: c.dd252Pct,
            ru63Pct: c.ru63Pct,
            ru252Pct: c.ru252Pct,
            peakScore: c.peakScore,
            valleyScore: c.valleyScore,
            rvol: c.rvol
        } : null;

        for (let t = 0; t < T; t++) {
            const date = longestDates[t];
            let maxPeak = 0.0;
            let maxValley = 0.0;
            let maxRvol = 0.0;
            let minRvol = Infinity;
            let weightedPeakSum = 0.0;
            let weightedValleySum = 0.0;
            let weightSum = 0.0;
            let activeCount = 0;
            let bestPeak = null;
            let bestValley = null;

            for (const ticker of activeTickers) {
                const map = indexMaps[ticker];
                if (!map) continue;
                const idx = map.get(date);
                if (idx === undefined || idx < WINDOW_LAG || !validVol[ticker][idx]) continue;

                const m = etfMetrics[ticker];
                if (!m) continue;
                const pScore = m.peakScores[idx];
                const vScore = m.valleyScores[idx];
                const rv = m.rvolArr[idx];
                const w = Math.sqrt(Math.max(0.0, m.trimDollarTurnover[idx]));

                if (pScore > maxPeak) maxPeak = pScore;
                if (vScore > maxValley) maxValley = vScore;
                if (rv > maxRvol) maxRvol = rv;
                if (rv < minRvol) minRvol = rv;

                const ctx = closeCtx[ticker] ? closeCtx[ticker].get(date) : null;
                const srcBar = sources[ticker] ? sources[ticker][idx] : null;
                const barClose = (ctx && ctx.close != null)
                    ? ctx.close
                    : ((srcBar && srcBar.close != null) ? Number(srcBar.close) : null);

                const cand = {
                    ticker,
                    side: (typeof CONFIG !== 'undefined' && CONFIG.etfs && CONFIG.etfs[ticker]) ? CONFIG.etfs[ticker].side : null,
                    close: Number.isFinite(barClose) ? barClose : null,
                    chg1dPct: ctx ? ctx.chg1dPct : null,
                    moveZ: ctx ? ctx.moveZ : null,
                    dd63Pct: ctx ? ctx.dd63Pct : null,
                    dd252Pct: ctx ? ctx.dd252Pct : null,
                    ru63Pct: ctx ? ctx.ru63Pct : null,
                    ru252Pct: ctx ? ctx.ru252Pct : null,
                    peakScore: pScore,
                    valleyScore: vScore,
                    rvol: rv,
                    weight: w
                };

                if (
                    !bestPeak ||
                    pScore > bestPeak.peakScore + 1e-12 ||
                    (Math.abs(pScore - bestPeak.peakScore) <= 1e-12 && (
                        rv > bestPeak.rvol + 1e-12 ||
                        (Math.abs(rv - bestPeak.rvol) <= 1e-12 && w > bestPeak.weight)
                    ))
                ) {
                    bestPeak = cand;
                }

                if (
                    !bestValley ||
                    vScore > bestValley.valleyScore + 1e-12 ||
                    (Math.abs(vScore - bestValley.valleyScore) <= 1e-12 && (
                        rv < bestValley.rvol - 1e-12 ||
                        (Math.abs(rv - bestValley.rvol) <= 1e-12 && w > bestValley.weight)
                    ))
                ) {
                    bestValley = cand;
                }

                weightedPeakSum += w * pScore;
                weightedValleySum += w * vScore;
                weightSum += w;
                activeCount++;
            }

            if (activeCount === 0) continue;

            const meanPeak = weightSum > 0.0 ? (weightedPeakSum / weightSum) : maxPeak;
            const meanValley = weightSum > 0.0 ? (weightedValleySum / weightSum) : maxValley;

            const compPeak = LAMBDA * maxPeak + (1.0 - LAMBDA) * meanPeak;
            const compValley = LAMBDA * maxValley + (1.0 - LAMBDA) * meanValley;

            const safeMinRvol = Number.isFinite(minRvol) ? minRvol : maxRvol;
            const tieKeyPeak = compPeak + 1e-7 * maxRvol + 1e-11 * t;
            const tieKeyValley = compValley + 1e-7 * (1.0 / Math.max(safeMinRvol, 1e-3)) + 1e-11 * t;

            fullRecords.push({
                index: t,
                date,
                peakScore: compPeak,
                valleyScore: compValley,
                maxRvol,
                minRvol: safeMinRvol,
                activeCount,
                leadPeak: toLead(bestPeak),
                leadValley: toLead(bestValley),
                compositeTieKeyPeak: tieKeyPeak,
                compositeTieKeyValley: tieKeyValley
            });
        }

        // Causal rank: 1 + number of EARLIER records (inside the window) that beat this one.
        // Same ordering as before (score, then RVOL tie-break, earlier record loses a full tie),
        // on typed arrays so the full history ranks quickly.
        const NR = fullRecords.length;
        const pS = new Float64Array(NR), vS = new Float64Array(NR), mxR = new Float64Array(NR), mnR = new Float64Array(NR);
        for (let k = 0; k < NR; k++) {
            pS[k] = fullRecords[k].peakScore; vS[k] = fullRecords[k].valleyScore;
            mxR[k] = fullRecords[k].maxRvol; mnR[k] = fullRecords[k].minRvol;
        }
        const countHigher = (i, from, to, regime) => {
            let c = 0;
            if (regime === 'PEAKS') {
                const sc = pS[i], rv = mxR[i];
                for (let j = from; j < to; j++) {
                    if (pS[j] > sc + 1e-12) c++;
                    else if (!(pS[j] < sc - 1e-12) && mxR[j] > rv + 1e-12) c++;
                }
            } else {
                const sc = vS[i], rv = mnR[i];
                for (let j = from; j < to; j++) {
                    if (vS[j] > sc + 1e-12) c++;
                    else if (!(vS[j] < sc - 1e-12) && mnR[j] < rv - 1e-12) c++;
                }
            }
            return c;
        };

        const evaluateRegimeAt = (i, regime) => {
            const cur = fullRecords[i];
            const score = regime === 'PEAKS' ? cur.peakScore : cur.valleyScore;
            const wStart = Math.max(0, i - (W_LOCAL - 1));
            const nEff = i - wStart + 1;
            const localHigher = countHigher(i, wStart, i, regime);
            const rank = 1 + localHigher;

            const mStart = Math.max(0, i - (W_MACRO - 1));
            const nMacro = i - mStart + 1;
            const macroCutoff = Math.max(1, Math.floor(MACRO_TOP_PCT * nMacro));
            const macroRank = 1 + localHigher + countHigher(i, mStart, wStart, regime);

            const pctTop = Math.min(100, Math.max(1, Math.ceil((rank * 100) / nEff - 1e-9)));

            let visualTier = 'NONE';
            let isStructuralClimax = false;
            let dimReason = null;

            if (nEff < MIN_CAUSAL_WARMUP) {
                dimReason = 'WARMUP';
            } else {
                const k99 = Math.max(1, Math.floor(0.01 * nEff));
                const k95 = Math.max(k99 + 1, Math.floor(0.05 * nEff));
                const k90 = Math.max(k95 + 1, Math.floor(0.10 * nEff));

                if (rank <= k90 && score < MIN_HIGHLIGHT_SCORE[regime]) {
                    dimReason = 'NOISE_FLOOR';
                } else if (rank <= k99) {
                    visualTier = 'RED_P99';
                    isStructuralClimax = macroRank <= macroCutoff;
                } else if (rank <= k95) {
                    visualTier = 'ORANGE_P95';
                    isStructuralClimax = macroRank <= macroCutoff;
                } else if (rank <= k90) {
                    visualTier = 'AMBER_P90';
                    isStructuralClimax = macroRank <= macroCutoff;
                } else {
                    dimReason = 'CUTOFF';
                }
            }

            return {
                rank,
                nEff,
                nMacro,
                macroRank,
                macroCutoff,
                pctTop,
                visualTier,
                isStructuralClimax,
                dimReason
            };
        };

        const displayRecords = [];
        for (let i = 0; i < fullRecords.length; i++) {
            const rec = fullRecords[i];
            rec.causal = {
                PEAKS: evaluateRegimeAt(i, 'PEAKS'),
                VALLEYS: evaluateRegimeAt(i, 'VALLEYS')
            };
            if (i >= W_LOCAL - 1) {
                displayRecords.push(rec);
            }
        }

        return {
            wLocal: W_LOCAL,
            wMacro: W_MACRO,
            minCausalWarmup: MIN_CAUSAL_WARMUP,
            macroTopPct: MACRO_TOP_PCT,
            minHighlightScore: MIN_HIGHLIGHT_SCORE,
            series: displayRecords
        };
    },

    // Active Alerts: evidence-scored setups (see alert-engine.js). The old VCVI / MWCA / RVOL
    // threshold feed was removed — it fired on ~20% of days without separating from the base rate.
    renderAlertFeed(allMetrics) {
        const feed = document.getElementById('alert-feed');
        if (!feed) return;
        if (typeof AlertEngine === 'undefined') {
            feed.innerHTML = '<div class="no-alerts">Alert engine not loaded</div>';
            return;
        }
        AlertEngine.mount(allMetrics);
    },

    renderStressMatrix(allMetrics) {
        const tbody = document.getElementById('stress-matrix-body');
        if (!tbody) return;

        tbody.innerHTML = CONFIG.pairs.map(pair => {
            const longM  = allMetrics[pair.long];
            const shortM = allMetrics[pair.short];
            const ipsi   = Metrics.computeIPSI(longM, shortM);
            const statusInfo = Metrics.computePairStatus(ipsi, longM, shortM);

            const longRvol  = longM?.drvol ?? longM?.rvol?.['21d'];
            const shortRvol = shortM?.drvol ?? shortM?.rvol?.['21d'];

            // Keep long and short VCVI separate — they signal OPPOSITE directions:
            // Long-side VCVI spike  = long ETF price low + high vol = gas BOTTOM signal
            // Short-side VCVI spike = short ETF price low + high vol = gas TOP signal
            let shortVcvi = shortM?.vcvi?.['63d'] ?? shortM?.cvi?.['63d'];
            let longVcvi  = longM?.vcvi?.['63d']  ?? longM?.cvi?.['63d'];
            let longVcvi5  = longM?.vcvi?.['5d']  ?? longM?.cvi?.['5d'];
            let shortVcvi5 = shortM?.vcvi?.['5d'] ?? shortM?.cvi?.['5d'];
            let anySpike   = longM?.sharpSpike || shortM?.sharpSpike;
            let spikeTicker = longM?.sharpSpike ? pair.long : (shortM?.sharpSpike ? pair.short : null);

            // Use enriched microstructure metrics from upgraded IPSI record if available
            if (ipsi && ipsi.latestRecord) {
                const rec = ipsi.latestRecord;
                longVcvi = rec.longMetrics.vcvi63;
                shortVcvi = rec.shortMetrics.vcvi63;
                longVcvi5 = rec.longMetrics.vcvi5;
                shortVcvi5 = rec.shortMetrics.vcvi5;
                anySpike = rec.longMetrics.sharpSpikeFlag || rec.shortMetrics.sharpSpikeFlag;
                spikeTicker = rec.longMetrics.sharpSpikeFlag ? pair.long : (rec.shortMetrics.sharpSpikeFlag ? pair.short : null);
            }

            // Vol regime: show the pair's long side vol regime (both should be similar)
            const volReg = longM?.volatility?.volRegimePct ?? shortM?.volatility?.volRegimePct;
            const regInfo = Metrics.getVolRegimeLabel(volReg);

            const rvolColor  = v => v != null ? Metrics.getValueColor(v, CONFIG.thresholds.rvol) : 'rgba(255, 255, 255, 0.85)';
            const lCapColor  = longVcvi  != null ? Metrics.getValueColor(longVcvi,  CONFIG.thresholds.vcvi) : 'rgba(255, 255, 255, 0.85)';
            const sCapColor  = shortVcvi != null ? Metrics.getValueColor(shortVcvi, CONFIG.thresholds.vcvi) : 'rgba(255, 255, 255, 0.85)';
            const ipsiColor  = ipsi != null ? Metrics.getValueColor(typeof ipsi === 'number' ? ipsi : ipsi.valueOf(), CONFIG.thresholds.ipsi) : 'rgba(255, 255, 255, 0.85)';

            const fastColor = v => {
                if (v == null) return 'rgba(255, 255, 255, 0.4)';
                if (v >= 65) return 'var(--purple)';
                if (v >= 45) return 'var(--orange)';
                if (v >= 30) return 'var(--yellow)';
                return 'rgba(255, 255, 255, 0.7)';
            };

            const ipsiVal = ipsi != null ? (typeof ipsi === 'number' ? ipsi : ipsi.valueOf()) : null;
            const ipsiTip = ipsi != null
                ? (ipsi.signed != null
                    ? `IPSI ${ipsiVal.toFixed(1)}x (Signed: ${ipsi.signed > 0 ? '+' : ''}${ipsi.signed.toFixed(1)}, Scale: ${ipsi.scale10.toFixed(1)}/10) — Regularized Split-Invariant Cross-Pair Stress Index. Centered at 1.0x (5.0). >1.5x indicates short-side volume dominance.`
                    : `IPSI ${ipsiVal.toFixed(2)}x — short RVOL ÷ long RVOL for this pair. >1.5x indicates short-side volume dominance.`)
                : 'IPSI unavailable';

            // Season badge for this pair (use long side)
            const season = longM?.seasonality?.season;
            const sw = longM?.seasonality?.weight;
            const seasonCfg = season ? (CONFIG.seasonDisplay[season] || {}) : null;
            const seasonTag = seasonCfg
                ? ` <span class="matrix-season" style="color:${seasonCfg.color}" data-tooltip="Season: ${season} ×${sw?.toFixed(2)||'1.00'}">${seasonCfg.abbr}</span>`
                : '';

            const fastBadge = `<span style="color:${fastColor(longVcvi5)}">${longVcvi5 != null ? longVcvi5.toFixed(0) : '—'}</span><span style="opacity:0.35">/</span><span style="color:${fastColor(shortVcvi5)}">${shortVcvi5 != null ? shortVcvi5.toFixed(0) : '—'}</span>`;

            const spikeBadge = anySpike
                ? `<span class="spike-badge" data-tooltip="Sharp Spike on ${spikeTicker}: Fast 5d VCVI spike with daily move >2×ATR">SPIKE</span>`
                : '—';

            return `
                <tr>
                    <td class="pair-name">${pair.label}${seasonTag}</td>
                    <td style="color:${rvolColor(longRvol)}" data-tooltip="Long ETF 21d Notional Dollar RVOL: ${longRvol != null ? longRvol.toFixed(2) + 'x' : '—'} vs 21-day EWMA baseline. Split-invariant.">${longRvol != null ? longRvol.toFixed(1) + 'x' : '—'}</td>
                    <td style="color:${rvolColor(shortRvol)}" data-tooltip="Short/Inverse ETF 21d Notional Dollar RVOL: ${shortRvol != null ? shortRvol.toFixed(2) + 'x' : '—'} vs 21-day EWMA baseline. Split-invariant.">${shortRvol != null ? shortRvol.toFixed(1) + 'x' : '—'}</td>
                    <td style="color:${lCapColor}" data-tooltip="Long-side VCVI-63d (${pair.long}) — long-side capitulation stress. Participation-gated. Threshold: 55 watch, 72 critical. Not a tested bottom signal on its own (see ACTIVE ALERTS for the scored setups).">${longVcvi != null ? longVcvi.toFixed(0) : '—'}</td>
                    <td style="color:${sCapColor}" data-tooltip="Short-side VCVI-63d (${pair.short}) — short-side capitulation stress. Participation-gated. Threshold: 55 watch, 72 critical. Not a tested top signal on its own (see ACTIVE ALERTS for the scored setups).">${shortVcvi != null ? shortVcvi.toFixed(0) : '—'}</td>
                    <td data-tooltip="5d fast-window VCVI — Long: ${longVcvi5!=null?longVcvi5.toFixed(0):'—'} | Short: ${shortVcvi5!=null?shortVcvi5.toFixed(0):'—'}. Threshold: 45.">${fastBadge}</td>
                    <td>${spikeBadge}</td>
                    <td style="color:${ipsiColor}" data-tooltip="${ipsiTip}">${ipsiVal != null ? ipsiVal.toFixed(1) + 'x' : '—'}</td>
                    <td data-tooltip="Volatility regime: ${regInfo.label}"><span class="vol-regime-badge ${regInfo.cls}" style="font-size:0.6rem">${regInfo.label}</span></td>
                    <td data-tooltip="${statusInfo.tooltip}"><span class="stress-status ${statusInfo.cls}">${statusInfo.label}</span></td>
                </tr>`;
        }).join('');
    },

    renderHeatCalendar(allMetrics, offset = 0, mode = 'share', side = 'all', spotlightMode = 'off', peaksThreshold = 95, globalPercentiles = null, days = 90, ddOverlay = null) {
        const container = document.getElementById('heat-calendar');
        if (!container) return;

        // If mode/side/days not explicitly passed, fallback to window.App values
        if (window.App) {
            if (arguments.length < 3) mode = window.App.heatMode || 'share';
            if (arguments.length < 4) side = window.App.heatSide || 'all';
            if (arguments.length < 5) spotlightMode = window.App.heatSpotlightMode || (window.App.heatPeaksMode ? 'peaks' : 'off');
            if (arguments.length < 6) peaksThreshold = window.App.heatPeaksThreshold || 95;
            if (arguments.length < 7 || !globalPercentiles) {
                globalPercentiles = typeof window.App.heatPercentilesFor === 'function'
                    ? window.App.heatPercentilesFor(mode, side)
                    : ((window.App.heatGlobalPercentiles && window.App.heatGlobalPercentiles[mode]) ? window.App.heatGlobalPercentiles[mode][side] : null);
            }
            if (arguments.length < 8 && window.App) days = window.App.heatDays || 90;
            if (arguments.length < 9 || ddOverlay == null) ddOverlay = Boolean(window.App.heatDdOverlay);
        }
        ddOverlay = Boolean(ddOverlay);
        if (spotlightMode === true) spotlightMode = 'peaks';
        else if (!spotlightMode) spotlightMode = 'off';

        const ddBtn = document.getElementById('heat-dd-toggle');
        if (ddBtn) {
            ddBtn.classList.toggle('active', ddOverlay);
            ddBtn.setAttribute('aria-pressed', String(ddOverlay));
        }
        const ddLegend = document.getElementById('heat-dd-legend');
        if (ddLegend) {
            ddLegend.classList.toggle('visible', ddOverlay);
            ddLegend.setAttribute('aria-hidden', String(!ddOverlay));
        }

        if (!globalPercentiles || !globalPercentiles.series || globalPercentiles.series.length === 0) {
            globalPercentiles = this.computeHeatGlobalPercentiles(allMetrics, mode, side);
        }

        const series = globalPercentiles?.series || [];
        if (series.length === 0) {
            container.innerHTML = '<div style="grid-column: 1 / -1; padding: 24px; text-align: center; color: var(--text-muted); font-size: 0.85rem; font-style: italic;">No active data for the selected filter.</div>';
            return;
        }

        // Position: `offset` = sessions between the window's last day and the latest session
        // (0 = newest). Any day can end the window, so a month jump centres exactly; the arrows
        // step one full window. The window is always full, so the grid never changes height.
        const L = series.length;
        const maxShift = Math.max(0, L - days);
        offset = Math.max(0, Math.min(Math.round(offset || 0), maxShift));
        if (window.App && window.App.heatOffset !== offset && typeof window.App.heatOffset === 'number') window.App.heatOffset = offset;

        const hp = document.getElementById('heat-prev');
        const hn = document.getElementById('heat-next');
        const titleEl = document.getElementById('heat-calendar-title');

        const endIndex = L - offset;
        const startIndex = Math.max(0, endIndex - days);
        const visibleSlice = series.slice(startIndex, endIndex);

        const yearSel = document.getElementById('heat-year');
        if (yearSel) {
            const years = Array.from(new Set(series.map(r => r.date.slice(0, 4))));
            const key = years.join(',');
            if (yearSel._heatYears !== key) {
                yearSel.innerHTML = years.slice().reverse().map(y => '<option value="' + y + '">' + y + '</option>').join('');
                yearSel._heatYears = key;
            }
            const jump = (window.App && window.App._heatJump && window.App._heatJump.offset === offset)
                ? window.App._heatJump
                : null;
            let dispYear = null;
            let dispMonth = null;
            if (jump && jump.y && jump.mo && years.indexOf(jump.y) !== -1) {
                dispYear = jump.y;
                dispMonth = jump.mo;
            } else if (visibleSlice.length) {
                const anchor = offset === 0
                    ? visibleSlice[visibleSlice.length - 1].date
                    : (offset === maxShift
                        ? visibleSlice[0].date
                        : visibleSlice[Math.floor(visibleSlice.length / 2)].date);
                dispYear = anchor.slice(0, 4);
                dispMonth = anchor.slice(5, 7);
            }
            if (dispYear) yearSel.value = dispYear;
            const monthSel = document.getElementById('heat-month');
            if (monthSel && dispYear && dispMonth) {
                const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
                const months = Array.from(new Set(series.filter(r => r.date.slice(0, 4) === dispYear).map(r => r.date.slice(5, 7)))).sort();
                const mkey = dispYear + ':' + months.join(',');
                if (monthSel._heatMonths !== mkey) {
                    monthSel.innerHTML = months.map(m => '<option value="' + m + '">' + MON[parseInt(m, 10) - 1] + '</option>').join('');
                    monthSel._heatMonths = mkey;
                }
                monthSel.value = months.indexOf(dispMonth) !== -1 ? dispMonth : months[months.length - 1];
            }
        }

        if (titleEl) {
            const startDay = series.length - endIndex + 1;
            const endDay = series.length - startIndex;
            const modeLabel = mode === 'dollar' ? 'DOLLAR VOL' : 'VOLUME';
            const subjectLabel = (side === 'all') ? '' : ' [' + side.replace('.TO', '').replace('.L', '') + ']';
            // Compact range on its own line under the title: "27 Jul 26 – 27 Nov 26 · 1–90d"
            const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
            const shortD = iso => (iso && iso.length >= 10) ? (parseInt(iso.slice(8, 10), 10) + ' ' + MON[parseInt(iso.slice(5, 7), 10) - 1] + ' ' + iso.slice(2, 4)) : (iso || '');
            const rangeStr = visibleSlice.length
                ? shortD(visibleSlice[0].date) + ' – ' + shortD(visibleSlice[visibleSlice.length - 1].date) + ' · ' + startDay + '–' + endDay + 'd'
                : '';
            titleEl.innerHTML = modeLabel + ' HEAT MAP' + subjectLabel + '<span class="heat-title-range">' + rangeStr + '</span>';
        }

        const fmtRange = (sl) => sl.length
            ? ' (' + (typeof formatDisplayDate === 'function' ? formatDisplayDate(sl[0].date) : sl[0].date) + ' – ' +
              (typeof formatDisplayDate === 'function' ? formatDisplayDate(sl[sl.length - 1].date) : sl[sl.length - 1].date) + ')'
            : '';
        if (hp) {
            hp.disabled = offset >= maxShift;
            if (hp.disabled) {
                hp.setAttribute('data-tooltip', 'No older data available');
            } else {
                const pe = L - Math.min(maxShift, offset + days);
                hp.setAttribute('data-tooltip', 'View older ' + days + ' days' + fmtRange(series.slice(Math.max(0, pe - days), pe)));
            }
        }
        if (hn) {
            hn.disabled = offset === 0;
            if (hn.disabled) {
                hn.setAttribute('data-tooltip', 'Currently viewing the most recent ' + days + ' days');
            } else {
                const ne = L - Math.max(0, offset - days);
                hn.setAttribute('data-tooltip', 'View newer ' + days + ' days' + fmtRange(series.slice(Math.max(0, ne - days), ne)));
            }
        }

        const spotlightCount = Charts.drawHeatCalendar(container, visibleSlice, mode, spotlightMode, peaksThreshold, globalPercentiles, side, ddOverlay);
        this._heatLast = { container: container, slice: visibleSlice };
        this.markHeatSetups();
        const peakBadge = document.getElementById('heat-peak-count');
        if (peakBadge) {
            if (spotlightMode === 'peaks') {
                peakBadge.textContent = spotlightCount + ' ' + (spotlightCount === 1 ? 'PEAK' : 'PEAKS');
                peakBadge.className = 'heat-peak-count visible peak-style';
            } else if (spotlightMode === 'valleys') {
                peakBadge.textContent = spotlightCount + ' ' + (spotlightCount === 1 ? 'VALLEY' : 'VALLEYS');
                peakBadge.className = 'heat-peak-count visible valley-style';
            } else {
                peakBadge.className = 'heat-peak-count';
            }
        }
    },

    // Dot the heat-map cells where an Active Alerts setup was true.
    // Solid dot: the setup was already MODERATE/STRONG on data before that date (walk-forward).
    // Hollow ring: it fired, but only earned its grade later, so the dot is hindsight.
    markHeatSetups() {
        const last = this._heatLast;
        if (!last || !last.container || typeof AlertEngine === 'undefined') return;
        if (!AlertEngine.onModel) AlertEngine.onModel = () => this.markHeatSetups();
        const model = AlertEngine._model;
        if (model && model.ready && !model._byDate) {
            // The walk-forward grades take a few hundred ms; build them after the heat map paints.
            if (!this._setupDotsPending) {
                this._setupDotsPending = true;
                setTimeout(() => { this._setupDotsPending = false; AlertEngine.setupsOn(''); this.markHeatSetups(); }, 30);
            }
            return;
        }
        const cells = last.container.children;
        if (!cells || cells.length !== last.slice.length) return;
        for (let i = 0; i < cells.length; i++) {
            const cell = cells[i], day = last.slice[i];
            const old = cell.querySelector ? cell.querySelector('.heat-setup-marks') : null;
            if (old) old.remove();
            const hits = day && day.date ? AlertEngine.setupsOn(day.date) : null;
            if (cell._heatMeta) cell._heatMeta.setups = hits;
            if (!hits || !hits.length) continue;
            const wrap = document.createElement('span');
            wrap.className = 'heat-setup-marks';
            for (const side of ['short', 'long']) {
                const sideHits = hits.filter(h => h.side === side);
                if (!sideHits.length) continue;
                const d = document.createElement('span');
                d.className = 'heat-setup-mark ' + side + (sideHits.some(h => h.provenThen !== false) ? '' : ' hollow');
                wrap.appendChild(d);
            }
            cell.appendChild(wrap);
        }
    },

    renderConvergenceGauges(allMetrics) {
        const container = document.getElementById('convergence-gauges');
        if (!container) return;

        const windows = typeof CONFIG !== 'undefined' ? CONFIG.windows.percentile : [5, 10, 21, 63, 126, 252];
        const total = windows.length;
        const threshold = typeof CONFIG !== 'undefined' ? CONFIG.thresholds.mwca_threshold : 90;
        const tickers = typeof CONFIG !== 'undefined' ? Object.keys(CONFIG.etfs) : Object.keys(allMetrics || {});

        container.innerHTML = tickers.map(t => {
            const m = allMetrics[t];
            const cfg = typeof CONFIG !== 'undefined' ? (CONFIG.etfs[t] || {}) : {};
            const side = cfg.side || 'long';
            const count = m ? (m.mwcaCount || 0) : 0;
            const volPct = m ? (m.volPercentile || {}) : {};

            const winDetails = windows.map(w => {
                const val = volPct[`${w}d`];
                const isAlert = val != null && val >= threshold;
                return `${w}d: ${val != null ? val.toFixed(1) + '%' : '—'}${isAlert ? ' [ALERT ≥90%]' : ''}`;
            });

            const statusSummary = count === total
                ? 'ALARM — all 6 windows converging! Structural capitulation/accumulation.'
                : count >= total - 1
                    ? 'Near-alarm — 1 window short of full MWCA convergence.'
                    : count >= 3
                        ? 'Elevated multi-window volume elevation.'
                        : count > 0
                            ? 'Partial window elevation.'
                            : 'Quiet — all windows below 90th percentile.';

            const tip = `${t} (${side.toUpperCase()} ${cfg.leverage || ''} · ${cfg.exchange || ''}): ${count}/${total} windows in alert (≥${threshold}th vol pct). ${statusSummary} [${winDetails.join(' | ')}]`;

            return Charts.createGaugeRing(count, total, t, tip, {
                side,
                cfg,
                volPercentile: volPct,
                windows,
                threshold
            });
        }).join('');
    },

    renderCorrelationBars(allMetrics) {
        const container = document.getElementById('correlation-bars');
        if (!container) return;

        // Order: long first, then short
        const orderedTickers = Object.keys(CONFIG.etfs).sort((a, b) => {
            const sideA = CONFIG.etfs[a].side === 'long' ? 0 : 1;
            const sideB = CONFIG.etfs[b].side === 'long' ? 0 : 1;
            return sideA - sideB;
        });

        container.innerHTML = orderedTickers.map(t => {
            const m = allMetrics[t];
            const corr = m ? m.rollingCorr : null;
            return Charts.createCorrelationBar(t, corr, CONFIG.etfs[t].side);
        }).join('');
    },

    renderValidationBanner(allMetrics) {
        const grid = document.getElementById('validation-grid');
        if (!grid) return;

        grid.innerHTML = Object.keys(CONFIG.etfs).map(t => {
            const m = allMetrics[t];
            const corr = m ? m.rollingCorr : null;
            const side = CONFIG.etfs[t].side;
            // Negative correlation = inverse relationship active (green); positive = co-directional (red)
            const color = corr != null
                ? (corr < -0.2 ? 'var(--green)' : corr < -0.1 ? 'rgba(255, 255, 255, 0.85)' : corr > 0.1 ? 'var(--red)' : 'rgba(255,255,255,0.85)')
                : 'rgba(255,255,255,0.85)';
            const tickerColor = side === 'long' ? 'var(--green)' : 'var(--red)';
            const tipText = `${t} tracking validation card. 30-day rank correlation to NG spot is ${corr != null ? corr.toFixed(3) : 'N/A'}. ${side === 'short' ? 'Inverse ETF requires negative correlation to be effective.' : 'Long ETF requires positive correlation to be effective.'}`;

            return `
                <div class="validation-card" data-tooltip="${tipText}">
                    <div class="ticker" style="color:${tickerColor}">${t}</div>
                    <div class="corr-value" style="color:${color}">${corr != null ? corr.toFixed(3) : '—'}</div>
                    <div class="corr-label">30d Rank Corr</div>
                    <div class="pvalue ${corr != null && corr < -0.2 ? 'pv-confirmed' : corr != null && corr < 0 ? 'pv-weak' : 'pv-none'}">${corr != null && corr < -0.2 ? 'INVERSE' : corr != null && corr < 0 ? 'WEAK' : '—'}</div>
                </div>`;
        }).join('');
    },

    // ---- SIDE-WIDE VOLUME CONVERGENCE (SWVC) ----
    renderSideConvergence(sideConvergence) {
        const container = document.getElementById('swvc-container');
        if (!container) return;

        if (!sideConvergence) {
            container.innerHTML = '<div class="swvc-empty">No convergence data available.</div>';
            return;
        }

        const sides = [
            { key: 'long',  label: 'LONG SIDE',  tickers: ['BOIL', 'HNU.TO', '3NGL.L'] },
            { key: 'short', label: 'SHORT SIDE', tickers: ['KOLD', 'HND.TO', '3NGS.L'] },
        ];

        const html = sides.map(({ key, label, tickers }) => {
            const sc = sideConvergence[key];
            if (!sc) return '';

            const status     = sc.status || 'quiet';
            const score      = sc.score  || 0;
            const total      = sc.total  || 3;
            const lookback   = sc.lookback_days  || 15;
            const windowDays = sc.window_days || 10;
            const spread     = sc.window_spread_days;
            const threshold  = sc.threshold_rvol  || 2.0;

            const statusColors = {
                converged: 'var(--red)',
                partial:   'var(--orange)',
                single:    'var(--yellow)',
                quiet:     'rgba(255,255,255,0.85)',
            };
            const statusLabels = {
                converged: 'CONVERGED',
                partial:   'PARTIAL',
                single:    'SINGLE',
                quiet:     'QUIET',
            };
            const statusColor = statusColors[status] || 'rgba(255,255,255,0.85)';
            const statusLabel = statusLabels[status] || 'QUIET';

            // Score pills: one card per ETF
            const pills = tickers.map(t => {
                const etf = (sc.etfs || {})[t] || {};
                const spiked = etf.spiked;
                const daysAgo = etf.days_ago != null ? etf.days_ago : null;
                const rvol = etf.peak_rvol;
                const date = etf.date || '—';
                const cfg = (typeof CONFIG !== 'undefined' ? CONFIG.etfs[t] : (window.CONFIG?.etfs?.[t] || {})) || {};
                const region = cfg.exchange === 'NYSE' ? 'US' : cfg.exchange === 'TSX' ? 'CA' : cfg.exchange === 'LSE' ? 'UK' : (cfg.exchange || '');
                const lev = cfg.leverage || '';
                const regBadge = region && lev ? `${region} · ${lev}` : (region || lev || '');

                const pillBg = spiked
                    ? (key === 'long' ? 'rgba(34, 197, 94, 0.16)' : 'rgba(239, 68, 68, 0.16)')
                    : 'var(--bg-panel)';
                const pillBorder = spiked
                    ? (key === 'long' ? 'rgba(34, 197, 94, 0.6)' : 'rgba(239, 68, 68, 0.6)')
                    : 'var(--border-primary)';
                const pillTickerColor = spiked
                    ? (key === 'long' ? 'var(--green)' : 'var(--red)')
                    : 'rgba(255, 255, 255, 0.85)';
                const pillDaysColor = spiked
                    ? (key === 'long' ? 'var(--green)' : 'var(--red)')
                    : 'rgba(255, 255, 255, 0.45)';

                const tip = spiked
                    ? `${t} (${region} · ${lev}): Spiked to ${rvol?.toFixed(2)}× RVOL-21d on ${typeof formatDisplayDate === 'function' ? formatDisplayDate(date) : date} (${daysAgo === 0 ? 'today' : `${daysAgo}d ago`}). Active within ${lookback}-day scan lookback.`
                    : `${t} (${region} · ${lev}): Quiet. No volume spike ≥${threshold}× in last ${lookback} trading days.`;

                const daysTxt = spiked
                    ? `${daysAgo === 0 ? 'Today' : `${daysAgo}d ago`} · ${rvol != null ? rvol.toFixed(1) + '×' : '≥2×'}`
                    : 'quiet (<2×)';

                return `<div class="swvc-pill ${spiked ? 'spiked' : ''}"
                             style="background:${pillBg};border-color:${pillBorder}"
                             data-tooltip="${tip}">
                    <div class="swvc-pill-top">
                        <span class="swvc-pill-ticker" style="color:${pillTickerColor}">${t}</span>
                        <span class="swvc-pill-region">${regBadge}</span>
                    </div>
                    <span class="swvc-pill-days" style="color:${pillDaysColor}">${daysTxt}</span>
                </div>`;
            }).join('');

            // Timeline strip: last `lookback` trading days, mark spike positions
            const timelineCells = Array.from({ length: lookback }, (_, i) => {
                const dayOffset = lookback - 1 - i;  // 0 = today, lookback-1 = oldest
                const spikeTickers = tickers.filter(t => {
                    const etf = (sc.etfs || {})[t] || {};
                    return etf.spiked && etf.days_ago === dayOffset;
                });
                const hasSpike = spikeTickers.length > 0;
                const isToday  = dayOffset === 0;
                const cellColor = hasSpike
                    ? (key === 'short' ? 'var(--red)' : 'var(--green)')
                    : isToday ? 'rgba(255,255,255,0.06)' : 'transparent';

                const spikeDetails = spikeTickers.map(t => {
                    const e = (sc.etfs || {})[t] || {};
                    return `${t} (${e.peak_rvol ? e.peak_rvol.toFixed(2) + '×' : '≥2×'} RVOL on ${typeof formatDisplayDate === 'function' ? formatDisplayDate(e.date) : (e.date || '—')})`;
                }).join(', ');

                const tip = hasSpike
                    ? `${dayOffset === 0 ? 'Today' : `Trading day −${dayOffset}d`}: ${spikeDetails}`
                    : isToday ? 'Today (session in progress — no spike ≥2.0× RVOL)' : `Trading day −${dayOffset}d (quiet — no spike ≥2.0× RVOL)`;

                return `<div class="swvc-cell ${hasSpike ? 'spike' : ''} ${isToday ? 'today' : ''}"
                             style="background:${cellColor}"
                             data-tooltip="${tip}"></div>`;
            }).join('');

            let spreadTxt = '';
            let spreadTip = '';
            if (status === 'converged') {
                spreadTxt = `3/3 CONVERGED within ${spread}d (window: ${windowDays}d)`;
                spreadTip = `All 3 ETFs on this side spiked within ${spread} calendar days (window limit: ${windowDays}d). Independent US, Canadian, and UK volume capitulation confirmed.`;
            } else if (score === 2) {
                spreadTxt = `2/3 spiked · ${spread}d spread (window: ${windowDays}d)`;
                spreadTip = `2 of 3 ETFs spiked within ${spread} calendar days of each other. Awaiting the 3rd ETF to confirm within a ${windowDays}-day window for full convergence.`;
            } else if (score === 1) {
                spreadTxt = `1/3 spiked (awaiting 2 within ${windowDays}d)`;
                spreadTip = `Only 1 ETF has spiked in the last ${lookback} trading days. Full convergence requires all 3 ETFs (US/CA/UK) within ${windowDays} days.`;
            } else if (score === 3) {
                spreadTxt = `3/3 spiked · ${spread}d spread (exceeds ${windowDays}d window)`;
                spreadTip = `All 3 ETFs spiked in the last ${lookback} trading days, but the spread of ${spread} calendar days exceeds the ${windowDays}-day convergence window.`;
            } else {
                spreadTxt = `Quiet · no spikes in ${lookback}d lookback`;
                spreadTip = `No ETF on this side has exceeded the ${threshold}× RVOL-21d threshold in the last ${lookback} trading days.`;
            }

            const midOffset = Math.round((lookback - 1) / 2);

            return `
                <div class="swvc-side swvc-${key}">
                    <div class="swvc-side-header">
                        <span class="swvc-side-label">${label}</span>
                        <span class="swvc-status-badge" style="color:${statusColor}">${statusLabel}</span>
                        <span class="swvc-spread-txt" data-tooltip="${spreadTip}">${spreadTxt}</span>
                    </div>
                    <div class="swvc-pills">${pills}</div>
                    <div class="swvc-timeline-wrap">
                        <div class="swvc-timeline">${timelineCells}</div>
                        <div class="swvc-timeline-labels">
                            <span class="swvc-lbl-oldest">−${lookback - 1}d</span>
                            <span class="swvc-lbl-mid">−${midOffset}d</span>
                            <span class="swvc-lbl-today">TODAY</span>
                        </div>
                    </div>
                    ${status === 'converged' ? `
                    <div class="swvc-alert-banner" style="border-color:${statusColor}">
                        All 3 ${key}-side ETFs (US / CA / UK) spiked within ${spread} calendar days
                        — independent cross-market capitulation signal
                    </div>` : ''}
                </div>`;
        }).join('');

        container.innerHTML = html ||
            '<div class="swvc-empty">No data available.</div>';
    },

    // ---- NG PRICE CONTEXT BAR (Feature 2) ----
    renderNgPriceBar(ngPriceContext) {
        const bar = document.getElementById('ng-price-bar');
        if (!bar) return;

        if (!ngPriceContext || ngPriceContext.price == null) {
            bar.innerHTML = '<span class="ng-bar-label" data-tooltip="NYMEX Henry Hub Natural Gas Front-Month Prompt Futures ($/MMBtu). Physical benchmark for all natural gas derivative pricing.">NG=F</span><span class="ng-bar-na">— price data unavailable</span>';
            return;
        }

        const p = ngPriceContext.price;
        const sz  = ngPriceContext.seasonal_zscore;
        const tier = ngPriceContext.tier || 'seasonal_mid';
        const gateShort = ngPriceContext.gate_short;
        const gateLong  = ngPriceContext.gate_long;
        const note = ngPriceContext.seasonal_note || '';

        // Tier color: red = seasonally high, green = seasonally low, muted = mid
        const tierColors = {
            extreme_high: 'var(--purple)', seasonal_high: 'var(--red)',
            extreme_low: 'var(--green)',   seasonal_low:  'var(--blue)',
            seasonal_mid: 'rgba(255, 255, 255, 0.85)'
        };
        const tierColor = tierColors[tier] || 'rgba(255, 255, 255, 0.85)';

        // Seasonal commodity phase
        let seasonKey = ngPriceContext.season;
        if (!seasonKey && note) {
            const m = note.match(/\b(winter|spring|summer|fall)\b/i);
            if (m) seasonKey = m[1].toLowerCase();
        }
        if (!seasonKey && typeof window !== 'undefined' && window.App && window.App.data && window.App.data.etfs) {
            for (const t of Object.keys(window.App.data.etfs)) {
                const s = window.App.data.etfs[t]?.seasonality?.season;
                if (s) { seasonKey = s.toLowerCase(); break; }
            }
        }
        if (!seasonKey) {
            const m = new Date().getUTCMonth() + 1;
            seasonKey = (m === 11 || m === 12 || m === 1 || m === 2) ? 'winter'
                      : (m >= 3 && m <= 5) ? 'spring'
                      : (m >= 6 && m <= 8) ? 'summer' : 'fall';
        }

        const seasonPhases = {
            winter: {
                label: 'WINTER (Withdrawal Phase)',
                color: '#60a8f8',
                tip: 'Physical Seasonal Phase: Winter peak withdrawal period (Nov–Feb). Space heating demand draws down storage inventories, driving physical cash price volatility.'
            },
            spring: {
                label: 'SPRING (Shoulder Phase)',
                color: '#6ddc8b',
                tip: 'Physical Seasonal Phase: Spring shoulder transition period (Mar–May). Mild weather transitions the gas grid from net storage withdrawals to early injections.'
            },
            summer: {
                label: 'SUMMER (Injection Phase)',
                color: '#f5c542',
                tip: 'Physical Seasonal Phase: Summer storage injection and peak electric power burn for air conditioning (Jun–Aug).'
            },
            fall: {
                label: 'FALL (Injection Phase)',
                color: '#f5a742',
                tip: 'Physical Seasonal Phase: Fall storage injection period (Sep–Oct). Final storage build prior to the winter withdrawal season.'
            }
        };
        const phaseInfo = seasonPhases[seasonKey] || seasonPhases.fall;
        const phaseHtml = `<span class="ng-season-phase" style="color:${phaseInfo.color}" data-tooltip="${phaseInfo.tip}">${phaseInfo.label}</span>`;

        // Z-score bar: center=0, ±3σ fills the track. Clamp to -3..+3.
        const zClamped   = Math.max(-3, Math.min(3, sz ?? 0));
        const fillLeft   = sz != null ? ((zClamped / 3) * 50 + 50) : 50;  // pct from left
        const fillWidth  = sz != null ? Math.abs(zClamped / 3 * 50) : 0;
        const fillStart  = sz != null ? (sz >= 0 ? 50 : fillLeft) : 50;

        // Z-score label: +1.8σ above seasonal norm
        const zLabel = sz != null ? `${sz >= 0 ? '+' : ''}${sz.toFixed(1)}σ` : '—σ';

        // Parse metadata from seasonal_note
        const gMeanMatch = note.match(/gMean=\$([0-9.]+)/);
        const normPriceStr = gMeanMatch ? `$${gMeanMatch[1]}` : '$3.30';
        const obsMatch = note.match(/vs\s+(\d+)\s+([a-zA-Z]+)-month/);
        const obsCount = obsMatch ? obsMatch[1] : '237';
        const monthNum = ngPriceContext.month || (new Date().getUTCMonth() + 1);
        const monthName = new Date(Date.UTC(2026, monthNum - 1, 1)).toLocaleString('en-US', { month: 'long', timeZone: 'UTC' });

        const zTip = `Seasonal Z-Score vs 10-year same-month historical norm (${normPriceStr}/MMBtu). Log-normal distribution of ~${obsCount} ${monthName} sessions.`;

        // Macro Gates resolution
        const neutralGateTip = `Macro Gate: NEUTRAL (-1.5σ < z < +1.5σ). Physical gas is in fair seasonal valuation range (${normPriceStr} ${monthName} norm). Volume capitulation signals operate without directional macro bias.`;
        const longGateTip = 'Macro Gate: ACTIVE LONG (z <= -1.5σ). Physical natural gas is deeply oversold vs seasonal norm, fundamentally supporting Long ETF mean-reversion setups.';
        const shortGateTip = 'Macro Gate: ACTIVE SHORT (z >= +1.5σ). Physical natural gas is deeply overbought vs seasonal norm, fundamentally supporting Short ETF mean-reversion setups.';
        const shortInactiveTip = 'Macro Gate: Short gate INACTIVE. Physical gas is not seasonally overbought; short mean-reversion setups lack macro tailwind.';
        const longInactiveTip = 'Macro Gate: Long gate INACTIVE. Physical gas is not seasonally oversold; long mean-reversion setups lack macro tailwind.';

        let gatesHtml = '';
        if (gateLong === true) {
            gatesHtml = `<span class="ng-gate ng-gate-active-long" data-tooltip="${longGateTip}">LONG GATE: ACTIVE</span><span class="ng-gate ng-gate-inactive" data-tooltip="${shortInactiveTip}">SHORT: INACTIVE</span>`;
        } else if (gateShort === true) {
            gatesHtml = `<span class="ng-gate ng-gate-active-short" data-tooltip="${shortGateTip}">SHORT GATE: ACTIVE</span><span class="ng-gate ng-gate-inactive" data-tooltip="${longInactiveTip}">LONG: INACTIVE</span>`;
        } else {
            // Neutral state (-1.5σ < z < +1.5σ or both false)
            gatesHtml = `<span class="ng-gate ng-gate-neutral" data-tooltip="${neutralGateTip}">GATES: NEUTRAL</span>`;
        }

        // Regime badge
        const regime = ngPriceContext.regime || 'normal';
        const regimeCfg = (CONFIG.thresholds.ngRegime || {})[regime] || CONFIG.thresholds.ngRegime?.normal || {};
        const regimeColor = regimeCfg.color || 'rgba(255,255,255,0.85)';
        const regimeLabel = regimeCfg.label || regime.toUpperCase();
        const regimeNote  = regimeCfg.note  || '';
        const regimeTip = `Physical Gas Volatility Regime (NORMAL / ELEVATED STRESS / ULTRA-VOLATILE) based on absolute price, seasonal z-score, and 30-day realized volatility. Current: ${regimeLabel}. ${regimeNote}`;
        const regimeBadge = `<span class="ng-regime-badge ng-regime-${regime}" style="color:${regimeColor};border-color:${regimeColor}" data-tooltip="${regimeTip}">${regimeLabel}</span>`;

        // Extreme regime warning strip
        const regimeWarning = regime === 'extreme'
            ? `<div class="ng-regime-warning" style="color:${regimeColor}">EXTREME REGIME — ${regimeNote}. Historical signal outcomes may not reflect behavior in this environment.</div>`
            : regime === 'elevated'
            ? `<div class="ng-regime-warning ng-regime-warning-dim" style="color:${regimeColor}">${regimeNote}</div>`
            : '';

        bar.innerHTML = `
            <span class="ng-bar-label" data-tooltip="NYMEX Henry Hub Natural Gas Front-Month Prompt Futures ($/MMBtu). Physical benchmark for all natural gas derivative pricing.">NG=F</span>
            ${phaseHtml}
            <span class="ng-bar-price" style="color:${tierColor}" data-tooltip="Current NYMEX prompt month settlement price.">$${p.toFixed(3)}</span>
            <div class="ng-bar-track ng-bar-zscore" data-tooltip="${zTip}">
                <div class="ng-bar-center-mark"></div>
                ${sz != null ? `<div class="ng-bar-fill" style="left:${fillStart}%;width:${fillWidth}%;background:${tierColor}"></div>` : ''}
                <div class="ng-bar-z-neg15" style="left:25%"></div>
                <div class="ng-bar-z-pos15" style="left:75%"></div>
            </div>
            <span class="ng-bar-pct" style="color:${tierColor}" data-tooltip="${zTip}">${zLabel}</span>
            <span class="ng-gates">${gatesHtml}</span>
            ${regimeBadge}
            ${regimeWarning}`;
    },

    // ---- TOP-OF-PAGE CONVERGENCE FLASH BANNER ----
    // Shown when any side reaches CONVERGED status — hard to miss regardless
    // of where the user is scrolled to.
    // Handles Bilateral Climax Resolution if BOTH sides converge simultaneously.
    renderConvergenceFlash(sideConvergence, ngPriceContext, allMetrics) {
        const el = document.getElementById('convergence-flash');
        if (!el) return;

        if (!sideConvergence) { el.style.display = 'none'; return; }

        const shortConverged = (sideConvergence.short || {}).status === 'converged';
        const longConverged  = (sideConvergence.long  || {}).status === 'converged';

        if (!shortConverged && !longConverged) {
            el.style.display = 'none';
            return;
        }

        // Case 1: BILATERAL CLIMAX (Both Long and Short ETFs spiked simultaneously)
        if (shortConverged && longConverged) {
            const scShort = sideConvergence.short;
            const scLong  = sideConvergence.long;
            const shortSpread = scShort.window_spread_days ?? 7;
            const longSpread  = scLong.window_spread_days ?? 7;
            const maxSpread   = Math.max(shortSpread, longSpread);

            const sz = ngPriceContext?.seasonal_zscore;
            const tier = ngPriceContext?.tier;
            const pct2yr = ngPriceContext?.percentile_2yr;
            const gateShort = ngPriceContext?.gate_short;
            const gateLong  = ngPriceContext?.gate_long;

            // Trend determination:
            // 15-year empirical backtest (2011-2026, N=74):
            // Dual spikes at cycle highs mark a Parabolic Blow-Off Top (BOIL -19.7% avg 63d, KOLD +13.9% win rate 63%).
            // Dual spikes at cycle lows mark a Liquidation Trap / False Bottom (BOIL drops -31.7% with 85.7% loss rate).
            const isHigh = (gateShort === true) || tier === 'extreme_high' || tier === 'seasonal_high' || (sz != null && sz >= 0.5) || (pct2yr != null && pct2yr >= 60);
            const isLow  = (gateLong === true)  || tier === 'extreme_low'  || tier === 'seasonal_low'  || (sz != null && sz <= -0.5) || (pct2yr != null && pct2yr <= 40);

            if (isHigh) {
                el.innerHTML = `
                    <div class="convergence-flash-inner flash-dual-top">
                        <span class="flash-icon">CLIMAX</span>
                        <span class="flash-body">
                            <strong>TWO-SIDED VOLUME CLIMAX AT ELEVATED PRICES</strong> — long and short ETFs spiked on every exchange (Spread: ${maxSpread}d)
                            <span class="flash-etfs">Empirical 15-yr edge: Long ETFs drop −19.7% over 63d (win rate 27.4%), Short ETFs (KOLD) gain +13.9% (t=+2.36, p=0.02).</span>
                        </span>
                        <span class="flash-setup">ELEVATED RISK OF A PRICE HIGH</span>
                    </div>`;
            } else if (isLow) {
                el.innerHTML = `
                    <div class="convergence-flash-inner flash-dual-waterfall">
                        <span class="flash-icon">CAUTION</span>
                        <span class="flash-body">
                            <strong>TWO-SIDED VOLUME CLIMAX AT DEPRESSED PRICES</strong> — heavy turnover near cycle lows on every exchange (Spread: ${maxSpread}d)
                            <span class="flash-etfs">Empirical 15-yr edge: Dual climaxes at lows have an 85.7% failure rate for Longs (−31.7% avg 63d drop). Long entries have a poor record in this condition.</span>
                        </span>
                        <span class="flash-setup">POOR RECORD FOR LONG ENTRIES</span>
                    </div>`;
            } else {
                el.innerHTML = `
                    <div class="convergence-flash-inner flash-neutral">
                        <span class="flash-icon">WATCH</span>
                        <span class="flash-body">
                            <strong>TWO-SIDED VOLUME EXPANSION</strong> — long and short ETFs active at the same time (Spread: ${maxSpread}d)
                            <span class="flash-etfs">Consistent with position rebalancing or roll turnover. Two-sided volume without a directional consensus.</span>
                        </span>
                        <span class="flash-setup">BALANCED TURNOVER, NO BIAS</span>
                    </div>`;
            }
            el.style.display = 'block';
            return;
        }

        // Case 2: SINGLE SIDE CONVERGED
        const sides = [
            { key: 'short', label: 'SHORT SIDE', direction: 'GAS TOP', setupLabel: 'SHORT / INVERSE SETUP', cls: 'flash-short' },
            { key: 'long',  label: 'LONG SIDE',  direction: 'GAS BOTTOM', setupLabel: 'LONG / LEVERAGED SETUP', cls: 'flash-long' },
        ];

        const banners = sides
            .filter(s => (sideConvergence[s.key] || {}).status === 'converged')
            .map(s => {
                const sc = sideConvergence[s.key];
                const spread = sc.window_spread_days;
                const etfList = Object.entries(sc.etfs || {})
                    .filter(([, v]) => v.spiked)
                    .map(([t, v]) => `${t} (${v.days_ago}d ago, ${v.peak_rvol?.toFixed(1)}×)`)
                    .join(' · ');
                return `<div class="convergence-flash-inner ${s.cls}">
                    <span class="flash-icon">[CONVERGED]</span>
                    <span class="flash-body">
                        <strong>${s.label} CONVERGED</strong> — All 3 ETFs spiked within ${spread} calendar days
                        <span class="flash-etfs">${etfList}</span>
                    </span>
                    <span class="flash-setup">${s.setupLabel} — ${s.direction} CANDIDATE</span>
                </div>`;
            });

        el.innerHTML = banners.join('');
        el.style.display = 'block';
    },

    // ---- VDDS CROSS-ETF COMPARISON BAR ----
    // mode: 'vol' = show S-RVOL-21d (pure share volume bar, centre=1.0, range 0.5–3x)
    //        'dv'  = show VDDS ratio DV-RVOL-21d / S-RVOL-21d (original mode)
    renderVddsBar(allMetrics, mode) {
        const el = document.getElementById('vdds-bar');
        if (!el) return;
        const tickers = Object.keys(allMetrics);
        if (!tickers.length) { el.innerHTML = '<span class="vdds-na">No data</span>'; return; }

        const isVolMode = (mode !== 'dv');

        // Update scale legend header above the rows
        const legendEl = document.getElementById('vdds-scale-legend');
        if (legendEl) {
            if (isVolMode) {
                legendEl.innerHTML = `
                    <span>ETF</span>
                    <div class="vdds-scale-track">
                        <span>0x</span>
                        <span class="vdds-scale-mark" style="left:33.33%;">1.0x NORMAL</span>
                        <span>3.0x+</span>
                    </div>
                    <span style="text-align:right;">RVOL</span>`;
            } else {
                legendEl.innerHTML = `
                    <span>ETF</span>
                    <div class="vdds-scale-track">
                        <span>◀ 0.5x CAPITULATION</span>
                        <span class="vdds-scale-mark" style="left:50%;">1.0x BALANCED</span>
                        <span>MOMENTUM 1.5x ▶</span>
                    </div>
                    <span style="text-align:right;">VDDS</span>`;
            }
        }

        const rows = tickers.map(ticker => {
            const m = allMetrics[ticker];
            if (!m) return '';
            const side = (CONFIG.etfs[ticker] || {}).side || 'long';
            const sideColor = side === 'long' ? 'var(--long-accent)' : 'var(--short-accent)';

            let displayVal, barColor, tip, fillStart, fillWidth;

            if (isVolMode) {
                // --- VOL MODE: Notional Dollar RVOL (21d) with Soft-Winsorized Track ---
                // Scale: 0.0x → 0% | 1.0x → 33.33% (baseline tick) | 3.0x+ → 100%
                const val = m.drvol ?? (m.rvol || {})['21d'] ?? 0;
                const clamped = Metrics._softWinsorizeVolTrack(val, 2.25, 3.0, 1.5);
                fillStart = 0;
                fillWidth = (clamped / 3.0) * 100;
                barColor = Metrics._resolveVolModeColorBand(val);
                displayVal = val != null ? val.toFixed(2) + 'x' : '—';
                tip = `Notional Dollar RVOL (21d) for ${ticker}: ${displayVal} vs 21-day EWMA baseline. Split-invariant. 1.0x is normal baseline. >1.5x = notable institutional participation; >2.5x = extreme volume event.`;
            } else {
                // --- DV MODE: Upgraded VDDS* (Volume-Dollar Flow Divergence) ---
                // Scale: 0.50x (Capitulation) ← 1.00x (Center Anchor) → 1.50x (Momentum)
                const vdds = m.vdds != null ? m.vdds : 1.0;
                const clamped = Math.max(0.5, Math.min(1.5, vdds));
                const signedOffset = (clamped - 1.0) * 100; // in [-50%, +50%]
                fillStart = signedOffset < 0 ? 50 + signedOffset : 50;
                fillWidth = Math.abs(signedOffset);
                barColor = Metrics._resolveDollarModeColorBand(vdds);
                displayVal = vdds != null ? vdds.toFixed(2) + 'x' : '—';
                tip = `VDDS for ${ticker}: Upgraded Volume-Dollar Flow Divergence (${displayVal}). Centered at 1.00x Balanced. ${vdds < 0.97 ? 'Capitulation pattern — selling pressure and price compression under active volume.' : (vdds > 1.03 ? 'Accumulation/momentum pattern — buying pressure and price expansion under active volume.' : 'Balanced neutral flow (dormant volume dampens noise toward 1.0x).')}`;
            }

            // Baseline marker: sits at 1.0x in VOL mode (33.33%), or at ratio centre in DV mode (50%)
            const markPct = isVolMode ? 33.333 : 50;

            return `
                <div class="vdds-row">
                    <span class="vdds-ticker" style="color:${sideColor}" data-tooltip="${tip}">${ticker}</span>
                    <div class="vdds-track" data-tooltip="${isVolMode ? '1.0x baseline tick line' : '1.0x balanced center line'}">
                        <div class="vdds-center-mark" style="left:${markPct}%"></div>
                        <div class="vdds-fill" style="left:${fillStart}%;width:${fillWidth}%;background:${barColor}"></div>
                    </div>
                    <span class="vdds-value" style="color:${barColor}">${displayVal}</span>
                </div>`;
        }).join('');
        el.innerHTML = rows || '<span class="vdds-na">No VDDS data available</span>';
    },

    renderAll(allMetrics, sideConvergence, ngPriceContext) {
        const vddsMode = (window.App && window.App.vddsMode) ? window.App.vddsMode : 'vol';
        this.renderConvergenceFlash(sideConvergence, ngPriceContext, allMetrics);
        this.renderNgPriceBar(ngPriceContext);
        this.renderVddsBar(allMetrics, vddsMode);
        this.renderAlertFeed(allMetrics);
        this.renderStressMatrix(allMetrics);
        this.renderSideConvergence(sideConvergence);
        this.renderHeatCalendar(allMetrics, window.App ? window.App.heatOffset : 0, window.App ? window.App.heatMode : 'share', window.App ? window.App.heatSide : 'all', window.App ? window.App.heatSpotlightMode : 'off', window.App ? window.App.heatPeaksThreshold : 95, null, window.App ? window.App.heatDays : 90, window.App ? Boolean(window.App.heatDdOverlay) : false);
        this.renderConvergenceGauges(allMetrics);
        this.renderCorrelationBars(allMetrics);
        this.renderValidationBanner(allMetrics);
    }
};
