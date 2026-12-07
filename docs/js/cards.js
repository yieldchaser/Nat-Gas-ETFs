/* ============================================
   ETF Card Rendering
   ============================================ */

const Cards = {

    formatNumber(n, decimals = 2) {
        if (n == null || isNaN(n)) return '—';
        if (Math.abs(n) >= 1e9) return (n / 1e9).toFixed(1) + 'B';
        if (Math.abs(n) >= 1e6) return (n / 1e6).toFixed(1) + 'M';
        if (Math.abs(n) >= 1e3) return (n / 1e3).toFixed(1) + 'K';
        return n.toFixed(decimals);
    },

    formatPrice(n) {
        if (n == null) return '—';
        if (n >= 10000) return n.toFixed(0);
        if (n >= 100) return n.toFixed(2);
        if (n >= 1) return n.toFixed(2);
        return n.toFixed(4);
    },

    formatPct(n) {
        if (n == null) return '—';
        return n.toFixed(1) + '%';
    },

    formatOrdinal(n) {
        if (n == null || isNaN(n)) return '—';
        const v = Math.round(n);
        const j = v % 10, k = v % 100;
        if (j === 1 && k !== 11) return v + 'st';
        if (j === 2 && k !== 12) return v + 'nd';
        if (j === 3 && k !== 13) return v + 'rd';
        return v + 'th';
    },

    getBenchmark(ticker) {
        const benchmarks = {
            'BOIL': 'Bloomberg Natural Gas Subindex',
            'KOLD': 'Bloomberg Natural Gas Subindex',
            'HNU.TO': 'Solactive Natural Gas Winter MD Rolling Futures Index',
            'HND.TO': 'Solactive Natural Gas Winter MD Rolling Futures Index',
            '3NGL.L': 'NASDAQ Commodity Natural Gas ER Index',
            '3NGS.L': 'NASDAQ Commodity Natural Gas ER Index'
        };
        return benchmarks[ticker] || 'Natural Gas Benchmark';
    },

    getExchangeSession(exchange, ticker, marketState, date) {
        const d = date ? (date instanceof Date ? date : new Date(date)) : new Date();
        let etMinutes = 0;
        let weekday = 'Mon';
        try {
            const fmt = new Intl.DateTimeFormat('en-US', {
                timeZone: 'America/New_York',
                weekday: 'short',
                hour: '2-digit',
                minute: '2-digit',
                hourCycle: 'h23'
            });
            const parts = Object.fromEntries(fmt.formatToParts(d).map(p => [p.type, p.value]));
            weekday = parts.weekday;
            etMinutes = parseInt(parts.hour, 10) * 60 + parseInt(parts.minute, 10);
        } catch (e) {
            const h = (d.getUTCHours() - 5 + 24) % 24;
            etMinutes = h * 60 + d.getUTCMinutes();
            const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
            weekday = days[d.getUTCDay()];
        }

        const isWeekend = (weekday === 'Sat' || weekday === 'Sun');
        const ex = (exchange || '').toUpperCase();
        let isNyseHoliday = false;
        try {
            if (typeof App !== 'undefined' && App.nyseHolidays && App._getETParts) {
                const etDateStr = App._getETParts(d).dateStr;
                isNyseHoliday = App.nyseHolidays.has(etDateStr);
            }
        } catch (_) {}

        if (ex === 'LSE' || (ticker && ticker.endsWith('.L'))) {
            // LSE: 08:00 – 16:30 London = 03:00 – 11:30 ET Monday–Friday
            if (marketState === 'open' || (!isWeekend && etMinutes >= 180 && etMinutes < 690)) {
                return { text: 'LSE OPEN', cls: 'session-open session-lse', tooltip: 'London Stock Exchange is OPEN (08:00 – 16:30 London / 03:00 – 11:30 ET)' };
            }
            return { text: 'SETTLED', cls: 'session-settled', tooltip: 'London Stock Exchange is CLOSED (08:00 – 16:30 London / 03:00 – 11:30 ET)' };
        }

        // TSX & NYSE: 09:30 – 16:00 ET Monday–Friday
        if (marketState === 'open' || (!isWeekend && !isNyseHoliday && etMinutes >= 570 && etMinutes < 960)) {
            return { text: 'LIVE', cls: 'session-open session-live', tooltip: `${ex} regular session is LIVE (09:30 – 16:00 ET)` };
        }
        const extActive = (ex === 'NYSE' || ex === 'PCX') && typeof App !== 'undefined' && App.getMarketSessionInfo
            && ['overnight', 'pre_market', 'after_hours'].includes(App.getMarketSessionInfo(d).status);
        const settledTip = extActive
            ? `${ex} regular session is CLOSED (09:30 – 16:00 ET); 23/5 extended session active`
            : `${ex} regular session is CLOSED (09:30 – 16:00 ET)`;
        return { text: 'SETTLED', cls: 'session-settled', tooltip: settledTip };
    },

    _formatExtendedQuote(c) {
        if (!c || c.extendedPrice == null || !isFinite(c.extendedPrice)) {
            return { visible: false, cls: '', html: '', tooltip: '' };
        }
        const sess = c.extendedSession || 'overnight';
        const tag = sess === 'pre_market' ? 'PRE' : (sess === 'after_hours' ? 'AH' : '23/5');
        const chg = (c.extendedChangePct != null && isFinite(c.extendedChangePct)) ? c.extendedChangePct : null;
        const cls = chg != null ? (chg >= 0 ? 'positive' : 'negative') : '';
        const chgStr = chg != null ? ` <span class="ext-chg">(${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%)</span>` : '';
        const sessName = sess === 'pre_market' ? 'Pre-Market (04:00 – 09:30 ET)'
            : sess === 'after_hours' ? 'After-Hours (16:00 – 20:00 ET)'
            : 'NYSE Arca 23/5 Overnight (21:00 – 04:00 ET)';
        return {
            visible: true,
            cls,
            html: `<span class="ext-tag">${tag}</span>$${this.formatPrice(c.extendedPrice)}${chgStr}`,
            tooltip: `${sessName}: live extended quote vs last regular 16:00 ET close. Volume & statistical baselines remain regular-session settled.`
        };
    },

    renderCard(ticker, metrics, config) {
        if (!metrics) {
            return `
                <div class="etf-card">
                    <div class="card-header">
                        <div class="card-ticker-group">
                            <span class="card-ticker">${ticker}</span>
                        </div>
                        <span class="text-muted" style="font-size:0.7rem">No data available</span>
                    </div>
                </div>`;
        }

        const c = metrics.current;
        const changeClass = c.changePct >= 0 ? 'positive' : 'negative';
        const changeSign = c.changePct >= 0 ? '+' : '';
        const alertClass = metrics.alertLevel !== 'none' ? `alert-${metrics.alertLevel}` : '';

        // Percentile bars across all 6 lookback windows
        const percentileWindows = ['5d', '10d', '21d', '63d', '126d', '252d'];
        const pctTips = {
            '5d': 'Volume percentile vs 5-day history — short-term event context',
            '10d': 'Volume percentile vs 10-day history — short-term context',
            '21d': 'Volume percentile vs 21-day history — monthly context',
            '63d': 'Volume percentile vs 63-day history — quarterly context',
            '126d': 'Volume percentile vs 126-day history — semi-annual context',
            '252d': 'Volume percentile vs 252-day history — full-year context'
        };
        const pctBarsHtml = percentileWindows.map(w => {
            const val = metrics.volPercentile[w];
            const pctClass = Metrics.getPercentileClass(val);
            const width = val != null ? Math.max(2, val) : 0;
            return `
                <div class="percentile-row ${pctClass}" data-window="${w}">
                    <span class="percentile-label" data-tooltip="${pctTips[w]}">${w}</span>
                    <div class="percentile-bar-bg">
                        <div class="percentile-bar-fill" style="width:${width}%"></div>
                    </div>
                    <span class="percentile-value">${val != null ? this.formatOrdinal(val) : '—'}</span>
                </div>`;
        }).join('');

        // VCVI values (primary — vol-adjusted capitulation index)
        const decay = metrics.decay || {};

        const spikeHtml = metrics.sharpSpike
            ? `<span class="spike-badge" data-tooltip="SHARP SPIKE: 5d VCVI + move > 2×ATR. ${metrics.fastSignal === 'weather_top_candidate' ? 'Weather Top Candidate — GAS may have peaked.' : 'Weather Bottom Candidate — GAS may have bottomed.'}">SPIKE</span>`
            : '';

        const vcviEntries = ['5d', '21d', '63d'].map(w => {
            const val = (metrics.vcvi || {})[w];
            const color = val != null ? Metrics.getValueColor(val, CONFIG.thresholds.vcvi) : 'rgba(255, 255, 255, 0.85)';
            let decayNote = '';
            let extraTip = '';
            if (w === '21d' && decay.correction_active && decay.adj_vcvi_21d != null) {
                const rawRounded = val != null ? Math.round(val) : 0;
                const adjRounded = Math.round(decay.adj_vcvi_21d);
                const diff = adjRounded - rawRounded;
                const diffStr = diff >= 0 ? `+${diff}` : `${diff}`;
                extraTip = ` Decay-adjusted VCVI-21d (~${((decay.annual_rate || 0.35) * 100).toFixed(0)}%/yr drift removed): ${adjRounded} (${diffStr} vs raw).`;
                if (Math.abs(diff) >= 1) {
                    const adjColor = Metrics.getValueColor(decay.adj_vcvi_21d, CONFIG.thresholds.vcvi);
                    decayNote = ` <span class="vcvi-decay-note" style="color:${adjColor};font-size:0.65rem" data-tooltip="Decay-corrected VCVI-21d: removes ETF price drift due to daily rebalancing decay (~${((decay.annual_rate || 0.35)*100).toFixed(0)}%/yr). Raw: ${val!=null?val.toFixed(0):'—'}, Adj: ${decay.adj_vcvi_21d.toFixed(0)} (${diffStr})">†${decay.adj_vcvi_21d.toFixed(0)}</span>`;
                }
            }
            return `
                <div class="indicator-block">
                    <span class="indicator-label" data-live="vcvi-label-${w}" data-tooltip="Vol-Adjusted Capitulation Index (${w}). ${w==='5d'?'FAST window — weather event detection. Threshold: 45.':'Quiet regimes ×1.5, turbulent ×0.5.'} Scale 0–100.${extraTip}">VCVI-${w}</span>
                    <span class="indicator-value" data-live="vcvi-${w}" style="color:${color}">${val != null ? val.toFixed(0) : '—'}${decayNote}</span>
                </div>`;
        }).join('');

        // Build Volatility Panel
        const vol = metrics.volatility || {};
        const volRegimePct    = vol.volRegimePct    ?? null;
        const hvTermStructure = vol.hvTermStructure ?? null;
        const atr14Pct        = vol.atr14Pct        ?? null;
        const vov21           = vol.vov21           ?? null;
        const hv              = vol.hv              || {};

        const regimeInfo = Metrics.getVolRegimeLabel(volRegimePct);
        const tsInfo     = Metrics.getTermStructureLabel(hvTermStructure);

        // HV bars — show HV10d, HV21d, HV63d; bar fill capped at 300% HV as max width
        const HV_BAR_MAX = 300; // 300% annualized HV = 100% bar width
        const hvBarRows = ['10d', '21d', '63d'].map(w => {
            const v = hv[w];
            const fill = v != null ? Math.min(100, (v / HV_BAR_MAX) * 100) : 0;
            // Colour by regime percentile, not by absolute level (since leveraged ETFs are always "high")
            const barClass = volRegimePct == null ? 'hv-bar-quiet'
                : volRegimePct >= 80 ? 'hv-bar-extreme'
                : volRegimePct >= 60 ? 'hv-bar-high'
                : volRegimePct >= 30 ? 'hv-bar-normal'
                : 'hv-bar-low';
            return `
                <div class="hv-row">
                    <span class="hv-label" data-tooltip="${w === '10d' ? 'HV-10d: 10-day realized vol (annualized %). Most sensitive to recent moves.' : w === '21d' ? 'HV-21d: 21-day realized vol (annualized %). Used for vol regime classification.' : 'HV-63d: 63-day (quarterly) realized vol. Medium-term volatility trend.'}" data-tt-pos="right">HV-${w}</span>
                    <div class="hv-bar-bg">
                        <div class="hv-bar-fill ${barClass}" style="width:${fill}%"></div>
                    </div>
                    <span class="hv-value">${v != null ? v.toFixed(0) + '%' : '—'}</span>
                </div>`;
        }).join('');

        // VoV colour
        const vovColor = vov21 == null ? 'rgba(255, 255, 255, 0.85)'
            : vov21 >= CONFIG.thresholds.vov.extreme  ? 'var(--purple)'
            : vov21 >= CONFIG.thresholds.vov.critical ? 'var(--red)'
            : vov21 >= CONFIG.thresholds.vov.high     ? 'var(--orange)'
            : vov21 >= CONFIG.thresholds.vov.elevated ? 'var(--yellow)'
            : 'var(--blue)';

        const volatilityPanelHtml = `
            <div class="card-volatility">
                <div class="vol-panel-header">
                    <span class="vol-panel-title">VOLATILITY</span>
                    <span class="vol-regime-badge ${regimeInfo.cls}" data-tooltip="Vol Regime Percentile — where today's HV21 sits within its own 252-day history. 0th = historically quiet (signals stronger). 100th = historically extreme (signals discounted). Current: ${volRegimePct != null ? this.formatOrdinal(volRegimePct) + ' pct' : '—'}">${regimeInfo.label}${volRegimePct != null ? ' ' + this.formatOrdinal(volRegimePct) : ''}</span>
                </div>
                <div class="hv-bars">${hvBarRows}</div>
                <div class="vol-panel-row">
                    <div class="vol-stat">
                        <span class="vol-stat-label" data-tooltip="Average True Range (14-day) as % of current price — the expected daily trading range. Today's ATR: ${atr14Pct != null ? atr14Pct.toFixed(1) + '% of price' : '—'}. Use to judge if today's move is anomalous.">ATR-14</span>
                        <span class="vol-stat-value">${atr14Pct != null ? atr14Pct.toFixed(1) + '%' : '—'}</span>
                    </div>
                    <div class="vol-stat">
                        <span class="vol-stat-label" data-tooltip="HV Term Structure — ratio of HV10 ÷ HV63. Below 0.65: short-term vol calming (storm passed). Above 1.35: short-term vol surging (storm building). Current: ${hvTermStructure != null ? hvTermStructure.toFixed(2) + 'x' : '—'}">TERM STR</span>
                        <span class="vol-stat-value ${tsInfo.cls}">${tsInfo.arrow} ${tsInfo.label}</span>
                    </div>
                    <div class="vol-stat">
                        <span class="vol-stat-label" data-tooltip="Vol-of-Vol (21d) — std dev of the 10d HV series over 21 days, in percentage points. Measures regime instability: how much the short-term realized vol is itself fluctuating. High VoV = unstable regime, potential for sudden vol spike.">VoV-21</span>
                        <span class="vol-stat-value" style="color:${vovColor}">${vov21 != null ? vov21.toFixed(0) + 'pp' : '—'}</span>
                    </div>
                </div>
            </div>`;

        // VPS
        const vpsColor = Metrics.getValueColor(metrics.vps, CONFIG.thresholds.vps);

        // MWCA
        const mwcaHtml = metrics.mwca
            ? '<span class="mwca-badge active" data-live="mwca">MWCA ACTIVE</span>'
            : `<span class="mwca-badge inactive" data-live="mwca">${metrics.mwcaCount}/${CONFIG.windows.percentile.length}</span>`;

        // Dollar mode metrics
        const dv = metrics.dvRvol || {};
        const dvZ = metrics.dvZScore || {};
        const dvP = metrics.dvPercentile || {};
        const dvVr = metrics.dvVroc || {};
        const dvcvi = metrics.dvcvi || {};
        const dvVps = metrics.dvVps;
        const vdds = metrics.vdds;

        // DV-RVOL-21d colour
        const dvRvol21Color = Metrics.getValueColor(dv['21d'], CONFIG.thresholds.rvol);
        const dvZ21Color = Metrics.getValueColor(dvZ['21d'], CONFIG.thresholds.zScore);

        // DV percentile bars
        const dvPctBarsHtml = percentileWindows.map(w => {
            const val = dvP[w];
            const pctClass = Metrics.getPercentileClass(val);
            const width = val != null ? Math.max(2, val) : 0;
            return `
                <div class="percentile-row ${pctClass}" data-window="${w}">
                    <span class="percentile-label" data-tooltip="Dollar Volume percentile vs ${w} history — split-agnostic value flow">$${w}</span>
                    <div class="percentile-bar-bg">
                        <div class="percentile-bar-fill" style="width:${width}%"></div>
                    </div>
                    <span class="percentile-value">${val != null ? this.formatOrdinal(val) : '—'}</span>
                </div>`;
        }).join('');

        // DVCVI entries
        const dvcviEntries = ['5d', '21d', '63d'].map(w => {
            const val = dvcvi[w];
            const color = val != null ? Metrics.getValueColor(val, CONFIG.thresholds.vcvi) : 'rgba(255, 255, 255, 0.85)';
            return `
                <div class="indicator-block">
                    <span class="indicator-label" data-tooltip="Dollar-Volume Capitulation Index (${w}). Same formula as VCVI (including vol-regime scaling) but uses dollar volume percentile — doubly penalised when price is low (cheap shares AND low dollar value). Stronger capitulation signal.">DVCVI-${w}</span>
                    <span class="indicator-value" data-live="dvcvi-${w}" style="color:${color}">${val != null ? val.toFixed(0) : '—'}</span>
                </div>`;
        }).join('');

        // Upgraded VDDS colour — < 0.97 = capitulation, > 1.03 = momentum/accumulation
        const vddsColor = vdds == null ? 'rgba(255, 255, 255, 0.85)'
            : vdds < 0.78 ? '#10b981'
            : vdds < 0.97 ? '#06b6d4'
            : vdds <= 1.03 ? 'rgba(255, 255, 255, 0.85)'
            : vdds <= 1.25 ? '#f97316'
            : '#ef4444';
        const vddsTip = `VDDS — Volume-Dollar Divergence Score: Upgraded split-invariant flow divergence kernel. Centered at 1.00x Balanced. <0.97x: capitulation/selling pressure under volume. >1.03x: institutional accumulation/buying momentum under volume. Current: ${vdds != null ? vdds.toFixed(2) + 'x' : '—'}`;
        const dvVpsColor = Metrics.getValueColor(dvVps, CONFIG.thresholds.vps);

        const safeTicker = ticker.replace(/\./g, '-');
        const sideLabel = (config.side === 'long') ? 'Long' : 'Short';
        const decayRate = (CONFIG.etfDecayRates && CONFIG.etfDecayRates[ticker] != null) ? CONFIG.etfDecayRates[ticker] : (decay.annual_rate || 0.35);
        const decayPct = Math.round(decayRate * 100);
        const metaTooltip = `${config.exchange || 'NYSE'} · ${config.leverage || '2x'} ${sideLabel} — Annual rebalancing decay rate: ~${decayPct}%/yr`;
        const metaBadge = `<span class="card-pill-meta" data-tooltip="${metaTooltip}">${config.exchange || 'NYSE'} · ${config.leverage || '2x'} ${sideLabel}</span>`;
        const session = this.getExchangeSession(config.exchange, ticker, c.marketState);
        const benchmark = this.getBenchmark(ticker);
        const nameTooltip = `${config.name} — ${config.leverage || '2x'} ${sideLabel} · ${config.exchange || 'NYSE'} (Benchmark: ${benchmark})`;

        return `
            <div class="etf-card ${alertClass}" data-ticker="${ticker}" data-mode="share">
                <div class="card-header">
                    <div class="card-ticker-group">
                        <div class="card-ticker-row">
                            <span class="card-ticker">${ticker}</span>
                            ${metaBadge}
                            <span class="session-badge ${session.cls}" data-live="session" data-tooltip="${session.tooltip}">${session.text}</span>
                            ${spikeHtml}
                        </div>
                        <span class="card-name" data-tooltip="${nameTooltip}">${config.name}</span>
                    </div>
                    <div class="card-header-right">
                        <div class="card-header-actions">
                            <button class="card-study-btn" data-tooltip="Open full Price-Volume Study for ${ticker}" onclick="Cards.openStudy('${ticker}', event)">Study ↗</button>
                            <button class="card-tail-btn" data-tooltip="Open Tail Risk & Historical Return Distribution for ${ticker}" onclick="Cards.openTail('${ticker}', event)">TAIL</button>
                            <div class="mode-toggle" title="Toggle Share / Dollar Volume mode">
                                <span class="mode-pill share-pill active-pill" onclick="Cards.setMode(this,'share')">S</span>
                                <span class="mode-pill dollar-pill" onclick="Cards.setMode(this,'dollar')">$</span>
                            </div>
                        </div>
                        <div class="card-price-group">
                            <span class="card-price" data-live="price">${this.formatPrice(c.price)}</span>
                            <span class="card-change ${changeClass}" data-live="change" data-tooltip="Click to inspect Tail Risk & Empirical Distribution for ${ticker}" onclick="Cards.openTail('${ticker}', event)" style="cursor:pointer">${changeSign}${c.changePct.toFixed(2)}%</span>
                            ${(() => { const ext = this._formatExtendedQuote(c); return `<span class="card-ext-quote ${ext.cls}" data-live="extended" data-tooltip="${ext.tooltip}" style="${ext.visible ? '' : 'display:none'}">${ext.html}</span>`; })()}
                        </div>
                    </div>
                </div>

                <div class="card-chart-interactive" id="chart-wrap-${safeTicker}" data-ticker="${ticker}">
                    <div class="card-sparkline" id="spark-${safeTicker}">
                        <canvas></canvas>
                    </div>

                    <div class="card-volume-bar" id="volbar-${safeTicker}">
                        <canvas></canvas>
                    </div>
                </div>

                <!-- SHARE MODE sections -->
                <div class="card-metrics share-section">
                    <div class="metric-item">
                        <span class="metric-label" data-tooltip="Today's raw share volume traded">VOL</span>
                        <span class="metric-value" data-live="vol">${this.formatNumber(c.volume, 0)}</span>
                    </div>
                    <div class="metric-item">
                        <span class="metric-label" data-tooltip="Relative Volume — today's share volume ÷ 21-day average. 2x = twice normal." data-tt-pos="right">RVOL-21d</span>
                        <span class="metric-value" data-live="rvol-21" style="color:${Metrics.getValueColor(metrics.rvol['21d'], CONFIG.thresholds.rvol)}">${metrics.rvol['21d'] != null ? metrics.rvol['21d'].toFixed(1) + 'x' : '—'}</span>
                    </div>
                    <div class="metric-item">
                        <span class="metric-label" data-tooltip="Z-Score — standard deviations above/below the 21-day mean share volume. &gt;2σ is statistically unusual.">Z-SCORE</span>
                        <span class="metric-value" data-live="zscore-21" style="color:${Metrics.getValueColor(metrics.zScore['21d'], CONFIG.thresholds.zScore)}">${metrics.zScore['21d'] != null ? (metrics.zScore['21d'] > 0 ? '+' : '') + metrics.zScore['21d'].toFixed(1) + '\u03C3' : '—'}</span>
                    </div>
                    <div class="metric-item">
                        <span class="metric-label" data-tooltip="Volume Rate of Change — % change in share volume vs 10 sessions ago." data-tt-pos="right">VROC-10d</span>
                        <span class="metric-value" data-live="vroc-10">${metrics.vroc['10d'] != null ? (metrics.vroc['10d'] > 0 ? '+' : '') + metrics.vroc['10d'].toFixed(0) + '%' : '—'}</span>
                    </div>
                </div>
                <div class="card-percentiles share-section">${pctBarsHtml}</div>
                <div class="card-indicators share-section">
                    ${vcviEntries}
                    <div class="indicator-block">
                        <span class="indicator-label" data-tooltip="Volume Pressure Score — 5-component composite: RVOL (25%) + Z-Score (20%) + Vol Percentile (25%) + VROC (10%) + Inv. Vol Regime (20%). 0–100." data-tt-pos="right">VPS</span>
                        <span class="indicator-value" data-live="vps" style="color:${vpsColor}">${metrics.vps != null ? metrics.vps.toFixed(0) : '—'}</span>
                    </div>
                    <div class="indicator-block">
                        <span class="indicator-label" data-tooltip="Multi-Window Convergence Alarm — fires when share volume exceeds the 90th percentile simultaneously across ALL 6 windows." data-tt-pos="right">MWCA</span>
                        ${mwcaHtml}
                    </div>
                </div>

                                <div class="card-metrics dollar-section" style="display:none">
                    <div class="metric-item">
                        <span class="metric-label" data-tooltip="Today's dollar volume traded (price × shares). Split-agnostic capital flow metric.">$ VOL</span>
                        <span class="metric-value" data-live="dvol">${this.formatNumber(c.dollarVolume, 0)}</span>
                    </div>
                    <div class="metric-item">
                        <span class="metric-label" data-tooltip="Dollar Volume RVOL — today's dollar volume ÷ 21-day average. Measures capital flow intensity." data-tt-pos="right">DV-RVOL</span>
                        <span class="metric-value" data-live="dvrvol-21" style="color:${dvRvol21Color}">${dv['21d'] != null ? dv['21d'].toFixed(1) + 'x' : '—'}</span>
                    </div>
                    <div class="metric-item">
                        <span class="metric-label" data-tooltip="Dollar Volume Z-Score — σ from 21-day mean dollar volume. Measures statistical significance of capital flow.">DV-Z</span>
                        <span class="metric-value" data-live="dvzscore-21" style="color:${dvZ21Color}">${dvZ['21d'] != null ? (dvZ['21d'] > 0 ? '+' : '') + dvZ['21d'].toFixed(1) + '\u03C3' : '—'}</span>
                    </div>
                    <div class="metric-item">
                        <span class="metric-label" data-tooltip="Dollar Volume Rate of Change — % change vs 10 sessions ago. Catches capital flow acceleration." data-tt-pos="right">DV-VROC</span>
                        <span class="metric-value" data-live="dvvroc-10">${dvVr['10d'] != null ? (dvVr['10d'] > 0 ? '+' : '') + dvVr['10d'].toFixed(0) + '%' : '—'}</span>
                    </div>
                </div>
                <div class="card-percentiles dollar-section" style="display:none">${dvPctBarsHtml}</div>
                <div class="card-indicators dollar-section" style="display:none">
                    ${dvcviEntries}
                    <div class="indicator-block">
                        <span class="indicator-label" data-tooltip="Dollar Volume Pressure Score — parallel to VPS but uses dollar volume metrics. Measures intensity of capital flow pressure. 0–100." data-tt-pos="right">DV-VPS</span>
                        <span class="indicator-value" data-live="dv-vps" style="color:${dvVpsColor}">${dvVps != null ? dvVps.toFixed(0) : '—'}</span>
                    </div>
                    <div class="indicator-block">
                        <span class="indicator-label" data-live="vdds-label" data-tooltip="${vddsTip}" data-tt-pos="right">VDDS</span>
                        <span class="indicator-value" data-live="vdds" style="color:${vddsColor}">${vdds != null ? vdds.toFixed(2) + 'x' : '—'}</span>
                    </div>
                </div>

                ${volatilityPanelHtml}

                <div class="card-dollar-volume">
                    <span class="dv-label">$ VOL TRADED</span>
                    <span class="dv-value" data-live="dvol">${this.formatNumber(c.dollarVolume, 0)}</span>
                </div>
            </div>`;
    },

    // Toggle between share-volume mode (S) and dollar-volume mode ($)
    setMode(pillEl, mode) {
        const card = pillEl.closest('.etf-card');
        if (!card) return;
        card.dataset.mode = mode;
        // Swap pill active state
        card.querySelectorAll('.mode-pill').forEach(p => p.classList.remove('active-pill'));
        pillEl.classList.add('active-pill');
        // Show/hide sections
        const show = mode === 'share' ? 'share-section' : 'dollar-section';
        const hide = mode === 'share' ? 'dollar-section' : 'share-section';
        card.querySelectorAll('.' + show).forEach(el => el.style.display = '');
        card.querySelectorAll('.' + hide).forEach(el => el.style.display = 'none');

        // Hide/show redundant dollar volume footer
        const dvFooter = card.querySelector('.card-dollar-volume');
        if (dvFooter) {
            dvFooter.style.display = mode === 'dollar' ? 'none' : '';
        }

        // Redraw volume bars for active mode
        const ticker = card.dataset.ticker;
        if (ticker && typeof App !== 'undefined' && App.allMetrics && App.allMetrics[ticker]) {
            const safeTicker = ticker.replace(/\./g, '-');
            const volContainer = document.getElementById(`volbar-${safeTicker}`);
            const volCanvas = volContainer ? volContainer.querySelector('canvas') : null;
            const data = App.allMetrics[ticker].sparkData;
            if (volCanvas && data) {
                Charts.drawVolumeBars(volCanvas, data, null, null, mode);
            }
        }
    },

    openTail(ticker, event) {
        if (event) {
            event.stopPropagation();
        }
        if (typeof TailRiskDrawer !== 'undefined' && typeof TailRiskDrawer.open === 'function') {
            const m = (typeof App !== 'undefined' && App.allMetrics) ? App.allMetrics[ticker] : null;
            TailRiskDrawer.open(ticker, event, m?.current);
        }
    },

    openStudy(ticker, event) {
        if (event) {
            event.stopPropagation();
        }
        if (typeof VolumeStudies !== 'undefined') {
            if (typeof VolumeStudies.selectTicker === 'function') {
                VolumeStudies.selectTicker(ticker);
            } else {
                VolumeStudies.state.ticker = ticker;
                VolumeStudies.state.hoverIdx = null;
                VolumeStudies._cache = null;
                VolumeStudies.render();
            }
        }
        if (typeof VolumeProfile !== 'undefined') {
            if (typeof VolumeProfile.selectTicker === 'function') {
                VolumeProfile.selectTicker(ticker);
            } else {
                VolumeProfile.state.ticker = ticker;
                VolumeProfile.state.hoverBucket = null;
                VolumeProfile.state._cache = null;
                VolumeProfile.render();
            }
        }
        this.highlightSelectedCard(ticker);
        const panel = document.getElementById('vs-panel');
        if (panel) {
            panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
    },

    highlightSelectedCard(ticker) {
        if (typeof document === 'undefined') return;
        document.querySelectorAll('.etf-card[data-ticker]').forEach(c => {
            c.classList.toggle('card-selected', c.getAttribute('data-ticker') === ticker);
        });
    },

    // Live overhead for quote overlay: refreshes price/volume fields and recalculates
    // live signal metrics (RVOL-21, Z-Score, percentiles) incrementally.
    updateLive(allMetrics, containers) {
        for (const container of containers) {
            if (!container) continue;
            for (const card of container.querySelectorAll('.etf-card[data-ticker]')) {
                const ticker = card.dataset.ticker;
                const m = allMetrics[ticker];
                if (!m || !m.current) continue;
                const c = m.current;
                const config = (typeof CONFIG !== 'undefined' && CONFIG.etfs) ? CONFIG.etfs[ticker] : {};

                // Update session badge
                const sessionEl = card.querySelector('[data-live="session"]');
                if (sessionEl) {
                    const session = this.getExchangeSession(config?.exchange, ticker, c.marketState);
                    sessionEl.className = 'session-badge ' + session.cls;
                    sessionEl.textContent = session.text;
                    sessionEl.setAttribute('data-tooltip', session.tooltip);
                }

                // Update price and change
                const priceEl = card.querySelector('[data-live="price"]');
                if (priceEl) priceEl.textContent = this.formatPrice(c.price);

                const chgEl = card.querySelector('[data-live="change"]');
                if (chgEl && c.changePct != null) {
                    chgEl.className = 'card-change ' + (c.changePct >= 0 ? 'positive' : 'negative');
                    chgEl.textContent = (c.changePct >= 0 ? '+' : '') + c.changePct.toFixed(2) + '%';
                }

                const extEl = card.querySelector('[data-live="extended"]');
                if (extEl) {
                    const ext = this._formatExtendedQuote(c);
                    extEl.className = 'card-ext-quote' + (ext.cls ? ' ' + ext.cls : '');
                    extEl.innerHTML = ext.html;
                    extEl.style.display = ext.visible ? '' : 'none';
                    if (ext.tooltip) extEl.setAttribute('data-tooltip', ext.tooltip);
                }

                if (typeof TailRiskDrawer !== 'undefined' && TailRiskDrawer.state && TailRiskDrawer.state.isOpen && TailRiskDrawer.state.ticker === ticker) {
                    const prev = c.prevClose || (c.price && c.changePct != null ? (c.price / (1 + c.changePct / 100)) : c.price);
                    TailRiskDrawer.updateLive(ticker, c.price, prev);
                }

                // Update volume and dollar volume
                const volEl = card.querySelector('[data-live="vol"]');
                if (volEl) volEl.textContent = this.formatNumber(c.volume, 0);

                for (const dvEl of card.querySelectorAll('[data-live="dvol"]')) {
                    dvEl.textContent = this.formatNumber(c.dollarVolume, 0);
                }

                // Live incremental metric calculations using m.history
                const hist = this.settledHistory(ticker, m.history || []);
                if (hist.length >= 5 && typeof Metrics !== 'undefined') {
                    const liveVol = this.projectVolume(ticker, c.volume, c.volumeDate, c.volumeAt);
                    const prevVols = hist.map(h => (h.volume != null ? h.volume : h[2])).filter(v => v != null && v > 0);

                    if (liveVol != null && liveVol > 0 && prevVols.length >= 21) {
                        const lookback21 = prevVols.slice(-21);
                        const mean21 = Metrics.mean(lookback21);
                        const std21 = Metrics.std(lookback21);
                        const liveRvol21 = mean21 > 0 ? liveVol / mean21 : null;
                        const liveZScore21 = std21 > 0 ? (liveVol - mean21) / std21 : 0;

                        if (m.rvol) m.rvol['21d'] = liveRvol21;
                        if (m.zScore) m.zScore['21d'] = liveZScore21;

                        const rvolEl = card.querySelector('[data-live="rvol-21"]');
                        if (rvolEl && liveRvol21 != null) {
                            rvolEl.textContent = liveRvol21.toFixed(1) + 'x';
                            rvolEl.style.color = Metrics.getValueColor(liveRvol21, CONFIG.thresholds.rvol);
                        }

                        const zEl = card.querySelector('[data-live="zscore-21"]');
                        if (zEl && liveZScore21 != null) {
                            zEl.textContent = (liveZScore21 > 0 ? '+' : '') + liveZScore21.toFixed(1) + '\u03C3';
                            zEl.style.color = Metrics.getValueColor(liveZScore21, CONFIG.thresholds.zScore);
                        }

                        // VROC-10d
                        if (prevVols.length >= 10) {
                            const pastVol10 = prevVols[prevVols.length - 10];
                            if (pastVol10 > 0) {
                                const liveVroc10 = ((liveVol - pastVol10) / pastVol10) * 100;
                                if (!m.vroc) m.vroc = {};
                                m.vroc['10d'] = liveVroc10;
                                const vrocEl = card.querySelector('[data-live="vroc-10"]');
                                if (vrocEl) {
                                    vrocEl.textContent = (liveVroc10 > 0 ? '+' : '') + liveVroc10.toFixed(0) + '%';
                                }
                            }
                        }

                        // Percentiles across all 6 windows
                        const windows = [5, 10, 21, 63, 126, 252];
                        for (const w of windows) {
                            const key = w + 'd';
                            const lookback = prevVols.slice(-w);
                            const pct = Metrics.percentileRank(liveVol, lookback);
                            if (m.volPercentile) m.volPercentile[key] = pct;

                            const row = card.querySelector(`.share-section .percentile-row[data-window="${key}"]`);
                            if (row) {
                                const pctClass = Metrics.getPercentileClass(pct);
                                row.className = `percentile-row ${pctClass}`;
                                const fill = row.querySelector('.percentile-bar-fill');
                                if (fill) fill.style.width = Math.max(2, pct) + '%';
                                const valEl = row.querySelector('.percentile-value');
                                if (valEl) valEl.textContent = this.formatOrdinal(pct);
                            }
                        }

                        // MWCA live recalculation & badge sync
                        const mwcaThreshold = (typeof CONFIG !== 'undefined' && CONFIG.thresholds && CONFIG.thresholds.mwca_threshold) ? CONFIG.thresholds.mwca_threshold : 90;
                        let mwcaCount = 0;
                        for (const w of windows) {
                            const pVal = m.volPercentile ? m.volPercentile[w + 'd'] : null;
                            if (pVal != null && pVal >= mwcaThreshold) mwcaCount++;
                        }
                        m.mwcaCount = mwcaCount;
                        m.mwca = (mwcaCount === windows.length);
                        const mwcaEl = card.querySelector('[data-live="mwca"]');
                        if (mwcaEl) {
                            mwcaEl.className = 'mwca-badge ' + (m.mwca ? 'active' : 'inactive');
                            mwcaEl.textContent = m.mwca ? 'MWCA ACTIVE' : `${mwcaCount}/${windows.length}`;
                        }
                    }

                    const liveDVol = this.projectVolume(ticker, c.dollarVolume, c.volumeDate, c.volumeAt);
                    const prevDVols = hist.map(h => {
                        const cl = h.close != null ? h.close : h[1];
                        const vo = h.volume != null ? h.volume : h[2];
                        return (cl != null && vo != null) ? cl * vo : null;
                    }).filter(v => v != null && v > 0);

                    if (liveDVol != null && liveDVol > 0 && prevDVols.length >= 21) {
                        const lookbackDv21 = prevDVols.slice(-21);
                        const meanDv21 = Metrics.mean(lookbackDv21);
                        const stdDv21 = Metrics.std(lookbackDv21);
                        const liveDvRvol21 = meanDv21 > 0 ? liveDVol / meanDv21 : null;
                        const liveDvZScore21 = stdDv21 > 0 ? (liveDVol - meanDv21) / stdDv21 : 0;

                        if (m.dvRvol) m.dvRvol['21d'] = liveDvRvol21;
                        if (m.dvZScore) m.dvZScore['21d'] = liveDvZScore21;

                        const dvRvolEl = card.querySelector('[data-live="dvrvol-21"]');
                        if (dvRvolEl && liveDvRvol21 != null) {
                            dvRvolEl.textContent = liveDvRvol21.toFixed(1) + 'x';
                            dvRvolEl.style.color = Metrics.getValueColor(liveDvRvol21, CONFIG.thresholds.rvol);
                        }

                        const dvZEl = card.querySelector('[data-live="dvzscore-21"]');
                        if (dvZEl && liveDvZScore21 != null) {
                            dvZEl.textContent = (liveDvZScore21 > 0 ? '+' : '') + liveDvZScore21.toFixed(1) + '\u03C3';
                            dvZEl.style.color = Metrics.getValueColor(liveDvZScore21, CONFIG.thresholds.zScore);
                        }

                        // DV-VROC-10d
                        if (prevDVols.length >= 10) {
                            const pastDv10 = prevDVols[prevDVols.length - 10];
                            if (pastDv10 > 0) {
                                const liveDvVroc10 = ((liveDVol - pastDv10) / pastDv10) * 100;
                                if (!m.dvVroc) m.dvVroc = {};
                                m.dvVroc['10d'] = liveDvVroc10;
                                const dvVrocEl = card.querySelector('[data-live="dvvroc-10"]');
                                if (dvVrocEl) {
                                    dvVrocEl.textContent = (liveDvVroc10 > 0 ? '+' : '') + liveDvVroc10.toFixed(0) + '%';
                                }
                            }
                        }

                        const windows = [5, 10, 21, 63, 126, 252];
                        for (const w of windows) {
                            const key = w + 'd';
                            const lookback = prevDVols.slice(-w);
                            const pct = Metrics.percentileRank(liveDVol, lookback);
                            if (m.dvPercentile) m.dvPercentile[key] = pct;

                            const row = card.querySelector(`.dollar-section .percentile-row[data-window="${key}"]`);
                            if (row) {
                                const pctClass = Metrics.getPercentileClass(pct);
                                row.className = `percentile-row ${pctClass}`;
                                const fill = row.querySelector('.percentile-bar-fill');
                                if (fill) fill.style.width = Math.max(2, pct) + '%';
                                const valEl = row.querySelector('.percentile-value');
                                if (valEl) valEl.textContent = this.formatOrdinal(pct);
                            }
                        }
                    }

                    // Live recalculation of Price Percentile, CVI, VCVI, DVCVI, Decay, VPS, DV-VPS, VDDS, and Alert Level
                    const prevCloses = hist.map(h => (h.close != null ? h.close : h[1])).filter(v => v != null && v > 0);
                    if (c.price != null && c.price > 0 && prevCloses.length >= 21) {
                        const volRegimePct = m.volatility?.volRegimePct ?? null;
                        const windows = [5, 10, 21, 63, 126, 252];
                        if (!m.pricePercentile) m.pricePercentile = {};
                        if (!m.cvi) m.cvi = {};
                        if (!m.vcvi) m.vcvi = {};
                        if (!m.dvcvi) m.dvcvi = {};

                        for (const w of windows) {
                            const key = w + 'd';
                            const pPct = Metrics.percentileRank(c.price, prevCloses.slice(-w));
                            m.pricePercentile[key] = pPct;
                            const vPct = m.volPercentile ? m.volPercentile[key] : null;
                            const dvPct = m.dvPercentile ? m.dvPercentile[key] : null;

                            if (vPct != null) {
                                const cviVal = Metrics.computeCVI(vPct, pPct);
                                m.cvi[key] = cviVal;
                                m.vcvi[key] = Metrics.computeVCVI(cviVal, volRegimePct);
                            }
                            if (dvPct != null) {
                                const rawDvCvi = Metrics.computeCVI(dvPct, pPct);
                                m.dvcvi[key] = Metrics.computeVCVI(rawDvCvi, volRegimePct);
                            }
                        }

                        // Decay-adjusted 21d VCVI
                        const annualDecay = (typeof CONFIG !== 'undefined' && CONFIG.etfDecayRates && CONFIG.etfDecayRates[ticker] != null)
                            ? CONFIG.etfDecayRates[ticker]
                            : (m.decay?.annual_rate || 0.35);
                        if (typeof Metrics.computeDecayAdjustedVCVI21 === 'function') {
                            const closesWithLive = [...prevCloses.slice(-20), c.price];
                            const decayCalc = Metrics.computeDecayAdjustedVCVI21(closesWithLive, m.volPercentile?.['21d'], volRegimePct, annualDecay, 21);
                            if (decayCalc) {
                                m.decay = {
                                    annual_rate: annualDecay,
                                    adj_price_pct: decayCalc.adjPricePct,
                                    adj_vcvi_21d: decayCalc.adjVcvi21,
                                    correction_active: annualDecay > 0
                                };
                            }
                        }

                        // Update VCVI & DVCVI DOM elements
                        for (const w of ['5d', '21d', '63d']) {
                            const vcviVal = m.vcvi[w];
                            const vcviEl = card.querySelector(`[data-live="vcvi-${w}"]`);
                            if (vcviEl && vcviVal != null) {
                                const vcviColor = Metrics.getValueColor(vcviVal, CONFIG.thresholds.vcvi);
                                vcviEl.style.color = vcviColor;
                                let decayNoteHtml = '';
                                if (w === '21d' && m.decay && m.decay.correction_active && m.decay.adj_vcvi_21d != null) {
                                    const rawRounded = Math.round(vcviVal);
                                    const adjRounded = Math.round(m.decay.adj_vcvi_21d);
                                    const diff = adjRounded - rawRounded;
                                    if (Math.abs(diff) >= 1) {
                                        const diffStr = diff >= 0 ? `+${diff}` : `${diff}`;
                                        const adjColor = Metrics.getValueColor(m.decay.adj_vcvi_21d, CONFIG.thresholds.vcvi);
                                        decayNoteHtml = ` <span class="vcvi-decay-note" style="color:${adjColor};font-size:0.65rem" data-tooltip="Decay-corrected VCVI-21d: removes ETF price drift due to daily rebalancing decay (~${(annualDecay*100).toFixed(0)}%/yr). Raw: ${vcviVal.toFixed(0)}, Adj: ${m.decay.adj_vcvi_21d.toFixed(0)} (${diffStr})">†${m.decay.adj_vcvi_21d.toFixed(0)}</span>`;
                                    }
                                }
                                if (decayNoteHtml) {
                                    vcviEl.textContent = vcviVal.toFixed(0);
                                    vcviEl.innerHTML = `${vcviVal.toFixed(0)}${decayNoteHtml}`;
                                } else {
                                    vcviEl.innerHTML = "";
                                    vcviEl.textContent = vcviVal.toFixed(0);
                                }
                            }

                            const dvcviVal = m.dvcvi[w];
                            const dvcviEl = card.querySelector(`[data-live="dvcvi-${w}"]`);
                            if (dvcviEl && dvcviVal != null) {
                                dvcviEl.textContent = dvcviVal.toFixed(0);
                                dvcviEl.style.color = Metrics.getValueColor(dvcviVal, CONFIG.thresholds.vcvi);
                            }
                        }

                        // Recompute VPS & DV-VPS
                        const vw = (typeof CONFIG !== 'undefined' && CONFIG.vpsWeights)
                            ? CONFIG.vpsWeights
                            : { rvol: 0.25, zScore: 0.20, percentile: 0.25, vroc: 0.10, volRegime: 0.20 };
                        const invVolReg = volRegimePct != null ? (100 - volRegimePct) : 50;

                        if (m.rvol?.['21d'] != null) {
                            const rvolNorm = Math.min(100, Math.max(0, (Math.log2(Math.max(0.5, m.rvol['21d'])) + 1) * 33.3));
                            const zNorm = m.zScore?.['21d'] != null ? Math.min(100, Math.max(0, (m.zScore['21d'] + 2) * 12.5)) : 0;
                            const pctNorm = m.volPercentile?.['21d'] != null ? m.volPercentile['21d'] : 0;
                            const vrocNorm = m.vroc?.['10d'] != null ? Math.min(100, Math.max(0, (m.vroc['10d'] + 100) / 5)) : 0;
                            m.vps = vw.rvol * rvolNorm + vw.zScore * zNorm + vw.percentile * pctNorm + vw.vroc * vrocNorm + vw.volRegime * invVolReg;
                            const vpsEl = card.querySelector('[data-live="vps"]');
                            if (vpsEl && m.vps != null) {
                                vpsEl.textContent = m.vps.toFixed(0);
                                vpsEl.style.color = Metrics.getValueColor(m.vps, CONFIG.thresholds.vps);
                            }
                        }

                        if (m.dvRvol?.['21d'] != null) {
                            const dvRvolNorm = Math.min(100, Math.max(0, (Math.log2(Math.max(0.5, m.dvRvol['21d'])) + 1) * 33.3));
                            const dvZNorm = m.dvZScore?.['21d'] != null ? Math.min(100, Math.max(0, (m.dvZScore['21d'] + 2) * 12.5)) : 0;
                            const dvPctNorm = m.dvPercentile?.['21d'] != null ? m.dvPercentile['21d'] : 0;
                            const dvVrocNorm = m.dvVroc?.['10d'] != null ? Math.min(100, Math.max(0, (m.dvVroc['10d'] + 100) / 5)) : 0;
                            m.dvVps = vw.rvol * dvRvolNorm + vw.zScore * dvZNorm + vw.percentile * dvPctNorm + vw.vroc * dvVrocNorm + vw.volRegime * invVolReg;
                            const dvVpsEl = card.querySelector('[data-live="dv-vps"]');
                            if (dvVpsEl && m.dvVps != null) {
                                dvVpsEl.textContent = m.dvVps.toFixed(0);
                                dvVpsEl.style.color = Metrics.getValueColor(m.dvVps, CONFIG.thresholds.vps);
                            }
                        }

                        // Recompute Upgraded VDDS* if history contains dated bars
                        if (typeof Metrics.computeUpgradedVDDS === 'function' && hist.length > 0 && hist[hist.length - 1].date) {
                            const liveHist = hist.slice();
                            const lastH = liveHist[liveHist.length - 1];
                            liveHist[liveHist.length - 1] = {
                                ...lastH,
                                close: c.price,
                                high: Math.max(lastH.high || c.price, c.price),
                                low: Math.min(lastH.low || c.price, c.price),
                                volume: c.volume != null ? c.volume : lastH.volume
                            };
                            const vddsSeries = Metrics.computeUpgradedVDDS(liveHist);
                            if (vddsSeries && vddsSeries.length > 0) {
                                const latestVdds = vddsSeries[vddsSeries.length - 1];
                                m.vdds = latestVdds.vddsStar;
                                m.drvol = latestVdds.drvol;
                                m.vddsRecord = latestVdds;
                                const vddsEl = card.querySelector('[data-live="vdds"]');
                                if (vddsEl && m.vdds != null) {
                                    const vddsColor = m.vdds < 0.78 ? '#10b981'
                                        : m.vdds < 0.97 ? '#06b6d4'
                                        : m.vdds <= 1.03 ? 'rgba(255, 255, 255, 0.85)'
                                        : m.vdds <= 1.25 ? '#f97316'
                                        : '#ef4444';
                                    vddsEl.textContent = m.vdds.toFixed(2) + 'x';
                                    vddsEl.style.color = vddsColor;
                                }
                                const vddsLbl = card.querySelector('[data-live="vdds-label"]');
                                if (vddsLbl && m.vdds != null) {
                                    vddsLbl.setAttribute('data-tooltip', `VDDS — Volume-Dollar Divergence Score: Upgraded split-invariant flow divergence kernel. Centered at 1.00x Balanced. <0.97x: capitulation/selling pressure under volume. >1.03x: institutional accumulation/buying momentum under volume. Current: ${m.vdds.toFixed(2)}x`);
                                }
                            }
                        }

                        // Recompute sharpSpike & card alertLevel
                        const atr14Pct = m.volatility?.atr14Pct;
                        const vcvi5d = m.vcvi?.['5d'];
                        if (vcvi5d != null && atr14Pct != null && atr14Pct > 0 && c.changePct != null) {
                            m.sharpSpike = Boolean(
                                Math.abs(c.changePct) > (CONFIG.thresholds?.fastVcvi?.atrMult ?? 2.0) * atr14Pct &&
                                vcvi5d > (CONFIG.thresholds?.fastVcvi?.threshold ?? 45)
                            );
                        }
                        if (typeof Metrics.computeCardAlertLevel === 'function') {
                            m.alertLevel = Metrics.computeCardAlertLevel(m.vcvi, m.mwca, m.sharpSpike, m.rvol?.['21d'], m.volPercentile);
                            card.classList.remove('alert-elevated', 'alert-high', 'alert-critical', 'alert-extreme');
                            if (m.alertLevel && m.alertLevel !== 'none') {
                                card.classList.add(`alert-${m.alertLevel}`);
                            }
                        }
                    }
                }

                // Synchronize sparkline and volume bar canvases with live data
                const sparkCanvas = card.querySelector('.card-sparkline canvas');
                const volCanvas = card.querySelector('.card-volume-bar canvas');
                const wrap = card.querySelector('.card-chart-interactive');
                const data = m.sparkData;
                const side = (config && config.side) || ((typeof CONFIG !== 'undefined' && CONFIG.etfs && CONFIG.etfs[ticker]) ? CONFIG.etfs[ticker].side : 'long');
                const color = side === 'long' ? '#3db87a' : '#c04040';
                const mode = card.dataset.mode || 'share';

                if (sparkCanvas && volCanvas && wrap && data && data.length >= 2) {
                    Charts.drawSparkline(sparkCanvas, data, color);
                    Charts.drawVolumeBars(volCanvas, data, null, null, mode);
                    this.bindCardHover(wrap, sparkCanvas, volCanvas, data, color, ticker);
                }
            }
        }
    },

    renderAllCards(allMetrics, container, side) {
        const tickers = Object.keys(CONFIG.etfs).filter(t => CONFIG.etfs[t].side === side);

        // Snapshot current toggle mode per card before regenerating DOM.
        const savedModes = {};
        for (const card of container.querySelectorAll('.etf-card[data-ticker]')) {
            savedModes[card.dataset.ticker] = card.dataset.mode || 'share';
        }

        const html = tickers.map(t => this.renderCard(t, allMetrics[t], CONFIG.etfs[t])).join('');
        container.innerHTML = html;

        // Re-apply saved modes
        for (const t of tickers) {
            const mode = savedModes[t];
            if (mode && mode !== 'share') {
                const card = container.querySelector(`.etf-card[data-ticker="${t}"]`);
                if (card) {
                    const pill = card.querySelector('.dollar-pill');
                    if (pill) this.setMode(pill, mode);
                }
            }
        }

        // Highlight selected card from VolumeStudies
        if (typeof VolumeStudies !== 'undefined' && VolumeStudies.state && VolumeStudies.state.ticker) {
            this.highlightSelectedCard(VolumeStudies.state.ticker);
        }

        // Draw charts after DOM update & bind interactive hovers
        requestAnimationFrame(() => {
            for (const t of tickers) {
                if (!allMetrics[t]) continue;
                const safeTicker = t.replace(/\./g, '-');
                const wrap = document.getElementById(`chart-wrap-${safeTicker}`);
                const sparkContainer = document.getElementById(`spark-${safeTicker}`);
                const volContainer = document.getElementById(`volbar-${safeTicker}`);
                const sparkCanvas = sparkContainer ? sparkContainer.querySelector('canvas') : null;
                const volCanvas = volContainer ? volContainer.querySelector('canvas') : null;
                const color = CONFIG.etfs[t].side === 'long' ? '#3db87a' : '#c04040';
                const data = allMetrics[t].sparkData;
                Cards.attachRvol(data, allMetrics[t].history, t);
                const card = wrap ? wrap.closest('.etf-card') : null;
                const mode = (card && card.dataset.mode) || 'share';

                if (sparkCanvas) {
                    Charts.drawSparkline(sparkCanvas, data, color);
                }
                if (volCanvas) {
                    Charts.drawVolumeBars(volCanvas, data, null, null, mode);
                }

                if (wrap && sparkCanvas && volCanvas && data && data.length >= 2) {
                    Cards.bindCardHover(wrap, sparkCanvas, volCanvas, data, color, t);
                }
            }
        });
    },

    // Relative volume for each card bar: that day's volume divided by the median of the
    // previous 63 sessions (shares and dollars). Same definition as the alert engine.
    attachRvol(data, history, ticker) {
        if (!data || !data.length || !history || !history.length) return;
        const idx = {};
        history.forEach((b, i) => { if (b && b.date) idx[b.date] = i; });
        const med = (arr) => {
            const s = arr.filter(v => v > 0).sort((a, b) => a - b);
            if (s.length < 20) return null;
            const m = s.length >> 1;
            return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
        };
        // Is the newest bar a session still in progress? Then compare it with the volume a normal
        // day has traded by this time of the session, not with a full day.
        const last = data[data.length - 1];
        const pace = Cards.sessionPace(ticker);
        for (const d of data) {
            let i = idx[d.date];
            if (i == null) i = history.length;
            const prev = history.slice(Math.max(0, i - 63), i).filter(b => b.date !== d.date);
            const ms = med(prev.map(b => b.volume || 0));
            const md = med(prev.map(b => (b.close || 0) * (b.volume || 0)));
            const dv = d.dollarVolume != null ? d.dollarVolume : (d.close || 0) * (d.volume || 0);
            d.partial = d === last && pace != null && pace < 1 && d.date === Cards._sessionDate(ticker);
            d.pace = d.partial ? pace : 1;
            const k = d.partial ? Math.max(pace, 1e-6) : 1;
            d.rvolShare = ms ? (d.volume || 0) / (ms * k) : null;
            d.rvolDollar = md ? dv / (md * k) : null;
            if (d.partial && pace < 0.10) { d.rvolShare = null; d.rvolDollar = null; }
        }
    },

    // Today's volume scaled up to a full-day estimate while the session is still trading, so
    // RVOL, Z, VROC and percentiles compare like with like (a half-finished day against full
    // days always reads as 0th percentile). It scales only a volume stamped with today's session
    // date, using the session pace at the time the volume was read (`at`, ms; default now).
    // Early in the session (pace < 10%) the estimate uses 10%, which errs on the low side.
    projectVolume(ticker, vol, date, at) {
        if (vol == null || !isFinite(vol) || !date) return vol;
        if (date !== Cards._sessionDate(ticker, at)) return vol;
        const pace = Cards.sessionPace(ticker, at);
        if (pace == null || pace >= 1) return vol;
        return vol / Math.max(pace, 0.10);
    },

    // Returns true if a bar dated `barDate` represents a session whose regular close
    // has not settled yet (covers open, pre-market, and 23/5 overnight sessions).
    isBarUnsettled(ticker, barDate, now) {
        if (!barDate) return false;
        const d = now ? new Date(now) : new Date();
        const isLse = ticker && ticker.endsWith('.L');
        try {
            if (isLse) {
                const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
                    timeZone: 'Europe/London', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
                }).formatToParts(d).map(p => [p.type, p.value]));
                const ldnDate = `${parts.year}-${parts.month}-${parts.day}`;
                const ldnMin = parseInt(parts.hour, 10) * 60 + parseInt(parts.minute, 10);
                if (barDate > ldnDate) return true;
                return barDate === ldnDate && parts.weekday !== 'Sat' && parts.weekday !== 'Sun' && ldnMin < 990;
            }
            const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
                timeZone: 'America/New_York', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
            }).formatToParts(d).map(p => [p.type, p.value]));
            let etDate = `${parts.year}-${parts.month}-${parts.day}`;
            const etMin = parseInt(parts.hour, 10) * 60 + parseInt(parts.minute, 10);
            if (etMin >= 1260) {
                // 21:00+ ET: 23/5 overnight belongs to the next calendar day's trade date
                const [yy, mm, dd] = etDate.split('-').map(Number);
                etDate = new Date(Date.UTC(yy, mm - 1, dd + 1)).toISOString().slice(0, 10);
                return barDate >= etDate;
            }
            if (barDate > etDate) return true;
            return barDate === etDate && parts.weekday !== 'Sat' && parts.weekday !== 'Sun' && etMin < 960;
        } catch (e) {
            const sessDate = Cards._sessionDate(ticker, now);
            return Boolean(sessDate && barDate === sessDate && Cards.sessionPace(ticker, now) != null);
        }
    },

    // History without a bar for the session still trading (the data pipeline can store today's
    // partial bar when it runs during market/extended hours). Live metrics compare against full days only.
    settledHistory(ticker, hist, now) {
        if (!hist || !hist.length) return hist || [];
        const last = hist[hist.length - 1];
        const d = last && (last.date || last[0]);
        if (d && Cards.isBarUnsettled(ticker, d, now)) return hist.slice(0, -1);
        return hist;
    },

    _sessionDate(ticker, now) {
        const tz = ticker && ticker.endsWith('.L') ? 'Europe/London' : 'America/New_York';
        try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now ? new Date(now) : new Date()); }
        catch (e) { return null; }
    },

    // Share of a normal day's volume traded by now in the ticker's regular session (U-shaped
    // intraday curve, 13 half-hour buckets). Returns null when the session is closed.
    sessionPace(ticker, now) {
        const cfg = (typeof CONFIG !== 'undefined' && CONFIG.etfs && CONFIG.etfs[ticker]) || {};
        const sess = Cards.getExchangeSession(cfg.exchange, ticker, null, now);
        if (!sess || !/open/.test(sess.cls)) return null;
        const d = now ? new Date(now) : new Date();
        let etMin;
        try {
            const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d).map(p => [p.type, p.value]));
            etMin = parseInt(parts.hour, 10) * 60 + parseInt(parts.minute, 10);
        } catch (e) { return null; }
        const lse = ticker && ticker.endsWith('.L');
        const open = lse ? 180 : 570, len = lse ? 510 : 390;
        const f = Math.max(0, Math.min(1, (etMin - open) / len));
        const w = [0.12, 0.08, 0.07, 0.06, 0.06, 0.055, 0.055, 0.055, 0.06, 0.065, 0.07, 0.085, 0.135];
        const tot = w.reduce((a, b) => a + b, 0);
        const x = f * w.length, k = Math.floor(x);
        let cum = 0;
        for (let j = 0; j < Math.min(k, w.length); j++) cum += w[j];
        if (k < w.length) cum += w[k] * (x - k);
        return cum / tot;
    },

    rvolBand(r) {
        if (r == null || !isFinite(r)) return null;
        if (r >= 3) return { label: 'EXTREME SPIKE', color: '#bf80ff', bar: '#8855bb' };
        if (r >= 2) return { label: 'HEAVY SURGE', color: '#ff6b6b', bar: '#c04040' };
        if (r >= 1.5) return { label: 'ELEVATED', color: '#f59e0b', bar: '#c07828' };
        if (r >= 0.8) return { label: 'NORMAL', color: '#60a5fa', bar: '#385e88' };
        if (r >= 0.4) return { label: 'QUIET', color: 'rgba(255,255,255,0.55)', bar: '#1e2438' };
        return { label: 'DEAD CALM', color: '#38bdf8', bar: '#121422' };
    },

    // "Wed 5 Oct 26" style label for the touch readout (compact on phones)
    _shortDay(iso) {
        if (!iso || typeof iso !== 'string' || iso.length < 10) return iso || '—';
        const m = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][parseInt(iso.slice(5, 7), 10) - 1];
        return m ? `${parseInt(iso.slice(8, 10), 10)} ${m} ${iso.slice(2, 4)}` : iso;
    },

    bindCardHover(wrap, sparkCanvas, volCanvas, data, color, ticker) {
        const coarsePointer = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
        let tooltipEl = document.getElementById('card-chart-tooltip');
        if (!tooltipEl) {
            tooltipEl = document.createElement('div');
            tooltipEl.id = 'card-chart-tooltip';
            document.body.appendChild(tooltipEl);
        }

        // Inline defensive styling to guarantee visibility even if external CSS is cached
        tooltipEl.style.position = 'fixed';
        tooltipEl.style.pointerEvents = 'none';
        tooltipEl.style.zIndex = '99999';
        tooltipEl.style.background = 'rgba(15, 17, 26, 0.96)';
        tooltipEl.style.border = '1px solid rgba(255, 255, 255, 0.18)';
        tooltipEl.style.borderRadius = '6px';
        tooltipEl.style.padding = '8px 12px';
        tooltipEl.style.fontSize = '0.72rem';
        tooltipEl.style.color = '#f0f4fc';
        tooltipEl.style.boxShadow = '0 8px 24px rgba(0, 0, 0, 0.65)';
        tooltipEl.style.minWidth = '160px';

        const onMove = (clientX, clientY, fromTouch) => {
            const rect = wrap.getBoundingClientRect();
            const mouseX = clientX - rect.left;
            const w = rect.width;
            if (w <= 0 || !data || !data.length) return;

            const card = wrap.closest('.etf-card');
            const mode = (card && card.dataset.mode) || 'share';

            const step = w / data.length;
            const idx = Math.min(data.length - 1, Math.max(0, Math.floor(mouseX / step)));
            const d = data[idx];
            if (!d) return;

            const getBarVol = (x) => mode === 'dollar'
                ? ((x.dollarVolume != null) ? x.dollarVolume : ((x.close || 0) * (x.volume || 0)))
                : (x.volume != null ? x.volume : 0);
            const modeVols = data.map(getBarVol);
            const maxVol = Math.max(...modeVols) || 1;
            const validModeVols = modeVols.filter(v => v > 0);
            const meanVol = validModeVols.length ? (validModeVols.reduce((a, b) => a + b, 0) / validModeVols.length) : maxVol;
            const colorMaxVol = Math.max(maxVol, meanVol * 2.2) || 1;

            // Redraw sparkline and volume bars with crosshairs & dot at idx
            Charts.drawSparkline(sparkCanvas, data, color, 0.1, idx);
            Charts.drawVolumeBars(volCanvas, data, null, idx, mode);

            const prev = idx > 0 ? data[idx - 1].close : (d.prevClose != null ? d.prevClose : null);
            const diff = prev != null && d.close != null ? (d.close - prev) : null;
            const pct = prev != null && prev > 0 && diff != null ? (diff / prev) * 100 : null;
            const dollarVol = d.dollarVolume != null ? d.dollarVolume : ((d.close != null && d.volume != null) ? (d.close * d.volume) : null);
            const vol = d.volume != null ? d.volume : 0;
            const activeVol = getBarVol(d);
            const ratio = activeVol / colorMaxVol;

            const rv = mode === 'dollar' ? d.rvolDollar : d.rvolShare;
            const band = Cards.rvolBand(rv);
            let volTag;
            if (band) {
                volTag = `<span style="color:${band.color};font-weight:700">● ${band.label}</span> <span style="color:rgba(255,255,255,0.6)">${rv.toFixed(1)}× normal${d.partial ? ' pace · session in progress' : ''}</span>`;
            } else if (d.partial) {
                volTag = '<span style="color:rgba(255,255,255,0.6)">Session just opened; too early to judge</span>';
            } else {
                const ratio = activeVol / colorMaxVol;
                volTag = `<span style="color:rgba(255,255,255,0.6)">${(ratio * 100).toFixed(0)}% of window high</span>`;
            }

            // Touch only: the neighbouring sessions, so the day before and after read in one glance
            let neighboursHtml = '';
            if (fromTouch) {
                const pb = idx > 0 ? data[idx - 1] : null;
                const nb = idx < data.length - 1 ? data[idx + 1] : null;
                const dm = (b) => Cards._shortDay(b.date).replace(/ \d\d$/, '');
                neighboursHtml = `
                <div class="tt-row" style="margin-top:4px;padding-top:4px;border-top:1px solid rgba(255,255,255,0.08);">
                    <span class="tt-val" style="color:rgba(255,255,255,0.6)">${pb ? `‹ ${dm(pb)} <span style="color:var(--text-bright)">$${Cards.formatPrice(pb.close)}</span>` : ''}</span>
                    <span class="tt-val" style="color:rgba(255,255,255,0.6)">${nb ? `${dm(nb)} <span style="color:var(--text-bright)">$${Cards.formatPrice(nb.close)}</span> ›` : ''}</span>
                </div>`;
            }

            const changeHtml = diff != null
                ? `<div class="tt-row">
                       <span class="tt-lbl">Change</span>
                       <span class="tt-val" style="color:${diff >= 0 ? 'var(--green)' : 'var(--red)'}">${diff >= 0 ? '+' : ''}${diff.toFixed(2)} (${diff >= 0 ? '+' : ''}${pct != null ? pct.toFixed(2) : '0.00'}%)</span>
                   </div>`
                : '';

            tooltipEl.innerHTML = `
                <div class="tt-header">
                    <span class="tt-ticker" style="color:${color}">${ticker}</span>
                    <span class="tt-date">${typeof formatDisplayDate === 'function' ? formatDisplayDate(d.date) : (d.date || '—')}</span>
                </div>
                <div class="tt-row">
                    <span class="tt-lbl">Price</span>
                    <span class="tt-val" style="color:var(--text-bright)">$${Cards.formatPrice(d.close)}</span>
                </div>
                ${changeHtml}
                <div class="tt-row">
                    <span class="tt-lbl">Volume</span>
                    <span class="tt-val">${Cards.formatNumber(vol, 0)} (${Number(vol).toLocaleString()})</span>
                </div>
                <div class="tt-row">
                    <span class="tt-lbl">Dollar Vol</span>
                    <span class="tt-val">$${Cards.formatNumber(dollarVol, 1)}</span>
                </div>
                <div class="tt-row" style="margin-top:4px;padding-top:4px;border-top:1px solid rgba(255,255,255,0.08);">
                    <span class="tt-lbl">Activity</span>
                    <span class="tt-val">${volTag}</span>
                </div>
                ${neighboursHtml}
            `;

            tooltipEl.style.display = 'block';
            const tw = tooltipEl.offsetWidth || 170;
            const th = tooltipEl.offsetHeight || 135;

            if (fromTouch) {
                // Phones: dock the card ABOVE the chart (over the card header, which is not
                // needed while scrubbing), never beside the finger where it hides the bars.
                // If the chart is too close to the top of the screen, drop it just below.
                const wr = wrap.getBoundingClientRect();
                const tLeft = Math.min(Math.max(8, clientX - tw / 2), window.innerWidth - tw - 8);
                let tTop = wr.top - th - 8;
                if (tTop < 8) tTop = Math.min(wr.bottom + 8, window.innerHeight - th - 8);
                tooltipEl.style.left = `${Math.max(8, tLeft)}px`;
                tooltipEl.style.top = `${tTop}px`;
                return;
            }

            let left = clientX + 16;
            if (left + tw > window.innerWidth - 10) {
                left = clientX - tw - 16;
            }
            left = Math.max(10, left);

            let top = clientY - th / 2;
            if (top + th > window.innerHeight - 10) {
                top = window.innerHeight - th - 10;
            }
            top = Math.max(10, top);

            tooltipEl.style.left = `${left}px`;
            tooltipEl.style.top = `${top}px`;
        };

        const onLeave = () => {
            const card = wrap.closest('.etf-card');
            const mode = (card && card.dataset.mode) || 'share';
            Charts.drawSparkline(sparkCanvas, data, color, 0.1, null);
            Charts.drawVolumeBars(volCanvas, data, null, null, mode);
            if (tooltipEl) tooltipEl.style.display = 'none';
        };

        // On touch screens iOS can fire synthetic mouse events after a tap; ignore them so
        // the floating tooltip never appears on a phone.
        wrap.onmousemove = (e) => { if (!coarsePointer) onMove(e.clientX, e.clientY, false); };
        wrap.onmouseleave = onLeave;

        const onTouch = (e) => {
            if (e.touches && e.touches[0]) {
                onMove(e.touches[0].clientX, e.touches[0].clientY, true);
            }
        };
        wrap.ontouchstart = onTouch;
        wrap.ontouchmove = onTouch;
        wrap.ontouchend = onLeave;
        wrap.ontouchcancel = onLeave;
    }
};