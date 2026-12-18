// ==UserScript==
// @name         Comfortable YouTube
// @namespace    https://github.com/hungcat/userscripts/
// @version      0.9.1
// @description  Remember playback speed for each channel and make YouTube more comfortable to watch
// @author       hungcat
// @match        *://www.youtube.com/*
// @exclude      *://www.youtube.com/tv*
// @exclude      *://www.youtube.com/embed/*
// @exclude      *://www.youtube.com/live_chat*
// @run-at       document-idle
// @noframes
// @license      MIT
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_listValues
// @grant        GM_deleteValue
// @grant        GM_registerMenuCommand
// @grant        GM_info
// @grant        unsafeWindow
// @updateURL    https://github.com/hungcat/userscripts/raw/main/youtube.com_comfortable-youtube.user.js
// @downloadURL  https://github.com/hungcat/userscripts/raw/main/youtube.com_comfortable-youtube.user.js
// @supportURL   https://github.com/hungcat/userscripts/
// ==/UserScript==

(function (d, Util, YT) {
    'use strict';

    const SETTINGS_PREFIX = 'CY_PLAYBACKRATE_';
    const RATE_CHANGE_GUARD_MS = 1000;
    const OWNER_SYNC_GRACE_MS = 5000;
    const VERSION = (typeof GM_info !== 'undefined' && GM_info.script && GM_info.script.version) || 'unknown';

    let lastCompatibilityWarning = '';
    let compatibilityTimer = null;
    let contextUpdatedAt = Date.now();
    let rateChangeGuard = null;

    d.addEventListener('yt-navigate-finish', () => {
        contextUpdatedAt = Date.now();
        scheduleCompatibilityCheck();
        schedulePlayerSetup();
    });

    window.addEventListener('pagehide', cleanup);

    scheduleCompatibilityCheck();
    schedulePlayerSetup();
    registerMenuCommands();

    unsafeWindow.CY = Object.freeze({
        version: VERSION,
        inspect: inspectCompatibility,
        diagnose: diagnoseCompatibility,
    });

    function cleanup() {
        if (compatibilityTimer !== null) {
            clearTimeout(compatibilityTimer);
            compatibilityTimer = null;
        }
        Util.cancelTask(playerReady);
        clearRateChangeGuard();
    }

    function schedulePlayerSetup() {
        Util.tryTask(playerReady, isPlayerReady, 500, 60);
    }

    function isPlayerReady() {
        const pageType = getPageType();
        if (!pageType) return false;
        const video = YT.getVideo();
        if (!video || video.readyState < 1) return false;
        const api = YT.getAPI();
        if (!isVideoContextCurrent(api)) return false;
        if (pageType === 'shorts') return true;
        if (!api || typeof api.setPlaybackRate !== 'function') return false;
        return YT.isOwnerLinkSynced(api, Date.now() - contextUpdatedAt >= OWNER_SYNC_GRACE_MS);
    }

    function playerReady() {
        inspectCompatibility();
        if (!isPlayerReady()) return;
        applyCurrentPlaybackRate();
        attachVideoListeners(YT.getVideo());
    }

    function applyCurrentPlaybackRate() {
        const api = YT.getAPI();
        const video = YT.getVideo();
        if (!video || !isVideoContextCurrent(api)) return;
        const key = getPlaybackRateKey();
        const live = YT.isLive(video, api);
        const savedRate = key ? GM_getValue(key, 2) : 2;
        const rate = resolvePlaybackRate(key, live, savedRate);
        if (Math.abs(video.playbackRate - rate) < 0.001) return;
        if (key) guardRateChange(key);
        applyPlaybackRate(api, video, rate, isShortsPage());
    }

    function attachVideoListeners(video) {
        if (video.dataset.CY_SETRATECHANGE) return;
        video.dataset.CY_SETRATECHANGE = '1';
        video.addEventListener('ratechange', function () {
            if (this !== YT.getVideo()) return;
            const api = YT.getAPI();
            if (!isVideoContextCurrent(api)) return;
            const key = getPlaybackRateKey();
            if (!key || YT.isLive(this, api)) return;
            if (isRateChangeGuarded(key)) return;
            GM_setValue(key, this.playbackRate);
        });
        video.addEventListener('loadedmetadata', function () {
            if (this !== YT.getVideo()) return;
            schedulePlayerSetup();
        });
    }

    function guardRateChange(key) {
        clearRateChangeGuard();
        rateChangeGuard = {
            key,
            timer: setTimeout(() => {
                rateChangeGuard = null;
            }, RATE_CHANGE_GUARD_MS),
        };
    }

    function clearRateChangeGuard() {
        if (rateChangeGuard && rateChangeGuard.timer != null) clearTimeout(rateChangeGuard.timer);
        rateChangeGuard = null;
    }

    function isRateChangeGuarded(key) {
        return Boolean(rateChangeGuard && rateChangeGuard.key === key);
    }

    function getPageType() {
        const pathname = window.location.pathname;
        if (/^\/shorts(?:\/|$)/.test(pathname)) return 'shorts';
        if (/^\/watch(?:\/|$)/.test(pathname) || /^\/live(?:\/|$)/.test(pathname) || /\/live\/?$/.test(pathname)) {
            return 'standard';
        }
        return null;
    }

    function isShortsPage() {
        return getPageType() === 'shorts';
    }

    function getCurrentVideoId() {
        try {
            const url = new URL(window.location.href);
            if (/^\/watch(?:\/|$)/.test(url.pathname)) return url.searchParams.get('v');
            const match = url.pathname.match(/^\/(?:shorts|live)\/([^/?#]+)/);
            return match ? match[1] : null;
        } catch (error) {
            return null;
        }
    }

    function getFlexyVideoId() {
        const flexy = d.querySelector('ytd-watch-flexy');
        return flexy && (flexy.getAttribute('video-id') || flexy.videoId) || null;
    }

    function getPlayerVideoId(api) {
        if (!api || typeof api.getVideoData !== 'function') return null;
        try {
            const data = api.getVideoData();
            return data && data.video_id || null;
        } catch (error) {
            return null;
        }
    }

    function getActiveReelVideoId() {
        const activeReel = d.querySelector('ytd-reel-video-renderer[is-active]');
        return activeReel && (activeReel.getAttribute('video-id') || activeReel.getAttribute('data-video-id')) || null;
    }

    function isVideoContextCurrent(api) {
        const pageType = getPageType();
        if (!pageType) return false;
        const urlVideoId = getCurrentVideoId();
        if (pageType === 'shorts') {
            if (!urlVideoId) return true;
            const activeId = getActiveReelVideoId();
            return !activeId || activeId === urlVideoId;
        }
        const flexyVideoId = getFlexyVideoId();
        const expectedVideoId = urlVideoId || flexyVideoId;
        if (urlVideoId && flexyVideoId && flexyVideoId !== urlVideoId) return false;
        const playerVideoId = getPlayerVideoId(api);
        if (expectedVideoId && playerVideoId && playerVideoId !== expectedVideoId) return false;
        if (flexyVideoId && playerVideoId && flexyVideoId !== playerVideoId) return false;
        return true;
    }

    function getPlaybackRateKey() {
        if (isShortsPage()) return null;
        const channelID = YT.getChannelID();
        return channelID ? SETTINGS_PREFIX + channelID : null;
    }

    function inspectCompatibility() {
        const pageType = getPageType();
        if (!pageType) return null;

        const shorts = pageType === 'shorts';
        const selectors = {
            player: Boolean(YT.getAPI()),
            video: Boolean(YT.getVideo()),
            channelLink: !shorts && Boolean(YT.getChannelID()),
        };
        const report = {
            version: VERSION,
            url: window.location.href,
            pageType: shorts ? 'shorts' : 'standard',
            features: {
                playbackRate: selectors.video && (shorts || selectors.player),
                perChannelSettings: !shorts && selectors.channelLink,
            },
            selectors,
        };
        const missingCore = ['video'].filter(name => !selectors[name]);
        if (!shorts && !selectors.player) missingCore.push('player');
        if (missingCore.length) {
            const warningKey = window.location.pathname + ':' + missingCore.join(',');
            if (warningKey !== lastCompatibilityWarning) {
                console.warn('[CY] YouTube DOM compatibility check failed. Missing:', missingCore.join(', '), report);
                lastCompatibilityWarning = warningKey;
            }
        } else {
            lastCompatibilityWarning = '';
        }
        if (window.__CY_DEBUG__) console.info('[CY] compatibility report', report);
        return report;
    }

    function getDiagnosisVideoData(api) {
        if (!api || typeof api.getVideoData !== 'function') return null;
        try {
            const data = api.getVideoData();
            return data && typeof data === 'object' ? data : null;
        } catch (error) {
            return null;
        }
    }

    function getDiagnosisOwnerText() {
        const channelName = d.querySelector('ytd-video-owner-renderer #channel-name');
        if (channelName && channelName.textContent) {
            return String(channelName.textContent).replace(/\s+/g, ' ').trim();
        }
        const ownerLink = d.querySelector('ytd-video-owner-renderer > a');
        return ownerLink && ownerLink.textContent
            ? String(ownerLink.textContent).replace(/\s+/g, ' ').trim()
            : '';
    }

    function addDiagnosisCheck(checks, id, ok, severity, detail) {
        checks.push({ id, ok: Boolean(ok), severity, detail });
    }

    function diagnoseCompatibility() {
        const checks = [];
        const pageType = getPageType();

        if (!pageType) {
            addDiagnosisCheck(checks, 'page', false, 'error', `Unsupported page: ${window.location.pathname}`);
        } else {
            const shorts = pageType === 'shorts';
            const api = YT.getAPI();
            const video = YT.getVideo();
            const videoData = getDiagnosisVideoData(api);

            addDiagnosisCheck(checks, 'page', true, 'error', `${shorts ? 'Shorts' : 'Watch/Live'} page`);

            const body = d.body;
            const bodyText = body && typeof body.innerText === 'string' ? body.innerText.slice(0, 5000) : '';
            if (/Sign in to confirm you[’']re not a bot/i.test(bodyText)) {
                addDiagnosisCheck(checks, 'environment', false, 'warn', 'YouTube is showing a bot-check page; sign in or try again later.');
            } else if (/Before you continue to YouTube/i.test(bodyText)) {
                addDiagnosisCheck(checks, 'environment', false, 'warn', 'YouTube consent page is showing; accept or decline it first.');
            }
            if (d.querySelector('.ad-showing, .ytp-ad-player-overlay, .ytp-ad-player-overlay-layout')) {
                addDiagnosisCheck(checks, 'ad', false, 'warn', 'Advertisement is showing; playback rate changes may be delayed.');
            }

            if (!shorts) {
                addDiagnosisCheck(checks, 'player', Boolean(api), 'error', api ? '#movie_player found' : '#movie_player not found');
                if (api) {
                    const hasSetPlaybackRate = typeof api.setPlaybackRate === 'function';
                    const hasGetVideoData = typeof api.getVideoData === 'function';
                    const hasGetDuration = typeof api.getDuration === 'function';
                    addDiagnosisCheck(checks, 'player.setPlaybackRate', hasSetPlaybackRate, 'error',
                        hasSetPlaybackRate ? 'function available' : 'missing');
                    addDiagnosisCheck(checks, 'player.getVideoData', hasGetVideoData, 'error',
                        hasGetVideoData ? (videoData ? `video_id=${videoData.video_id || 'unknown'}` : 'returned no data') : 'missing');
                    addDiagnosisCheck(checks, 'player.getDuration', hasGetDuration, 'warn',
                        hasGetDuration ? 'function available' : 'missing (falling back to video duration/badge)');
                }
            }

            if (!video) {
                addDiagnosisCheck(checks, 'video', false, 'error', 'Active video element not found');
            } else {
                addDiagnosisCheck(checks, 'video', true, 'error', `Active video found (readyState=${video.readyState})`);
                if (!(video.readyState >= 1)) {
                    addDiagnosisCheck(checks, 'video-ready', false, 'warn', `Video metadata is not loaded yet (readyState=${video.readyState})`);
                }
            }

            if (!shorts) {
                const flexyVideoId = getFlexyVideoId();
                addDiagnosisCheck(checks, 'flexy-video-id', Boolean(flexyVideoId), 'warn',
                    flexyVideoId ? `ytd-watch-flexy[video-id]=${flexyVideoId}` : 'ytd-watch-flexy[video-id] not found');
            }

            const contextCurrent = isVideoContextCurrent(api);
            let contextDetail = `url=${getCurrentVideoId() || 'none'}, flexy=${getFlexyVideoId() || 'none'}, player=${getPlayerVideoId(api) || 'none'}`;
            if (shorts) contextDetail += `, activeReel=${getActiveReelVideoId() || 'none'}`;
            addDiagnosisCheck(checks, 'context-sync', contextCurrent, 'error', contextDetail);

            if (!shorts) {
                const channelId = YT.getChannelID();
                const ownerLink = d.querySelector('ytd-video-owner-renderer > a');
                addDiagnosisCheck(checks, 'channel-link', Boolean(channelId), 'error',
                    channelId ? `channel=${channelId}${ownerLink ? '' : ' (fallback selector)'}` : 'YouTube channel link not found');
                if (channelId && !ownerLink) {
                    addDiagnosisCheck(checks, 'owner-selector', false, 'warn', 'ytd-video-owner-renderer > a not found; fallback link selector used');
                }
                if (channelId) {
                    const synced = YT.isOwnerLinkSynced(api, false);
                    const ownerText = getDiagnosisOwnerText();
                    const author = videoData && videoData.author ? String(videoData.author).trim() : '';
                    const recentNavigation = Date.now() - contextUpdatedAt < OWNER_SYNC_GRACE_MS;
                    addDiagnosisCheck(checks, 'channel-sync', synced, recentNavigation ? 'warn' : 'error',
                        `owner="${ownerText}", author="${author}"${recentNavigation ? ' (navigation in progress?)' : ''}`);
                }
            } else if (video) {
                const reelVideo = d.querySelector('#reel-video-renderer video, ytd-reel-video-renderer[is-active] video');
                addDiagnosisCheck(checks, 'shorts-video', Boolean(reelVideo), 'warn',
                    reelVideo ? 'Active Shorts reel video found' : 'Reel selector not found; fallback video used');
            }

            if (video) {
                const live = YT.isLive(video, api);
                addDiagnosisCheck(checks, 'live', true, 'error', live ? 'Live stream detected (1x enforced)' : 'Not a live stream');

                const key = getPlaybackRateKey();
                const savedRate = key ? GM_getValue(key, 2) : 2;
                const expectedRate = resolvePlaybackRate(key, live, savedRate);
                const actualRate = video.playbackRate;
                const matches = Math.abs(actualRate - expectedRate) < 0.001;
                const guarded = Boolean(rateChangeGuard && rateChangeGuard.key === key);
                let severity = 'error';
                let detail = `expected=${expectedRate}, actual=${actualRate}`;
                if (key) detail += `, key=${key}`;
                if (live) {
                    detail += ', live=true';
                } else if (key) {
                    detail += `, saved=${savedRate}`;
                }
                if (!matches) {
                    if (guarded) {
                        severity = 'warn';
                        detail += ' (rate-change guard active)';
                    } else if (!(video.readyState >= 1)) {
                        severity = 'warn';
                        detail += ' (video metadata not loaded)';
                    }
                }
                addDiagnosisCheck(checks, 'playback-rate', matches, severity, detail);

                if (key && !live) {
                    const numericSaved = Number(savedRate);
                    if (!Number.isFinite(numericSaved) || numericSaved <= 0) {
                        addDiagnosisCheck(checks, 'saved-rate', false, 'warn',
                            `Invalid saved rate for ${key}: ${JSON.stringify(savedRate)} (using 2x)`);
                    }
                }

                const listenerAttached = Boolean(video.dataset && video.dataset.CY_SETRATECHANGE === '1');
                if (listenerAttached) {
                    addDiagnosisCheck(checks, 'rate-listener', true, 'error', 'ratechange listener attached');
                } else {
                    const playerReadyNow = isPlayerReady();
                    addDiagnosisCheck(checks, 'rate-listener', false, playerReadyNow ? 'error' : 'warn',
                        playerReadyNow ? 'ratechange listener is missing' : 'ratechange listener not attached yet (player setup pending)');
                }
            }
        }

        const report = finalizeDiagnosis(checks, pageType);
        logDiagnosis(report);
        return report;
    }

    function finalizeDiagnosis(checks, pageType) {
        const errors = checks.filter(check => !check.ok && check.severity === 'error').length;
        const warnings = checks.filter(check => !check.ok && check.severity === 'warn').length;
        const passed = checks.filter(check => check.ok).length;
        return {
            ok: errors === 0,
            version: VERSION,
            url: window.location.href,
            pageType: pageType === 'shorts' ? 'shorts' : (pageType ? 'standard' : null),
            summary: { passed, warnings, errors },
            checks,
        };
    }

    function logDiagnosis(report) {
        if (typeof console === 'undefined' || !console) return;
        const failed = report.checks.filter(check => !check.ok);
        const status = report.ok ? (report.summary.warnings ? 'OK with warnings' : 'OK') : 'issues found';
        if (typeof console.groupCollapsed === 'function' && typeof console.table === 'function' && typeof console.groupEnd === 'function') {
            console.groupCollapsed(`[CY] diagnose: ${status} (passed=${report.summary.passed}, warnings=${report.summary.warnings}, errors=${report.summary.errors})`);
            console.table(report.checks);
            failed.forEach(check => {
                const logger = check.severity === 'error' && typeof console.error === 'function'
                    ? console.error
                    : (typeof console.warn === 'function' ? console.warn : null);
                if (logger) logger(`[CY] ${check.id}: ${check.detail}`);
            });
            console.groupEnd();
        } else if (typeof console.info === 'function') {
            console.info('[CY] diagnose', report);
        }
    }

    function scheduleCompatibilityCheck() {
        if (compatibilityTimer !== null) clearTimeout(compatibilityTimer);
        compatibilityTimer = setTimeout(() => {
            compatibilityTimer = null;
            inspectCompatibility();
        }, 5000);
    }

    function registerMenuCommands() {
        if (typeof GM_registerMenuCommand !== 'function') return;
        GM_registerMenuCommand('Reset saved playback speeds', resetSavedPlaybackRates);
    }

    function resetSavedPlaybackRates() {
        if (typeof GM_listValues !== 'function' || typeof GM_deleteValue !== 'function') {
            notify('[CY] This userscript manager does not support clearing saved values.');
            return;
        }
        const keys = GM_listValues().filter(key => key.indexOf(SETTINGS_PREFIX) === 0);
        if (!keys.length) {
            notify('[CY] No saved playback speeds.');
            return;
        }
        if (!confirmDialog(`[CY] Delete ${keys.length} saved playback speed(s)?`)) return;
        keys.forEach(key => GM_deleteValue(key));
        notify(`[CY] Deleted ${keys.length} saved playback speed(s).`);
    }

    function getDialogTargets() {
        const targets = [];
        if (typeof unsafeWindow !== 'undefined' && unsafeWindow) targets.push(unsafeWindow);
        targets.push(window);
        return targets;
    }

    function confirmDialog(message) {
        for (const target of getDialogTargets()) {
            try {
                if (target && typeof target.confirm === 'function') {
                    return Boolean(target.confirm(message));
                }
            } catch (error) {
                // Try the next window object (sandboxed confirm may be unavailable).
            }
        }
        return false;
    }

    function notify(message) {
        for (const target of getDialogTargets()) {
            try {
                if (target && typeof target.alert === 'function') {
                    target.alert(message);
                    return;
                }
            } catch (error) {
                // Try the next window object (sandboxed alert may be unavailable).
            }
        }
    }

    function resolvePlaybackRate(playbackRateKey, isLive, savedRate) {
        if (isLive) return 1;
        const rate = Number(playbackRateKey ? savedRate : 2);
        return Number.isFinite(rate) && rate > 0 ? rate : 2;
    }

    function applyPlaybackRate(api, video, rate, shorts) {
        if (shorts || !api || typeof api.setPlaybackRate !== 'function') {
            video.playbackRate = rate;
        } else {
            api.setPlaybackRate(rate);
        }
    }
})(document, (function () {
    const toString = Object.prototype.toString;
    function checkType(obj, type) {
        return toString.call(obj).slice(8, -1).toLowerCase() === type;
    }

    const task_dict = {};
    function cancelTask(task) {
        const stop = task_dict[task];
        if (stop) stop();
    }

    function tryTask(/* task, condition, interval, retry_limit */) {
        const task = checkType(arguments[0], 'function') ? arguments[0] : (() => { }),
            condition = checkType(arguments[1], 'function') ? arguments[1] : (() => true),
            interval = checkType(arguments[2], 'number') ? arguments[2] : 1000,
            retry_limit = checkType(arguments[3], 'number') ? arguments[3] : 100;

        cancelTask(task);
        let stopped = false;
        let attempts = 0;
        let timer = null;

        const stop = () => {
            if (stopped) return;
            stopped = true;
            if (timer !== null) {
                clearTimeout(timer);
                timer = null;
            }
            if (task_dict[task] === stop) delete task_dict[task];
        };

        const attempt = () => {
            if (stopped) return;
            attempts++;
            let ready = false;
            try {
                ready = Boolean(condition());
            } catch (error) {
                console.error('[CY] task condition failed:', error);
            }
            if (ready) {
                stop();
                try {
                    task();
                } catch (error) {
                    console.error('[CY] task failed:', error);
                }
                return;
            }
            if (retry_limit >= 0 && attempts > retry_limit) {
                stop();
                return;
            }
            timer = setTimeout(attempt, interval);
        };

        task_dict[task] = stop;
        attempt();
        return stop;
    }

    return { checkType, tryTask, cancelTask };
})(), (function (d) {
    function parseChannelID(href) {
        try {
            if (typeof href !== 'string' || !/^https?:\/\//i.test(href)) return null;
            const url = new URL(href);
            if (!/(^|\.)youtube\.com$/i.test(url.hostname)) return null;
            const match = url.pathname.match(/^\/(?:(?:channel|user|c)\/([^/]+)|(@[^/]+))/);
            return match ? (match[1] || match[2]) : null;
        } catch (error) {
            return null;
        }
    }

    function getOwnerLink() {
        return d.querySelector('ytd-video-owner-renderer > a');
    }

    function getChannelID() {
        const ownerLink = getOwnerLink();
        const ownerID = ownerLink ? parseChannelID(ownerLink.href) : null;
        if (ownerID) return ownerID;
        const links = d.querySelectorAll('ytd-video-owner-renderer a[href]');
        for (const link of links) {
            const parsed = parseChannelID(link.href);
            if (parsed) return parsed;
        }
        return null;
    }

    function getOwnerText() {
        const channelName = d.querySelector('ytd-video-owner-renderer #channel-name');
        if (channelName && channelName.textContent) return channelName.textContent;
        const ownerLink = getOwnerLink();
        return ownerLink ? ownerLink.textContent : '';
    }

    function normalizeText(value) {
        return String(value || '').replace(/\s+/g, ' ').trim();
    }

    function getVideoData(api) {
        if (!api || typeof api.getVideoData !== 'function') return null;
        try {
            return api.getVideoData();
        } catch (error) {
            return null;
        }
    }

    function isOwnerLinkSynced(api, allowMismatch) {
        const ownerLink = getOwnerLink();
        if (!ownerLink || !parseChannelID(ownerLink.href)) return false;
        const data = getVideoData(api);
        const author = normalizeText(data && data.author);
        const ownerText = normalizeText(getOwnerText());
        if (author && ownerText && !ownerText.includes(author) && !author.includes(ownerText)) {
            return Boolean(allowMismatch);
        }
        return true;
    }

    function isLive(video, api) {
        const data = getVideoData(api);
        if (data && (data.isLive === true || data.isWindowedLive === true)) return true;
        const currentVideo = video || d.getElementsByTagName('video')[0];
        if (currentVideo && currentVideo.duration === Infinity) return true;
        if (api && typeof api.getDuration === 'function') {
            try {
                if (api.getDuration() === Infinity) return true;
            } catch (error) {
                // fall through to the badge check
            }
        }
        return d.getElementsByClassName('ytp-live').length > 0;
    }

    function getVideo() {
        if (/^\/shorts(?:\/|$)/.test(window.location.pathname)) {
            const reelVideo = d.querySelector('#reel-video-renderer video, ytd-reel-video-renderer[is-active] video');
            if (reelVideo) return reelVideo;
            const videos = Array.from(d.getElementsByTagName('video'));
            return videos.find(video => video.readyState > 0) || videos[0];
        }
        return d.querySelector('#movie_player video') || d.getElementsByTagName('video')[0];
    }

    return {
        getAPI: function () { return d.getElementById('movie_player'); },
        getVideo,
        getChannelID,
        parseChannelID,
        isOwnerLinkSynced,
        isLive,
    };
})(document));
