/* ============================================
   Main Application Controller
   ============================================ */

const App = {
    allMetrics: {},
    ngPriceContext: null,
    refreshTimer: null,
    refreshIntervalMs: null, // Interval currently applied to refreshTimer
    isLoading: false,
    lastLiveFetchTime: null,
    lastLiveTimeStr: null,
    liveOverlayState: 'idle', // 'idle' | 'pending' | 'live' | 'failed'
    _hasWarmCache: false,
    _warmCacheTime: null,
    heatOffset: 0,        // Heat map position: sessions between the window's last day and the latest
    heatDays: 90,         // Lookback days for volume heat map (90, 126, 180, 252)
    heatMode: 'share',    // Mode for heat map: 'share' or 'dollar'
    heatSide: 'all',      // Side for heat map: 'all', 'long', or 'short'
    vddsMode: 'vol',      // Mode for VDDS panel: 'vol' (S-RVOL-21d) or 'dv' (VDDS ratio)
    heatSpotlightMode: 'off', // Spotlight mode: 'off', 'peaks', or 'valleys'
    heatPeaksMode: false, // Backwards compatibility mirror
    heatPeaksThreshold: 95, // Spotlight threshold percentile (90, 95, or 99)
    heatDdOverlay: false, // Drawdown bloodbath overlay toggle on heat map cells
    heatGlobalPercentiles: {}, // Keyed by {mode, side}
    _initialized: false,
    _eventsBound: false,


    async init() {
        if (this._initialized) {
            console.log('[MONITOR] App already initialized, skipping duplicate init.');
            return;
        }
        this._initialized = true;
        console.log('[MONITOR] Initializing...');
        this.bindEvents();
        if (typeof VolumeProfile !== 'undefined' && typeof VolumeProfile.init === 'function') {
            VolumeProfile.init();
        }
        if (typeof TailRiskDrawer !== 'undefined' && typeof TailRiskDrawer.init === 'function') {
            TailRiskDrawer.init();
        }
        await this.refresh(false);
        console.log('[MONITOR] Dashboard ready.');
    },

    bindEvents() {
        if (this._eventsBound) return;
        this._eventsBound = true;
        document.getElementById('refresh-btn').addEventListener('click', () => this.refresh(true));
        window.addEventListener('resize', () => this.handleResize());

        // Tab visibility wake-up: triggers live refresh if tab returns to focus
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') {
                const session = this.getMarketSessionInfo();
                const now = Date.now();
                const lastFetchTime = this.lastLiveFetchTime || 0;
                const isExt = session.status === 'overnight' || session.status === 'pre_market' || session.status === 'after_hours';
                if ((session.isMarketActive && (now - lastFetchTime > 60000)) || (isExt && (now - lastFetchTime > 300000))) {
                    console.log('[MONITOR] Tab became visible during active/23-5 session — triggering refresh');
                    this.refresh(false);
                }
            }
        });
        
        const hp = document.getElementById('heat-prev');
        const hn = document.getElementById('heat-next');
        if (hp) hp.addEventListener('click', () => { this._heatJump = null; this.heatOffset += (this.heatDays || 90); this.renderHeatCalendarOnly(); });
        if (hn) hn.addEventListener('click', () => { this._heatJump = null; this.heatOffset = Math.max(0, this.heatOffset - (this.heatDays || 90)); this.renderHeatCalendarOnly(); });

        // Heat Map Side Selector
        const sideGroup = document.getElementById('heat-side-group');
        if (sideGroup) {
            sideGroup.addEventListener('click', (e) => {
                const btn = e.target.closest('button');
                if (!btn) return;
                sideGroup.querySelectorAll('button').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                this.heatSide = btn.getAttribute('data-side');
                this.renderHeatCalendarOnly();
            });
        }

        // Heat Map month / year jump: show the page whose middle is closest to the middle of the
        // chosen month. Changing the year keeps the month (nearest available month if missing).
        const yearSel = document.getElementById('heat-year');
        const monthSel = document.getElementById('heat-month');
        const jumpTo = () => {
            const ser = (this.heatPercentilesFor(this.heatMode, this.heatSide) || {}).series || [];
            if (!ser.length || !yearSel) return;
            const y = yearSel.value, d = this.heatDays || 90, L = ser.length;
            const byMonth = {};
            for (let i = 0; i < L; i++) {
                if (ser[i].date.slice(0, 4) !== y) continue;
                const mo = ser[i].date.slice(5, 7);
                (byMonth[mo] = byMonth[mo] || []).push(i);
            }
            const months = Object.keys(byMonth).sort();
            if (!months.length) return;
            const want = monthSel && monthSel.value ? monthSel.value : months[Math.floor(months.length / 2)];
            const mo = byMonth[want] ? want : months.reduce((best, m) => Math.abs(+m - +want) < Math.abs(+best - +want) ? m : best, months[0]);
            const idx = byMonth[mo];
            const target = idx[Math.floor(idx.length / 2)];
            // End the window so the chosen month sits in its middle (clamped at both ends).
            // Remember the user's explicit selection so clamped edge months (e.g. Nov/Dec) do not snap back to the midpoint.
            this.heatOffset = Math.min(Math.max(0, L - d), Math.max(0, L - 1 - (target + Math.floor(d / 2))));
            this._heatJump = { y, mo, offset: this.heatOffset };
            this.renderHeatCalendarOnly();
        };
        if (yearSel) yearSel.addEventListener('change', jumpTo);
        if (monthSel) monthSel.addEventListener('change', jumpTo);

        // Heat Map Days Selector
        const daysGroup = document.getElementById('heat-days-group');
        if (daysGroup) {
            daysGroup.addEventListener('click', (e) => {
                const btn = e.target.closest('button');
                if (!btn) return;
                daysGroup.querySelectorAll('button').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                this.heatDays = parseInt(btn.getAttribute('data-days'), 10) || 90;
                this.heatOffset = 0;
                this._heatJump = null;
                this.renderHeatCalendarOnly();
            });
        }

        // Heat Map Mode Selector
        const modeGroup = document.getElementById('heat-mode-group');
        if (modeGroup) {
            modeGroup.addEventListener('click', (e) => {
                const btn = e.target.closest('button');
                if (!btn) return;
                modeGroup.querySelectorAll('button').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                this.heatMode = btn.getAttribute('data-mode');
                this.renderHeatCalendarOnly();
            });
        }

        // Heat Map Drawdown Bloodbath Overlay Toggle
        const ddToggle = document.getElementById('heat-dd-toggle');
        if (ddToggle) {
            ddToggle.addEventListener('click', () => {
                this.heatDdOverlay = !this.heatDdOverlay;
                ddToggle.classList.toggle('active', this.heatDdOverlay);
                ddToggle.setAttribute('aria-pressed', String(this.heatDdOverlay));
                this.renderHeatCalendarOnly();
            });
        }

        // Spotlight (PEAKS / VALLEYS) Toggles
        const peaksToggle = document.getElementById('heat-peaks-toggle');
        const valleysToggle = document.getElementById('heat-valleys-toggle');
        const peaksThresholdGroup = document.getElementById('heat-peaks-threshold-group');

        const updateSpotlightUI = () => {
            const isPeaks = (this.heatSpotlightMode === 'peaks');
            const isValleys = (this.heatSpotlightMode === 'valleys');
            this.heatPeaksMode = isPeaks;

            if (peaksToggle) peaksToggle.classList.toggle('active', isPeaks);
            if (valleysToggle) valleysToggle.classList.toggle('active', isValleys);

            if (peaksThresholdGroup) {
                peaksThresholdGroup.style.display = (isPeaks || isValleys) ? 'flex' : 'none';
            }
            this.renderHeatCalendarOnly();
        };

        if (peaksToggle) {
            peaksToggle.addEventListener('click', () => {
                this.heatSpotlightMode = (this.heatSpotlightMode === 'peaks') ? 'off' : 'peaks';
                updateSpotlightUI();
            });
        }

        if (valleysToggle) {
            valleysToggle.addEventListener('click', () => {
                this.heatSpotlightMode = (this.heatSpotlightMode === 'valleys') ? 'off' : 'valleys';
                updateSpotlightUI();
            });
        }

        // Spotlight Threshold sub-picker
        if (peaksThresholdGroup) {
            peaksThresholdGroup.addEventListener('click', (e) => {
                const btn = e.target.closest('button');
                if (!btn) return;
                peaksThresholdGroup.querySelectorAll('button').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                this.heatPeaksThreshold = parseInt(btn.getAttribute('data-threshold'));
                this.renderHeatCalendarOnly();
            });
        }


        // VDDS VOL / $ Mode Toggle
        const vddsModeGroup = document.getElementById('vdds-mode-group');
        if (vddsModeGroup) {
            vddsModeGroup.addEventListener('click', (e) => {
                const btn = e.target.closest('button');
                if (!btn) return;
                vddsModeGroup.querySelectorAll('button').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                this.vddsMode = btn.getAttribute('data-vdds-mode');
                // Update subtitle label
                const subtitle = document.getElementById('vdds-subtitle');
                if (subtitle) {
                    subtitle.textContent = this.vddsMode === 'vol'
                        ? '\u00B7 SHARE VOLUME RELATIVE (RVOL-21D)'
                        : '\u00B7 VOLUME-DOLLAR DIVERGENCE';
                }
                Signals.renderVddsBar(this.allMetrics, this.vddsMode);
            });
        }
    },

    async refresh(isManual = false) {
        if (this.isLoading) return;
        this.isLoading = true;
        this.setLoading(true);
        const startTime = Date.now();

        try {
            // Try pre-computed data first (from GitHub Actions pipeline)
            const precomputed = await DataService.fetchPrecomputed();
            const session = this.getMarketSessionInfo();

            if (precomputed && precomputed.etfs) {
                const stamp = precomputed.last_updated || null;
                if (stamp) {
                    try {
                        this._dataStampTime = new Intl.DateTimeFormat('en-US', {
                            timeZone: 'America/New_York',
                            hour: '2-digit',
                            minute: '2-digit',
                            hour12: true
                        }).format(new Date(stamp)) + ' ET';
                    } catch (_) {}
                }
                if (stamp !== this._dataStamp || isManual) {
                    console.log('[MONITOR] Using pre-computed data');
                    this.processPrecomputed(precomputed, isManual);
                    this._dataStamp = stamp;
                } else {
                    console.log('[MONITOR] Pipeline data unchanged — live overlay only');
                }
                // Overlay real-time prices on top of pre-computed signals/metrics.
                // Awaited so refresh button spinner animation stays active while fetching.
                await this._overlayLivePrices(0, isManual);
            } else {
                // Fall back to live Yahoo Finance fetch
                console.log('[MONITOR] Fetching live data from Yahoo Finance...');
                const raw = await DataService.fetchAll();
                this.processLiveData(raw, isManual);
                this.lastLiveFetchTime = Date.now();
                this.updateTimestamp(null, isManual);
            }
        } catch (err) {
            console.error('[MONITOR] Refresh failed:', err);
            this.showError('Failed to fetch data. Will retry...');
        } finally {
            this.isLoading = false;
            const elapsed = Date.now() - startTime;
            if (elapsed < 750) await new Promise(r => setTimeout(r, 750 - elapsed));
            this.setLoading(false);
            this.startAutoRefresh();
        }
    },

    // Fetch regularMarketPrice from Yahoo Finance (via CORS proxy) and overlay
    // onto already-rendered cards. Returns Promise that resolves true or false.
    async _overlayLivePrices(retryCount = 0, isManual = false) {
        const session = this.getMarketSessionInfo();
        const today = session.tradeDateStr || session.dateStr;

        if (session.isMarketActive && this.liveOverlayState !== 'live' && !this._hasWarmCache) {
            this.liveOverlayState = 'pending';
            this.updateTimestamp(null, isManual);
        }

        try {
            const liveData = await DataService.fetchQuotesLight();
            if (!liveData || !liveData.etfs) {
                throw new Error('No live quote data returned');
            }

            let updated = false;
            const quotesToCache = {};

            for (const [ticker, liveETF] of Object.entries(liveData.etfs)) {
                const m = this.allMetrics[ticker];
                if (!liveETF || !m) continue;
                const livePrice = liveETF.regularMarketPrice;
                if (livePrice == null) continue;

                this.allMetrics[ticker].current.price = livePrice;
                if (liveETF.regularMarketTime) {
                    this.allMetrics[ticker].current.regularMarketTime = liveETF.regularMarketTime;
                }
                if (liveETF.marketState) {
                    this.allMetrics[ticker].current.marketState = liveETF.marketState;
                }

                // Derive change% from bar series — meta fields are unreliable:
                // when market is closed meta.previousClose == regularMarketPrice
                // (both = last official close) giving 0%, and chartPreviousClose
                // is the base price of the full chart period (years-old price).
                //
                // Yahoo ALWAYS inserts a preliminary bar for today with close = yesterday's
                // close, even when the market is open and no trades have occurred yet.
                // This makes bars[-1] and bars[-2] identical -> 0% change.
                // Solution: always strip today's bar, then compare livePrice (when open)
                // or bars[-1].close (when closed) vs bars[-2] (confirmed previous session).
                //
                // Use per-ETF market state — liveData.marketState is 'open' if ANY
                // exchange is open (e.g. London ETFs open while NYSE is pre-market).
                const marketOpen = liveETF.marketState === 'open';
                // Deduplicate live bars by date — Yahoo sometimes returns two rows for the
                // same calendar day (intraday snapshot + confirmed session bar). Same root
                // cause as processPrecomputed dedup: without this, after stripping today's
                // preliminary bar, bars[-1] and bars[-2] are both yesterday -> 0% change.
                const seenDates = new Map();
                for (const b of liveETF.data || []) { seenDates.set(b.date, b); }
                // Sort ascending by date string after dedup — guards against Yahoo
                // returning bars in descending order, which would make Map.values()
                // return dates old->new (last insert wins = oldest bar per date).
                const allBars = [...seenDates.values()].sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
                if (allBars.length >= 2) {
                    let prevClose, currentForChange;

                    const lastBar = allBars[allBars.length - 1];
                    const lastBarIsToday = (typeof Cards !== 'undefined' && Cards.isBarUnsettled)
                        ? Cards.isBarUnsettled(ticker, lastBar.date)
                        : (lastBar.date === today);

                    if (marketOpen) {
                        // Market is open: current is live intraday price.
                        currentForChange = livePrice;
                        // Yahoo creates a preliminary bar for 'today'. If present, the baseline
                        // is the bar before it (yesterday). If absent, the last bar IS yesterday.
                        prevClose = lastBarIsToday
                            ? allBars[allBars.length - 2].close
                            : lastBar.close;
                    } else {
                        // Market is closed (e.g. LSE closed while US is open, or after hours / weekend).
                        // If livePrice differs from lastBar.close, livePrice is a newer session close not yet in allBars.
                        const liveMatchesLastBar = lastBar.close != null && Math.abs(livePrice - lastBar.close) / Math.max(lastBar.close, 1e-6) < 1e-3;
                        if (liveMatchesLastBar) {
                            currentForChange = livePrice;
                            prevClose = allBars[allBars.length - 2].close;
                        } else {
                            currentForChange = livePrice;
                            prevClose = lastBar.close;
                        }
                    }

                    if (prevClose && prevClose > 0) {
                        m.current.prevClose = prevClose;
                        m.current.changePct =
                            (currentForChange - prevClose) / prevClose * 100;
                    }
                } else if (liveETF.previousClose != null && liveETF.previousClose > 0) {
                    m.current.prevClose = liveETF.previousClose;
                    m.current.changePct = (livePrice - liveETF.previousClose) / liveETF.previousClose * 100;
                } else if (liveETF.changePct != null && isFinite(liveETF.changePct)) {
                    m.current.changePct = liveETF.changePct;
                }
                // Volume update: use Yahoo's live intraday quote volume during regular hours,
                // or sync final volume when a closed exchange (e.g. LSE) has a newer settled bar than m.history.
                const histLastDate = m.history && m.history.length ? (m.history[m.history.length - 1].date ?? m.history[m.history.length - 1][0]) : '';
                const newestBarDate = allBars.length ? allBars[allBars.length - 1].date : null;
                const isNewerSettledVolume = !marketOpen && newestBarDate && newestBarDate > histLastDate
                    && (typeof Cards === 'undefined' || !Cards.isBarUnsettled || !Cards.isBarUnsettled(ticker, newestBarDate));
                if ((marketOpen || isNewerSettledVolume) && liveETF.regularMarketVolume != null) {
                    this.allMetrics[ticker].current.volume = liveETF.regularMarketVolume;
                    this.allMetrics[ticker].current.dollarVolume =
                        livePrice * liveETF.regularMarketVolume;
                    // Stamp the volume with its session date and read time so live metrics can
                    // scale a partial session to a full-day estimate (Cards.projectVolume).
                    this.allMetrics[ticker].current.volumeDate = marketOpen
                        ? ((typeof Cards !== 'undefined') ? Cards._sessionDate(ticker) : null)
                        : newestBarDate;
                    this.allMetrics[ticker].current.volumeAt = Date.now();
                }

                // 23/5 extended/overnight live quote overlay (NYSE Arca tickers with hasPrePostMarketData)
                // Always measure extended change vs livePrice (last regular close), never Yahoo's T-2 fulldayChangePercent.
                const extActive = !marketOpen
                    && ['overnight', 'pre_market', 'after_hours'].includes(session.status)
                    && liveETF.hasPrePostMarketData
                    && liveETF.fulldayPrice != null;
                if (extActive && livePrice > 0) {
                    this.allMetrics[ticker].current.extendedPrice = liveETF.fulldayPrice;
                    this.allMetrics[ticker].current.extendedChangePct =
                        ((liveETF.fulldayPrice - livePrice) / livePrice) * 100;
                    this.allMetrics[ticker].current.extendedSession = session.status;
                } else {
                    this.allMetrics[ticker].current.extendedPrice = null;
                    this.allMetrics[ticker].current.extendedChangePct = null;
                    this.allMetrics[ticker].current.extendedSession = null;
                }

                // Client-side incremental live recalculations of RVOL, Z-score, and percentiles
                const hist = (typeof Cards !== 'undefined' && Cards.settledHistory) ? Cards.settledHistory(ticker, m.history || []) : (m.history || []);
                const liveVol = (typeof Cards !== 'undefined' && Cards.projectVolume) ? Cards.projectVolume(ticker, m.current.volume, m.current.volumeDate, m.current.volumeAt) : m.current.volume;
                const liveDVol = (typeof Cards !== 'undefined' && Cards.projectVolume) ? Cards.projectVolume(ticker, m.current.dollarVolume, m.current.volumeDate, m.current.volumeAt) : m.current.dollarVolume;
                if (hist.length >= 21 && typeof Metrics !== 'undefined') {
                    const prevVols = hist.map(h => (h.volume != null ? h.volume : h[2])).filter(v => v != null && v > 0);
                    if (liveVol != null && liveVol > 0 && prevVols.length >= 21) {
                        const lookback21 = prevVols.slice(-21);
                        const mean21 = Metrics.mean(lookback21);
                        const std21 = Metrics.std(lookback21);
                        if (m.rvol) m.rvol['21d'] = mean21 > 0 ? liveVol / mean21 : null;
                        if (m.zScore) m.zScore['21d'] = std21 > 0 ? (liveVol - mean21) / std21 : 0;
                        const windows = [5, 10, 21, 63, 126, 252];
                        for (const w of windows) {
                            if (m.volPercentile) m.volPercentile[`${w}d`] = Metrics.percentileRank(liveVol, prevVols.slice(-w));
                        }
                    }

                    const prevDVols = hist.map(h => {
                        const cl = h.close != null ? h.close : h[1];
                        const vo = h.volume != null ? h.volume : h[2];
                        return (cl != null && vo != null) ? cl * vo : null;
                    }).filter(v => v != null && v > 0);
                    if (liveDVol != null && liveDVol > 0 && prevDVols.length >= 21) {
                        const lookbackDv21 = prevDVols.slice(-21);
                        const meanDv21 = Metrics.mean(lookbackDv21);
                        const stdDv21 = Metrics.std(lookbackDv21);
                        if (m.dvRvol) m.dvRvol['21d'] = meanDv21 > 0 ? liveDVol / meanDv21 : null;
                        if (m.dvZScore) m.dvZScore['21d'] = stdDv21 > 0 ? (liveDVol - meanDv21) / stdDv21 : 0;
                        const windows = [5, 10, 21, 63, 126, 252];
                        for (const w of windows) {
                            if (m.dvPercentile) m.dvPercentile[`${w}d`] = Metrics.percentileRank(liveDVol, prevDVols.slice(-w));
                        }
                    }
                }

                // Synchronize sparkData with live price and volume (only during active regular session
                // or when live regularMarketPrice reflects a newer completed session not yet in sparkData).
                if (!m.sparkData) {
                    m.sparkData = [];
                }
                const lastBar = m.sparkData.length > 0 ? m.sparkData[m.sparkData.length - 1] : null;
                const priceMatchesSpark = lastBar && lastBar.close != null && Math.abs(livePrice - lastBar.close) / Math.max(lastBar.close, 1e-6) < 1e-3;
                const newestSourceDate = allBars.length > 0 ? allBars[allBars.length - 1].date : null;
                const barDate = marketOpen ? today : (newestSourceDate || session.priorClose?.dateStr || today);
                if (marketOpen || !lastBar || !priceMatchesSpark) {
                    if (lastBar && lastBar.date === barDate) {
                        lastBar.close = livePrice;
                        lastBar.volume = m.current.volume;
                        lastBar.dollarVolume = m.current.dollarVolume;
                    } else if (!lastBar || barDate > lastBar.date) {
                        const prevBarClose = lastBar ? lastBar.close : (m.current.prevClose ?? null);
                        m.sparkData.push({
                            date: barDate,
                            close: livePrice,
                            volume: m.current.volume,
                            dollarVolume: m.current.dollarVolume,
                            prevClose: prevBarClose
                        });
                        if (m.sparkData.length > CONFIG.sparklineDays) {
                            m.sparkData = m.sparkData.slice(-CONFIG.sparklineDays);
                        }
                    }
                }

                quotesToCache[ticker] = {
                    price: m.current.price,
                    volume: m.current.volume,
                    dollarVolume: m.current.dollarVolume,
                    changePct: m.current.changePct,
                    extendedPrice: m.current.extendedPrice ?? null,
                    extendedChangePct: m.current.extendedChangePct ?? null,
                    extendedSession: m.current.extendedSession ?? null,
                    barDate: barDate,
                    regularMarketTime: m.current.regularMarketTime,
                    marketState: m.current.marketState,
                    etTimeStr: session.etTimeStr,
                    timestamp: Date.now()
                };

                updated = true;
            }

            if (updated) {
                this.updateLiveCards();
                this.liveOverlayState = 'live';
                this._consecutiveLiveFailures = 0;
                this.lastLiveTimeStr = session.etTimeStr;
                this.lastLiveFetchTime = Date.now();
                this._hasWarmCache = true;
                this._warmCacheTime = session.etTimeStr;

                // Save fresh quotes to client-side localStorage cache
                DataService.saveLiveQuotesToStorage(quotesToCache, session);

                this.updateTimestamp(null, isManual);
                console.log('[MONITOR] Live price overlay applied');
                return true;
            }

            this._consecutiveLiveFailures = (this._consecutiveLiveFailures || 0) + 1;
            this.liveOverlayState = 'failed';
            this.updateTimestamp(null, isManual);
            return false;
        } catch (err) {
            console.warn('[MONITOR] Live price overlay failed (non-fatal):', err);
            this._consecutiveLiveFailures = (this._consecutiveLiveFailures || 0) + 1;
            this.liveOverlayState = 'failed';
            this.updateTimestamp(null, isManual);
            return false;
        }
    },

    processLiveData(raw, isManual = false) {
        // Compute metrics for each ETF
        this.allMetrics = {};
        for (const [ticker, etfData] of Object.entries(raw.etfs)) {
            if (etfData) {
                this.allMetrics[ticker] = Metrics.computeAllMetrics(etfData);
            }
        }

        this.updateMarketStatus(this.getMarketStatusNow());
        this.computeAllGlobalPercentiles();
        this.render();
        this.updateTimestamp(null, isManual);
    },

    processPrecomputed(data, isManual = false) {
        this.allMetrics = {};
        const session = this.getMarketSessionInfo();

        // Warm live quotes hydration from localStorage
        const warmCache = DataService.loadLiveQuotesFromStorage(session);
        const hasWarmCache = !!(warmCache && warmCache.quotes && Object.keys(warmCache.quotes).length > 0);
        this._hasWarmCache = hasWarmCache;
        this._warmCacheTime = warmCache?.etTimeStr || null;

        for (const [ticker, etfData] of Object.entries(data.etfs)) {
            if (!etfData || !etfData.current) continue;

            // Normalise current snapshot: pipeline uses snake_case, renderer expects camelCase
            const raw = etfData.current || {};
            // Compute changePct from the two most recent CONFIRMED history bars.
            // Strip any same-date duplicates (Yahoo sometimes returns two rows for
            // the same calendar day with different volumes) — they produce 0% change.
            let changePctFromHistory = raw.change_pct ?? raw.changePct ?? 0;
            const histRaw = etfData.history || [];
            // Deduplicate by date, keeping last entry per date; sort ascending
            // so hist[-1] is always the most recent bar regardless of source order.
            const seen = new Map();
            for (const h of histRaw) { seen.set(h.date ?? h[0], h); }
            const hist = [...seen.values()].sort((a, b) => {
                const da = a.date ?? a[0], db = b.date ?? b[0];
                return da < db ? -1 : da > db ? 1 : 0;
            });
            let prevCloseForCurrent = null;
            let isSnapshotNewerSession = false;
            if (hist.length >= 2) {
                const c1 = hist[hist.length - 1].close ?? hist[hist.length - 1][1];
                const c0 = hist[hist.length - 2].close ?? hist[hist.length - 2][1];
                const priceMatchesLastBar = (raw.price == null) || (c1 != null && Math.abs(raw.price - c1) / Math.max(c1, 1e-6) < 1e-3);
                if (priceMatchesLastBar) {
                    if (c1 != null && c0 && c0 > 0) {
                        changePctFromHistory = (c1 - c0) / c0 * 100;
                        prevCloseForCurrent = c0;
                    }
                } else if (c1 != null && c1 > 0 && raw.price != null) {
                    // Snapshot price represents a newer session not yet appended to hist (e.g. LSE 3NGL.L / 3NGS.L)
                    isSnapshotNewerSession = true;
                    prevCloseForCurrent = c1;
                    changePctFromHistory = (raw.change_pct != null && !isNaN(raw.change_pct))
                        ? raw.change_pct
                        : ((raw.price - c1) / c1 * 100);
                }
            }
            // For some TSX tickers (HNU.TO / HND.TO) Yahoo doesn't return
            // regularMarketPrice / regularMarketVolume in the meta, so the pipeline
            // stores null. Fall back to the last confirmed history bar in that case.
            const lastBar = hist.length > 0 ? hist[hist.length - 1] : null;
            const current = {
                price:             raw.price       ?? lastBar?.close  ?? lastBar?.[1] ?? null,
                volume:            raw.volume      ?? lastBar?.volume ?? lastBar?.[2] ?? 0,
                changePct:         changePctFromHistory,
                dollarVolume:      raw.dollar_volume ?? raw.dollarVolume ?? 0,
                prevClose:         prevCloseForCurrent,
                extendedPrice:     raw.extended_price ?? raw.extendedPrice ?? null,
                extendedChangePct: raw.extended_change_pct ?? raw.extendedChangePct ?? null,
                extendedSession:   raw.extended_session ?? raw.extendedSession ?? null
            };

            // Warm hydration: restore fresh live price, volume, changePct if cached for today
            if (hasWarmCache && warmCache.quotes[ticker]) {
                const wq = warmCache.quotes[ticker];
                if (wq.price != null) current.price = wq.price;
                if (wq.volume != null) {
                    current.volume = wq.volume;
                    current.volumeDate = warmCache.dateStr || null;
                    current.volumeAt = wq.timestamp || warmCache.timestamp || null;
                }
                if (wq.dollarVolume != null) current.dollarVolume = wq.dollarVolume;
                if (wq.changePct != null) current.changePct = wq.changePct;
                if (wq.extendedPrice !== undefined) current.extendedPrice = wq.extendedPrice;
                if (wq.extendedChangePct !== undefined) current.extendedChangePct = wq.extendedChangePct;
                if (wq.extendedSession !== undefined) current.extendedSession = wq.extendedSession;
                if (wq.regularMarketTime != null) current.regularMarketTime = wq.regularMarketTime;
                if (wq.marketState != null) current.marketState = wq.marketState;
            }
            if (session.isMarketActive) {
                current.extendedPrice = null;
                current.extendedChangePct = null;
                current.extendedSession = null;
            }

            // Always declare sparkData locally — avoids implicit global that would bleed
            // stale values from a previous ticker into the next when history is empty.
            const mapBar = (h, idx, arr) => {
                const cl = h.close != null ? h.close : h[1];
                const vo = h.volume != null ? h.volume : h[2];
                const prevH = (arr && idx > 0) ? arr[idx - 1] : null;
                const prevCl = h.prevClose != null ? h.prevClose : (prevH ? (prevH.close != null ? prevH.close : prevH[1]) : null);
                return {
                    date: h.date || h[0],
                    open: h.open != null ? h.open : (h[3] != null ? h[3] : cl),
                    high: h.high != null ? h.high : (h[4] != null ? h[4] : cl),
                    low: h.low != null ? h.low : (h[5] != null ? h[5] : cl),
                    close: cl,
                    volume: vo,
                    dollarVolume: h.dollar_volume != null ? h.dollar_volume : ((cl != null && vo != null) ? cl * vo : 0),
                    prevClose: prevCl
                };
            };
            // Slicing heatmapData:
            // Strip any bar belonging to a session whose regular 16:00 ET (or 16:30 London) close
            // has not yet settled (including 23/5 overnight and pre-market bars) so incomplete volume
            // never renders as a false 0th-percentile cell.
            const lastBarDate = (hist && hist.length > 0) ? (hist[hist.length - 1].date || hist[hist.length - 1][0]) : null;
            const isMarketOpen = (this.getMarketStatusNow() === 'open' || this.getMarketStatusNow() === 'pre_market' || this.getMarketStatusNow() === 'overnight' || data.market_status === 'open');
            const todayET = session.tradeDateStr || session.dateStr;
            const isTodayIncomplete = (typeof Cards !== 'undefined' && Cards.isBarUnsettled)
                ? Cards.isBarUnsettled(ticker, lastBarDate)
                : (isMarketOpen && (lastBarDate === todayET || lastBarDate === session.dateStr || lastBarDate === new Date().toISOString().slice(0, 10)));

            const confirmedHist = isTodayIncomplete ? hist.slice(0, -1) : hist;

            const sparkStartIdx = Math.max(0, hist.length - CONFIG.sparklineDays);
            let sparkData = (hist && hist.length > 0)
                ? hist.slice(sparkStartIdx).map((h, i) => {
                    const mapped = mapBar(h, sparkStartIdx + i, hist);
                    return mapped;
                })
                : [];

            // If current snapshot is a newer session not yet in hist (e.g. LSE open or Yahoo bar lag), append using the ticker's session date rather than raw UTC timestamp
            if (isSnapshotNewerSession && current.price != null && current.volume != null) {
                const cfgEx = (typeof CONFIG !== 'undefined' && CONFIG.etfs && CONFIG.etfs[ticker]) ? CONFIG.etfs[ticker].exchange : null;
                const exSess = (typeof Cards !== 'undefined' && Cards.getExchangeSession) ? Cards.getExchangeSession(cfgEx, ticker) : null;
                const exOpen = Boolean(exSess && /open/.test(exSess.cls));
                const snapDate = exOpen
                    ? ((typeof Cards !== 'undefined' && Cards._sessionDate) ? Cards._sessionDate(ticker) : session.dateStr)
                    : (ticker.endsWith('.L')
                        ? ((data.last_updated && typeof data.last_updated === 'string' && data.last_updated.length >= 10) ? data.last_updated.slice(0, 10) : session.dateStr)
                        : (session.priorClose?.dateStr || session.dateStr));
                const lastSpark = sparkData.length > 0 ? sparkData[sparkData.length - 1] : null;
                if (snapDate && (!lastSpark || lastSpark.date < snapDate)) {
                    sparkData.push({
                        date: snapDate,
                        open: current.price,
                        high: current.price,
                        low: current.price,
                        close: current.price,
                        volume: current.volume,
                        dollarVolume: current.dollarVolume || (current.price * current.volume),
                        prevClose: lastSpark ? lastSpark.close : prevCloseForCurrent
                    });
                    if (sparkData.length > CONFIG.sparklineDays) {
                        sparkData = sparkData.slice(-CONFIG.sparklineDays);
                    }
                }
            }

            if (hasWarmCache && warmCache.quotes[ticker]) {
                const wq = warmCache.quotes[ticker];
                const wDate = wq.barDate || (session.isMarketActive ? (warmCache.dateStr || session.dateStr) : (session.priorClose?.dateStr || session.dateStr));
                if (wq.price != null && wq.volume != null && wDate) {
                    const lastBar = sparkData.length > 0 ? sparkData[sparkData.length - 1] : null;
                    if (lastBar && lastBar.date === wDate && session.isMarketActive) {
                        lastBar.close = wq.price;
                        lastBar.volume = wq.volume;
                        lastBar.dollarVolume = wq.dollarVolume || (wq.price * wq.volume);
                    } else if (!lastBar || lastBar.date < wDate) {
                        sparkData.push({
                            date: wDate,
                            close: wq.price,
                            volume: wq.volume,
                            dollarVolume: wq.dollarVolume || (wq.price * wq.volume)
                        });
                        if (sparkData.length > CONFIG.sparklineDays) {
                            sparkData = sparkData.slice(-CONFIG.sparklineDays);
                        }
                    }
                }
            }
            const heatmapData = (confirmedHist && confirmedHist.length > 0)
                ? confirmedHist.slice(-CONFIG.heatmapDays).map(mapBar)
                : [];

            // Build metrics object from pre-computed data
            // Alert level uses VCVI when available (vol-adjusted is primary signal)
            const vcviData  = etfData.vcvi  || etfData.cvi || {};
            const maxVcvi = Math.max(...Object.values(vcviData).filter(v => v != null && !isNaN(v)), 0);
            let alertLevel = 'none';
            const tv = CONFIG.thresholds.vcvi;
            if (maxVcvi >= tv.extreme) alertLevel = 'extreme';
            else if (maxVcvi >= tv.critical) alertLevel = 'critical';
            else if (maxVcvi >= tv.high)     alertLevel = 'high';
            else if (maxVcvi >= tv.elevated) alertLevel = 'elevated';

            // Count MWCA windows
            const mwcaThreshold = CONFIG.thresholds.mwca_threshold;
            let mwcaCount = 0;
            for (const w of CONFIG.windows.percentile) {
                const key = `${w}d`;
                if (etfData.vol_percentile && etfData.vol_percentile[key] >= mwcaThreshold) mwcaCount++;
            }

            // Pipeline `signals` are no longer rendered: Active Alerts is computed by alert-engine.js.

            // Normalise volatility block (pipeline uses snake_case)
            const vol = etfData.volatility || {};

            // Compute vol series / percentiles from stored history if not in pipeline JSON
            const histCloses = (etfData.history || []).map(h => h.close ?? h[1]).filter(v => v != null);
            const computedHvSeries21   = histCloses.length >= 22 ? Metrics.computeHVSeries(histCloses, 21, histCloses.length) : [];
            const computedHvPercentiles = histCloses.length >= 6 ? {
                '5d':  Metrics.computeHVPercentile(histCloses, 5),
                '21d': Metrics.computeHVPercentile(histCloses, 21),
                '63d': Metrics.computeHVPercentile(histCloses, 63),
                '252d': Metrics.computeHVPercentile(histCloses, 252),
            } : {};

            // Merge pipeline hv with computed 5d (pipeline only has 10d/21d/63d/252d)
            const hvBase = vol.hv || {};
            const hv5d   = histCloses.length >= 6 ? Metrics.computeHV(histCloses, 5) : null;
            const mergedHv = { '5d': hv5d, ...hvBase };

            const volatility = {
                hv:              mergedHv,
                hvPercentiles:   vol.hv_percentiles  || vol.hvPercentiles  || computedHvPercentiles,
                hvSeries21:      vol.hv_series21     || vol.hvSeries21     || computedHvSeries21,
                volRegimePct:    vol.vol_regime_pct  != null ? vol.vol_regime_pct  : (vol.volRegimePct    ?? null),
                hvTermStructure: vol.hv_term_structure != null ? vol.hv_term_structure : (vol.hvTermStructure ?? null),
                atr14Pct:        vol.atr14_pct       != null ? vol.atr14_pct       : (vol.atr14Pct        ?? null),
                vov21:           vol.vov21           ?? null,
            };

            // Normalise alert level to also consider sharp_spike
            if (etfData.sharp_spike && alertLevel === 'none') alertLevel = 'elevated';

            const rvol = { ...(etfData.rvol || {}) };
            const zScore = { ...(etfData.z_score || etfData.zScore || {}) };
            const vroc = { ...(etfData.vroc || {}) };
            const volPercentile = { ...(etfData.vol_percentile || etfData.volPercentile || {}) };
            const pricePercentile = { ...(etfData.price_percentile || etfData.pricePercentile || {}) };
            const cvi = { ...(etfData.cvi || {}) };
            const vcvi = { ...(etfData.vcvi || etfData.cvi || {}) };
            const dvRvol = { ...(etfData.dv_rvol || {}) };
            const dvZScore = { ...(etfData.dv_zscore || {}) };
            const dvVroc = { ...(etfData.dv_vroc || {}) };
            const dvPercentile = { ...(etfData.dv_percentile || {}) };
            const dvcvi = { ...(etfData.dvcvi || {}) };
            let vps = etfData.vps || 0;
            let dvVps = etfData.dv_vps ?? null;
            let mwca = etfData.mwca || false;
            let decayBlock = etfData.decay ? { ...etfData.decay } : null;
            let sharpSpike = etfData.sharp_spike || false;

            // Ensure DVCVI has volatility regime scaling applied across all windows
            if (typeof Metrics !== 'undefined' && volatility.volRegimePct != null) {
                for (const w of CONFIG.windows.percentile) {
                    const key = `${w}d`;
                    if (dvPercentile[key] != null && pricePercentile[key] != null) {
                        const rawDvCvi = Metrics.computeCVI(dvPercentile[key], pricePercentile[key]);
                        dvcvi[key] = Metrics.computeVCVI(rawDvCvi, volatility.volRegimePct);
                    }
                }
            }

            // Recompute decay-adjusted 21d VCVI using correct exp(-dailyDecay * age) over 21d window
            const annualDecay = (typeof CONFIG !== 'undefined' && CONFIG.etfDecayRates && CONFIG.etfDecayRates[ticker] != null)
                ? CONFIG.etfDecayRates[ticker]
                : (decayBlock?.annual_rate || 0.35);
            if (typeof Metrics !== 'undefined' && typeof Metrics.computeDecayAdjustedVCVI21 === 'function' && histCloses.length >= 21) {
                const decayCalc = Metrics.computeDecayAdjustedVCVI21(histCloses, volPercentile['21d'], volatility.volRegimePct, annualDecay, 21);
                if (decayCalc) {
                    decayBlock = {
                        annual_rate: annualDecay,
                        adj_price_pct: decayCalc.adjPricePct,
                        adj_vcvi_21d: decayCalc.adjVcvi21,
                        correction_active: annualDecay > 0
                    };
                }
            }

            // If warm cached volume exists OR current snapshot is a newer session than hist[-1],
            // perform full incremental recalculation so all card metrics match current price & volume
            if ((hasWarmCache && warmCache.quotes[ticker]) || isSnapshotNewerSession || isTodayIncomplete) {
                // Compare today's partial bar (if the pipeline stored one) with full days only.
                const baseHist = isTodayIncomplete ? confirmedHist : hist;
                if (isTodayIncomplete && current.volumeDate == null) {
                    current.volumeDate = lastBarDate;
                    current.volumeAt = data.last_updated ? Date.parse(data.last_updated) : null;
                }
                const liveVol = (typeof Cards !== 'undefined' && Cards.projectVolume) ? Cards.projectVolume(ticker, current.volume, current.volumeDate, current.volumeAt) : current.volume;
                const liveDVol = (typeof Cards !== 'undefined' && Cards.projectVolume) ? Cards.projectVolume(ticker, current.dollarVolume, current.volumeDate, current.volumeAt) : current.dollarVolume;
                const livePrice = current.price;
                if (baseHist.length >= 21 && typeof Metrics !== 'undefined') {
                    const prevVols = baseHist.map(h => (h.volume != null ? h.volume : h[2])).filter(v => v != null && v > 0);
                    if (liveVol != null && liveVol > 0 && prevVols.length >= 21) {
                        const lookback21 = prevVols.slice(-21);
                        const mean21 = Metrics.mean(lookback21);
                        const std21 = Metrics.std(lookback21);
                        if (mean21 > 0) rvol['21d'] = liveVol / mean21;
                        if (std21 > 0) zScore['21d'] = (liveVol - mean21) / std21;
                        if (prevVols.length >= 10 && prevVols[prevVols.length - 10] > 0) {
                            vroc['10d'] = ((liveVol - prevVols[prevVols.length - 10]) / prevVols[prevVols.length - 10]) * 100;
                        }
                        const windows = [5, 10, 21, 63, 126, 252];
                        mwcaCount = 0;
                        for (const w of windows) {
                            const pct = Metrics.percentileRank(liveVol, prevVols.slice(-w));
                            volPercentile[`${w}d`] = pct;
                            if (pct >= mwcaThreshold) mwcaCount++;
                        }
                        mwca = (mwcaCount === windows.length);
                    }

                    const prevDVols = baseHist.map(h => {
                        const cl = h.close != null ? h.close : h[1];
                        const vo = h.volume != null ? h.volume : h[2];
                        return (cl != null && vo != null) ? cl * vo : null;
                    }).filter(v => v != null && v > 0);
                    if (liveDVol != null && liveDVol > 0 && prevDVols.length >= 21) {
                        const lookbackDv21 = prevDVols.slice(-21);
                        const meanDv21 = Metrics.mean(lookbackDv21);
                        const stdDv21 = Metrics.std(lookbackDv21);
                        if (meanDv21 > 0) dvRvol['21d'] = liveDVol / meanDv21;
                        if (stdDv21 > 0) dvZScore['21d'] = (liveDVol - meanDv21) / stdDv21;
                        if (prevDVols.length >= 10 && prevDVols[prevDVols.length - 10] > 0) {
                            dvVroc['10d'] = ((liveDVol - prevDVols[prevDVols.length - 10]) / prevDVols[prevDVols.length - 10]) * 100;
                        }
                        const windows = [5, 10, 21, 63, 126, 252];
                        for (const w of windows) {
                            dvPercentile[`${w}d`] = Metrics.percentileRank(liveDVol, prevDVols.slice(-w));
                        }
                    }

                    const prevCloses = baseHist.map(h => (h.close != null ? h.close : h[1])).filter(v => v != null && v > 0);
                    if (livePrice != null && livePrice > 0 && prevCloses.length >= 21) {
                        const windows = [5, 10, 21, 63, 126, 252];
                        for (const w of windows) {
                            const key = `${w}d`;
                            const pPct = Metrics.percentileRank(livePrice, prevCloses.slice(-w));
                            pricePercentile[key] = pPct;
                            if (volPercentile[key] != null) {
                                cvi[key] = Metrics.computeCVI(volPercentile[key], pPct);
                                vcvi[key] = Metrics.computeVCVI(cvi[key], volatility.volRegimePct);
                            }
                            if (dvPercentile[key] != null) {
                                const rawDvCvi = Metrics.computeCVI(dvPercentile[key], pPct);
                                dvcvi[key] = Metrics.computeVCVI(rawDvCvi, volatility.volRegimePct);
                            }
                        }

                        if (typeof Metrics.computeDecayAdjustedVCVI21 === 'function') {
                            const closesWithLive = [...prevCloses.slice(-20), livePrice];
                            const decayCalc = Metrics.computeDecayAdjustedVCVI21(closesWithLive, volPercentile['21d'], volatility.volRegimePct, annualDecay, 21);
                            if (decayCalc) {
                                decayBlock = {
                                    annual_rate: annualDecay,
                                    adj_price_pct: decayCalc.adjPricePct,
                                    adj_vcvi_21d: decayCalc.adjVcvi21,
                                    correction_active: annualDecay > 0
                                };
                            }
                        }

                        const vw = CONFIG.vpsWeights || { rvol: 0.25, zScore: 0.20, percentile: 0.25, vroc: 0.10, volRegime: 0.20 };
                        const invVolReg = volatility.volRegimePct != null ? (100 - volatility.volRegimePct) : 50;
                        if (rvol['21d'] != null) {
                            const rvolNorm = Math.min(100, Math.max(0, (Math.log2(Math.max(0.5, rvol['21d'])) + 1) * 33.3));
                            const zNorm = zScore['21d'] != null ? Math.min(100, Math.max(0, (zScore['21d'] + 2) * 12.5)) : 0;
                            const pctNorm = volPercentile['21d'] != null ? volPercentile['21d'] : 0;
                            const vrocNorm = vroc['10d'] != null ? Math.min(100, Math.max(0, (vroc['10d'] + 100) / 5)) : 0;
                            vps = vw.rvol * rvolNorm + vw.zScore * zNorm + vw.percentile * pctNorm + vw.vroc * vrocNorm + vw.volRegime * invVolReg;
                        }
                        if (dvRvol['21d'] != null) {
                            const dvRvolNorm = Math.min(100, Math.max(0, (Math.log2(Math.max(0.5, dvRvol['21d'])) + 1) * 33.3));
                            const dvZNorm = dvZScore['21d'] != null ? Math.min(100, Math.max(0, (dvZScore['21d'] + 2) * 12.5)) : 0;
                            const dvPctNorm = dvPercentile['21d'] != null ? dvPercentile['21d'] : 0;
                            const dvVrocNorm = dvVroc['10d'] != null ? Math.min(100, Math.max(0, (dvVroc['10d'] + 100) / 5)) : 0;
                            dvVps = vw.rvol * dvRvolNorm + vw.zScore * dvZNorm + vw.percentile * dvPctNorm + vw.vroc * dvVrocNorm + vw.volRegime * invVolReg;
                        }
                    }
                }
            }

            // Compute Upgraded VDDS* and Notional Dollar RVOL (drvol) from bar history
            let vddsVal = etfData.vdds ?? null;
            let drvolVal = dvRvol['21d'] ?? null;
            let latestVddsRecord = null;
            if (typeof Metrics !== 'undefined' && typeof Metrics.computeUpgradedVDDS === 'function' && hist.length > 0) {
                const effectiveHist = isSnapshotNewerSession && current.price != null
                    ? [...hist, {
                        date: sparkData[sparkData.length - 1]?.date || session.dateStr,
                        open: current.price,
                        high: current.price,
                        low: current.price,
                        close: current.price,
                        volume: current.volume || 0
                    }]
                    : hist;
                const upgradedVddsSeries = Metrics.computeUpgradedVDDS(effectiveHist);
                if (upgradedVddsSeries && upgradedVddsSeries.length > 0) {
                    latestVddsRecord = upgradedVddsSeries[upgradedVddsSeries.length - 1];
                    vddsVal = latestVddsRecord.vddsStar;
                    drvolVal = latestVddsRecord.drvol;
                }
            }

            // Re-evaluate card alertLevel using active displayed windows & volume participation gate
            if (typeof Metrics !== 'undefined' && typeof Metrics.computeCardAlertLevel === 'function') {
                alertLevel = Metrics.computeCardAlertLevel(vcvi, mwca, sharpSpike, rvol['21d'], volPercentile);
            }

            this.allMetrics[ticker] = {
                ticker: ticker,
                current: current,
                rvol: rvol,
                zScore: zScore,
                vroc: vroc,
                volPercentile: volPercentile,
                pricePercentile: pricePercentile,
                cvi:  cvi,
                vcvi: vcvi,
                volatility,
                decay:             decayBlock,                      // Feature 6
                seasonality:       etfData.seasonality       || null,   // Feature 3
                sharpSpike:        sharpSpike,                      // Feature 1
                fastSignal:        etfData.fast_signal       || null,   // Feature 1
                vps: vps,
                mwca: mwca,
                mwcaCount: mwcaCount,
                priceMAs: (etfData.moving_averages || {}).price || etfData.priceMAs || {},
                volumeMAs: (etfData.moving_averages || {}).volume || etfData.volumeMAs || {},
                rollingCorr: etfData.rolling_correlation != null ? etfData.rolling_correlation : (etfData.rollingCorr || null),
                // Dollar Volume Metrics
                dvRvol:      dvRvol,
                dvZScore:    dvZScore,
                dvPercentile: dvPercentile,
                dvVroc:      dvVroc,
                dvcvi:       dvcvi,
                dvVps:       dvVps,
                vdds:        vddsVal,
                drvol:       drvolVal,
                vddsRecord:  latestVddsRecord,
                alertLevel: alertLevel,
                sparkData: sparkData,
                heatmapData: heatmapData,
                history: hist,
                historyLength: (etfData.history || []).length
            };
        }

        this.ngPriceContext = data.ng_price_context || null;   // Feature 2
        this.sideConvergence = data.side_convergence || null;
        // Always compute market status from current wall-clock time so the
        // label is correct even when the pre-computed JSON is stale.
        this.updateMarketStatus(this.getMarketStatusNow());
        this.computeAllGlobalPercentiles();
        this.render();
        if (typeof TailRiskDrawer !== 'undefined' && typeof TailRiskDrawer.seedFromPrecomputed === 'function') {
            TailRiskDrawer.seedFromPrecomputed(this.allMetrics);
        }
        this.updateTimestamp(data.last_updated, isManual);
    },

    render() {
        // Section A: Long side cards
        Cards.renderAllCards(this.allMetrics, document.getElementById('long-cards'), 'long');

        // Section B: Short side cards
        Cards.renderAllCards(this.allMetrics, document.getElementById('short-cards'), 'short');

        // Section C: Signal Command Center
        Signals.renderAll(this.allMetrics, this.sideConvergence || null, this.ngPriceContext || null);

        // Price-Volume Studies panel (classic volume indicators)
        if (typeof VolumeStudies !== 'undefined') VolumeStudies.render();

        // Volume Profile panel (volume at price)
        if (typeof VolumeProfile !== 'undefined') VolumeProfile.render();
    },

    // Surgical live-quote update: refreshes only price/change/volume fields in the
    // cards (called on every overlay tick) instead of re-rendering every panel.
    updateLiveCards() {
        const longEl = document.getElementById('long-cards');
        const shortEl = document.getElementById('short-cards');
        if (longEl && shortEl && typeof Cards !== 'undefined' && Cards.updateLive) {
            Cards.updateLive(this.allMetrics, [longEl, shortEl]);
            if (typeof Signals !== 'undefined') {
                if (typeof Signals.renderConvergenceGauges === 'function') {
                    Signals.renderConvergenceGauges(this.allMetrics);
                }
                if (typeof Signals.renderVddsBar === 'function') {
                    Signals.renderVddsBar(this.allMetrics, this.vddsMode || 'vol');
                }
            }
        } else {
            this.render();
        }
        if (typeof TailRiskDrawer !== 'undefined' && TailRiskDrawer.state && TailRiskDrawer.state.isOpen) {
            const activeTicker = TailRiskDrawer.state.ticker;
            const m = this.allMetrics ? this.allMetrics[activeTicker] : null;
            if (m && m.current) {
                const c = m.current;
                const prevClose = c.prevClose || (c.price && c.changePct != null ? (c.price / (1 + c.changePct / 100)) : c.price);
                TailRiskDrawer.updateLive(activeTicker, c.price, prevClose);
            }
        }
    },

    renderHeatCalendarOnly() {
        const percentiles = this.heatPercentilesFor(this.heatMode, this.heatSide);
        Signals.renderHeatCalendar(this.allMetrics, this.heatOffset, this.heatMode, this.heatSide, this.heatSpotlightMode, this.heatPeaksThreshold, percentiles, this.heatDays, this.heatDdOverlay);
    },

    // Heat-map ranks for one view (mode x filter), built the first time that view is shown and
    // cached until the data changes. Ranking all 18 views up front cost ~0.8 s on desktop.
    heatPercentilesFor(mode, side) {
        if (!this.heatGlobalPercentiles[mode]) this.heatGlobalPercentiles[mode] = {};
        const bucket = this.heatGlobalPercentiles[mode];
        if (!bucket[side]) bucket[side] = Signals.computeHeatGlobalPercentiles(this.allMetrics, mode, side);
        return bucket[side];
    },

    computeAllGlobalPercentiles() {
        this.heatGlobalPercentiles = { share: {}, dollar: {} };
        this.heatPercentilesFor(this.heatMode || 'share', this.heatSide || 'all');
    },

    // NYSE holidays (observed full closures) for 2025, 2026, 2027 (YYYY-MM-DD in ET)
    nyseHolidays: new Set([
        // 2025
        '2025-01-01', '2025-01-20', '2025-02-17', '2025-04-18', '2025-05-26',
        '2025-06-19', '2025-07-04', '2025-09-01', '2025-11-27', '2025-12-25',
        // 2026
        '2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25',
        '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25',
        // 2027
        '2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31',
        '2027-06-18', '2027-07-05', '2027-09-06', '2027-11-25', '2027-12-24'
    ]),

    // Extract ET components from date using Intl.DateTimeFormat
    _getETParts(d) {
        const formatter = new Intl.DateTimeFormat('en-US', {
            timeZone: 'America/New_York',
            weekday: 'short',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hourCycle: 'h23'
        });
        const parts = Object.fromEntries(formatter.formatToParts(d).map(p => [p.type, p.value]));
        return {
            weekday: parts.weekday,
            year: parts.year,
            month: parts.month,
            day: parts.day,
            hour: parseInt(parts.hour, 10),
            minute: parseInt(parts.minute, 10),
            second: parseInt(parts.second, 10),
            dateStr: `${parts.year}-${parts.month}-${parts.day}`
        };
    },

    _addCalendarDays(dateStr, delta) {
        const [y, m, d] = dateStr.split('-').map(Number);
        return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10);
    },

    _weekdayOfDateStr(dateStr) {
        const [y, m, d] = dateStr.split('-').map(Number);
        const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        return days[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
    },

    // Walks backwards to find the most recent completed regular trading day (16:00 ET close).
    getPriorTradingDay(date) {
        const d = date ? (date instanceof Date ? date : new Date(date)) : new Date();
        const et = this._getETParts(d);
        const etMinutes = et.hour * 60 + et.minute;
        const startOffset = (etMinutes >= 960 && et.weekday !== 'Sat' && et.weekday !== 'Sun' && !this.nyseHolidays.has(et.dateStr)) ? 0 : -1;
        for (let i = 0; i < 10; i++) {
            const candidate = this._addCalendarDays(et.dateStr, startOffset - i);
            const wd = this._weekdayOfDateStr(candidate);
            if (wd !== 'Sat' && wd !== 'Sun' && !this.nyseHolidays.has(candidate)) {
                const [cy, cm, cd] = candidate.split('-').map(Number);
                const middayUtc = new Date(Date.UTC(cy, cm - 1, cd, 17, 0, 0));
                const monthDayFmt = new Intl.DateTimeFormat('en-US', {
                    timeZone: 'America/New_York',
                    month: 'short',
                    day: 'numeric'
                });
                return {
                    dateStr: candidate,
                    weekday: wd,
                    label: monthDayFmt.format(middayUtc)
                };
            }
        }
        return null;
    },

    // Returns comprehensive NYSE / NYSE Arca 23/5 session metadata based on Eastern Time (ET).
    // Automatically handles US DST transitions via Intl.DateTimeFormat.
    getMarketSessionInfo(date) {
        const d = date ? (date instanceof Date ? date : new Date(date)) : new Date();
        const et = this._getETParts(d);
        const { weekday, year, month, day, hour, minute, second, dateStr } = et;
        const etMinutes = hour * 60 + minute;

        // 12-hour formatted ET time string (e.g. '03:10:01 PM ET')
        const timeFmt = new Intl.DateTimeFormat('en-US', {
            timeZone: 'America/New_York',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: true
        });
        const etTimeStr = timeFmt.format(d) + ' ET';

        // Under NYSE Arca 23/5 trading, trades from 21:00–24:00 ET (Sun–Thu) carry the next day's trade date.
        // Daily 1h pause is 20:00–21:00 ET (Mon–Thu); weekend closed runs Fri 20:00 ET through Sun 21:00 ET.
        const isAfter21 = etMinutes >= 1260;
        const isPauseHour = etMinutes >= 1200 && etMinutes < 1260;
        const tradeDateStr = isAfter21 ? this._addCalendarDays(dateStr, 1) : dateStr;
        const tradeWeekday = isAfter21 ? this._weekdayOfDateStr(tradeDateStr) : weekday;

        const isTradeWeekend = (tradeWeekday === 'Sat' || tradeWeekday === 'Sun') || (weekday === 'Fri' && etMinutes >= 1200);
        const isTradeHoliday = this.nyseHolidays.has(tradeDateStr);

        let status = 'closed';
        let isMarketActive = false;
        let label = 'MARKET CLOSED';

        if (isTradeWeekend) {
            status = 'weekend';
            isMarketActive = false;
            label = 'WEEKEND';
        } else if (isTradeHoliday) {
            status = 'holiday';
            isMarketActive = false;
            label = 'HOLIDAY CLOSED';
        } else if (isPauseHour) {
            // 20:00 – 21:00 ET daily maintenance pause (Mon–Thu)
            status = 'closed';
            isMarketActive = false;
            label = 'DAILY PAUSE';
        } else if (isAfter21 || etMinutes < 240) {
            // 21:00 – 04:00 ET (Sun night through Fri 04:00 ET): NYSE Arca 23/5 Overnight Session
            status = 'overnight';
            isMarketActive = false;
            label = '23/5 OVERNIGHT';
        } else if (etMinutes >= 570 && etMinutes < 960) {
            // 09:30 – 16:00 ET
            status = 'open';
            isMarketActive = true;
            label = 'MARKET OPEN';
        } else if (etMinutes >= 240 && etMinutes < 570) {
            // 04:00 – 09:30 ET
            status = 'pre_market';
            isMarketActive = false;
            label = 'PRE-MARKET';
        } else {
            // 16:00 – 20:00 ET
            status = 'after_hours';
            isMarketActive = false;
            label = 'AFTER-HOURS';
        }

        const minutesSinceOpen = isMarketActive ? (etMinutes - 570) : -1;
        const marketOpenTimeMs = isMarketActive ? (d.getTime() - (etMinutes - 570) * 60 * 1000) : null;
        const priorClose = this.getPriorTradingDay(d);

        return {
            status,
            isMarketActive,
            label,
            weekday,
            year,
            month,
            day,
            hour,
            minute,
            second,
            dateStr,
            tradeDateStr,
            etTimeStr,
            minutesSinceOpen,
            marketOpenTimeMs,
            priorClose
        };
    },

    // Returns NYSE session state based on current wall-clock time in ET.
    getMarketStatusNow(date) {
        return this.getMarketSessionInfo(date).status;
    },

    updateMarketStatus(state) {
        const el = document.getElementById('market-status');
        if (!el) return;

        el.className = 'market-status';
        const text = el.querySelector('.status-text');

        switch (state) {
            case 'open':
                el.classList.add('open');
                if (text) text.textContent = 'MARKET OPEN';
                break;
            case 'overnight':
                el.classList.add('overnight');
                if (text) text.textContent = '23/5 OVERNIGHT';
                break;
            case 'pre_market':
                el.classList.add('pre');
                if (text) text.textContent = 'PRE-MARKET';
                break;
            case 'after_hours':
                el.classList.add('pre');
                if (text) text.textContent = 'AFTER-HOURS';
                break;
            case 'weekend':
                el.classList.add('closed');
                if (text) text.textContent = 'WEEKEND';
                break;
            case 'holiday':
                el.classList.add('closed');
                if (text) text.textContent = 'HOLIDAY CLOSED';
                break;
            case 'closed':
            default:
                el.classList.add('closed');
                if (text) text.textContent = 'DAILY PAUSE';
                break;
        }
    },

    updateTimestamp(iso, isManual = false) {
        const el = document.getElementById('last-updated');
        if (!el) return;

        const session = this.getMarketSessionInfo();
        const isMarketActive = session.isMarketActive;

        if (isMarketActive) {
            // Truthful Header State Machine during active market
            if (this.liveOverlayState === 'live') {
                el.textContent = `Prices: LIVE ${this.lastLiveTimeStr || session.etTimeStr}`;
                el.classList.remove('stale');
            } else if (this._hasWarmCache && (!this.lastLiveFetchTime || (Date.now() - this.lastLiveFetchTime) < 600000)) {
                el.textContent = this.liveOverlayState === 'failed'
                    ? `Prices: LIVE ${this._warmCacheTime || session.etTimeStr} (Cached)`
                    : `Prices: LIVE ${this._warmCacheTime || session.etTimeStr} (Cached) \u2022 Updating...`;
                el.classList.remove('stale');
            } else if (this.liveOverlayState === 'failed') {
                el.textContent = this._dataStampTime
                    ? `Sync: ${this._dataStampTime} \u2022 Live relay busy`
                    : 'Data: Prior Close \u2022 Live relay busy';
                el.classList.add('stale');
            } else {
                // Active initial probe (bounded by <=6.5s proxy race)
                el.textContent = 'Prices: Updating live feed...';
                el.classList.remove('stale');
            }
            return;
        }

        // Market is closed, weekend, holiday, overnight, after-hours, or pre-market
        const refreshSuffix = isManual ? ` (Refreshed ${session.etTimeStr})` : '';
        const prior = session.priorClose;
        const dayLabel = (prior && prior.weekday) ? prior.weekday : 'Fri';
        const dateLabel = prior ? prior.label : (session.status === 'holiday' ? session.dateStr : '');

        if (session.status === 'weekend') {
            el.textContent = `Settled Close: ${dayLabel} ${dateLabel}, 16:00 ET${refreshSuffix}`;
        } else if (session.status === 'holiday') {
            el.textContent = `Settled Close: ${dayLabel} ${dateLabel}, 16:00 ET${refreshSuffix}`;
        } else if (session.status === 'overnight') {
            el.textContent = `23/5 Overnight \u2022 Close: ${dayLabel} ${dateLabel}, 16:00 ET${refreshSuffix}`;
        } else if (session.status === 'after_hours') {
            el.textContent = `Session Closed: 16:00 ET${refreshSuffix}`;
        } else if (session.status === 'pre_market') {
            el.textContent = `Pre-Market (Opens 09:30 ET)${refreshSuffix}`;
        } else {
            // Daily 20:00–21:00 ET pause
            el.textContent = `Pause (Opens 21:00 ET) \u2022 Close: ${dayLabel} ${dateLabel}, 16:00 ET${refreshSuffix}`;
        }
        el.classList.remove('stale');
    },

    setLoading(on) {
        const btn = document.getElementById('refresh-btn');
        if (on) btn.classList.add('spinning');
        else btn.classList.remove('spinning');
    },

    showError(msg) {
        console.warn('[MONITOR]', msg);
        // Could show a toast notification here
    },

    startAutoRefresh() {
        const state = this.getMarketStatusNow();
        let interval = 1800000; // 30 min default outside market hours
        if (state === 'open') {
            interval = (CONFIG && CONFIG.refreshInterval) || 60000; // 60 s
        } else if (state === 'overnight') {
            interval = (CONFIG && CONFIG.refreshIntervalOvernight) || (CONFIG && CONFIG.refreshIntervalPrePost) || 300000; // 5 min
        } else if (state === 'pre_market' || state === 'after_hours') {
            interval = (CONFIG && CONFIG.refreshIntervalPrePost) || 300000; // 5 min
        } else {
            interval = (CONFIG && CONFIG.refreshIntervalClosed) || 1800000; // 30 min
        }

        // Re-evaluate on every refresh so the cadence tracks session transitions
        // (open → closed → next open) without a page reload.
        if (this.refreshTimer && this.refreshIntervalMs === interval) return;
        if (this.refreshTimer) clearInterval(this.refreshTimer);
        this.refreshIntervalMs = interval;
        this.refreshTimer = setInterval(() => this.refresh(false), interval);
        console.log(`[MONITOR] Auto-refresh every ${interval / 1000}s (market: ${state})`);
    },

    handleResize() {
        // Redraw charts on resize
        if (this.resizeTimeout) clearTimeout(this.resizeTimeout);
        this.resizeTimeout = setTimeout(() => {
            this.render();
            if (typeof VolumeProfile !== 'undefined') VolumeProfile.render();
        }, 200);
    }
};

// Banner toggle
function toggleBanner() {
    const banner = document.getElementById('hypothesis-banner');
    if (banner) {
        banner.classList.toggle('collapsed');
    }
}

// Boot
window.App = App;
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => App.init());
} else {
    App.init();
}

// ============================================================
// Universal JS Tooltip Singleton
// Uses position:fixed + viewport clamping — never overflows
// panels regardless of parent overflow or layout constraints.
// ============================================================
(function () {
    const tt = document.createElement('div');
    tt.id = 'tt';
    document.body.appendChild(tt);

    let active = null;
    let hideTimer = null;

    function show(el, evt) {
        if (el === active && tt.classList.contains('visible')) return;
        active = el;
        tt.innerHTML = el.getAttribute('data-tooltip');
        
        if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
        
        tt.classList.add('visible');

        // Position after paint so offsetWidth/Height are correct
        requestAnimationFrame(function () {
            const r = el.getBoundingClientRect();
            const tw = tt.offsetWidth;
            const th = tt.offsetHeight;
            const pad = 12;
            const GAP = 10;

            // Preferred Y: above element/cursor
            const anchorTop = (evt && evt.clientY) ? Math.min(r.top, evt.clientY) : r.top;
            const anchorBottom = (evt && evt.clientY) ? Math.max(r.bottom, evt.clientY) : r.bottom;

            let y = anchorTop - th - GAP;
            // If not enough room above viewport, position below
            if (y < pad) {
                y = anchorBottom + GAP;
            }

            // X positioning:
            // If mouse coordinate is present, offset to the right of cursor by 14px so mouse point is never obscured
            let x;
            if (evt && evt.clientX) {
                x = evt.clientX + 14;
                // If it overflows right viewport boundary, flip to left of cursor
                if (x + tw > window.innerWidth - pad) {
                    x = evt.clientX - tw - 14;
                }
            } else {
                x = r.left + r.width / 2 - tw / 2;
            }

            // Viewport clamping
            x = Math.max(pad, Math.min(x, window.innerWidth - tw - pad));
            y = Math.max(pad, Math.min(y, window.innerHeight - th - pad));

            // Safety collision check: if cursor point falls inside tooltip box after clamping,
            // push tooltip away so the mouse pointer and hovered text are never covered
            if (evt && evt.clientX && evt.clientY) {
                const insideX = evt.clientX >= x - 2 && evt.clientX <= x + tw + 2;
                const insideY = evt.clientY >= y - 2 && evt.clientY <= y + th + 2;
                if (insideX && insideY) {
                    if (y >= evt.clientY) {
                        y = Math.min(window.innerHeight - th - pad, evt.clientY + 22);
                    } else {
                        y = Math.max(pad, evt.clientY - th - 22);
                    }
                }
            }

            tt.style.left = Math.round(x) + 'px';
            tt.style.top = Math.round(y) + 'px';
        });
    }

    function hide() {
        hideTimer = setTimeout(() => {
            tt.classList.remove('visible');
            active = null;
        }, 80); // Slight delay for smoother feel
    }

    function hideImmediate() {
        if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
        tt.classList.remove('visible');
        active = null;
    }

    document.addEventListener('mouseover', function (e) {
        const el = e.target.closest('[data-tooltip]');
        if (el) show(el, e);
    });

    document.addEventListener('mouseout', function (e) {
        if (e.target.closest('[data-tooltip]')) {
            hide();
        }
    });

    // Touch: tap to show tooltip, auto-dismiss after 2.5s or on next tap elsewhere
    let touchTimer = null;
    document.addEventListener('touchstart', function (e) {
        const el = e.target.closest('[data-tooltip]');
        clearTimeout(touchTimer);
        if (el) {
            if (active === el) { hideImmediate(); return; }
            show(el);
            touchTimer = setTimeout(hideImmediate, 2500);
        } else {
            hideImmediate();
        }
    }, { passive: true });
}());