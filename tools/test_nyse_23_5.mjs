// Node simulation suite for NYSE Arca 23/5 trading schedule, trade-date rollover,
// partial-bar stripping, and Yahoo fulldayPrice handling.
import assert from 'assert';
import fs from 'fs';
import vm from 'vm';
import { execFileSync } from 'child_process';

function createSandbox() {
    const elements = {};
    const noop = function () {};
    const makeEl = (id) => ({
        id,
        innerHTML: '',
        textContent: '',
        className: '',
        dataset: {},
        style: {},
        attributes: {},
        classList: {
            set: new Set(),
            add(...cs) { cs.forEach(c => this.set.add(c)); },
            remove(...cs) { cs.forEach(c => this.set.delete(c)); },
            contains(c) { return this.set.has(c); }
        },
        querySelector: () => makeEl('sub'),
        querySelectorAll: () => [],
        appendChild: noop,
        addEventListener: noop,
        setAttribute(k, v) { this.attributes[k] = String(v); },
        getAttribute(k) { return this.attributes[k] ?? null; },
    });
    const document = {
        getElementById(id) {
            if (!elements[id]) elements[id] = makeEl(id);
            return elements[id];
        },
        querySelectorAll: () => [],
        createElement: (tag) => makeEl(tag),
        addEventListener: noop,
        body: makeEl('body'),
        visibilityState: 'hidden',
    };
    const sandbox = {
        console,
        Math,
        Date,
        Intl,
        Number,
        String,
        Array,
        Object,
        JSON,
        Set,
        Map,
        isFinite,
        isNaN,
        parseFloat,
        parseInt,
        encodeURIComponent,
        AbortController: class { constructor() { this.signal = {}; } abort() {} },
        setTimeout: () => 0,
        clearTimeout: () => {},
        setInterval: () => 0,
        clearInterval: () => {},
        document,
        window: { addEventListener: noop, devicePixelRatio: 1 },
        localStorage: {
            _m: {},
            getItem(k) { return this._m[k] ?? null; },
            setItem(k, v) { this._m[k] = String(v); },
        },
    };
    sandbox.global = sandbox;
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync('docs/js/config.js', 'utf8'), sandbox);
    vm.runInContext(fs.readFileSync('docs/js/metrics.js', 'utf8'), sandbox);
    vm.runInContext(fs.readFileSync('docs/js/charts.js', 'utf8'), sandbox);
    vm.runInContext(fs.readFileSync('docs/js/data.js', 'utf8'), sandbox);
    vm.runInContext(fs.readFileSync('docs/js/cards.js', 'utf8'), sandbox);
    // Avoid auto-booting App.init() / tooltip DOM wiring during unit simulation
    const appCode = fs.readFileSync('docs/js/app.js', 'utf8').split('// Boot')[0];
    vm.runInContext(appCode, sandbox);
    return {
        App: vm.runInContext('App', sandbox),
        Cards: vm.runInContext('Cards', sandbox),
        DataService: vm.runInContext('DataService', sandbox),
        CONFIG: vm.runInContext('CONFIG', sandbox),
        elements,
    };
}

const { App, Cards, DataService, CONFIG } = createSandbox();

// 1. Session schedule & trade-date rollover (EST & EDT & Holidays)
const cases = [
    ['2026-12-06T20:59:00-05:00', 'weekend',     'WEEKEND',        '2026-12-04', false],
    ['2026-12-06T21:00:00-05:00', 'overnight',   '23/5 OVERNIGHT', '2026-12-04', false, '2026-12-07'],
    ['2026-12-07T00:45:00-05:00', 'overnight',   '23/5 OVERNIGHT', '2026-12-04', false, '2026-12-07'],
    ['2026-12-07T03:59:00-05:00', 'overnight',   '23/5 OVERNIGHT', '2026-12-04', false, '2026-12-07'],
    ['2026-12-07T04:00:00-05:00', 'pre_market',  'PRE-MARKET',     '2026-12-04', false, '2026-12-07'],
    ['2026-12-07T09:30:00-05:00', 'open',        'MARKET OPEN',    '2026-12-04', true,  '2026-12-07'],
    ['2026-12-07T16:00:00-05:00', 'after_hours', 'AFTER-HOURS',    '2026-12-07', false, '2026-12-07'],
    ['2026-12-07T20:00:00-05:00', 'closed',      'DAILY PAUSE',    '2026-12-07', false, '2026-12-07'],
    ['2026-12-07T21:00:00-05:00', 'overnight',   '23/5 OVERNIGHT', '2026-12-07', false, '2026-12-08'],
    ['2026-12-11T20:00:00-05:00', 'weekend',     'WEEKEND',        '2026-12-11', false],
    ['2026-12-12T21:30:00-05:00', 'weekend',     'WEEKEND',        '2026-12-11', false],
    // Holiday handling: Sun Jan 18 21:30 ET opens into MLK Day (holiday); Mon Jan 19 21:30 ET opens for Tue
    ['2026-01-18T21:30:00-05:00', 'holiday',     'HOLIDAY CLOSED', '2026-01-16', false, '2026-01-19'],
    ['2026-01-19T21:30:00-05:00', 'overnight',   '23/5 OVERNIGHT', '2026-01-16', false, '2026-01-20'],
    // EDT Summer check
    ['2026-07-12T21:15:00-04:00', 'overnight',   '23/5 OVERNIGHT', '2026-07-10', false, '2026-07-13'],
];

for (const [iso, expStatus, expLabel, expPrior, expActive, expTradeDate] of cases) {
    const s = App.getMarketSessionInfo(new Date(iso));
    assert.strictEqual(s.status, expStatus, `${iso}: status expected ${expStatus}, got ${s.status}`);
    assert.strictEqual(s.label, expLabel, `${iso}: label expected ${expLabel}, got ${s.label}`);
    assert.strictEqual(s.priorClose.dateStr, expPrior, `${iso}: priorClose expected ${expPrior}, got ${s.priorClose.dateStr}`);
    assert.strictEqual(s.isMarketActive, expActive, `${iso}: isMarketActive mismatch`);
    if (expTradeDate) {
        assert.strictEqual(s.tradeDateStr, expTradeDate, `${iso}: tradeDateStr expected ${expTradeDate}, got ${s.tradeDateStr}`);
    }
}
assert.ok(CONFIG.refreshIntervalOvernight === 300000, 'overnight polling cadence configured to 5m');

// 2. Partial-bar stripping across overnight / pre / open / post & LSE vs US
const monOvernight = new Date('2026-12-07T00:45:00-05:00');
assert.strictEqual(Cards.isBarUnsettled('BOIL', '2026-12-04', monOvernight), false, 'Fri bar settled on Mon overnight');
assert.strictEqual(Cards.isBarUnsettled('BOIL', '2026-12-07', monOvernight), true, 'Mon bar unsettled on Mon overnight');

const sunOvernight = new Date('2026-12-06T21:30:00-05:00');
assert.strictEqual(Cards.isBarUnsettled('BOIL', '2026-12-04', sunOvernight), false, 'Fri bar settled on Sun 21:30 overnight');
assert.strictEqual(Cards.isBarUnsettled('BOIL', '2026-12-07', sunOvernight), true, 'Mon bar unsettled on Sun 21:30 overnight');

const monAfternoon = new Date('2026-12-07T13:00:00-05:00'); // 18:00 London (LSE closed)
assert.strictEqual(Cards.isBarUnsettled('BOIL', '2026-12-07', monAfternoon), true, 'BOIL Mon bar unsettled at 13:00 ET');
assert.strictEqual(Cards.isBarUnsettled('3NGL.L', '2026-12-07', monAfternoon), false, '3NGL.L Mon bar settled at 13:00 ET (18:00 GMT)');

const monAfterHours = new Date('2026-12-07T17:00:00-05:00');
assert.strictEqual(Cards.isBarUnsettled('BOIL', '2026-12-07', monAfterHours), false, 'BOIL Mon bar settled at 17:00 ET');

const histWithPartial = [
    { date: '2026-12-03', close: 18.88, volume: 3000000 },
    { date: '2026-12-04', close: 17.71, volume: 4817228 },
    { date: '2026-12-07', close: 17.50, volume: 1200 },
];
assert.strictEqual(Cards.settledHistory('BOIL', histWithPartial, monOvernight).length, 2, 'settledHistory strips Mon partial bar during 23/5 overnight');
assert.strictEqual(Cards.settledHistory('BOIL', histWithPartial, monAfterHours).length, 3, 'settledHistory keeps Mon settled bar after 16:00 ET');

// 3. Yahoo Finance fulldayPrice parsing & weekend bar filter + Card extended pill
const mockYahoo = {
    chart: {
        result: [{
            meta: {
                symbol: 'BOIL',
                currency: 'USD',
                exchangeName: 'PCX',
                hasPrePostMarketData: true,
                regularMarketPrice: 17.71,
                regularMarketVolume: 4817228,
                regularMarketTime: 1796418000,
                fulldayPrice: 17.46,
                fulldayChangePercent: -7.521, // Yahoo's T-2 (Dec 3) bug
            },
            timestamp: [
                Math.floor(Date.parse('2026-12-03T14:30:00Z') / 1000),
                Math.floor(Date.parse('2026-12-04T14:30:00Z') / 1000),
                Math.floor(Date.parse('2026-12-06T22:00:00Z') / 1000), // hypothetical Sunday bar
            ],
            indicators: {
                quote: [{
                    open: [19.0, 18.5, 17.5],
                    high: [19.2, 18.7, 17.6],
                    low: [18.4, 17.6, 17.4],
                    close: [18.88, 17.71, 17.46],
                    volume: [3000000, 4817228, 500],
                }],
            },
        }],
    },
};
const parsed = DataService.parseYahooResponse('BOIL', mockYahoo);
assert.strictEqual(parsed.data.length, 2, 'parseYahooResponse filters weekend bars');
assert.strictEqual(parsed.fulldayPrice, 17.46, 'parseYahooResponse exposes fulldayPrice');
assert.strictEqual(parsed.hasPrePostMarketData, true, 'parseYahooResponse exposes hasPrePostMarketData');

const extFmt = Cards._formatExtendedQuote({
    price: 17.71,
    extendedPrice: 17.46,
    extendedChangePct: ((17.46 - 17.71) / 17.71) * 100,
    extendedSession: 'overnight',
});
assert.strictEqual(extFmt.visible, true);
assert.strictEqual(extFmt.cls, 'negative');
assert.ok(extFmt.html.includes('23/5') && extFmt.html.includes('17.46') && extFmt.html.includes('-1.41%'), `Extended quote pill formatted accurately vs Fri close: ${extFmt.html}`);

// 4. Python data_pipeline._market_status parity
const pyScript = `
import sys, json
from datetime import datetime
from zoneinfo import ZoneInfo
sys.path.insert(0, 'scripts')
import data_pipeline
tz = ZoneInfo('America/New_York')
isos = [
    '2026-12-06T20:59:00-05:00',
    '2026-12-06T21:00:00-05:00',
    '2026-12-07T00:45:00-05:00',
    '2026-12-07T04:00:00-05:00',
    '2026-12-07T09:30:00-05:00',
    '2026-12-07T16:00:00-05:00',
    '2026-12-07T20:00:00-05:00',
    '2026-12-07T21:00:00-05:00',
    '2026-12-11T20:00:00-05:00',
    '2026-01-18T21:30:00-05:00',
    '2026-01-19T21:30:00-05:00',
    '2026-07-12T21:15:00-04:00',
]
print(json.dumps([data_pipeline._market_status(datetime.fromisoformat(s).astimezone(tz)) for s in isos]))
`;
const pyStatuses = JSON.parse(execFileSync('python', ['-c', pyScript], { encoding: 'utf8' }));
const expectedPy = ['closed', 'overnight', 'overnight', 'pre_market', 'open', 'after_hours', 'closed', 'overnight', 'closed', 'closed', 'overnight', 'overnight'];
assert.deepStrictEqual(pyStatuses, expectedPy, 'Python _market_status matches 23/5 schedule across all boundaries');

console.log('PASS NYSE 23/5 simulation tests (JS + Python parity verified)');
