/* ============================================
   Data Layer — Fetches live data from Yahoo Finance
   Uses resilient CORS proxy pool with AbortController
   and client-side localStorage caching
   ============================================ */

const DataService = {
    cache: {},
    lastFetch: null,

    // AbortController-backed fetch with configurable timeout
    async fetchWithTimeout(url, options = {}, timeoutMs = 3500) {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const resp = await fetch(url, { ...options, signal: controller.signal });
            return resp;
        } finally {
            clearTimeout(timeoutId);
        }
    },

    // Build standard Yahoo Finance URL for 2-year chart or 5-day quote
    buildYahooUrl(ticker, light = false, host = 'query1') {
        const base = `https://${host}.finance.yahoo.com/v8/finance/chart/`;
        if (light) {
            return `${base}${encodeURIComponent(ticker)}?range=5d&interval=1d&includePrePost=false&_t=${Date.now()}`;
        }
        const period2 = Math.floor(Date.now() / 1000);
        const period1 = period2 - (2 * 365 * 86400); // 2 years back
        return `${base}${encodeURIComponent(ticker)}?period1=${period1}&period2=${period2}&interval=1d&includePrePost=false&_t=${Date.now()}`;
    },

    // Legacy helper endpoints
    buildUrl(ticker) {
        const yahooUrl = this.buildYahooUrl(ticker, false);
        return `https://api.allorigins.win/raw?url=${encodeURIComponent(yahooUrl)}`;
    },

    buildQuoteUrl(ticker) {
        const yahooUrl = this.buildYahooUrl(ticker, true);
        return `https://api.allorigins.win/raw?url=${encodeURIComponent(yahooUrl)}`;
    },

    // Proxy health state & sticky selection so every refresh sends 1 hop per ticker instead of a 3x burst
    _proxyHealth: {},
    _stickyProxyId: null,

    _getCustomProxyBase() {
        try {
            if (typeof window !== 'undefined') {
                const qp = new URLSearchParams(window.location.search).get('proxy');
                if (qp && /^https:\/\//i.test(qp)) {
                    if (typeof localStorage !== 'undefined') localStorage.setItem('ng_cors_proxy', qp);
                    return qp;
                }
                if (window.NG_CORS_PROXY && /^https:\/\//i.test(window.NG_CORS_PROXY)) return window.NG_CORS_PROXY;
            }
            if (typeof localStorage !== 'undefined') {
                const saved = localStorage.getItem('ng_cors_proxy');
                if (saved && /^https:\/\//i.test(saved)) return saved;
            }
        } catch (_) {}
        return null;
    },

    _buildProxyProviders() {
        const list = [];
        const custom = this._getCustomProxyBase();
        if (custom) {
            list.push({
                id: 'custom',
                host: 'query1',
                buildUrl: (u) => custom.includes('{url}')
                    ? custom.replace('{url}', encodeURIComponent(u))
                    : `${custom}${custom.includes('?') || custom.endsWith('=') ? '' : '?url='}${encodeURIComponent(u)}`
            });
        }
        list.push(
            { id: 'allorigins_raw', host: 'query1', buildUrl: (u) => `https://api.allorigins.win/raw?url=${encodeURIComponent(u)}` },
            { id: 'cors_lol',       host: 'query1', buildUrl: (u) => `https://api.cors.lol/?url=${encodeURIComponent(u)}` },
            { id: 'allorigins_get', host: 'query2', buildUrl: (u) => `https://api.allorigins.win/get?url=${encodeURIComponent(u)}` },
            { id: 'codetabs',       host: 'query2', buildUrl: (u) => `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(u)}` }
        );
        return list;
    },

    _orderedProviders() {
        const now = Date.now();
        const all = this._buildProxyProviders();
        const healthy = [];
        const cooled = [];
        for (const p of all) {
            const st = this._proxyHealth[p.id];
            if (st && st.failUntil > now) cooled.push(p);
            else healthy.push(p);
        }
        if (this._stickyProxyId) {
            const idx = healthy.findIndex(p => p.id === this._stickyProxyId);
            if (idx > 0) {
                const [sticky] = healthy.splice(idx, 1);
                healthy.unshift(sticky);
            }
        }
        return [...healthy, ...cooled];
    },

    _markProxyOutcome(id, ok, status = 0) {
        if (ok) {
            this._stickyProxyId = id;
            delete this._proxyHealth[id];
            return;
        }
        let cooldownMs = 60000;
        if (status === 401 || status === 403) cooldownMs = 900000;
        else if (status === 429) cooldownMs = 120000;
        this._proxyHealth[id] = { failUntil: Date.now() + cooldownMs, status };
        if (this._stickyProxyId === id) this._stickyProxyId = null;
    },

    _healthyProviders() {
        const now = Date.now();
        return this._orderedProviders().filter(p => {
            const st = this._proxyHealth[p.id];
            return !st || st.failUntil <= now;
        });
    },

    // Proxy fetch with fast timeout, external abort support, and JSON unwrapping
    async _fetchViaProxy(url, timeoutMs = 6500, externalSignal = null) {
        const controller = new AbortController();
        const onExtAbort = () => controller.abort();
        if (externalSignal) {
            if (externalSignal.aborted) controller.abort();
            else externalSignal.addEventListener('abort', onExtAbort, { once: true });
        }
        const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const resp = await fetch(url, { signal: controller.signal, cache: 'no-store' });
            if (!resp.ok) {
                const err = new Error(`HTTP ${resp.status}`);
                err.status = resp.status;
                throw err;
            }
            const text = await resp.text();
            let json = JSON.parse(text);
            if (json && typeof json.contents === 'string') {
                try { json = JSON.parse(json.contents); } catch (_) {}
            }
            return json;
        } finally {
            clearTimeout(timeoutId);
            if (externalSignal) externalSignal.removeEventListener('abort', onExtAbort);
        }
    },

    async _tryProvider(provider, ticker, yahooUrls, timeoutMs, signal = null) {
        const targetUrl = provider.buildUrl(yahooUrls[provider.host] || yahooUrls.query1);
        try {
            const json = await this._fetchViaProxy(targetUrl, timeoutMs, signal);
            const result = this.parseYahooResponse(ticker, json);
            if (result && result.data) {
                this._markProxyOutcome(provider.id, true);
                return result;
            }
            this._markProxyOutcome(provider.id, false, 0);
            throw new Error('Parsed response missing data');
        } catch (err) {
            if (!(err && err.name === 'AbortError' && signal && signal.aborted)) {
                this._markProxyOutcome(provider.id, false, err && err.status ? err.status : 0);
            }
            throw err;
        }
    },

    async _probeFirstETF(ticker, light) {
        const yahooUrls = {
            query1: this.buildYahooUrl(ticker, light, 'query1'),
            query2: this.buildYahooUrl(ticker, light, 'query2')
        };
        const ordered = this._orderedProviders();
        const sticky = this._stickyProxyId ? ordered.find(p => p.id === this._stickyProxyId) : null;
        if (sticky) {
            try {
                return await this._tryProvider(sticky, ticker, yahooUrls, sticky.id === 'custom' ? 7000 : 4500);
            } catch (_) {}
        }

        const healthy = this._healthyProviders();
        if (healthy.length === 0) return null;
        const raceAbort = new AbortController();
        try {
            const winner = await Promise.any(healthy.map(p =>
                this._tryProvider(p, ticker, yahooUrls, p.id === 'custom' ? 7000 : 4500, raceAbort.signal)
            ));
            raceAbort.abort();
            return winner;
        } catch (_) {
            raceAbort.abort();
            return null;
        }
    },

    async fetchETF(ticker, light) {
        const yahooUrls = {
            query1: this.buildYahooUrl(ticker, light, 'query1'),
            query2: this.buildYahooUrl(ticker, light, 'query2')
        };
        const healthy = this._healthyProviders();
        const candidates = healthy.length > 0 ? healthy : this._orderedProviders().slice(0, 1);

        for (const provider of candidates) {
            try {
                return await this._tryProvider(provider, ticker, yahooUrls, provider.id === 'custom' ? 8000 : 6500);
            } catch (_) {}
        }
        console.warn(`All healthy proxies failed for ${ticker}`);
        return null;
    },

    // Backwards-compatible alias for proxy fallback
    async fetchWithFallback(ticker, light) {
        return this.fetchETF(ticker, light);
    },

    parseYahooResponse(ticker, json) {
        try {
            if (!json || !json.chart || !json.chart.result || !json.chart.result[0]) {
                return null;
            }
            const result = json.chart.result[0];
            const timestamps = result.timestamp || [];
            const quote = (result.indicators && result.indicators.quote && result.indicators.quote[0]) || {};
            const meta = result.meta || {};

            const adjClose = (result.indicators && result.indicators.adjclose && result.indicators.adjclose[0] && result.indicators.adjclose[0].adjclose) || null;
            const regDate = (meta.regularMarketTime && meta.regularMarketPrice != null)
                ? this._formatExchangeDate(meta.regularMarketTime, ticker)
                : null;

            const data = [];
            for (let i = 0; i < timestamps.length; i++) {
                let close = quote.close ? quote.close[i] : null;
                if (close == null && adjClose && adjClose[i] != null) close = adjClose[i];
                const volume = quote.volume ? quote.volume[i] : null;
                const open = quote.open ? quote.open[i] : null;
                const high = quote.high ? quote.high[i] : null;
                const low = quote.low ? quote.low[i] : null;
                const dUtc = new Date(timestamps[i] * 1000);
                const dow = dUtc.getUTCDay();
                if (dow === 0 || dow === 6) continue;
                const barDate = this._formatExchangeDate(timestamps[i], ticker);
                if (close == null && volume != null && volume > 0 && regDate && barDate === regDate) {
                    close = meta.regularMarketPrice;
                }
                if (close == null || volume == null) continue;
                data.push({
                    date: dUtc.toISOString().split('T')[0],
                    timestamp: timestamps[i],
                    open: open,
                    high: high,
                    low: low,
                    close: close,
                    volume: volume
                });
            }

            return {
                ticker: ticker,
                currency: meta.currency,
                exchangeName: meta.exchangeName,
                hasPrePostMarketData: Boolean(meta.hasPrePostMarketData),
                regularMarketPrice: meta.regularMarketPrice,
                regularMarketVolume: meta.regularMarketVolume != null ? meta.regularMarketVolume : null,
                fulldayPrice: meta.fulldayPrice != null ? meta.fulldayPrice : null,
                previousClose: meta.previousClose || null,
                regularMarketTime: meta.regularMarketTime,
                marketState: meta.currentTradingPeriod ? this.getMarketState(meta.currentTradingPeriod) : 'unknown',
                data: data
            };
        } catch (err) {
            console.error(`Parse error for ${ticker}:`, err);
            return null;
        }
    },

    getMarketState(tradingPeriod) {
        const now = Math.floor(Date.now() / 1000);
        if (tradingPeriod.regular) {
            const start = tradingPeriod.regular.start;
            const end = tradingPeriod.regular.end;
            if (now >= start && now <= end) return 'open';
        }
        if (tradingPeriod.pre) {
            const start = tradingPeriod.pre.start;
            const end = tradingPeriod.pre.end;
            if (now >= start && now <= end) return 'pre_market';
        }
        if (tradingPeriod.post) {
            const start = tradingPeriod.post.start;
            const end = tradingPeriod.post.end;
            if (now >= start && now <= end) return 'after_hours';
        }
        if (tradingPeriod.overnight) {
            const start = tradingPeriod.overnight.start;
            const end = tradingPeriod.overnight.end;
            if (now >= start && now <= end) return 'overnight';
        }
        return 'closed';
    },

    // Probe ticker #0 first to lock _stickyProxyId before staggering the rest (prevents parallel failover storms)
    async fetchAll(light) {
        const tickers = (typeof CONFIG !== 'undefined' && CONFIG.etfs) ? Object.keys(CONFIG.etfs) : ['BOIL', 'KOLD', 'HNU.TO', 'HND.TO', '3NGL.L', '3NGS.L'];
        const getYahooTicker = (t) => (typeof CONFIG !== 'undefined' && CONFIG.etfs && CONFIG.etfs[t] && CONFIG.etfs[t].yahoo)
            ? CONFIG.etfs[t].yahoo
            : t;

        const results = [];
        if (tickers.length > 0) {
            try {
                const firstVal = await this._probeFirstETF(getYahooTicker(tickers[0]), !!light);
                results.push({ ticker: tickers[0], val: firstVal });
            } catch (_) {
                results.push({ ticker: tickers[0], val: null });
            }
        }

        const hasLiveRoute = Boolean(this._stickyProxyId || this._healthyProviders().length > 0);
        if (tickers.length > 1 && (results[0]?.val || hasLiveRoute)) {
            const rest = tickers.slice(1).map((ticker, idx) => new Promise(resolve => {
                setTimeout(async () => {
                    try {
                        const val = await this.fetchETF(getYahooTicker(ticker), !!light);
                        resolve({ ticker, val });
                    } catch (_) {
                        resolve({ ticker, val: null });
                    }
                }, idx * 100);
            }));
            results.push(...(await Promise.all(rest)));
        }

        const output = {};
        let marketState = 'closed';

        for (const item of results) {
            const ticker = item.ticker;
            const val = item.val;
            if (val) {
                output[ticker] = val;
                if (val.marketState === 'open') marketState = 'open';
                else if (val.marketState === 'pre_market' && marketState !== 'open') marketState = 'pre_market';
                else if (val.marketState === 'after_hours' && marketState === 'closed') marketState = 'after_hours';
            } else {
                console.warn(`No data for ${ticker}`);
                output[ticker] = null;
            }
        }

        this.cache = output;
        this.lastFetch = new Date();

        return { etfs: output, marketState: marketState };
    },

    // TradingView scanner ticker map (supports native browser CORS via Content-Type: text/plain)
    TRADINGVIEW_TICKERS: {
        'BOIL': 'AMEX:BOIL',
        'KOLD': 'AMEX:KOLD',
        'HNU.TO': 'TSX:HNU',
        'HND.TO': 'TSX:HND',
        '3NGL.L': 'LSE:3NGL',
        '3NGS.L': 'LSE:3NGS',
        'NG=F': 'NYMEX:NG1!'
    },

    _exchangeSessionMarketState(ticker) {
        try {
            const cfg = (typeof CONFIG !== 'undefined' && CONFIG.etfs && CONFIG.etfs[ticker]) || {};
            if (typeof Cards !== 'undefined' && Cards.getExchangeSession) {
                const sess = Cards.getExchangeSession(cfg.exchange, ticker);
                if (sess && /open/.test(sess.cls)) return 'open';
            }
            if (typeof App !== 'undefined' && App.getMarketSessionInfo) {
                const info = App.getMarketSessionInfo();
                if (!ticker.endsWith('.L') && !ticker.endsWith('.TO')) {
                    if (['open', 'pre_market', 'after_hours', 'overnight'].includes(info.status)) return info.status;
                }
            }
        } catch (_) {}
        return 'closed';
    },

    _formatExchangeDate(epochSec, ticker) {
        const tz = (ticker && ticker.endsWith('.L')) ? 'Europe/London' : 'America/New_York';
        try {
            return new Intl.DateTimeFormat('en-CA', {
                timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit'
            }).format(new Date(epochSec * 1000));
        } catch (_) {
            return new Date(epochSec * 1000).toISOString().split('T')[0];
        }
    },

    async fetchFromTradingView(tickers = null) {
        const list = tickers || ((typeof CONFIG !== 'undefined' && CONFIG.etfs)
            ? Object.keys(CONFIG.etfs)
            : ['BOIL', 'KOLD', 'HNU.TO', 'HND.TO', '3NGL.L', '3NGS.L']);
        const reverseMap = {};
        const tvSymbols = [];
        for (const t of list) {
            const tvSym = this.TRADINGVIEW_TICKERS[t];
            if (tvSym) {
                tvSymbols.push(tvSym);
                reverseMap[tvSym] = t;
            }
        }
        if (tvSymbols.length === 0) return null;

        try {
            const resp = await this.fetchWithTimeout('https://scanner.tradingview.com/global/scan', {
                method: 'POST',
                headers: { 'Content-Type': 'text/plain' },
                body: JSON.stringify({
                    symbols: { tickers: tvSymbols },
                    columns: ['name', 'close', 'change', 'change_abs', 'volume', 'open', 'high', 'low', 'premarket_close', 'postmarket_close', 'time']
                })
            }, 5000);
            if (!resp.ok) return null;
            const json = await resp.json();
            const rows = (json && Array.isArray(json.data)) ? json.data : [];
            if (rows.length === 0) return null;

            const output = {};
            let marketState = 'closed';
            const appStatus = (typeof App !== 'undefined' && App.getMarketSessionInfo) ? App.getMarketSessionInfo().status : 'closed';

            for (const row of rows) {
                const ticker = reverseMap[row.s];
                const d = Array.isArray(row.d) ? row.d : null;
                if (!ticker || !d || d[1] == null) continue;

                const close = Number(d[1]);
                const changePct = d[2] != null ? Number(d[2]) : null;
                const changeAbs = d[3] != null ? Number(d[3]) : null;
                const volume = d[4] != null ? Number(d[4]) : null;
                const open = d[5] != null ? Number(d[5]) : close;
                const high = d[6] != null ? Number(d[6]) : close;
                const low = d[7] != null ? Number(d[7]) : close;
                const preClose = d[8] != null ? Number(d[8]) : null;
                const postClose = d[9] != null ? Number(d[9]) : null;
                const barTime = d[10] != null ? Number(d[10]) : Math.floor(Date.now() / 1000);
                const prevClose = (changeAbs != null && isFinite(close - changeAbs))
                    ? (close - changeAbs)
                    : ((changePct != null && (100 + changePct) !== 0) ? close / (1 + changePct / 100) : null);

                const etfState = this._exchangeSessionMarketState(ticker);
                if (etfState === 'open') marketState = 'open';
                else if (etfState === 'pre_market' && marketState !== 'open') marketState = 'pre_market';
                else if (etfState === 'after_hours' && marketState === 'closed') marketState = 'after_hours';

                const isNyseArca = (ticker === 'BOIL' || ticker === 'KOLD');
                let extPrice = null;
                if (isNyseArca) {
                    if (appStatus === 'pre_market') extPrice = preClose;
                    else if (appStatus === 'after_hours') extPrice = postClose;
                    else if (appStatus === 'overnight') extPrice = preClose != null ? preClose : postClose;
                }

                output[ticker] = {
                    ticker: ticker,
                    hasPrePostMarketData: isNyseArca,
                    regularMarketPrice: close,
                    regularMarketVolume: volume,
                    fulldayPrice: extPrice,
                    previousClose: prevClose,
                    changePct: changePct,
                    regularMarketTime: Math.floor(Date.now() / 1000),
                    marketState: etfState,
                    data: [{
                        date: this._formatExchangeDate(barTime, ticker),
                        timestamp: barTime,
                        open: open,
                        high: high,
                        low: low,
                        close: close,
                        volume: volume
                    }]
                };
            }

            if (Object.keys(output).length === 0) return null;
            return { etfs: output, marketState: marketState, source: 'tradingview' };
        } catch (err) {
            console.warn('TradingView direct quote feed failed:', err);
            return null;
        }
    },

    // Light overlay fetch: tries Yahoo proxy if healthy (<=4.5s), then fails over to zero-proxy TradingView CORS feed
    async fetchQuotesLight() {
        const hasCustom = Boolean(this._getCustomProxyBase());
        if (hasCustom || this._stickyProxyId || this._healthyProviders().length > 0) {
            const yahooRes = await this.fetchAll(true);
            const hasAny = yahooRes && yahooRes.etfs && Object.values(yahooRes.etfs).some(Boolean);
            if (hasAny) {
                yahooRes.source = 'yahoo';
                return yahooRes;
            }
        }

        const tvRes = await this.fetchFromTradingView();
        if (tvRes) {
            this.cache = tvRes.etfs;
            this.lastFetch = new Date();
            return tvRes;
        }
        return { etfs: {}, marketState: 'closed', source: 'none' };
    },

    // Try pre-computed data from GitHub Pages, falling back to raw.githubusercontent.com if Pages lags
    async fetchPrecomputed() {
        const url = (typeof CONFIG !== 'undefined' && CONFIG.dataUrl) ? CONFIG.dataUrl : 'data/pipeline_output.json';
        try {
            const resp = await fetch(`${url}?t=${Date.now()}`, { cache: 'no-store' });
            if (resp.ok) return await resp.json();
        } catch (_) {}
        try {
            const rawUrl = `https://raw.githubusercontent.com/yieldchaser/Nat-Gas-ETFs/main/docs/${url}?t=${Date.now()}`;
            const rawResp = await fetch(rawUrl, { cache: 'no-store' });
            if (rawResp.ok) return await rawResp.json();
        } catch (_) {}
        return null;
    },

    // Client-side cache persistence for resilient reloads
    saveLiveQuotesToStorage(quotes, session = null) {
        try {
            if (!quotes || typeof quotes !== 'object') return;
            if (typeof localStorage === 'undefined') return;

            const now = Date.now();
            const dateStr = session?.tradeDateStr || session?.dateStr || (typeof App !== 'undefined' && App.getMarketSessionInfo ? (App.getMarketSessionInfo().tradeDateStr || App.getMarketSessionInfo().dateStr) : new Date().toISOString().slice(0, 10));
            const sessionStatus = session?.status || (typeof App !== 'undefined' && App.getMarketSessionInfo ? App.getMarketSessionInfo().status : 'open');
            const etTimeStr = session?.etTimeStr || '';

            const payload = {
                dateStr: dateStr,
                sessionStatus: sessionStatus,
                etTimeStr: etTimeStr,
                timestamp: now,
                quotes: {}
            };

            for (const [ticker, q] of Object.entries(quotes)) {
                if (!q || q.price == null) continue;
                payload.quotes[ticker] = {
                    ticker: ticker,
                    price: Number(q.price),
                    volume: q.volume != null ? Number(q.volume) : null,
                    dollarVolume: q.dollarVolume != null ? Number(q.dollarVolume) : ((q.price != null && q.volume != null) ? Number(q.price) * Number(q.volume) : null),
                    changePct: q.changePct != null ? Number(q.changePct) : null,
                    extendedPrice: q.extendedPrice != null ? Number(q.extendedPrice) : null,
                    extendedChangePct: q.extendedChangePct != null ? Number(q.extendedChangePct) : null,
                    extendedSession: q.extendedSession || null,
                    barDate: q.barDate || null,
                    regularMarketTime: q.regularMarketTime || null,
                    marketState: q.marketState || 'open',
                    etTimeStr: q.etTimeStr || etTimeStr,
                    timestamp: q.timestamp || now
                };
            }

            localStorage.setItem('bm_live_quotes_cache', JSON.stringify(payload));
        } catch (e) {
            console.warn('Failed to save live quotes to localStorage:', e);
        }
    },

    loadLiveQuotesFromStorage(session = null) {
        try {
            if (typeof localStorage === 'undefined') return null;
            const raw = localStorage.getItem('bm_live_quotes_cache');
            if (!raw) return null;

            const cached = JSON.parse(raw);
            if (!cached || !cached.quotes || typeof cached.quotes !== 'object') return null;

            const sess = session || (typeof App !== 'undefined' && App.getMarketSessionInfo ? App.getMarketSessionInfo() : null);
            const now = Date.now();

            const activeDateStr = sess ? (sess.tradeDateStr || sess.dateStr) : null;
            if (sess && activeDateStr) {
                // If market is active, cached date must match today's active trade date
                if (sess.isMarketActive) {
                    if (cached.dateStr !== activeDateStr && cached.dateStr !== sess.dateStr) {
                        return null;
                    }
                    // Max age during active market: 4 hours
                    if (now - cached.timestamp > 4 * 60 * 60 * 1000) {
                        return null;
                    }
                } else {
                    // When market is closed / weekend / holiday / 23-5 extended hours:
                    // Check if cached date matches today's session date or the prior completed trading day
                    const priorDate = sess.priorClose?.dateStr;
                    const isMatchingDate = (cached.dateStr === activeDateStr) || (cached.dateStr === sess.dateStr) || (priorDate && cached.dateStr === priorDate);
                    if (!isMatchingDate) {
                        return null;
                    }
                    // Max age outside market hours: 4 days (96 hours)
                    if (now - cached.timestamp > 96 * 60 * 60 * 1000) {
                        return null;
                    }
                }
            } else {
                if (now - cached.timestamp > 4 * 60 * 60 * 1000) {
                    return null;
                }
            }

            const validCount = Object.values(cached.quotes).filter(q => q && q.price != null).length;
            if (validCount === 0) return null;

            return cached;
        } catch (e) {
            console.warn('Failed to load live quotes from localStorage:', e);
            return null;
        }
    }
};
