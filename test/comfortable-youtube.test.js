const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const scriptPath = path.join(__dirname, '..', 'youtube.com_comfortable-youtube.user.js');
const scriptSource = fs.readFileSync(scriptPath, 'utf8');
const metadataVersion = (scriptSource.match(/^\/\/ @version\s+(\S+)/m) || [])[1];

function createHarness(options = {}) {
    let now = 0;
    let nextTimerId = 1;
    const timers = new Map();

    function fakeSetTimeout(fn, ms = 0, ...args) {
        const id = nextTimerId++;
        timers.set(id, { fn, args, time: now + ms });
        return id;
    }

    function fakeClearTimeout(id) {
        timers.delete(id);
    }

    function advance(ms) {
        const target = now + ms;
        while (true) {
            let next = null;
            for (const [id, timer] of timers) {
                if (!next || timer.time < next.timer.time || (timer.time === next.timer.time && id < next.id)) {
                    next = { id, timer };
                }
            }
            if (!next || next.timer.time > target) break;
            now = next.timer.time;
            timers.delete(next.id);
            next.timer.fn(...next.timer.args);
        }
        now = target;
    }

    function createVideo(initialRate) {
        const eventListeners = {};
        let rate = initialRate;
        const video = {
            readyState: 1,
            duration: 120,
            dataset: {},
            addEventListener(type, fn) {
                (eventListeners[type] || (eventListeners[type] = [])).push(fn);
            },
            dispatchEvent(type) {
                for (const fn of [...(eventListeners[type] || [])]) {
                    fn.call(video, { type, target: video });
                }
            },
        };
        Object.defineProperty(video, 'playbackRate', {
            get() { return rate; },
            set(value) {
                if (rate === value) return;
                rate = value;
                video.dispatchEvent('ratechange');
            },
            enumerable: true,
        });
        return video;
    }

    const initialUrl = options.url || 'https://www.youtube.com/watch?v=VIDEO_A';
    const parsedInitialUrl = new URL(initialUrl);
    const inferredVideoId = parsedInitialUrl.searchParams.get('v') ||
        (parsedInitialUrl.pathname.match(/^\/(?:shorts|live)\/([^/?#]+)/) || [])[1] || null;
    const location = { href: initialUrl, pathname: parsedInitialUrl.pathname };

    const documentListeners = {};
    const windowListeners = {};
    const store = new Map(Object.entries(options.store || {}));
    const commands = new Map();
    const alerts = [];

    const video = createVideo(options.initialRate === undefined ? 1 : options.initialRate);
    if (options.readyState !== undefined) video.readyState = options.readyState;
    if (options.duration !== undefined) video.duration = options.duration;

    const flexy = {
        attrs: {},
        getAttribute(name) {
            return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
        },
    };
    const ownerHref = options.ownerHref === undefined ? 'https://www.youtube.com/channel/UC_A' : options.ownerHref;
    const ownerText = options.ownerText === undefined ? 'Channel A' : options.ownerText;
    const author = options.author === undefined ? ownerText : options.author;
    const ownerLink = { href: ownerHref, textContent: ownerText };
    const channelName = {
        get textContent() {
            return ownerLink.textContent;
        },
    };

    let env;
    const player = {
        calls: [],
        getVideoData() {
            return Object.assign({}, env.playerData);
        },
        getDuration() {
            return env.video.duration;
        },
        setPlaybackRate(rate) {
            this.calls.push(rate);
            env.video.playbackRate = rate;
        },
    };

    const document = {
        body: {
            innerText: options.bodyText || '',
        },
        addEventListener(type, fn) {
            (documentListeners[type] || (documentListeners[type] = [])).push(fn);
        },
        getElementById(id) {
            return id === 'movie_player' && env.apiEnabled ? env.player : null;
        },
        getElementsByTagName(tagName) {
            return String(tagName).toLowerCase() === 'video' && env.video ? [env.video] : [];
        },
        getElementsByClassName(className) {
            return className === 'ytp-live' && env.liveBadge ? [{}] : [];
        },
        querySelector(selector) {
            if (selector === 'ytd-watch-flexy') return env.flexy;
            if (selector === 'ytd-video-owner-renderer > a') return env.ownerLink;
            if (selector === 'ytd-video-owner-renderer #channel-name') return channelName;
            if (selector === 'ytd-reel-video-renderer[is-active]') return env.activeReel;
            if (selector === '#reel-video-renderer video, ytd-reel-video-renderer[is-active] video') return env.video;
            return null;
        },
        querySelectorAll(selector) {
            if (selector === 'ytd-video-owner-renderer a[href]') return env.ownerLink ? [env.ownerLink] : [];
            return [];
        },
    };

    const window = {
        location,
        setTimeout: fakeSetTimeout,
        clearTimeout: fakeClearTimeout,
        __CY_DEBUG__: false,
        addEventListener(type, fn) {
            (windowListeners[type] || (windowListeners[type] = [])).push(fn);
        },
        alert(message) {
            alerts.push(String(message));
        },
        confirm() {
            return options.confirm === undefined ? true : options.confirm;
        },
    };

    env = {
        location,
        video,
        player,
        flexy,
        ownerLink,
        apiEnabled: options.apiEnabled !== false,
        liveBadge: Boolean(options.liveBadge),
        activeReel: null,
        playerData: { video_id: inferredVideoId, author, isLive: Boolean(options.liveFlag) },
        navigate(url) {
            location.href = url;
            location.pathname = new URL(url).pathname;
        },
        dispatchNavigate() {
            for (const fn of [...(documentListeners['yt-navigate-finish'] || [])]) {
                fn({ type: 'yt-navigate-finish' });
            }
        },
    };

    if (options.flexyVideoId !== null) {
        const flexyVideoId = options.flexyVideoId === undefined ? inferredVideoId : options.flexyVideoId;
        if (flexyVideoId !== undefined && flexyVideoId !== null) flexy.attrs['video-id'] = flexyVideoId;
    }

    const context = {
        document,
        window,
        unsafeWindow: {},
        URL,
        URLSearchParams,
        setTimeout: fakeSetTimeout,
        clearTimeout: fakeClearTimeout,
        console: {
            log() { },
            info() { },
            warn() { },
            error: (...args) => console.error(...args),
        },
        GM_getValue(key, defaultValue) {
            return store.has(key) ? store.get(key) : defaultValue;
        },
        GM_setValue(key, value) {
            store.set(key, value);
        },
        GM_listValues() {
            return Array.from(store.keys());
        },
        GM_deleteValue(key) {
            store.delete(key);
        },
        GM_registerMenuCommand(name, fn) {
            commands.set(name, fn);
        },
        GM_info: { script: { version: metadataVersion } },
    };

    vm.createContext(context);
    vm.runInContext(scriptSource, context, { filename: scriptPath });

    return { env, video, player, store, commands, alerts, advance, context };
}

test('exposes metadata version and read-only diagnostics without production self-tests', () => {
    const h = createHarness();
    assert.match(metadataVersion, /^\d+\.\d+\.\d+$/);
    assert.equal(h.context.unsafeWindow.CY.version, metadataVersion);
    assert.equal(typeof h.context.unsafeWindow.CY.inspect, 'function');
    assert.equal(typeof h.context.unsafeWindow.CY.diagnose, 'function');
    assert.equal(h.context.unsafeWindow.CY.runTests, undefined);
    const report = h.context.unsafeWindow.CY.inspect();
    assert.equal(report.version, metadataVersion);
    assert.equal(report.pageType, 'standard');
    assert.equal(report.selectors.channelLink, true);
});

function indexChecks(report) {
    return Object.fromEntries(report.checks.map(check => [check.id, check]));
}

test('diagnose reports a compatible watch page without mutating playback or storage', () => {
    const h = createHarness({ store: {} });
    const initialStore = new Map(h.store);
    const report = h.context.unsafeWindow.CY.diagnose();

    assert.equal(report.ok, true);
    assert.equal(report.version, metadataVersion);
    assert.equal(report.pageType, 'standard');
    assert.equal(report.summary.errors, 0);
    assert.equal(report.summary.warnings, 0);
    const checks = indexChecks(report);
    for (const id of [
        'page',
        'player',
        'player.setPlaybackRate',
        'player.getVideoData',
        'player.getDuration',
        'video',
        'flexy-video-id',
        'context-sync',
        'channel-link',
        'channel-sync',
        'live',
        'playback-rate',
        'rate-listener',
    ]) {
        assert.ok(checks[id], `missing check: ${id}`);
        assert.equal(checks[id].ok, true, `${id}: ${checks[id].detail}`);
    }
    assert.match(checks['playback-rate'].detail, /expected=2, actual=2/);
    assert.equal(h.video.playbackRate, 2);
    assert.deepEqual(h.store, initialStore);
    assert.deepEqual(h.player.calls, [2]);
});

test('diagnose reports a missing player and unapplied rate as errors', () => {
    const h = createHarness({ apiEnabled: false });
    const report = h.context.unsafeWindow.CY.diagnose();

    assert.equal(report.ok, false);
    const checks = indexChecks(report);
    assert.equal(checks.player.ok, false);
    assert.equal(checks.player.severity, 'error');
    assert.equal(checks['playback-rate'].ok, false);
    assert.equal(checks['playback-rate'].severity, 'error');
    assert.equal(checks['rate-listener'].ok, false);
    assert.equal(checks['rate-listener'].severity, 'warn');
});

test('diagnose treats the active Shorts video as compatible without the player', () => {
    const h = createHarness({
        url: 'https://www.youtube.com/shorts/SHORT_1',
        apiEnabled: false,
    });
    const report = h.context.unsafeWindow.CY.diagnose();

    assert.equal(report.ok, true);
    assert.equal(report.pageType, 'shorts');
    const checks = indexChecks(report);
    assert.equal(checks.player, undefined);
    assert.equal(checks['shorts-video'].ok, true);
    assert.equal(checks['playback-rate'].ok, true);
    assert.match(checks['playback-rate'].detail, /expected=2, actual=2/);
    assert.equal(checks['rate-listener'].ok, true);
});

test('diagnose reports live streams as 1x and keeps saved rates untouched', () => {
    const h = createHarness({
        liveFlag: true,
        duration: 120,
        initialRate: 2,
        store: { CY_PLAYBACKRATE_UC_A: 1.5 },
        ownerHref: 'https://www.youtube.com/channel/UC_A',
        ownerText: 'Channel A',
        author: 'Channel A',
    });
    const report = h.context.unsafeWindow.CY.diagnose();

    assert.equal(report.ok, true);
    const checks = indexChecks(report);
    assert.equal(checks.live.ok, true);
    assert.match(checks.live.detail, /Live stream detected/);
    assert.equal(checks['playback-rate'].ok, true);
    assert.match(checks['playback-rate'].detail, /expected=1, actual=1/);
    assert.equal(h.store.get('CY_PLAYBACKRATE_UC_A'), 1.5);
});

test('diagnose reports a guarded rate mismatch as a warning', () => {
    const h = createHarness({ store: {} });
    h.video.playbackRate = 1.5;
    const report = h.context.unsafeWindow.CY.diagnose();

    assert.equal(report.ok, true);
    const checks = indexChecks(report);
    assert.equal(checks['playback-rate'].ok, false);
    assert.equal(checks['playback-rate'].severity, 'warn');
    assert.match(checks['playback-rate'].detail, /expected=2, actual=1\.5/);
    assert.match(checks['playback-rate'].detail, /guard active/);
    assert.equal(h.store.size, 0);
});

test('diagnose warns when YouTube shows a bot check or navigation is still syncing', () => {
    const bot = createHarness({ bodyText: 'Sign in to confirm you\u2019re not a bot' });
    const botReport = bot.context.unsafeWindow.CY.diagnose();
    const botChecks = indexChecks(botReport);
    assert.equal(botChecks.environment.ok, false);
    assert.equal(botChecks.environment.severity, 'warn');

    const mismatch = createHarness({ ownerText: 'Channel A', author: 'Channel B' });
    const mismatchReport = mismatch.context.unsafeWindow.CY.diagnose();
    const mismatchChecks = indexChecks(mismatchReport);
    assert.equal(mismatchChecks['channel-sync'].ok, false);
    assert.equal(mismatchChecks['channel-sync'].severity, 'warn');
    assert.match(mismatchChecks['channel-sync'].detail, /owner="Channel A", author="Channel B"/);
});

test('diagnose reports unsupported pages without throwing', () => {
    const h = createHarness({ url: 'https://www.youtube.com/feed/subscriptions' });
    const report = h.context.unsafeWindow.CY.diagnose();

    assert.equal(report.ok, false);
    assert.equal(report.pageType, null);
    assert.equal(report.checks.length, 1);
    assert.equal(report.checks[0].id, 'page');
    assert.equal(report.checks[0].ok, false);
    assert.equal(report.checks[0].severity, 'error');
});

test('restores saved per-channel speed and persists later user changes', () => {
    const h = createHarness({
        store: { CY_PLAYBACKRATE_UC_A: 1.5 },
        ownerHref: 'https://www.youtube.com/channel/UC_A',
    });
    assert.equal(h.video.playbackRate, 1.5);
    assert.deepEqual(h.player.calls, [1.5]);
    assert.equal(h.store.get('CY_PLAYBACKRATE_UC_A'), 1.5);

    h.advance(1500);
    h.video.playbackRate = 1.75;
    assert.equal(h.store.get('CY_PLAYBACKRATE_UC_A'), 1.75);
});

test('first-time channels default to 2x without overwriting storage from the programmatic apply', () => {
    const h = createHarness({ store: {} });
    assert.equal(h.video.playbackRate, 2);
    assert.deepEqual(h.player.calls, [2]);
    assert.equal(h.store.has('CY_PLAYBACKRATE_UC_A'), false);
});

test('parses channel, handle, user, and legacy custom channel URLs', () => {
    const cases = [
        ['https://www.youtube.com/channel/UC_HANDLE_TEST', 'CY_PLAYBACKRATE_UC_HANDLE_TEST'],
        ['https://www.youtube.com/@example', 'CY_PLAYBACKRATE_@example'],
        ['https://www.youtube.com/user/legacyuser', 'CY_PLAYBACKRATE_legacyuser'],
        ['https://www.youtube.com/c/legacycustom', 'CY_PLAYBACKRATE_legacycustom'],
    ];
    for (const [href, key] of cases) {
        const h = createHarness({
            store: { [key]: 1.25 },
            ownerHref: href,
            ownerText: 'Channel A',
            author: 'Channel A',
        });
        assert.equal(h.video.playbackRate, 1.25, href);
    }
});

test('rejects relative or non-YouTube channel links', () => {
    for (const href of ['not a URL', 'https://example.com/channel/UC_A', '/channel/UC_A']) {
        const h = createHarness({ store: {}, ownerHref: href });
        assert.equal(h.video.playbackRate, 1, href);
        h.advance(1000);
        assert.equal(h.video.playbackRate, 1, href);
    }
});

test('SPA navigation waits for matching video and channel DOM before applying speed', () => {
    const h = createHarness({
        store: { CY_PLAYBACKRATE_UC_A: 1.5, CY_PLAYBACKRATE_UC_B: 1.25 },
        ownerHref: 'https://www.youtube.com/channel/UC_A',
        ownerText: 'Channel A',
        author: 'Channel A',
    });
    assert.equal(h.video.playbackRate, 1.5);
    h.advance(1500);

    // URL changes first, but video DOM and player metadata still belong to A.
    h.env.navigate('https://www.youtube.com/watch?v=VIDEO_B');
    h.env.dispatchNavigate();
    h.advance(1000);
    assert.equal(h.video.playbackRate, 1.5);

    // Video DOM and player metadata update, but the owner link is still stale.
    h.env.flexy.attrs['video-id'] = 'VIDEO_B';
    h.env.playerData.video_id = 'VIDEO_B';
    h.env.playerData.author = 'Channel B';
    h.advance(1000);
    assert.equal(h.video.playbackRate, 1.5);

    // The owner link catches up and the saved speed for B is applied.
    h.env.ownerLink.href = 'https://www.youtube.com/channel/UC_B';
    h.env.ownerLink.textContent = 'Channel B';
    h.advance(500);
    assert.equal(h.video.playbackRate, 1.25);
    assert.equal(h.store.get('CY_PLAYBACKRATE_UC_A'), 1.5);
    assert.equal(h.store.get('CY_PLAYBACKRATE_UC_B'), 1.25);
});

test('ignores ratechange events while navigation context is stale', () => {
    const h = createHarness({
        store: { CY_PLAYBACKRATE_UC_A: 1.5 },
        ownerHref: 'https://www.youtube.com/channel/UC_A',
        ownerText: 'Channel A',
        author: 'Channel A',
    });
    h.advance(1500);

    h.env.navigate('https://www.youtube.com/watch?v=VIDEO_B');
    h.env.dispatchNavigate();
    h.video.playbackRate = 1.75;

    assert.equal(h.store.get('CY_PLAYBACKRATE_UC_A'), 1.5);
    assert.equal(h.store.has('CY_PLAYBACKRATE_UC_B'), false);
});

test('keeps live streams at 1x and does not persist rate changes for live content', () => {
    const h = createHarness({
        duration: Infinity,
        initialRate: 2,
        store: { CY_PLAYBACKRATE_UC_A: 1.5 },
        ownerHref: 'https://www.youtube.com/channel/UC_A',
        ownerText: 'Channel A',
        author: 'Channel A',
    });
    assert.equal(h.video.playbackRate, 1);

    h.advance(1500);
    h.video.playbackRate = 2;
    assert.equal(h.store.get('CY_PLAYBACKRATE_UC_A'), 1.5);
});

test('detects live streams from the player badge when duration is not available', () => {
    const h = createHarness({
        duration: NaN,
        initialRate: 2,
        liveBadge: true,
        ownerHref: 'https://www.youtube.com/channel/UC_A',
    });
    assert.equal(h.video.playbackRate, 1);
});

test('detects live streams from the player getVideoData live flag', () => {
    const h = createHarness({
        duration: 120,
        initialRate: 2,
        liveFlag: true,
        store: { CY_PLAYBACKRATE_UC_A: 1.5 },
        ownerHref: 'https://www.youtube.com/channel/UC_A',
    });
    assert.equal(h.video.playbackRate, 1);
    assert.equal(h.store.get('CY_PLAYBACKRATE_UC_A'), 1.5);
});

test('supports channel /live URLs', () => {
    const h = createHarness({
        url: 'https://www.youtube.com/@example/live',
        flexyVideoId: 'VIDEO_LIVE',
        store: { CY_PLAYBACKRATE_UC_A: 1.25 },
        ownerHref: 'https://www.youtube.com/channel/UC_A',
    });
    assert.equal(h.video.playbackRate, 1.25);
});

test('re-evaluates live state when video metadata loads', () => {
    const h = createHarness({
        duration: NaN,
        store: { CY_PLAYBACKRATE_UC_A: 1.5 },
        ownerHref: 'https://www.youtube.com/channel/UC_A',
    });
    assert.equal(h.video.playbackRate, 1.5);

    h.video.duration = Infinity;
    h.video.dispatchEvent('loadedmetadata');
    assert.equal(h.video.playbackRate, 1);
    assert.equal(h.store.get('CY_PLAYBACKRATE_UC_A'), 1.5);
});

test('waits for the YouTube player API on standard watch pages', () => {
    const h = createHarness({ store: {}, apiEnabled: false });
    assert.equal(h.video.playbackRate, 1);
    h.advance(1000);
    assert.equal(h.video.playbackRate, 1);

    h.env.apiEnabled = true;
    h.advance(500);
    assert.equal(h.video.playbackRate, 2);
    assert.deepEqual(h.player.calls, [2]);
});

test('applies shorts speed directly to the video element without per-channel storage', () => {
    const h = createHarness({
        url: 'https://www.youtube.com/shorts/SHORT_1',
        store: { CY_PLAYBACKRATE_UC_A: 1.5 },
        ownerHref: 'https://www.youtube.com/channel/UC_A',
        ownerText: 'Channel A',
        author: 'Channel A',
    });
    assert.equal(h.video.playbackRate, 2);
    assert.deepEqual(h.player.calls, []);
    assert.equal(h.store.get('CY_PLAYBACKRATE_UC_A'), 1.5);
    assert.equal(h.store.size, 1);
});

test('menu command resets only saved playback speeds', () => {
    const h = createHarness({
        store: {
            CY_PLAYBACKRATE_UC_A: 1.5,
            CY_PLAYBACKRATE_UC_B: 2,
            OTHER_SETTING: 'keep',
        },
    });
    const reset = h.commands.get('Reset saved playback speeds');
    assert.equal(typeof reset, 'function');
    reset();
    assert.equal(h.store.has('CY_PLAYBACKRATE_UC_A'), false);
    assert.equal(h.store.has('CY_PLAYBACKRATE_UC_B'), false);
    assert.equal(h.store.get('OTHER_SETTING'), 'keep');
    assert.match(h.alerts[h.alerts.length - 1], /Deleted 2/);
});

test('menu command keeps saved speeds when confirmation is cancelled', () => {
    const h = createHarness({
        confirm: false,
        store: {
            CY_PLAYBACKRATE_UC_A: 1.5,
            CY_PLAYBACKRATE_UC_B: 2,
        },
    });
    const reset = h.commands.get('Reset saved playback speeds');
    reset();
    assert.equal(h.store.get('CY_PLAYBACKRATE_UC_A'), 1.5);
    assert.equal(h.store.get('CY_PLAYBACKRATE_UC_B'), 2);
    assert.equal(h.alerts.length, 0);
});

test('menu command prefers the page confirm dialog over the sandbox window', () => {
    const h = createHarness({
        store: { CY_PLAYBACKRATE_UC_A: 1.5 },
        confirm: false,
    });
    let prompt = null;
    const unsafeAlerts = [];
    h.context.unsafeWindow.confirm = message => {
        prompt = message;
        return false;
    };
    h.context.unsafeWindow.alert = message => unsafeAlerts.push(message);
    const reset = h.commands.get('Reset saved playback speeds');
    reset();
    assert.match(prompt, /Delete 1 saved playback speed/);
    assert.equal(h.store.get('CY_PLAYBACKRATE_UC_A'), 1.5);
    assert.deepEqual(unsafeAlerts, []);

    h.context.unsafeWindow.confirm = () => true;
    reset();
    assert.equal(h.store.has('CY_PLAYBACKRATE_UC_A'), false);
    assert.match(unsafeAlerts[0], /Deleted 1/);
});
