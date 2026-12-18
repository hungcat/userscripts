const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');

const scriptPath = path.join(__dirname, '..', '..', 'youtube.com_comfortable-youtube.user.js');
const scriptSource = fs.readFileSync(scriptPath, 'utf8');
const metadataVersion = (scriptSource.match(/^\/\/ @version\s+(\S+)/m) || [])[1];
const WATCH_URL = process.env.CY_E2E_VIDEO_URL || 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
const SHORTS_SOURCE_URL = process.env.CY_E2E_SHORTS_SOURCE_URL || 'https://www.youtube.com/@YouTube/shorts';
const LIVE_URL = process.env.CY_E2E_LIVE_URL || 'https://www.youtube.com/@LofiGirl/live';

async function createYouTubeContext(browser, options = {}) {
    const context = await browser.newContext({
        locale: 'en-US',
        timezoneId: 'UTC',
        viewport: { width: 1280, height: 720 },
    });
    await context.addCookies([
        { name: 'SOCS', value: 'CAI', domain: '.youtube.com', path: '/' },
        { name: 'CONSENT', value: 'YES+cb', domain: '.youtube.com', path: '/' },
    ]);
    await context.addInitScript(({ source, version, seed }) => {
        if (window.top !== window) return;
        const STORE_KEY = '__CY_E2E_GM_STORE__';
        let store = {};
        try {
            const existing = localStorage.getItem(STORE_KEY);
            if (existing) {
                store = JSON.parse(existing);
            } else if (seed) {
                store = Object.assign({}, seed);
                localStorage.setItem(STORE_KEY, JSON.stringify(store));
            }
        } catch (error) {
            store = {};
        }
        const save = () => {
            try {
                localStorage.setItem(STORE_KEY, JSON.stringify(store));
            } catch (error) {
                // ignore storage errors on non-http documents
            }
        };
        window.unsafeWindow = window;
        window.GM_getValue = (key, defaultValue) => (
            Object.prototype.hasOwnProperty.call(store, key) ? store[key] : defaultValue
        );
        window.GM_setValue = (key, value) => {
            store[key] = value;
            save();
        };
        window.GM_listValues = () => Object.keys(store);
        window.GM_deleteValue = (key) => {
            delete store[key];
            save();
        };
        window.GM_registerMenuCommand = () => { };
        window.GM_info = { script: { version } };
        window.__CY_E2E_getStore = () => {
            try {
                return JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
            } catch (error) {
                return {};
            }
        };
        (0, eval)(source);
    }, { source: scriptSource, version: metadataVersion, seed: options.seed || null });
    return context;
}

async function dismissConsent(page) {
    if (!page.url().includes('consent.youtube.com')) return;
    const reject = page.getByRole('button', { name: /reject all|decline/i });
    if (await reject.count()) {
        await reject.first().click().catch(() => { });
        await page.waitForLoadState('domcontentloaded');
    }
}

async function gotoYouTube(page, url) {
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await dismissConsent(page);
    if (response && !response.ok()) {
        throw new Error(`Failed to load ${url}: HTTP ${response.status()}`);
    }
}

async function getActiveVideoInfo(page) {
    return page.evaluate(() => {
        const onShorts = location.pathname.startsWith('/shorts/');
        const video = onShorts
            ? (document.querySelector('#reel-video-renderer video') ||
                Array.from(document.querySelectorAll('video')).find(v => v.readyState > 0 && v.getBoundingClientRect().width > 0))
            : (document.querySelector('#movie_player video') || document.querySelector('video'));
        return video ? {
            readyState: video.readyState,
            playbackRate: video.playbackRate,
            duration: video.duration,
            visible: video.getBoundingClientRect().width > 0,
        } : null;
    });
}

function skipIfBlocked(state) {
    if (!state.blocked) return;
    test.skip(true, `YouTube blocked automated playback (${state.blocked}) at ${state.url} [${state.title}]`);
}

async function readPlaybackState(page, expected) {
    return page.evaluate((rate) => {
        const bodyText = (document.body?.innerText || '').slice(0, 3000);
        const blocked = /Sign in to confirm you[’']re not a bot/i.test(bodyText)
            ? 'bot-check'
            : /Before you continue to YouTube/i.test(bodyText)
                ? 'consent'
                : null;
        if (blocked) {
            return { ok: false, blocked, url: location.href, title: document.title, bodyPreview: bodyText.slice(0, 300) };
        }
        if (!window.CY) return { ok: false, reason: 'window.CY is not available' };
        const onShorts = location.pathname.startsWith('/shorts/');
        const video = onShorts
            ? (document.querySelector('#reel-video-renderer video') ||
                Array.from(document.querySelectorAll('video')).find(v => v.readyState > 0 && v.getBoundingClientRect().width > 0))
            : (document.querySelector('#movie_player video') || document.querySelector('video'));
        const isAd = Boolean(document.querySelector('.ad-showing, .ytp-ad-player-overlay, .ytp-ad-player-overlay-layout'));
        const unavailable = onShorts && !video?.readyState
            ? /Video unavailable|This video isn't available anymore|This video is unavailable/i.test(bodyText)
            : false;
        return {
            ok: Boolean(video && video.readyState >= 1 && Math.abs(video.playbackRate - rate) < 0.001 && (onShorts || (!isAd && !unavailable))),
            unavailable,
            isAd,
            playbackRate: video?.playbackRate ?? null,
            readyState: video?.readyState ?? null,
            duration: video?.duration ?? null,
            url: location.href,
            title: document.title,
            bodyPreview: bodyText.slice(0, 300),
        };
    }, expected);
}

async function waitForPlaybackRate(page, expected, timeout = 60000) {
    const deadline = Date.now() + timeout;
    let lastState = null;
    while (Date.now() < deadline) {
        const state = await readPlaybackState(page, expected);
        lastState = state;
        skipIfBlocked(state);
        if (state.ok) return;

        const skip = page.locator('.ytp-skip-ad-button, .ytp-ad-skip-button, button.ytp-skip-ad-button');
        if (await skip.count().catch(() => 0)) {
            const first = skip.first();
            if (await first.isVisible().catch(() => false)) {
                await first.click({ timeout: 1000 }).catch(() => { });
            }
        }
        const noThanks = page.getByRole('button', { name: /^No thanks$/i });
        if (await noThanks.count().catch(() => 0) && await noThanks.first().isVisible().catch(() => false)) {
            await noThanks.first().click({ timeout: 1000 }).catch(() => { });
        }
        await page.waitForTimeout(500);
    }
    throw new Error(`Timed out waiting for playbackRate ${expected}: ${JSON.stringify(lastState)}`);
}

test('watch page: DOM contract, default 2x, per-channel persistence and reload restore', async ({ browser }) => {
    const context = await createYouTubeContext(browser);
    const page = await context.newPage();

    await gotoYouTube(page, WATCH_URL);
    await waitForPlaybackRate(page, 2);

    const initial = await page.evaluate(() => {
        const player = document.getElementById('movie_player');
        const video = document.querySelector('#movie_player video') || document.querySelector('video');
        const flexy = document.querySelector('ytd-watch-flexy');
        const ownerLink = document.querySelector('ytd-video-owner-renderer > a');
        const channelName = document.querySelector('ytd-video-owner-renderer #channel-name');
        const data = player && typeof player.getVideoData === 'function' ? player.getVideoData() : null;

        return {
            report: window.CY.inspect(),
            diagnosis: window.CY.diagnose(),
            hasPlayer: Boolean(player),
            setPlaybackRate: typeof player?.setPlaybackRate,
            getVideoData: typeof player?.getVideoData,
            getDuration: typeof player?.getDuration,
            flexyVideoId: flexy?.getAttribute('video-id') || null,
            ownerHref: ownerLink?.href || null,
            ownerName: channelName?.textContent?.replace(/\s+/g, ' ').trim() || null,
            author: data?.author || null,
            playerVideoId: data?.video_id || null,
            isLiveFlag: data?.isLive ?? null,
            videoReadyState: video?.readyState ?? null,
            playbackRate: video?.playbackRate ?? null,
            store: window.__CY_E2E_getStore(),
        };
    });

    expect(initial.report.version).toBe(metadataVersion);
    expect(initial.report.pageType).toBe('standard');
    expect(initial.report.selectors).toEqual({ player: true, video: true, channelLink: true });
    expect(initial.report.features).toEqual({ playbackRate: true, perChannelSettings: true });
    expect(initial.diagnosis.ok).toBe(true);
    expect(initial.diagnosis.version).toBe(metadataVersion);
    expect(initial.diagnosis.pageType).toBe('standard');
    expect(initial.diagnosis.summary.errors).toBe(0);
    const initialDiagnosisChecks = Object.fromEntries(initial.diagnosis.checks.map(check => [check.id, check]));
    expect(initialDiagnosisChecks.player?.ok).toBe(true);
    expect(initialDiagnosisChecks['player.setPlaybackRate']?.ok).toBe(true);
    expect(initialDiagnosisChecks['player.getVideoData']?.ok).toBe(true);
    expect(initialDiagnosisChecks.video?.ok).toBe(true);
    expect(initialDiagnosisChecks['channel-link']?.ok).toBe(true);
    expect(initialDiagnosisChecks['channel-sync']?.ok).toBe(true);
    expect(initialDiagnosisChecks['context-sync']?.ok).toBe(true);
    expect(initialDiagnosisChecks['playback-rate']?.ok).toBe(true);
    expect(initialDiagnosisChecks['playback-rate']?.detail).toContain('expected=2, actual=2');
    expect(initialDiagnosisChecks['rate-listener']?.ok).toBe(true);
    expect(initial.hasPlayer).toBe(true);
    expect(initial.setPlaybackRate).toBe('function');
    expect(initial.getVideoData).toBe('function');
    expect(initial.getDuration).toBe('function');
    expect(initial.flexyVideoId).toBeTruthy();
    expect(initial.ownerHref).toMatch(/^https:\/\/www\.youtube\.com\/(channel|user|c)\/|^https:\/\/www\.youtube\.com\/@/);
    expect(initial.ownerName).toContain(initial.author);
    expect(initial.playerVideoId).toBe(initial.flexyVideoId);
    expect(initial.isLiveFlag).toBe(false);
    expect(initial.videoReadyState).toBeGreaterThanOrEqual(1);
    expect(initial.playbackRate).toBe(2);
    expect(Object.keys(initial.store).filter(key => key.startsWith('CY_PLAYBACKRATE_'))).toEqual([]);

    await page.waitForTimeout(1200);
    await page.evaluate(() => {
        document.getElementById('movie_player').setPlaybackRate(1.5);
    });
    await expect.poll(async () => {
        const store = await page.evaluate(() => window.__CY_E2E_getStore());
        const entry = Object.entries(store).find(([key]) => key.startsWith('CY_PLAYBACKRATE_'));
        return entry ? entry[1] : null;
    }, { timeout: 10000 }).toBe(1.5);

    const savedKey = await page.evaluate(() => {
        const store = window.__CY_E2E_getStore();
        return Object.keys(store).find(key => key.startsWith('CY_PLAYBACKRATE_')) || null;
    });
    expect(savedKey).toMatch(/^CY_PLAYBACKRATE_/);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForPlaybackRate(page, 1.5);
    const restored = await getActiveVideoInfo(page);
    expect(restored.playbackRate).toBe(1.5);
    expect(restored.readyState).toBeGreaterThanOrEqual(1);
    const restoredDiagnosis = await page.evaluate(() => window.CY.diagnose());
    expect(restoredDiagnosis.ok).toBe(true);
    expect(restoredDiagnosis.summary.errors).toBe(0);
    const restoredRateCheck = restoredDiagnosis.checks.find(check => check.id === 'playback-rate');
    expect(restoredRateCheck?.ok).toBe(true);
    expect(restoredRateCheck?.detail).toContain('expected=1.5, actual=1.5');
    await context.close();
});

test('shorts page: script targets the active reel video and applies 2x without per-channel storage', async ({ browser }) => {
    const context = await createYouTubeContext(browser);
    const page = await context.newPage();

    await gotoYouTube(page, SHORTS_SOURCE_URL);
    await dismissConsent(page);
    let shortUrls = [];
    const collectStart = Date.now();
    const shortDeadline = collectStart + 30000;
    while (Date.now() < shortDeadline) {
        const result = await page.evaluate(() => {
            const bodyText = (document.body?.innerText || '').slice(0, 3000);
            const blocked = /Sign in to confirm you[’']re not a bot/i.test(bodyText)
                ? 'bot-check'
                : /Before you continue to YouTube/i.test(bodyText)
                    ? 'consent'
                    : null;
            const hrefs = Array.from(new Set(Array.from(document.querySelectorAll('a[href^="/shorts/"]'))
                .map(anchor => anchor.getAttribute('href'))
                .filter(value => /^\/shorts\/[A-Za-z0-9_-]{6,}/.test(value || ''))
                .map(value => new URL(value, location.origin).href)));
            return { blocked, hrefs, url: location.href, title: document.title };
        });
        skipIfBlocked(result);
        if (result.hrefs.length) {
            shortUrls = result.hrefs.slice(0, 5);
        }
        if (result.hrefs.length >= 5 || (result.hrefs.length >= 1 && Date.now() - collectStart > 8000)) {
            break;
        }
        await page.waitForTimeout(500);
    }
    if (!shortUrls.length) throw new Error(`Could not find a Shorts link at ${SHORTS_SOURCE_URL}`);

    let played = false;
    const shortFailures = [];
    for (const shortUrl of shortUrls) {
        await page.goto(shortUrl, { waitUntil: 'domcontentloaded', timeout: 90000 });
        await dismissConsent(page);
        const deadline = Date.now() + 20000;
        let state = null;
        while (Date.now() < deadline) {
            state = await readPlaybackState(page, 2);
            skipIfBlocked(state);
            if (state.ok || state.unavailable) break;
            await page.waitForTimeout(500);
        }
        if (state?.ok) {
            played = true;
            break;
        }
        shortFailures.push({ url: shortUrl, state });
    }
    if (!played) {
        if (shortFailures.length && shortFailures.every(failure => failure.state?.unavailable)) {
            test.skip(true, `All Shorts candidates were unavailable from this network: ${shortFailures.map(failure => failure.url).join(', ')}`);
        }
        throw new Error(`Could not play any Shorts candidate from ${SHORTS_SOURCE_URL}: ${JSON.stringify(shortFailures[shortFailures.length - 1])}`);
    }

    const state = await page.evaluate(() => {
        const videos = Array.from(document.querySelectorAll('video')).map(video => ({
            readyState: video.readyState,
            playbackRate: video.playbackRate,
            visible: video.getBoundingClientRect().width > 0,
            inReel: Boolean(video.closest('#reel-video-renderer') || video.closest('ytd-reel-video-renderer')),
        }));
        const active = document.querySelector('#reel-video-renderer video') ||
            Array.from(document.querySelectorAll('video')).find(video => video.readyState > 0 && video.getBoundingClientRect().width > 0);
        return {
            report: window.CY.inspect(),
            diagnosis: window.CY.diagnose(),
            activeRate: active?.playbackRate ?? null,
            activeReadyState: active?.readyState ?? null,
            videos,
            store: window.__CY_E2E_getStore(),
        };
    });

    expect(state.report.pageType).toBe('shorts');
    expect(state.report.selectors.video).toBe(true);
    expect(state.report.selectors.channelLink).toBe(false);
    expect(state.report.features).toEqual({ playbackRate: true, perChannelSettings: false });
    expect(state.diagnosis.ok).toBe(true);
    expect(state.diagnosis.pageType).toBe('shorts');
    expect(state.diagnosis.summary.errors).toBe(0);
    const shortsDiagnosisChecks = Object.fromEntries(state.diagnosis.checks.map(check => [check.id, check]));
    expect(shortsDiagnosisChecks.player).toBeUndefined();
    expect(shortsDiagnosisChecks.video?.ok).toBe(true);
    expect(shortsDiagnosisChecks['playback-rate']?.ok).toBe(true);
    expect(shortsDiagnosisChecks['playback-rate']?.detail).toContain('expected=2, actual=2');
    expect(shortsDiagnosisChecks['rate-listener']?.ok).toBe(true);
    expect(state.activeReadyState).toBeGreaterThanOrEqual(1);
    expect(state.activeRate).toBe(2);
    expect(state.videos.some(video => video.visible && video.readyState >= 1 && video.playbackRate === 2)).toBe(true);
    expect(Object.keys(state.store).filter(key => key.startsWith('CY_PLAYBACKRATE_'))).toEqual([]);
    await context.close();
});

test('live page: live detection keeps playback at 1x and does not save live rate changes', async ({ browser }) => {
    const context = await createYouTubeContext(browser);
    const page = await context.newPage();

    await gotoYouTube(page, LIVE_URL);
    const liveDeadline = Date.now() + 60000;
    let liveReady = false;
    let liveLast = null;
    while (Date.now() < liveDeadline) {
        const result = await page.evaluate(() => {
            const bodyText = (document.body?.innerText || '').slice(0, 3000);
            const blocked = /Sign in to confirm you[’']re not a bot/i.test(bodyText)
                ? 'bot-check'
                : /Before you continue to YouTube/i.test(bodyText)
                    ? 'consent'
                    : null;
            const unavailable = /Video unavailable|This content isn't available/i.test(bodyText);
            const video = document.querySelector('#movie_player video') || document.querySelector('video');
            return {
                blocked,
                unavailable,
                ready: Boolean(window.CY && video && video.readyState >= 1 && window.CY.inspect()?.features?.perChannelSettings),
                url: location.href,
                title: document.title,
                bodyPreview: bodyText.slice(0, 300),
            };
        });
        liveLast = result;
        skipIfBlocked(result);
        if (result.unavailable) {
            test.skip(true, `Live page is unavailable from this network at ${result.url} [${result.title}]: ${result.bodyPreview}`);
        }
        if (result.ready) {
            liveReady = true;
            break;
        }
        await page.waitForTimeout(500);
    }
    if (!liveReady) throw new Error(`Live page did not become ready at ${LIVE_URL}: ${JSON.stringify(liveLast)}`);
    await page.waitForTimeout(1000);

    const state = await page.evaluate(() => {
        const player = document.getElementById('movie_player');
        const video = document.querySelector('#movie_player video') || document.querySelector('video');
        const data = player && typeof player.getVideoData === 'function' ? player.getVideoData() : null;
        return {
            url: location.href,
            report: window.CY.inspect(),
            diagnosis: window.CY.diagnose(),
            playbackRate: video?.playbackRate ?? null,
            duration: video?.duration ?? null,
            isLiveFlag: data?.isLive ?? null,
            isWindowedLiveFlag: data?.isWindowedLive ?? null,
            liveBadgeCount: document.getElementsByClassName('ytp-live').length,
            store: window.__CY_E2E_getStore(),
        };
    });

    const hasLiveSignal = state.isLiveFlag === true || state.isWindowedLiveFlag === true ||
        state.duration === Infinity || state.liveBadgeCount > 0;
    test.skip(!hasLiveSignal, `Live URL is not currently live: ${LIVE_URL}`);

    expect(state.report.pageType).toBe('standard');
    expect(state.report.selectors).toEqual({ player: true, video: true, channelLink: true });
    expect(state.report.features).toEqual({ playbackRate: true, perChannelSettings: true });
    expect(state.playbackRate).toBe(1);
    expect(state.diagnosis.ok).toBe(true);
    expect(state.diagnosis.pageType).toBe('standard');
    expect(state.diagnosis.summary.errors).toBe(0);
    const liveDiagnosisChecks = Object.fromEntries(state.diagnosis.checks.map(check => [check.id, check]));
    expect(liveDiagnosisChecks.live?.ok).toBe(true);
    expect(liveDiagnosisChecks.live?.detail).toContain('Live stream detected');
    expect(liveDiagnosisChecks['playback-rate']?.ok).toBe(true);
    expect(liveDiagnosisChecks['playback-rate']?.detail).toContain('expected=1, actual=1');

    await page.waitForTimeout(1200);
    await page.evaluate(() => {
        const video = document.querySelector('#movie_player video') || document.querySelector('video');
        video.playbackRate = 1.5;
    });
    await page.waitForTimeout(300);
    const stored = await page.evaluate(() => window.__CY_E2E_getStore());
    expect(Object.keys(stored).filter(key => key.startsWith('CY_PLAYBACKRATE_'))).toEqual([]);
    await context.close();
});
