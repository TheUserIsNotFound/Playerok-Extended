// ==UserScript==
// @name         Playerok Extended
// @namespace    playerok-extended
// @version      2.22.1
// @description  Панель под окном «Пополнение Steam» на Playerok (логин, промокоды, конвертер ₽/₴/₸/$), скрытие верхних баннеров (переключатель в меню) и cookie-баннера, кнопка временной почты на /profile/auth.
// @author       TheUserIsNotFound
// @icon         https://playerok.com/favicon-2026/favicon.ico
// @homepageURL  https://github.com/TheUserIsNotFound/Playerok-Extended
// @supportURL   https://github.com/TheUserIsNotFound/Playerok-Extended/issues
// @updateURL    https://github.com/TheUserIsNotFound/Playerok-Extended/releases/latest/download/Playerok-Extended.user.js
// @downloadURL  https://github.com/TheUserIsNotFound/Playerok-Extended/releases/latest/download/Playerok-Extended.user.js
// @match        https://playerok.com/*
// @connect      store.steampowered.com
// @connect      open.er-api.com
// @connect      cdn.jsdelivr.net
// @connect      promokod.pikabu.ru
// @connect      promokodi.net
// @connect      berikod.ru
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @grant        GM_setClipboard
// @grant        GM_openInTab
// @grant        GM_registerMenuCommand
// @grant        GM_unregisterMenuCommand
// @grant        GM_addValueChangeListener
// @run-at       document-idle
// @noframes
// ==/UserScript==

(function () {
    'use strict';

    if (!document.body) return;

    const INIT_GUARD = '__pkeExtendedInitialized';
    const BAR_ID = 'pke-steam-bar';
    const INLINE_BTN_ID = 'pke-inline-login-btn';
    const AUTH_MAIL_BTN_ID = 'pke-auth-tempmail-btn';
    const TOAST_ID = 'pke-toast';

    // Защита от двойного запуска (в т.ч. при двух включённых копиях скрипта)
    if (window[INIT_GUARD] || document.getElementById(TOAST_ID)) return;
    window[INIT_GUARD] = true;

    const OWN_ROOT_IDS = new Set([BAR_ID, INLINE_BTN_ID, AUTH_MAIL_BTN_ID, TOAST_ID]);

    /* ================= КОНСТАНТЫ ================= */
    const DEFAULT_TEMPMAIL_URL = 'https://temp-mail.org/ru/';
    const PIKABU_PROMO_URL = 'https://promokod.pikabu.ru/shops/pleerok';

    const PROMO_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
    const PROMO_BACKOFF_MS = 15 * 60 * 1000;
    const RATE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
    const RATE_BACKOFF_MS = 10 * 60 * 1000;
    const BANNER_SCAN_WINDOW_MS = 6000;
    const COOKIE_SCAN_WINDOW_MS = 6000;

    const VISIBLE_PROMOS_INIT = 4;
    const MAX_CONV_VAL = 1e12;
    const MIN_RATE = 0.0001;
    const MAX_RATE = 1000000;
    const MAX_HTML_LEN = 2000000;
    const MAX_JSON_PARSES_PER_SCRIPT = 150;

    const DEFAULT_RATES = { RUB: 2.0, KZT: 12.0, USD: 0.024 };

    // Порядок валют: рубли, гривны, тенге, доллары
    const CURRENCIES = ['RUB', 'UAH', 'KZT', 'USD'];
    const CUR_SYMBOL = { RUB: '₽', UAH: '₴', KZT: '₸', USD: '$' };
    const CUR_FULL = {
        RUB: 'Рубли (₽)',
        UAH: 'Гривны (₴)',
        KZT: 'Тенге (₸)',
        USD: 'Доллары ($)'
    };
    const FLAG_BY_CUR = { RUB: 'ru', UAH: 'ua', KZT: 'kz', USD: 'us' };

    const RU_MONTHS = Object.assign(Object.create(null), {
        'янв': 0, 'фев': 1, 'мар': 2, 'апр': 3, 'май': 4, 'мая': 4,
        'июн': 5, 'июл': 6, 'авг': 7, 'сен': 8, 'окт': 9, 'ноя': 10, 'дек': 11
    });

    const COOKIE_TEXT_RE = /(?:мы\s+используем\s+cookie|используем\s+cookie-?файлы|we\s+use\s+cookies)/i;

    const KEY_PROMO_CACHE = 'pke.promos.cache.v3';
    const KEY_PROMO_FAIL = 'pke.promos.fail.v3';
    const KEY_LOGIN = 'pke.steam.login.v1';
    const KEY_TEMPMAIL_URL = 'pke.tempmail.url.v1';
    const KEY_RATES_CACHE = 'pke.rates.cache.v2';
    const KEY_RATES_MANUAL = 'pke.rates.manual.v1';
    const KEY_RATES_FAIL = 'pke.rates.fail.v2';
    const KEY_HIDE_BANNERS = 'pke.hide.banners.v1';

    const RATE_SOURCES = [
        {
            url: 'https://open.er-api.com/v6/latest/UAH',
            pick: j => j && j.rates ? { RUB: j.rates.RUB, KZT: j.rates.KZT, USD: j.rates.USD } : null
        },
        {
            url: 'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/uah.min.json',
            pick: j => j && j.uah ? { RUB: j.uah.rub, KZT: j.uah.kzt, USD: j.uah.usd } : null
        }
    ];

    const PROMO_SOURCES = [
        { name: 'promokod.pikabu.ru', url: PIKABU_PROMO_URL },
        { name: 'promokodi.net', url: 'https://promokodi.net/store/playerok/' },
        { name: 'berikod.ru', url: 'https://berikod.ru/shops/playerok/' }
    ];

    const STEAM_LOGIN_ENDPOINTS = [
        'https://store.steampowered.com/steamaccount/addfunds/',
        'https://store.steampowered.com/account/'
    ];

    const PROMO_STOPWORDS = new Set([
        'STEAM', 'PLAYEROK', 'PLEEROK', 'PIKABU', 'PROMOKOD', 'PROMOCODE', 'PROMOKODI',
        'BERIKOD', 'COUPON', 'DISCOUNT', 'HTTP', 'HTTPS', 'HTML', 'HEAD', 'BODY', 'META',
        'JSON', 'NULL', 'TRUE', 'FALSE', 'UNDEFINED', 'NONE', 'AUTO', 'DEFAULT', 'UTF8',
        'RUB', 'UAH', 'KZT', 'USD', 'EUR', 'TELEGRAM', 'GOOGLE', 'YANDEX', 'APPLE',
        'ANDROID', 'WINDOWS', 'BUTTON', 'SUBMIT', 'COPY', 'OPEN', 'CLOSE', 'LOGIN',
        'EMAIL', 'MAIL', 'TEMP', 'CODE', 'OFFER', 'SHOP', 'STORE', 'SALE', 'FREE',
        'BONUS', 'CASHBACK', 'SCRIPT', 'STYLE', 'CLASS', 'TITLE', 'HREF', 'NEXT',
        'NUXT', 'DATA', 'TYPE', 'NAME', 'VALUE', 'INDEX', 'PAGE', 'ITEM', 'CARD',
        'LIST', 'MENU', 'LINK', 'TEXT', 'SPAN', 'FONT', 'ICON', 'LOGO', 'HOME',
        'MAIN', 'INFO', 'HELP', 'MORE', 'SHOW', 'HIDE', 'ACTIVE', 'VALID', 'EXPIRED',
        'ERROR', 'SUCCESS', 'FAILED', 'INVALID', 'UNKNOWN', 'PENDING', 'TIMEOUT',
        'NOT_FOUND', 'FORBIDDEN', 'UNAUTHORIZED', 'INTERNAL_ERROR', 'CANCELED',
        'COMPLETED', 'DELETED', 'DRAFT', 'PUBLISHED', 'EMPTY', 'LOADING', 'RU-RU', 'EN-US'
    ]);

    const FMT_INT = new Intl.NumberFormat('ru-RU');
    const FMT_DEC = new Intl.NumberFormat('ru-RU', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    });

    /* ================= ХЕЛПЕРЫ ================= */
    function safeGetValue(key, fallback) {
        try {
            return GM_getValue(key, fallback);
        } catch (e) {
            return fallback;
        }
    }

    function safeSetValue(key, val) {
        try {
            GM_setValue(key, val);
        } catch (e) {}
    }

    function isTimestampFresh(ts, ttlMs) {
        if (typeof ts !== 'number' || !isFinite(ts) || ts <= 0) return false;
        const now = Date.now();
        return ts <= now + 60000 && (now - ts) < ttlMs;
    }

    function pickFirstString(...vals) {
        for (let i = 0; i < vals.length; i++) {
            if (typeof vals[i] === 'string' && vals[i].trim()) return vals[i];
        }
        return '';
    }

    // Проверка, что цвет нейтральный (без красной рамки ошибок и синих/фиолетовых сезонных акцентов)
    function isNeutralColorStr(colorStr) {
        if (!colorStr || colorStr === 'transparent' || colorStr === 'none') return false;
        const m = colorStr.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)$/);
        if (!m) return false;
        const alpha = m[4] !== undefined ? parseFloat(m[4]) : 1;
        if (!isFinite(alpha) || alpha < 0.03) return false;
        const r = Number(m[1]);
        const g = Number(m[2]);
        const b = Number(m[3]);
        return (Math.max(r, g, b) - Math.min(r, g, b)) <= 28;
    }

    function gmRequestSafe({ url, anonymous = false, responseType, timeout = 9000, onload, onfail }) {
        let settled = false;
        let req = null;

        const failOnce = () => {
            if (settled) return;
            settled = true;
            clearTimeout(watchdog);
            if (onfail) onfail();
        };

        const watchdog = setTimeout(() => {
            if (settled) return;
            try {
                if (req && typeof req.abort === 'function') req.abort();
            } catch (e) {}
            failOnce();
        }, timeout + 1500);

        try {
            const opts = {
                method: 'GET',
                url,
                timeout,
                onload(res) {
                    if (settled) return;
                    settled = true;
                    clearTimeout(watchdog);
                    if (onload) onload(res);
                },
                onerror: failOnce,
                ontimeout: failOnce,
                onabort: failOnce
            };
            if (anonymous) opts.anonymous = true;
            if (responseType) opts.responseType = responseType;
            req = GM_xmlhttpRequest(opts);
        } catch (e) {
            failOnce();
        }
    }

    function isSafeHttpUrl(raw) {
        if (typeof raw !== 'string') return false;
        try {
            const u = new URL(raw.trim());
            return u.protocol === 'https:' || u.protocol === 'http:';
        } catch (e) {
            return false;
        }
    }

    function getTempMailUrl() {
        const saved = safeGetValue(KEY_TEMPMAIL_URL, '');
        return isSafeHttpUrl(saved) ? saved.trim() : DEFAULT_TEMPMAIL_URL;
    }

    function openTempMail() {
        const url = getTempMailUrl();
        if (typeof GM_openInTab === 'function') {
            try {
                GM_openInTab(url, { active: true, insert: true });
                return;
            } catch (e) {}
        }
        try {
            window.open(url, '_blank', 'noopener,noreferrer');
        } catch (e) {}
    }

    function preventFocusOnClick(el) {
        el.addEventListener('mousedown', ev => ev.preventDefault());
    }

    function sanitizeControlChars(str, maxLen) {
        if (typeof str !== 'string') return '';
        return str.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, maxLen);
    }

    function parseDecimalInput(str, thousandsCommaForMoney = false) {
        if (typeof str !== 'string') return NaN;
        let clean = str.replace(/[\s\u00a0\u202f]/g, '');
        if (!clean || !/^[\d.,]+$/.test(clean) || /[.,]{2}/.test(clean)) return NaN;

        const lastComma = clean.lastIndexOf(',');
        const lastDot = clean.lastIndexOf('.');

        if (lastComma !== -1 && lastDot !== -1) {
            const decSep = lastComma > lastDot ? ',' : '.';
            const thouSep = decSep === ',' ? '.' : ',';
            if (clean.indexOf(decSep) !== clean.lastIndexOf(decSep)) return NaN;
            const [intPart, fracPart] = clean.split(decSep);
            const groups = intPart.split(thouSep);
            if (!groups.every((g, idx) => idx === 0 ? /^\d{1,3}$/.test(g) : /^\d{3}$/.test(g))) return NaN;
            clean = groups.join('') + '.' + fracPart;
        } else if (lastComma !== -1 || lastDot !== -1) {
            const sep = lastComma !== -1 ? ',' : '.';
            const parts = clean.split(sep);
            if (parts.length > 2) {
                if (!parts.every((g, idx) => idx === 0 ? /^\d{1,3}$/.test(g) : /^\d{3}$/.test(g))) return NaN;
                clean = parts.join('');
            } else if (
                thousandsCommaForMoney &&
                sep === ',' &&
                /^[1-9]\d{0,2}$/.test(parts[0]) &&
                /^\d{3}$/.test(parts[1])
            ) {
                clean = parts[0] + parts[1];
            } else {
                clean = sep === ',' ? clean.replace(',', '.') : clean;
            }
        }

        if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(clean)) return NaN;
        return parseFloat(clean);
    }

    function makeValidEndOfDayDate(year, monthIdx, day) {
        if (year < 2020 || year > 2100 || monthIdx < 0 || monthIdx > 11 || day < 1 || day > 31) {
            return null;
        }
        const d = new Date(year, monthIdx, day, 23, 59, 59);
        if (isNaN(d.getTime()) || d.getFullYear() !== year || d.getMonth() !== monthIdx || d.getDate() !== day) {
            return null;
        }
        return d;
    }

    function fmtExactOrInt(v) {
        if (!isFinite(v)) return '';
        const rounded = Math.round(v * 100) / 100;
        return Number.isInteger(rounded) ? FMT_INT.format(rounded) : FMT_DEC.format(rounded);
    }

    function fmtConvInput(v) {
        if (!isFinite(v) || v < 0) return '';
        return fmtExactOrInt(Math.min(v, MAX_CONV_VAL * 100));
    }

    function fmtRateInput(v) {
        if (!isFinite(v) || v <= 0) return '';
        return String(Math.round(v * 10000) / 10000);
    }

    function createSvg(paths, viewBox = '0 0 24 24', filled = false) {
        const NS = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(NS, 'svg');
        svg.setAttribute('viewBox', viewBox);
        if (filled) {
            svg.setAttribute('fill', 'currentColor');
        } else {
            svg.setAttribute('fill', 'none');
            svg.setAttribute('stroke', 'currentColor');
            svg.setAttribute('stroke-width', '2');
            svg.setAttribute('stroke-linecap', 'round');
            svg.setAttribute('stroke-linejoin', 'round');
        }
        const list = Array.isArray(paths) ? paths : [paths];
        for (let i = 0; i < list.length; i++) {
            const p = document.createElementNS(NS, 'path');
            p.setAttribute('d', list[i]);
            svg.appendChild(p);
        }
        return svg;
    }

    function createFlag(cls) {
        const s = document.createElement('span');
        s.className = 'pke-flag ' + cls;
        return s;
    }

    const ICONS = {
        ticket: ['M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z', 'M13 5v2', 'M13 17v2', 'M13 11v2'],
        mail: ['M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z', 'M22 6l-10 7L2 6'],
        copy: ['M9 9h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V11a2 2 0 0 1 2-2Z', 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1'],
        check: 'M20 6L9 17l-5-5',
        refresh: ['M21 12a9 9 0 1 1-2.64-6.36', 'M21 3v6h-6'],
        undo: ['M3 7v6h6', 'M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13'],
        ext: ['M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6', 'M15 3h6v6', 'M10 14L21 3'],
        swap: ['M7 16V4m0 0L3 8m4-4l4 4', 'M17 8v12m0 0l4-4m-4 4l-4-4'],
        sliders: ['M4 21v-7', 'M4 10V3', 'M12 21v-9', 'M12 8V3', 'M20 21v-5', 'M20 12V3', 'M1 14h6', 'M9 8h6', 'M17 16h6'],
        clear: ['M18 6L6 18', 'M6 6l12 12'],
        clock: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z', 'M12 6v6l4 2']
    };

    function copyText(text, cb) {
        if (!text) {
            if (cb) cb(false);
            return;
        }
        if (typeof GM_setClipboard === 'function') {
            try {
                GM_setClipboard(text, 'text');
                if (cb) cb(true);
                return;
            } catch (e) {}
        }
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(
                () => cb && cb(true),
                () => cb && cb(false)
            );
            return;
        }
        if (cb) cb(false);
    }

    /* ================= ХРАНИЛИЩЕ И СОСТОЯНИЕ ================= */
    function loadLoginState() {
        const v = safeGetValue(KEY_LOGIN, null);
        if (!v || typeof v !== 'object') return { manual: '', auto: '', updatedAt: 0 };
        return {
            manual: typeof v.manual === 'string' ? sanitizeControlChars(v.manual, 64) : '',
            auto: typeof v.auto === 'string' ? sanitizeControlChars(v.auto, 64) : '',
            updatedAt: typeof v.updatedAt === 'number' && isFinite(v.updatedAt) ? v.updatedAt : 0
        };
    }

    function saveLoginState() {
        safeSetValue(KEY_LOGIN, loginState);
    }

    function getActiveLogin() {
        return loginState.manual || loginState.auto || '';
    }

    function loadHideBanners() {
        return safeGetValue(KEY_HIDE_BANNERS, true) !== false;
    }

    function saveHideBanners(val) {
        safeSetValue(KEY_HIDE_BANNERS, !!val);
    }

    function isValidRate(v) {
        return typeof v === 'number' && isFinite(v) && v >= MIN_RATE && v <= MAX_RATE;
    }

    function isCompleteRates(r) {
        return !!r && typeof r === 'object' && isValidRate(+r.RUB) && isValidRate(+r.KZT) && isValidRate(+r.USD);
    }

    function normalizeRates(r) {
        return {
            RUB: r && isValidRate(+r.RUB) ? +r.RUB : 0,
            KZT: r && isValidRate(+r.KZT) ? +r.KZT : 0,
            USD: r && isValidRate(+r.USD) ? +r.USD : 0
        };
    }

    function sameRates(a, b) {
        return a.RUB === b.RUB && a.KZT === b.KZT && a.USD === b.USD;
    }

    function getRateCacheObj() {
        const c = safeGetValue(KEY_RATES_CACHE, null);
        return c && typeof c === 'object' ? c : null;
    }

    function cachedRates(ignoreTtl = false) {
        const c = getRateCacheObj();
        if (!c || !c.rates) return { RUB: 0, KZT: 0, USD: 0 };
        if (!ignoreTtl && !isTimestampFresh(c.t, RATE_CACHE_TTL_MS)) {
            return { RUB: 0, KZT: 0, USD: 0 };
        }
        return normalizeRates(c.rates);
    }

    function getManualRates() {
        const m = safeGetValue(KEY_RATES_MANUAL, null);
        return m && typeof m === 'object' ? normalizeRates(m) : { RUB: 0, KZT: 0, USD: 0 };
    }

    function saveManualRates(manual) {
        safeSetValue(KEY_RATES_MANUAL, normalizeRates(manual));
    }

    function computeEffectiveRates() {
        const manual = getManualRates();
        const cache = cachedRates(true);
        return {
            RUB: manual.RUB || cache.RUB || DEFAULT_RATES.RUB,
            KZT: manual.KZT || cache.KZT || DEFAULT_RATES.KZT,
            USD: manual.USD || cache.USD || DEFAULT_RATES.USD
        };
    }

    function convertInConverter(value, from, to) {
        if (!isFinite(value) || !from || !to) return NaN;
        if (from === to) return value;

        let uah = NaN;
        if (from === 'UAH') uah = value;
        else if (rates[from] > 0) uah = value / rates[from];

        if (!isFinite(uah)) return NaN;
        if (to === 'UAH') return uah;
        return rates[to] > 0 ? uah * rates[to] : NaN;
    }

    function formatExpiryValue(raw) {
        if (raw == null || raw === '') return { text: '', expired: false };

        if (typeof raw === 'number' && isFinite(raw) && raw > 1e9) {
            const ms = raw < 1e12 ? raw * 1000 : raw;
            const d = new Date(ms);
            if (!isNaN(d.getTime()) && d.getFullYear() >= 2020 && d.getFullYear() <= 2100) {
                return {
                    text: 'до ' + d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' }),
                    expired: d.getTime() < Date.now() - 86400000
                };
            }
            return { text: '', expired: false };
        }

        const str = sanitizeControlChars(String(raw), 50);
        if (!str) return { text: '', expired: false };

        if (/срок\s+акции\s+ист|ист[её]к|неактив|заверш/i.test(str)) {
            return { text: '', expired: true };
        }
        if (/бессрочн/i.test(str)) {
            return { text: 'бессрочно', expired: false };
        }

        if (/^\d{10,13}$/.test(str)) {
            return formatExpiryValue(Number(str));
        }

        const iso = str.match(/(\d{4})-(\d{2})-(\d{2})/);
        if (iso) {
            const d = makeValidEndOfDayDate(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
            if (d) {
                return {
                    text: 'до ' + d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' }),
                    expired: d.getTime() < Date.now() - 86400000
                };
            }
        }

        const dmy = str.match(/(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/);
        if (dmy) {
            const rawYear = Number(dmy[3]);
            const fullYear = rawYear < 100 ? 2000 + rawYear : rawYear;
            const d = makeValidEndOfDayDate(fullYear, Number(dmy[2]) - 1, Number(dmy[1]));
            if (d) {
                return {
                    text: 'до ' + d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' }),
                    expired: d.getTime() < Date.now() - 86400000
                };
            }
        }

        const ruRe = /(?<![а-яёa-z])(?:(?:действует|годен)\s+до\s+|до\s+)?(\d{1,2})\s+([а-яё]+)\.?(?:\s+(\d{4}))?/gi;
        let ru;
        while ((ru = ruRe.exec(str)) !== null) {
            const day = Number(ru[1]);
            const monPrefix = ru[2].toLowerCase().slice(0, 3);
            const monIdx = RU_MONTHS[monPrefix];
            if (monIdx === undefined) continue;

            const now = new Date();
            const year = ru[3] ? Number(ru[3]) : now.getFullYear();
            let d = makeValidEndOfDayDate(year, monIdx, day);
            if (!ru[3] && d && d.getTime() < now.getTime() - 60 * 86400000) {
                d = makeValidEndOfDayDate(year + 1, monIdx, day);
            }
            if (d) {
                return {
                    text: 'до ' + d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' }),
                    expired: d.getTime() < Date.now() - 86400000
                };
            }
        }

        return { text: '', expired: false };
    }

    function loadCachedPromos() {
        const c = safeGetValue(KEY_PROMO_CACHE, null);
        if (!c || typeof c !== 'object' || !Array.isArray(c.items)) {
            return { t: 0, source: '', items: [] };
        }
        const items = [];
        for (let i = 0; i < c.items.length && items.length < 15; i++) {
            const x = c.items[i];
            if (!x || typeof x.code !== 'string') continue;
            const code = sanitizeControlChars(x.code, 24).toUpperCase();
            if (!code) continue;
            const expires = sanitizeControlChars(typeof x.expires === 'string' ? x.expires : '', 40);
            if (expires && formatExpiryValue(expires).expired) continue;
            items.push({
                code,
                desc: sanitizeControlChars(typeof x.desc === 'string' ? x.desc : '', 120),
                expires,
                source: sanitizeControlChars(typeof x.source === 'string' ? x.source : '', 40)
            });
        }
        return {
            t: typeof c.t === 'number' && isFinite(c.t) ? c.t : 0,
            source: sanitizeControlChars(typeof c.source === 'string' ? c.source : '', 40),
            items
        };
    }

    let loginState = loadLoginState();
    let hideBanners = loadHideBanners();
    let rates = computeEffectiveRates();
    let promoData = loadCachedPromos();

    let steamDataLoaded = false;
    let isFetchingPromos = false;
    let isFetchingSteam = false;
    let isFetchingRates = false;
    let showAllPromos = false;
    let isRatesDrawerOpen = false;

    let pageSelectedCur = 'RUB';
    let convLastSourceCur = null;
    let convLastSourceVal = NaN;
    let convLastOrigin = 'page';

    let currencyClickSeq = 0;
    let pushToPageSeq = 0;
    let promoFillSeq = 0;
    let pushToPageTimer = 0;

    let currentCardEl = null;
    let currentSteamBranch = null;
    let currentNextBranch = null;
    let cardResizeObserver = null;
    let cardContentObserver = null;
    let barResizeRaf = 0;
    let cardDomMutated = false;
    let hostDomMutated = false;
    let lastBarGeomKey = '';
    let lastBarThemeKey = '';
    let lastPathname = location.pathname;

    let hiddenInfoEls = [];
    let hiddenBannerEls = [];
    let hiddenCookieEls = [];
    let bannerScanUntil = Date.now() + BANNER_SCAN_WINDOW_MS;
    let cookieScanUntil = Date.now() + COOKIE_SCAN_WINDOW_MS;
    const watchedBannerImgs = new WeakSet();
    let stabilizedWraps = [];
    let stabilizedMains = [];
    let styledLoginInput = null;
    let boundAmountInput = null;
    let boundAmountBox = null;
    let amountBoxObserver = null;
    let amountInputUnbindFns = [];
    let amountBoxUnbindFns = [];
    let lastSyncedPageAmountKey = '';
    let suppressAmountSyncUntil = 0;

    let cachedAuthRef = null;
    let lastAuthStyleKey = '';
    let menuIds = [];
    let menuRegisteredOnce = false;

    let pendingRemotePromos = false;
    let pendingRemoteRates = false;
    let pendingRemoteLogin = false;
    let pendingRemoteBanners = false;
    let pendingCookieRoots = new Set();

    function isAuthPage() {
        return /^\/(?:(?:ru|en)\/)?profile\/auth(?:\/|$)/i.test(location.pathname);
    }

    function isSteamWidgetCandidatePage() {
        const p = location.pathname;
        if (/^\/(?:(?:ru|en)\/)?(?:products|chats|profile|sell|orders|deals|support|faq|rules|wallet|reviews|users)(?:\/|$)/i.test(p)) {
            return false;
        }
        return /^\/(?:(?:ru|en)\/?)?$/i.test(p) || /steam|top-up/i.test(p);
    }

    function isBannerCandidatePage() {
        const p = location.pathname;
        if (/^\/(?:(?:ru|en)\/)?(?:products|chats|profile|sell|orders|deals|support|faq|rules|wallet|reviews|users)(?:\/|$)/i.test(p)) {
            return false;
        }
        return true;
    }

    function isOnlyOwnMutation(m) {
        const target = m.target;
        if (target && target.nodeType === 1) {
            if (OWN_ROOT_IDS.has(target.id) || (target.closest && target.closest('#' + BAR_ID))) {
                return true;
            }
        } else if (target && target.nodeType === 3 && target.parentElement) {
            const p = target.parentElement;
            if (OWN_ROOT_IDS.has(p.id) || (p.closest && p.closest('#' + BAR_ID))) {
                return true;
            }
        }
        if (m.type === 'childList') {
            const added = m.addedNodes;
            const removed = m.removedNodes;
            if (added.length === 0 && removed.length === 0) return true;
            for (let i = 0; i < added.length; i++) {
                const n = added[i];
                if (n.nodeType !== 1 || !OWN_ROOT_IDS.has(n.id)) return false;
            }
            for (let i = 0; i < removed.length; i++) {
                const n = removed[i];
                if (n.nodeType !== 1 || !OWN_ROOT_IDS.has(n.id)) return false;
            }
            return true;
        }
        return false;
    }

    /* ================= СТИЛИ (НАТИВНЫЙ UI PLAYEROK) ================= */
    const style = document.createElement('style');
    style.textContent =
        /* Скрытие верхних баннеров и cookie-баннера без удаления узлов React */
        '[data-pke-hidden-banner="1"],[data-pke-hidden-cookie="1"]{' +
            'display:none !important;visibility:hidden !important;opacity:0 !important;pointer-events:none !important;' +
        '}' +

        /* Стабилизация текста валидации («Обязательное поле» и др.): только последующие соседи поля (~), без сдвига UI */
        '[data-pke-field-wrap="1"]{' +
            'position:relative !important;overflow:visible !important;' +
        '}' +
        '[data-pke-field-wrap="1"] > [data-pke-field-main="1"] ~ :not(label):not(fieldset):not(script):not(style):not(button):not(a):not(input):not(:has(input,button,a)){' +
            'position:absolute !important;left:2px !important;top:100% !important;' +
            'margin:2px 0 0 0 !important;padding:0 !important;line-height:1.15 !important;' +
            'max-width:100% !important;white-space:nowrap !important;overflow:hidden !important;text-overflow:ellipsis !important;' +
            'pointer-events:none !important;z-index:3 !important;' +
        '}' +

        /* Надёжное скрытие иконки (i) и кнопка «Вставить» внутри поля «Логин Steam» */
        '[data-pke-hidden-info="1"]{' +
            'display:none !important;visibility:hidden !important;opacity:0 !important;pointer-events:none !important;' +
        '}' +
        '[data-pke-login-input="1"]{padding-right:96px !important;}' +
        '[data-pke-login-box="1"] button:not(#' + INLINE_BTN_ID + '),' +
        '[data-pke-login-box="1"] [role="button"]:not(#' + INLINE_BTN_ID + '),' +
        '[data-pke-login-box="1"] svg{' +
            'display:none !important;visibility:hidden !important;opacity:0 !important;pointer-events:none !important;' +
        '}' +
        '#' + INLINE_BTN_ID + '{' +
            'position:absolute !important;right:10px !important;top:50% !important;transform:translateY(-50%) !important;' +
            'z-index:5 !important;margin:0 !important;' +
            'display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;' +
            'height:34px;padding:0 13px;border:none;border-radius:10px;cursor:pointer;' +
            'font-family:inherit;font-size:13px;font-weight:600;line-height:1;white-space:nowrap;' +
            'background:rgba(var(--mui-palette-blue-mainChannel,38 99 240)/.18);' +
            'color:var(--mui-palette-blue-text,#5286FF);' +
            'transition:background .15s,color .15s;' +
        '}' +
        '#' + INLINE_BTN_ID + ':hover{' +
            'background:rgba(var(--mui-palette-blue-mainChannel,38 99 240)/.3);' +
        '}' +
        '#' + INLINE_BTN_ID + '.pke-inserted{' +
            'background:rgba(var(--mui-palette-green-mainChannel,16 163 80)/.22);' +
            'color:var(--mui-palette-green-light,#22BD65);' +
        '}' +

        /* Кнопка временной почты на /profile/auth (1-в-1 под стиль VK ID и Google) */
        '#' + AUTH_MAIL_BTN_ID + '{' +
            'display:flex;align-items:center;justify-content:flex-start;gap:12px;' +
            'width:100%;height:56px;padding:0 16px;box-sizing:border-box;' +
            'border:none;border-radius:12px;cursor:pointer;text-align:left;' +
            'font-family:inherit;font-size:15px;font-weight:500;line-height:1.2;' +
            'background-color:var(--mui-palette-background-paper,#282933);' +
            'color:var(--mui-palette-blue-text,#5286FF);' +
            'transition:filter .15s ease,background-color .15s ease;' +
        '}' +
        '#' + AUTH_MAIL_BTN_ID + ':hover{filter:brightness(1.09);}' +
        '[data-mui-color-scheme="light"] #' + AUTH_MAIL_BTN_ID + ':hover,' +
        '.light #' + AUTH_MAIL_BTN_ID + ':hover{filter:brightness(0.96);}' +
        '#' + AUTH_MAIL_BTN_ID + ':active{filter:brightness(0.98);}' +
        '#' + AUTH_MAIL_BTN_ID + ' .pke-auth-ico{' +
            'width:24px;height:24px;border-radius:6px;flex-shrink:0;' +
            'display:inline-flex;align-items:center;justify-content:center;' +
            'background:var(--mui-palette-blue-main,#2663F0);color:#FFFFFF;' +
        '}' +
        '#' + AUTH_MAIL_BTN_ID + ' .pke-auth-ico svg{width:15px;height:15px;display:block;}' +

        /* Основная панель под карточкой (адаптируется под шрифт, цвета и скругления Playerok) */
        '#' + BAR_ID + '{' +
            'position:relative;z-index:1;box-sizing:border-box;display:flex;flex-direction:column;margin-top:0;' +
            'font-family:var(--pke-font,inherit);' +
            'color:var(--pke-text-color,var(--mui-palette-text-primary,#EBECF0));' +
            'background-color:var(--mui-palette-background-paper,#1C1D24);' +
            'border:1px solid rgba(var(--mui-palette-text-primaryChannel,235 236 240)/.08);' +
            'border-radius:18px;padding:16px 20px;gap:14px;' +
            '-webkit-font-smoothing:antialiased;' +
        '}' +
        '#' + BAR_ID + ' *{box-sizing:border-box;font-family:inherit;}' +

        /* Секции-строки и заголовки (в стиле заголовков карточек Playerok) */
        '#' + BAR_ID + ' .pke-row-sec{display:flex;flex-direction:column;gap:10px;}' +
        '#' + BAR_ID + ' .pke-row-sec + .pke-row-sec{' +
            'padding-top:14px;' +
            'border-top:1px solid rgba(var(--mui-palette-text-primaryChannel,235 236 240)/.07);' +
        '}' +
        '#' + BAR_ID + ' .pke-sec-head{' +
            'display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:22px;' +
        '}' +
        '#' + BAR_ID + ' .pke-sec-title{' +
            'display:inline-flex;align-items:center;gap:8px;font-size:15px;font-weight:600;' +
            'letter-spacing:-.01em;line-height:1.25;' +
            'color:var(--pke-text-color,var(--mui-palette-text-primary,#EBECF0));user-select:none;' +
        '}' +
        '#' + BAR_ID + ' .pke-sec-title svg{width:17px;height:17px;display:block;flex-shrink:0;}' +
        '#' + BAR_ID + ' .pke-sec-title.violet svg{color:var(--mui-palette-violet-text,#AB7AFF);}' +
        '#' + BAR_ID + ' .pke-sec-title.green svg{color:var(--mui-palette-green-light,#22BD65);}' +

        /* Флаги валют (RU, UA, KZ, US) */
        '#' + BAR_ID + ' .pke-flag{' +
            'display:inline-block;width:18px;height:12px;border-radius:2.5px;flex-shrink:0;' +
            'box-shadow:inset 0 0 0 1px rgba(var(--mui-palette-text-primaryChannel,235 236 240)/.18);' +
        '}' +
        '#' + BAR_ID + ' .pke-flag.ru{background:linear-gradient(180deg,#ffffff 0 33.4%,#0039a6 33.4% 66.7%,#d52b1e 66.7% 100%);}' +
        '#' + BAR_ID + ' .pke-flag.ua{background:linear-gradient(180deg,#0057b7 0 50%,#ffd700 50% 100%);}' +
        '#' + BAR_ID + ' .pke-flag.kz{background:radial-gradient(circle at 50% 50%,#fec50c 0%,#fec50c 30%,#00afca 31%,#00afca 100%);}' +
        '#' + BAR_ID + ' .pke-flag.us{' +
            'background:' +
                'linear-gradient(180deg,#3c3b6e 0 100%) 0 0 / 46% 55% no-repeat,' +
                'repeating-linear-gradient(180deg,#b22234 0 15.4%,#ffffff 15.4% 30.8%);' +
        '}' +

        /* Правая колонка из 2 кнопок (единая ширина 212px во всех строках) */
        '#' + BAR_ID + ' .pke-side-actions{' +
            'width:212px;flex-shrink:0;display:flex;flex-direction:column;gap:6px;' +
        '}' +
        '#' + BAR_ID + ' button.pke-side-btn,#' + BAR_ID + ' a.pke-side-btn{' +
            'flex:1;min-height:29px;width:100%;padding:0 12px;' +
            'border-radius:var(--pke-btn-radius,10px);border:1px solid transparent;cursor:pointer;' +
            'display:inline-flex;align-items:center;justify-content:center;gap:7px;' +
            'font-size:13px;font-weight:500;line-height:1;text-decoration:none;white-space:nowrap;' +
            'background:var(--pke-field-bg,rgba(var(--mui-palette-text-primaryChannel,235 236 240)/.06));' +
            'color:var(--mui-palette-text-secondary,#A4A8B2);' +
            'transition:background .15s,color .15s,border-color .15s,filter .15s,opacity .15s;' +
        '}' +
        '#' + BAR_ID + ' button.pke-side-btn:hover:not(:disabled),#' + BAR_ID + ' a.pke-side-btn:hover{' +
            'filter:brightness(1.12);' +
            'border-color:rgba(var(--mui-palette-text-primaryChannel,235 236 240)/.1);' +
            'color:var(--pke-text-color,var(--mui-palette-text-primary,#EBECF0));' +
        '}' +
        '[data-mui-color-scheme="light"] #' + BAR_ID + ' button.pke-side-btn:hover:not(:disabled),' +
        '[data-mui-color-scheme="light"] #' + BAR_ID + ' a.pke-side-btn:hover,' +
        '.light #' + BAR_ID + ' button.pke-side-btn:hover:not(:disabled),' +
        '.light #' + BAR_ID + ' a.pke-side-btn:hover{filter:brightness(0.95);}' +
        '#' + BAR_ID + ' button.pke-side-btn.active,' +
        '#' + BAR_ID + ' button.pke-side-btn.accent{' +
            'background:rgba(var(--mui-palette-blue-mainChannel,38 99 240)/.18);' +
            'border-color:rgba(var(--mui-palette-blue-mainChannel,38 99 240)/.32);' +
            'color:var(--mui-palette-blue-text,#5286FF);' +
            'font-weight:600;' +
        '}' +
        '#' + BAR_ID + ' button.pke-side-btn.accent:hover:not(:disabled),' +
        '#' + BAR_ID + ' button.pke-side-btn.active:hover:not(:disabled){' +
            'background:rgba(var(--mui-palette-blue-mainChannel,38 99 240)/.28);' +
            'border-color:rgba(var(--mui-palette-blue-mainChannel,38 99 240)/.48);' +
            'color:var(--mui-palette-blue-text,#5286FF);' +
            'filter:none;' +
        '}' +
        '#' + BAR_ID + ' button.pke-side-btn.primary{' +
            'background:var(--mui-palette-blue-main,#2663F0);' +
            'border-color:var(--mui-palette-blue-main,#2663F0);' +
            'color:#FFFFFF;font-weight:600;' +
        '}' +
        '#' + BAR_ID + ' button.pke-side-btn.primary:hover:not(:disabled){' +
            'background:var(--mui-palette-blue-light,#5286FF);' +
            'border-color:var(--mui-palette-blue-light,#5286FF);' +
            'color:#FFFFFF;filter:none;' +
        '}' +
        '#' + BAR_ID + ' button.pke-side-btn:disabled{opacity:.4;cursor:default;}' +
        '#' + BAR_ID + ' .pke-side-btn svg{width:14px;height:14px;display:block;flex-shrink:0;}' +
        '#' + BAR_ID + ' .pke-side-btn.spin svg{animation:pkeSpin .9s linear infinite;}' +
        '@keyframes pkeSpin{from{transform:rotate(0deg);}to{transform:rotate(360deg);}}' +

        /* ================= СТРОКА 1: АКТУАЛЬНЫЕ ПРОМОКОДЫ ================= */
        '#' + BAR_ID + ' .pke-promo-row{display:flex;align-items:stretch;gap:10px;}' +
        '#' + BAR_ID + ' .pke-promo-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:8px;}' +
        '#' + BAR_ID + ' .pke-promo-grid{' +
            'flex:1;display:grid;grid-template-columns:repeat(auto-fit,minmax(290px,1fr));gap:10px;' +
        '}' +
        '#' + BAR_ID + ' .pke-promo-card{' +
            'display:flex;align-items:center;justify-content:space-between;gap:14px;' +
            'min-height:66px;padding:12px 15px;' +
            'border-radius:var(--pke-field-radius,14px);cursor:pointer;' +
            'background:var(--pke-field-bg,rgba(var(--mui-palette-text-primaryChannel,235 236 240)/.055));' +
            'border:1px solid var(--pke-field-border,transparent);' +
            'transition:background .15s,border-color .15s,filter .15s;' +
        '}' +
        '#' + BAR_ID + ' .pke-promo-card:hover{' +
            'border-color:rgba(var(--mui-palette-blue-mainChannel,38 99 240)/.45);' +
            'filter:brightness(1.06);' +
        '}' +
        '[data-mui-color-scheme="light"] #' + BAR_ID + ' .pke-promo-card:hover,' +
        '.light #' + BAR_ID + ' .pke-promo-card:hover{filter:brightness(0.97);}' +
        '#' + BAR_ID + ' .pke-promo-card.copied{' +
            'border-color:var(--mui-palette-green-light,#22BD65);' +
            'background:rgba(var(--mui-palette-green-mainChannel,16 163 80)/.12);' +
        '}' +
        '#' + BAR_ID + ' .pke-promo-badge{' +
            'display:inline-flex;align-items:center;gap:8px;flex-shrink:0;' +
            'height:38px;padding:0 14px;border-radius:10px;' +
            'font-size:15.5px;font-weight:700;letter-spacing:.04em;line-height:1;' +
            'background:rgba(var(--mui-palette-blue-mainChannel,38 99 240)/.18);' +
            'color:var(--mui-palette-blue-text,#5286FF);' +
            'transition:background .15s,color .15s;' +
        '}' +
        '#' + BAR_ID + ' .pke-promo-card:hover .pke-promo-badge{' +
            'background:rgba(var(--mui-palette-blue-mainChannel,38 99 240)/.26);' +
        '}' +
        '#' + BAR_ID + ' .pke-promo-card.copied .pke-promo-badge{' +
            'background:rgba(var(--mui-palette-green-mainChannel,16 163 80)/.24);' +
            'color:var(--mui-palette-green-light,#22BD65);' +
        '}' +
        '#' + BAR_ID + ' .pke-promo-badge svg{width:14px;height:14px;display:block;flex-shrink:0;opacity:.9;}' +
        '#' + BAR_ID + ' .pke-promo-meta{' +
            'flex:1;min-width:0;display:flex;flex-direction:column;align-items:flex-end;justify-content:center;' +
            'gap:4px;text-align:right;' +
        '}' +
        '#' + BAR_ID + ' .pke-promo-exp{' +
            'display:inline-flex;align-items:center;gap:5px;font-size:12px;font-weight:500;line-height:1.1;' +
            'color:var(--mui-palette-text-secondary,#A4A8B2);white-space:nowrap;' +
        '}' +
        '#' + BAR_ID + ' .pke-promo-exp svg{width:12px;height:12px;display:block;opacity:.8;flex-shrink:0;}' +
        '#' + BAR_ID + ' .pke-promo-desc{' +
            'font-size:13.5px;font-weight:500;line-height:1.3;text-align:right;' +
            'color:var(--pke-text-color,var(--mui-palette-text-primary,#EBECF0));opacity:.92;' +
            'display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;' +
        '}' +
        '#' + BAR_ID + ' .pke-promo-empty{' +
            'display:flex;align-items:center;min-height:66px;padding:12px 16px;' +
            'border-radius:var(--pke-field-radius,14px);' +
            'background:var(--pke-field-bg,rgba(var(--mui-palette-text-primaryChannel,235 236 240)/.05));' +
            'font-size:13.5px;color:var(--mui-palette-text-secondary,#A4A8B2);' +
        '}' +
        '#' + BAR_ID + ' .pke-more-btn{' +
            'align-self:flex-start;height:30px;padding:0 12px;border-radius:10px;border:none;cursor:pointer;' +
            'font-size:13px;font-weight:500;' +
            'background:var(--pke-field-bg,rgba(var(--mui-palette-text-primaryChannel,235 236 240)/.06));' +
            'color:var(--mui-palette-text-secondary,#A4A8B2);transition:filter .15s,color .15s;' +
        '}' +
        '#' + BAR_ID + ' .pke-more-btn:hover{filter:brightness(1.12);color:var(--pke-text-color,var(--mui-palette-text-primary,#EBECF0));}' +

        /* ================= СТРОКА 2: КОНВЕРТЕР ВАЛЮТ (RUB / UAH / KZT / USD + КНОПКИ) ================= */
        '#' + BAR_ID + ' .pke-conv-grid{' +
            'display:grid;grid-template-columns:repeat(4,minmax(0,1fr)) 212px;gap:10px;align-items:stretch;' +
        '}' +
        '#' + BAR_ID + ' .pke-field{' +
            'display:flex;flex-direction:row;align-items:center;justify-content:space-between;gap:10px;' +
            'min-width:0;min-height:58px;padding:0 12px 0 15px;cursor:text;' +
            'border-radius:var(--pke-field-radius,14px);' +
            'background:var(--pke-field-bg,rgba(var(--mui-palette-text-primaryChannel,235 236 240)/.055));' +
            'border:1px solid var(--pke-field-border,transparent);' +
            'transition:border-color .15s,background .15s,box-shadow .15s;' +
        '}' +
        '#' + BAR_ID + ' .pke-field.page-linked{' +
            'border-color:rgba(var(--mui-palette-blue-mainChannel,38 99 240)/.5);' +
            'background:rgba(var(--mui-palette-blue-mainChannel,38 99 240)/.08);' +
        '}' +
        '#' + BAR_ID + ' .pke-field:focus-within{' +
            'border-color:var(--mui-palette-blue-main,#2663F0);' +
            'box-shadow:0 0 0 1px rgba(var(--mui-palette-blue-mainChannel,38 99 240)/.35);' +
        '}' +
        '#' + BAR_ID + ' .pke-field-inp{' +
            'flex:1;width:100%;min-width:0;min-height:36px;padding:0;border:none;background:transparent;outline:none;' +
            'font-size:16.5px;font-weight:600;line-height:1.2;font-variant-numeric:tabular-nums;' +
            'color:var(--pke-text-color,var(--mui-palette-text-primary,#EBECF0));' +
        '}' +
        '#' + BAR_ID + ' .pke-field-inp::placeholder{color:var(--mui-palette-text-secondary,#A4A8B2);opacity:.48;font-weight:500;}' +
        '#' + BAR_ID + ' .pke-field-cur{' +
            'display:inline-flex;align-items:center;gap:6px;flex-shrink:0;user-select:none;' +
            'height:30px;padding:0 9px;border-radius:8px;' +
            'background:rgba(var(--mui-palette-text-primaryChannel,235 236 240)/.06);' +
            'font-size:13px;font-weight:600;line-height:1;letter-spacing:.01em;' +
            'color:var(--mui-palette-text-secondary,#A4A8B2);' +
            'transition:background .15s,color .15s;' +
        '}' +
        '#' + BAR_ID + ' .pke-field.page-linked .pke-field-cur,#' + BAR_ID + ' .pke-field:focus-within .pke-field-cur{' +
            'background:rgba(var(--mui-palette-blue-mainChannel,38 99 240)/.18);' +
            'color:var(--mui-palette-blue-text,#5286FF);' +
        '}' +

        /* ================= ВЫДВИЖНАЯ ПАНЕЛЬ НАСТРОЙКИ КУРСОВ (НАТИВНЫЙ СТИЛЬ PLAYEROK) ================= */
        '#' + BAR_ID + ' .pke-drawer{' +
            'display:none;flex-direction:column;gap:10px;margin-top:2px;padding-top:12px;' +
            'border-top:1px solid rgba(var(--mui-palette-text-primaryChannel,235 236 240)/.07);' +
        '}' +
        '#' + BAR_ID + ' .pke-drawer.open{display:flex;}' +
        '#' + BAR_ID + ' .pke-drawer-head{' +
            'display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;min-height:26px;' +
        '}' +
        '#' + BAR_ID + ' .pke-drawer-meta{' +
            'display:inline-flex;align-items:center;gap:10px;flex-wrap:wrap;min-width:0;' +
        '}' +
        '#' + BAR_ID + ' .pke-rate-status{' +
            'display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 10px;border-radius:8px;' +
            'font-size:12px;font-weight:600;line-height:1;white-space:nowrap;user-select:none;' +
            'background:rgba(var(--mui-palette-text-primaryChannel,235 236 240)/.06);' +
            'color:var(--mui-palette-text-secondary,#A4A8B2);' +
        '}' +
        '#' + BAR_ID + ' .pke-rate-status.auto{' +
            'background:rgba(var(--mui-palette-green-mainChannel,16 163 80)/.14);' +
            'color:var(--mui-palette-green-light,#22BD65);' +
        '}' +
        '#' + BAR_ID + ' .pke-rate-status.manual,#' + BAR_ID + ' .pke-rate-status.fetching{' +
            'background:rgba(var(--mui-palette-blue-mainChannel,38 99 240)/.16);' +
            'color:var(--mui-palette-blue-text,#5286FF);' +
        '}' +
        '#' + BAR_ID + ' .pke-status-dot{width:6px;height:6px;border-radius:50%;background:currentColor;flex-shrink:0;}' +
        '#' + BAR_ID + ' .pke-hint{font-size:12.5px;color:var(--mui-palette-text-secondary,#A4A8B2);opacity:.85;}' +
        '#' + BAR_ID + ' .pke-reset-btn{' +
            'display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 11px;' +
            'border:1px solid transparent;border-radius:8px;cursor:pointer;' +
            'font-size:12px;font-weight:600;line-height:1;white-space:nowrap;' +
            'background:var(--pke-field-bg,rgba(var(--mui-palette-text-primaryChannel,235 236 240)/.06));' +
            'color:var(--mui-palette-text-secondary,#A4A8B2);' +
            'transition:background .15s,color .15s,border-color .15s;' +
        '}' +
        '#' + BAR_ID + ' .pke-reset-btn:hover{' +
            'background:rgba(239,68,68,.14);border-color:rgba(239,68,68,.3);color:#F87171;' +
        '}' +
        '#' + BAR_ID + ' .pke-reset-btn svg{width:13px;height:13px;display:block;flex-shrink:0;}' +
        '#' + BAR_ID + ' .pke-rates-grid{' +
            'display:grid;grid-template-columns:repeat(3,minmax(0,1fr)) 212px;gap:10px;align-items:stretch;' +
        '}' +
        '#' + BAR_ID + ' .pke-rate-card{' +
            'display:flex;align-items:center;justify-content:space-between;gap:10px;' +
            'min-width:0;min-height:58px;padding:7px 12px 7px 15px;cursor:text;' +
            'border-radius:var(--pke-field-radius,14px);' +
            'background:var(--pke-field-bg,rgba(var(--mui-palette-text-primaryChannel,235 236 240)/.055));' +
            'border:1px solid var(--pke-field-border,transparent);' +
            'transition:border-color .15s,background .15s,box-shadow .15s;' +
        '}' +
        '#' + BAR_ID + ' .pke-rate-card.is-manual{' +
            'border-color:rgba(var(--mui-palette-blue-mainChannel,38 99 240)/.45);' +
            'background:rgba(var(--mui-palette-blue-mainChannel,38 99 240)/.07);' +
        '}' +
        '#' + BAR_ID + ' .pke-rate-card:focus-within{' +
            'border-color:var(--mui-palette-blue-main,#2663F0);' +
            'box-shadow:0 0 0 1px rgba(var(--mui-palette-blue-mainChannel,38 99 240)/.35);' +
        '}' +
        '#' + BAR_ID + ' .pke-rate-col{' +
            'flex:1;min-width:0;display:flex;flex-direction:column;justify-content:center;gap:2px;' +
        '}' +
        '#' + BAR_ID + ' .pke-rate-lbl{' +
            'font-size:11.5px;font-weight:500;line-height:1.15;' +
            'color:var(--mui-palette-text-secondary,#A4A8B2);white-space:nowrap;user-select:none;' +
        '}' +
        '#' + BAR_ID + ' .pke-rate-inp{' +
            'width:100%;min-width:0;height:22px;padding:0;border:none;background:transparent;outline:none;' +
            'font-size:16px;font-weight:600;line-height:1.2;font-variant-numeric:tabular-nums;' +
            'color:var(--pke-text-color,var(--mui-palette-text-primary,#EBECF0));' +
        '}' +
        '#' + BAR_ID + ' .pke-rate-inp::placeholder{color:var(--mui-palette-text-secondary,#A4A8B2);opacity:.62;font-weight:500;}' +
        '#' + BAR_ID + ' .pke-rate-card.is-manual .pke-field-cur,#' + BAR_ID + ' .pke-rate-card:focus-within .pke-field-cur{' +
            'background:rgba(var(--mui-palette-blue-mainChannel,38 99 240)/.18);' +
            'color:var(--mui-palette-blue-text,#5286FF);' +
        '}' +

        '@media (max-width:1020px){' +
            '#' + BAR_ID + ' .pke-conv-grid{grid-template-columns:repeat(2,minmax(0,1fr));}' +
            '#' + BAR_ID + ' .pke-conv-grid .pke-side-actions{grid-column:1 / -1;width:100%;flex-direction:row;}' +
            '#' + BAR_ID + ' .pke-rates-grid{grid-template-columns:repeat(3,minmax(0,1fr));}' +
            '#' + BAR_ID + ' .pke-rates-grid .pke-side-actions{grid-column:1 / -1;width:100%;flex-direction:row;}' +
        '}' +
        '@media (max-width:760px){' +
            '#' + BAR_ID + ' .pke-promo-row{flex-direction:column;}' +
            '#' + BAR_ID + ' .pke-promo-row .pke-side-actions{width:100%;flex-direction:row;}' +
            '#' + BAR_ID + ' .pke-rates-grid{grid-template-columns:1fr;}' +
        '}' +
        '@media (max-width:480px){' +
            '#' + BAR_ID + ' .pke-promo-card{flex-direction:column;align-items:flex-start;}' +
            '#' + BAR_ID + ' .pke-promo-meta{align-items:flex-start;text-align:left;}' +
            '#' + BAR_ID + ' .pke-promo-desc{text-align:left;}' +
            '#' + BAR_ID + ' .pke-conv-grid{grid-template-columns:1fr;}' +
            '#' + BAR_ID + ' .pke-side-actions{flex-direction:column !important;}' +
        '}' +

        /* Тост */
        '#' + TOAST_ID + '{' +
            'position:fixed;right:20px;bottom:20px;z-index:1500;' +
            'padding:10px 15px;border-radius:12px;font-family:var(--pke-font,inherit);font-size:13.5px;font-weight:600;' +
            'background:var(--mui-palette-background-paper,#282933);' +
            'color:var(--mui-palette-text-primary,#EBECF0);' +
            'box-shadow:0 10px 28px rgba(0,0,0,.42),inset 0 0 0 1px rgba(var(--mui-palette-blue-mainChannel,38 99 240)/.45);' +
            'opacity:0;transform:translateY(8px);pointer-events:none;transition:opacity .18s,transform .18s;' +
        '}' +
        '#' + TOAST_ID + '.show{opacity:1;transform:translateY(0);}';

    (document.head || document.documentElement).appendChild(style);

    /* ================= ТОСТ ================= */
    const toastEl = document.createElement('div');
    toastEl.id = TOAST_ID;
    document.body.appendChild(toastEl);

    let toastTimer = 0;
    function showToast(msg) {
        toastEl.textContent = msg;
        toastEl.classList.add('show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2100);
    }

    /* ================= БЛОКИРОВКА COOKIE-БАННЕРА (ПОСТОЯННО) ================= */
    function pruneHiddenCookieEls() {
        const alive = [];
        for (let i = 0; i < hiddenCookieEls.length; i++) {
            const el = hiddenCookieEls[i];
            if (!el || !el.isConnected) continue;
            if (COOKIE_TEXT_RE.test(el.textContent || '')) {
                if (el.dataset.pkeHiddenCookie !== '1') el.dataset.pkeHiddenCookie = '1';
                alive.push(el);
            } else if (el.dataset) {
                delete el.dataset.pkeHiddenCookie;
            }
        }
        hiddenCookieEls = alive;
    }

    function hideCookieBannersIn(root = document.body) {
        if (!root || !root.isConnected) return;
        pruneHiddenCookieEls();

        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
            acceptNode(node) {
                const txt = (node.nodeValue || '').trim();
                if (!txt || txt.length > 260) return NodeFilter.FILTER_SKIP;
                if (!COOKIE_TEXT_RE.test(txt)) return NodeFilter.FILTER_SKIP;
                const p = node.parentElement;
                if (!p || p.closest('#' + BAR_ID + ', #' + TOAST_ID + ', [data-pke-hidden-cookie="1"]')) {
                    return NodeFilter.FILTER_REJECT;
                }
                return NodeFilter.FILTER_ACCEPT;
            }
        });

        const textParents = [];
        while (walker.nextNode()) {
            if (walker.currentNode.parentElement) {
                textParents.push(walker.currentNode.parentElement);
            }
        }

        const existing = new Set(hiddenCookieEls);
        for (let i = 0; i < textParents.length; i++) {
            let cur = textParents[i];
            let lastCompactWithBtn = null;
            let fixedTarget = null;

            for (let depth = 0; depth < 9 && cur && cur !== document.body && cur !== document.documentElement; depth++, cur = cur.parentElement) {
                if (cur.id === '__next' || cur.tagName === 'MAIN') break;
                if (cur.querySelector('header, nav, main, #' + BAR_ID + ', #' + TOAST_ID)) break;
                const txtLen = (cur.textContent || '').trim().length;
                if (txtLen > 320) break;

                const r = cur.getBoundingClientRect();
                const cs = getComputedStyle(cur);
                const isFixedOrSticky = cs.position === 'fixed' || cs.position === 'sticky';
                const isCompact = r.height <= 260 && (r.height === 0 || r.height <= window.innerHeight * 0.45);
                const hasBtn = !!cur.querySelector('button, [role="button"]');

                if (isCompact && hasBtn) {
                    lastCompactWithBtn = cur;
                }

                if (isFixedOrSticky) {
                    if (isCompact && hasBtn) {
                        fixedTarget = cur;
                    } else if (lastCompactWithBtn) {
                        fixedTarget = lastCompactWithBtn;
                    }
                    if (fixedTarget) break;
                }

                if (!isCompact && !lastCompactWithBtn) break;
            }

            if (fixedTarget && !existing.has(fixedTarget)) {
                fixedTarget.dataset.pkeHiddenCookie = '1';
                hiddenCookieEls.push(fixedTarget);
                existing.add(fixedTarget);
            }
        }
    }

    /* ================= СКРЫТИЕ ВЕРХНИХ БАННЕРОВ НА ВСЕХ СТРАНИЦАХ (С ПЕРЕКЛЮЧАТЕЛЕМ) ================= */
    function clearHiddenBanners() {
        let changed = false;
        for (let i = 0; i < hiddenBannerEls.length; i++) {
            const el = hiddenBannerEls[i];
            if (el && el.dataset && el.dataset.pkeHiddenBanner === '1') {
                delete el.dataset.pkeHiddenBanner;
                changed = true;
            }
        }
        hiddenBannerEls = [];
        return changed;
    }

    function pruneHiddenBannersForRoute() {
        if (!hideBanners || !isBannerCandidatePage()) {
            clearHiddenBanners();
            return;
        }
        const alive = [];
        for (let i = 0; i < hiddenBannerEls.length; i++) {
            const el = hiddenBannerEls[i];
            if (!el || !el.isConnected) continue;
            if (isForbiddenBannerAncestor(el)) {
                if (el.dataset) delete el.dataset.pkeHiddenBanner;
            } else {
                alive.push(el);
            }
        }
        hiddenBannerEls = alive;
    }

    function hasAnyCurrencyGlyph(str) {
        return typeof str === 'string' && (
            str.indexOf('₽') !== -1 || str.indexOf('₴') !== -1 || str.indexOf('₸') !== -1 || str.indexOf('$') !== -1
        );
    }

    function isForbiddenBannerAncestor(el) {
        if (!el || el === document.body || el === document.documentElement || el.id === '__next' || el.tagName === 'MAIN') {
            return true;
        }
        if (el.id === BAR_ID || el.contains(barEl)) return true;
        if (currentCardEl && currentCardEl.isConnected && el.contains(currentCardEl)) return true;
        if (el.querySelector('header, nav, main, form, input, textarea, select, .categories-swiper, #' + BAR_ID + ', #' + TOAST_ID)) {
            return true;
        }
        const txt = el.textContent || '';
        if (/Поиск игр и приложений|Оплатить|Автовыдача|Ввести промокод|Всего\s+\d/i.test(txt)) {
            return true;
        }
        if (el.querySelectorAll('a[href*="/products/"]').length >= 3 && hasAnyCurrencyGlyph(txt)) {
            return true;
        }
        return false;
    }

    function isInteractiveWidgetShell(el) {
        if (!el || el === document.body || el.tagName === 'MAIN') return false;
        if (el.querySelector('input, form, textarea, select')) return true;
        return /Оплатить|Автовыдача|Ввести промокод/i.test(el.textContent || '');
    }

    function resolveBannerContainerFromMedia(mediaEl, mediaRect) {
        if (mediaEl.closest('form')) return null;

        let cur = mediaEl;
        let best = mediaEl;

        for (let depth = 0; depth < 12 && cur && cur.parentElement; depth++) {
            const parent = cur.parentElement;
            const pRect = parent.getBoundingClientRect();

            // Если картинка является фоновым слоем внутри интерактивной карточки (Steam, Apple, Roblox и т.п.) — не трогаем её
            if (pRect.height <= mediaRect.height + 90 && isInteractiveWidgetShell(parent)) {
                return null;
            }
            if (isForbiddenBannerAncestor(parent)) break;
            if (pRect.height > mediaRect.height + 52 || pRect.height > 400) break;

            let hasExternalSiblingBelowOrAbove = false;
            for (let i = 0; i < parent.children.length; i++) {
                const sib = parent.children[i];
                if (sib === cur || sib.tagName === 'SCRIPT' || sib.tagName === 'STYLE') continue;
                const sRect = sib.getBoundingClientRect();
                if (sRect.width === 0 && sRect.height === 0) continue;

                const isBelow = sRect.top >= mediaRect.bottom - 4;
                const isAbove = sRect.bottom <= mediaRect.top + 4;
                if (isBelow || isAbove) {
                    const sTxt = (sib.textContent || '').trim();
                    const hasLinksOrMedia = !!sib.querySelector('a, img, video');
                    if (sTxt.length > 0 || hasLinksOrMedia || sRect.height > 32) {
                        hasExternalSiblingBelowOrAbove = true;
                        break;
                    }
                }
            }
            if (hasExternalSiblingBelowOrAbove) break;

            best = parent;
            cur = parent;
        }

        return isForbiddenBannerAncestor(best) ? null : best;
    }

    function watchPendingBannerImg(img) {
        if (!img || img.tagName !== 'IMG' || img.complete || watchedBannerImgs.has(img)) return;
        watchedBannerImgs.add(img);
        img.addEventListener('load', () => {
            if (hideBanners && isBannerCandidatePage() && !hiddenBannerEls.some(el => el && el.isConnected)) {
                syncTopBanners(true);
            }
        }, { once: true });
    }

    function syncTopBanners(forceScan = false) {
        if (!hideBanners || !isBannerCandidatePage()) {
            const had = clearHiddenBanners();
            if (had && barEl.isConnected) {
                syncBarGeometry(true);
                requestAnimationFrame(() => syncBarGeometry(false));
            }
            return;
        }

        const prevCount = hiddenBannerEls.length;
        hiddenBannerEls = hiddenBannerEls.filter(el => el && el.isConnected);
        if (hiddenBannerEls.length > 0) {
            for (let i = 0; i < hiddenBannerEls.length; i++) {
                if (hiddenBannerEls[i].dataset.pkeHiddenBanner !== '1') {
                    hiddenBannerEls[i].dataset.pkeHiddenBanner = '1';
                }
            }
            return;
        }

        if (prevCount > 0 || forceScan) {
            bannerScanUntil = Date.now() + BANNER_SCAN_WINDOW_MS;
        }
        if (!forceScan && Date.now() > bannerScanUntil) return;

        const minBannerW = Math.min(480, Math.max(260, window.innerWidth * 0.55));
        const scrollY = window.scrollY || document.documentElement.scrollTop || 0;
        const foundContainers = new Set();

        const tryMediaCandidate = el => {
            if (!el || !el.isConnected) return;

            const r = el.getBoundingClientRect();
            const docTop = r.top + scrollY;
            if (docTop < 36 || docTop > 280) return;

            if (el.tagName === 'IMG' && !el.complete && r.height < 72) {
                if (!el.closest('header, nav, #' + BAR_ID + ', .categories-swiper, [data-pke-hidden-banner="1"]')) {
                    watchPendingBannerImg(el);
                }
                return;
            }
            if (r.width < minBannerW || r.height < 72 || r.height > 380) return;
            if (r.width / r.height < 1.85) return;

            if (el.closest('header, nav, #' + BAR_ID + ', .categories-swiper, [data-pke-hidden-banner="1"]')) return;
            if (currentCardEl && currentCardEl.isConnected && currentCardEl.contains(el)) return;

            const container = resolveBannerContainerFromMedia(el, r);
            if (container) foundContainers.add(container);
        };

        const mediaNodes = document.querySelectorAll('img, video, [style*="background-image"]');
        for (let i = 0; i < mediaNodes.length; i++) {
            tryMediaCandidate(mediaNodes[i]);
        }

        if (foundContainers.size === 0) {
            const topBlocks = document.querySelectorAll('main > div, main > section, main > div > div, main > div > section');
            for (let i = 0; i < topBlocks.length && i < 24; i++) {
                const el = topBlocks[i];
                const r = el.getBoundingClientRect();
                const docTop = r.top + scrollY;
                if (docTop < 36 || docTop > 260) continue;
                if (r.width < minBannerW || r.height < 80 || r.height > 360 || (r.width / r.height) < 1.9) continue;
                if (el.closest('header, nav, #' + BAR_ID)) continue;
                const bgImg = getComputedStyle(el).backgroundImage || '';
                if (bgImg.indexOf('url(') !== -1) {
                    const container = resolveBannerContainerFromMedia(el, r);
                    if (container) foundContainers.add(container);
                }
            }
        }

        if (foundContainers.size > 0) {
            const unique = Array.from(foundContainers).filter(el => {
                for (const other of foundContainers) {
                    if (other !== el && other.contains(el)) return false;
                }
                return true;
            });

            for (let i = 0; i < unique.length; i++) {
                unique[i].dataset.pkeHiddenBanner = '1';
                hiddenBannerEls.push(unique[i]);
            }

            if (barEl.isConnected) {
                syncBarGeometry(true);
                requestAnimationFrame(() => syncBarGeometry(false));
            }
        }
    }

    function toggleHideBanners() {
        hideBanners = !hideBanners;
        saveHideBanners(hideBanners);
        registerMenuCommands();
        syncTopBanners(true);
        showToast(hideBanners ? 'Баннеры скрыты' : 'Баннеры показаны');
    }

    /* ================= СТРАНИЦА АВТОРИЗАЦИИ (/profile/auth): КНОПКА ВРЕМЕННОЙ ПОЧТЫ ================= */
    const authMailBtn = document.createElement('button');
    authMailBtn.id = AUTH_MAIL_BTN_ID;
    authMailBtn.type = 'button';
    authMailBtn.title = 'Открыть временную почту в новой вкладке';
    preventFocusOnClick(authMailBtn);

    const authIco = document.createElement('span');
    authIco.className = 'pke-auth-ico';
    authIco.append(createSvg(ICONS.mail));

    const authLabel = document.createElement('span');
    authLabel.textContent = 'Временная почта';

    authMailBtn.append(authIco, authLabel);
    authMailBtn.addEventListener('click', ev => {
        ev.preventDefault();
        ev.stopPropagation();
        openTempMail();
    });

    function detachAuthButton() {
        cachedAuthRef = null;
        lastAuthStyleKey = '';
        if (authMailBtn.isConnected) authMailBtn.remove();
    }

    function findAuthProviderCard(textRe, excludeRe) {
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
            acceptNode(node) {
                const txt = (node.nodeValue || '').replace(/\s+/g, ' ').trim();
                if (!txt || txt.length > 40 || !textRe.test(txt)) return NodeFilter.FILTER_SKIP;
                const p = node.parentElement;
                if (!p || p.id === AUTH_MAIL_BTN_ID || p.closest('#' + AUTH_MAIL_BTN_ID) || !isVisible(p)) {
                    return NodeFilter.FILTER_REJECT;
                }
                return NodeFilter.FILTER_ACCEPT;
            }
        });

        while (walker.nextNode()) {
            const textNode = walker.currentNode;
            const textEl = textNode.parentElement;
            if (!textEl) continue;

            let cur = textEl;
            let bestCard = null;
            for (let depth = 0; depth < 7 && cur && cur !== document.body; depth++, cur = cur.parentElement) {
                if (excludeRe && excludeRe.test(cur.textContent || '')) break;
                const r = cur.getBoundingClientRect();
                if (r.height > 88) break;
                const cs = getComputedStyle(cur);
                const bg = cs.backgroundColor || '';
                const hasBg = bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)';
                const radius = parseFloat(cs.borderTopLeftRadius) || 0;
                if (r.width >= 180 && r.height >= 40 && r.height <= 80 && hasBg && radius >= 6) {
                    bestCard = cur;
                    break;
                }
            }

            if (!bestCard) {
                const clickable = textEl.closest('button, a, [role="button"]');
                if (clickable && (!excludeRe || !excludeRe.test(clickable.textContent || ''))) {
                    bestCard = clickable;
                }
            }

            if (bestCard) {
                return { card: bestCard, textEl, textNode };
            }
        }
        return null;
    }

    function syncAuthMailBtnStyle(googleInfo, vkInfo, parentEl, googleBranch, force = false) {
        const ref = googleInfo || vkInfo;
        if (!ref || !ref.card || !ref.card.isConnected || !ref.textEl || !ref.textEl.isConnected) return;

        const card = ref.card;
        const cardRect = card.getBoundingClientRect();
        if (cardRect.width < 120 || cardRect.height < 30) return;

        const cCs = getComputedStyle(card);
        const tCs = getComputedStyle(ref.textEl);
        const parentRect = parentEl ? parentEl.getBoundingClientRect() : null;
        const pCs = parentEl ? getComputedStyle(parentEl) : null;

        const bg = cCs.backgroundColor && cCs.backgroundColor !== 'transparent' && cCs.backgroundColor !== 'rgba(0, 0, 0, 0)'
            ? cCs.backgroundColor
            : '';
        const parsedRadius = Math.round(parseFloat(cCs.borderTopLeftRadius) || 0);
        const radius = parsedRadius >= 6 ? parsedRadius : 12;
        const height = cardRect.height >= 40 && cardRect.height <= 80 ? Math.round(cardRect.height) : 56;
        const border = parseFloat(cCs.borderTopWidth) > 0 ? cCs.border : 'none';
        const shadow = cCs.boxShadow && cCs.boxShadow !== 'none' ? cCs.boxShadow : 'none';
        const width = (parentRect && Math.abs(parentRect.width - cardRect.width) > 10)
            ? Math.round(cardRect.width) + 'px'
            : '100%';

        let padLeft = parseFloat(cCs.paddingLeft) || 16;
        let gap = 12;
        let icoSize = 24;

        const iconCandidates = card.querySelectorAll('svg, img');
        let refIcon = null;
        for (let i = 0; i < iconCandidates.length; i++) {
            const r = iconCandidates[i].getBoundingClientRect();
            if (r.width >= 16 && r.width <= 34 && r.height >= 16 && r.height <= 34) {
                refIcon = iconCandidates[i];
                break;
            }
        }

        if (refIcon) {
            const iconRect = refIcon.getBoundingClientRect();
            const measuredPad = Math.round(iconRect.left - cardRect.left);
            if (measuredPad >= 8 && measuredPad <= 40) padLeft = measuredPad;
            icoSize = Math.max(20, Math.min(28, Math.round(iconRect.width)));

            if (ref.textNode && ref.textNode.isConnected) {
                try {
                    const range = document.createRange();
                    range.selectNodeContents(ref.textNode);
                    const textRect = range.getBoundingClientRect();
                    const measuredGap = Math.round(textRect.left - iconRect.right);
                    if (measuredGap >= 6 && measuredGap <= 28) gap = measuredGap;
                } catch (e) {}
            }
        }

        const rowGap = pCs ? (parseFloat(pCs.rowGap) || 0) : 0;
        let marginTop = 0;
        if (rowGap <= 0) {
            if (vkInfo && vkInfo.card && vkInfo.card.isConnected && googleInfo && googleInfo.card && googleInfo.card.isConnected) {
                const measuredSpace = Math.round(googleInfo.card.getBoundingClientRect().top - vkInfo.card.getBoundingClientRect().bottom);
                marginTop = Math.max(8, Math.min(24, measuredSpace || 12));
            } else {
                const gMt = googleBranch && googleBranch.isConnected ? (parseFloat(getComputedStyle(googleBranch).marginTop) || 0) : 0;
                marginTop = gMt > 0 ? Math.round(gMt) : 12;
            }
        }

        const styleKey = [
            bg, radius, height, border, shadow, width,
            tCs.color, tCs.fontSize, tCs.fontWeight, padLeft, gap, icoSize, marginTop
        ].join('|');

        if (!force && styleKey === lastAuthStyleKey) return;
        lastAuthStyleKey = styleKey;

        authMailBtn.style.backgroundColor = bg;
        authMailBtn.style.borderRadius = radius + 'px';
        authMailBtn.style.height = height + 'px';
        authMailBtn.style.border = border;
        authMailBtn.style.boxShadow = shadow;
        authMailBtn.style.width = width;

        authMailBtn.style.color = tCs.color;
        authMailBtn.style.fontSize = tCs.fontSize;
        authMailBtn.style.fontWeight = tCs.fontWeight;
        authMailBtn.style.fontFamily = tCs.fontFamily;
        authMailBtn.style.letterSpacing = tCs.letterSpacing;

        authMailBtn.style.paddingLeft = padLeft + 'px';
        authMailBtn.style.paddingRight = padLeft + 'px';
        authMailBtn.style.gap = gap + 'px';
        authMailBtn.style.marginTop = marginTop + 'px';
        authMailBtn.style.marginBottom = '0px';

        authIco.style.width = icoSize + 'px';
        authIco.style.height = icoSize + 'px';
        const svgEl = authIco.firstElementChild;
        if (svgEl) {
            const innerSize = Math.round(icoSize * 0.62);
            svgEl.style.width = innerSize + 'px';
            svgEl.style.height = innerSize + 'px';
        }
    }

    function mountAuthTempMailButton(forceStyle = false) {
        if (!isAuthPage()) {
            detachAuthButton();
            return;
        }

        const cachedPrimary = cachedAuthRef ? (cachedAuthRef.googleInfo || cachedAuthRef.vkInfo) : null;
        if (
            cachedAuthRef &&
            cachedPrimary &&
            cachedPrimary.card &&
            cachedPrimary.card.isConnected &&
            cachedPrimary.textEl &&
            cachedPrimary.textEl.isConnected &&
            cachedAuthRef.anchor &&
            cachedAuthRef.anchor.isConnected &&
            isVisible(cachedAuthRef.anchor) &&
            authMailBtn.isConnected &&
            authMailBtn.previousElementSibling === cachedAuthRef.anchor
        ) {
            syncAuthMailBtnStyle(cachedAuthRef.googleInfo, cachedAuthRef.vkInfo, cachedAuthRef.parentEl, cachedAuthRef.anchor, forceStyle);
            return;
        }

        const googleInfo = findAuthProviderCard(
            /(?:Войти\s+через|Sign\s+in\s+with|Continue\s+with|Log\s+in\s+with)\s+Google/i,
            /VK\s*ID|Адрес\s+электронной\s+почты|Email/i
        );
        const vkInfo = findAuthProviderCard(
            /(?:Войти\s+с|Sign\s+in\s+with|Continue\s+with|Log\s+in\s+with)\s+VK\s*ID/i,
            /Google|Адрес\s+электронной\s+почты|Email/i
        );

        const targetInfo = googleInfo || vkInfo;
        if (!targetInfo || !targetInfo.card) {
            detachAuthButton();
            return;
        }

        let parentEl = targetInfo.card.parentElement;
        let insertAfter = targetInfo.card;

        if (vkInfo && googleInfo && vkInfo.card !== googleInfo.card) {
            const vkAncestors = new Set();
            let a = vkInfo.card;
            while (a && a !== document.documentElement) {
                vkAncestors.add(a);
                a = a.parentElement;
            }

            let gBranch = googleInfo.card;
            while (gBranch && gBranch.parentElement && !vkAncestors.has(gBranch.parentElement)) {
                gBranch = gBranch.parentElement;
            }

            const lca = gBranch ? gBranch.parentElement : null;
            if (lca && lca !== document.documentElement && !isHorizontalRowContainer(lca)) {
                parentEl = lca;
                insertAfter = gBranch;
            }
        }

        if (!insertAfter || !parentEl) {
            detachAuthButton();
            return;
        }

        cachedAuthRef = { anchor: insertAfter, googleInfo, vkInfo, parentEl };

        if (authMailBtn.previousElementSibling !== insertAfter) {
            insertAfter.after(authMailBtn);
        }

        syncAuthMailBtnStyle(googleInfo, vkInfo, parentEl, insertAfter, true);
    }

    /* ================= РАБОТА С ПОЛЯМИ PLAYEROK ================= */
    function isVisible(el) {
        if (!el || !el.isConnected) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
    }

    function fillReactInput(inputEl, value, shouldFocus = true) {
        if (!inputEl || !inputEl.isConnected) return false;
        try {
            const prevVal = inputEl.value;
            const desc = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
            if (desc && desc.set) {
                desc.set.call(inputEl, value);
            } else {
                inputEl.value = value;
            }
            const tracker = inputEl._valueTracker;
            if (tracker && typeof tracker.setValue === 'function') {
                tracker.setValue(prevVal);
            }
            inputEl.dispatchEvent(new Event('input', { bubbles: true }));
            inputEl.dispatchEvent(new Event('change', { bubbles: true }));
            if (shouldFocus) inputEl.focus();
            return true;
        } catch (e) {
            return false;
        }
    }

    function findLowestCommonAncestor(a, b, stopAt) {
        if (!a || !b) return null;
        const ancestors = new Set();
        let cur = a;
        while (cur && cur !== stopAt && cur !== document.documentElement) {
            ancestors.add(cur);
            cur = cur.parentElement;
        }
        cur = b;
        while (cur && cur !== stopAt && cur !== document.documentElement) {
            if (ancestors.has(cur)) return cur;
            cur = cur.parentElement;
        }
        return stopAt || null;
    }

    function findVisualInputBox(inputEl, stopAtEl) {
        if (!inputEl) return null;
        let cur = inputEl.parentElement;
        let fallback = null;

        for (let lvl = 0; lvl < 5 && cur && cur !== document.body && cur !== stopAtEl; lvl++, cur = cur.parentElement) {
            if (cur.querySelectorAll('input:not([type="radio"]):not([type="checkbox"]):not([type="hidden"])').length > 1) break;
            if (cur.querySelector('button[type="submit"]')) break;
            const txt = cur.textContent || '';
            if (/Оплатить|Автовыдача|Ввести промокод/i.test(txt)) break;

            const rect = cur.getBoundingClientRect();
            if (rect.height > 86) break;

            if (rect.height >= 36 && rect.height <= 84) {
                fallback = cur;
                const cs = getComputedStyle(cur);
                const bg = cs.backgroundColor || '';
                const hasBg = bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)';
                const radius = parseFloat(cs.borderTopLeftRadius) || 0;
                const borderW = parseFloat(cs.borderTopWidth) || 0;
                if ((hasBg || borderW > 0) && radius >= 6) {
                    return cur;
                }
            }
        }
        return fallback;
    }

    function findSteamLoginInput() {
        if (!currentCardEl || !currentCardEl.isConnected) return null;
        const inputs = currentCardEl.querySelectorAll('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="submit"])');
        for (let i = 0; i < inputs.length; i++) {
            const inp = inputs[i];
            if (inp.closest('#' + BAR_ID) || !isVisible(inp)) continue;
            const meta = [
                inp.getAttribute('placeholder') || '',
                inp.getAttribute('name') || '',
                inp.getAttribute('id') || '',
                inp.getAttribute('aria-label') || ''
            ].join(' ');
            if (/поиск|search/i.test(meta)) continue;
            if (/логин|steam|example|login|account|username/i.test(meta)) return inp;

            let cur = inp.parentElement;
            for (let lvl = 0; lvl < 3 && cur && cur !== currentCardEl; lvl++, cur = cur.parentElement) {
                const txt = (cur.textContent || '').trim();
                if (txt.length > 0 && txt.length < 80 && /логин\s*steam|steam\s*login/i.test(txt) && cur.querySelectorAll('input').length === 1) {
                    return inp;
                }
            }
        }
        return null;
    }

    function findAmountInputOnCard() {
        if (!currentCardEl || !currentCardEl.isConnected) return null;
        const inputs = currentCardEl.querySelectorAll('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="submit"])');
        for (let i = 0; i < inputs.length; i++) {
            const inp = inputs[i];
            if (inp.closest('#' + BAR_ID) || !isVisible(inp)) continue;
            const meta = [
                inp.getAttribute('placeholder') || '',
                inp.getAttribute('name') || '',
                inp.getAttribute('id') || '',
                inp.getAttribute('aria-label') || ''
            ].join(' ');
            if (/логин|steam|поиск|search|промокод|promo/i.test(meta)) continue;
            if (/сумма|amount|price|sum/i.test(meta)) return inp;

            let cur = inp.parentElement;
            for (let lvl = 0; lvl < 3 && cur && cur !== currentCardEl; lvl++, cur = cur.parentElement) {
                const txt = (cur.textContent || '').trim();
                if (txt.length > 0 && txt.length < 60 && /сумма|amount/i.test(txt) && cur.querySelectorAll('input:not([type="radio"])').length === 1) {
                    return inp;
                }
            }
        }
        return null;
    }

    function findAmountBoxWithButtons(amountInput, knownLoginInput = undefined) {
        if (!amountInput || !currentCardEl) return null;
        const loginInput = knownLoginInput !== undefined ? knownLoginInput : findSteamLoginInput();
        let cur = amountInput.parentElement;
        let best = findVisualInputBox(amountInput, currentCardEl) || amountInput.parentElement;

        for (let lvl = 0; lvl < 6 && cur && cur !== currentCardEl && cur !== document.body; lvl++, cur = cur.parentElement) {
            if (loginInput && cur.contains(loginInput)) break;
            const txt = cur.textContent || '';
            if (/Оплатить|Автовыдача|Ввести промокод/i.test(txt)) break;

            if (
                cur.querySelector('use[href*="currency-"], use[xlink\\:href*="currency-"]') ||
                cur.querySelectorAll('button, [role="button"], label').length >= 3 ||
                cur.querySelectorAll('svg').length >= 3
            ) {
                return cur;
            }
            best = cur;
        }
        return best;
    }

    function resolveCardControls() {
        const loginInput = findSteamLoginInput();
        const loginBox = loginInput ? findVisualInputBox(loginInput, currentCardEl) : null;
        const amountInput = findAmountInputOnCard();
        const amountBox = amountInput ? findAmountBoxWithButtons(amountInput, loginInput) : null;
        return { loginInput, loginBox, amountInput, amountBox };
    }

    /* ================= СТАБИЛИЗАЦИЯ ОБЁРТОК ПОЛЕЙ (ЗАЩИТА ОТ СДВИГА ПРИ «ОБЯЗАТЕЛЬНОЕ ПОЛЕ») ================= */
    function clearFieldStabilizers() {
        for (let i = 0; i < stabilizedWraps.length; i++) {
            if (stabilizedWraps[i] && stabilizedWraps[i].dataset) {
                delete stabilizedWraps[i].dataset.pkeFieldWrap;
            }
        }
        for (let i = 0; i < stabilizedMains.length; i++) {
            if (stabilizedMains[i] && stabilizedMains[i].dataset) {
                delete stabilizedMains[i].dataset.pkeFieldMain;
            }
        }
        stabilizedWraps = [];
        stabilizedMains = [];
    }

    function stabilizeTopUpFormFields(controls = null) {
        if (!currentCardEl || !currentCardEl.isConnected) {
            clearFieldStabilizers();
            return;
        }

        const c = controls || resolveCardControls();
        const loginBox = c.loginBox;
        const amountBox = c.amountBox;

        const rowEl = (loginBox && amountBox)
            ? findLowestCommonAncestor(loginBox, amountBox, currentCardEl)
            : currentCardEl;

        const nextWraps = new Set();
        const nextMains = new Set();

        const markChain = startBox => {
            if (!startBox || !startBox.isConnected) return;
            let child = startBox;
            for (let lvl = 0; lvl < 3; lvl++) {
                const parent = child.parentElement;
                if (!parent || parent === rowEl || parent === currentCardEl || parent === document.body) break;
                if (isHorizontalRowContainer(parent)) break;
                if (parent.querySelectorAll('input:not([type="radio"]):not([type="checkbox"]):not([type="hidden"])').length > 1) break;
                const txt = parent.textContent || '';
                if (/Оплатить|Автовыдача|Ввести промокод|Пополнение\s+Steam|Steam\s+Top[- ]?Up/i.test(txt)) break;

                let hasOtherInteractive = false;
                for (let i = 0; i < parent.children.length; i++) {
                    const sib = parent.children[i];
                    if (sib === child) continue;
                    if (sib.matches('button, a, input') || sib.querySelector('button, a, input')) {
                        hasOtherInteractive = true;
                        break;
                    }
                }
                if (hasOtherInteractive) break;

                nextWraps.add(parent);
                nextMains.add(child);
                child = parent;
            }
        };

        markChain(loginBox);
        markChain(amountBox);

        for (let i = 0; i < stabilizedWraps.length; i++) {
            if (!nextWraps.has(stabilizedWraps[i]) && stabilizedWraps[i] && stabilizedWraps[i].dataset) {
                delete stabilizedWraps[i].dataset.pkeFieldWrap;
            }
        }
        for (let i = 0; i < stabilizedMains.length; i++) {
            if (!nextMains.has(stabilizedMains[i]) && stabilizedMains[i] && stabilizedMains[i].dataset) {
                delete stabilizedMains[i].dataset.pkeFieldMain;
            }
        }

        nextWraps.forEach(el => {
            if (el.dataset.pkeFieldWrap !== '1') el.dataset.pkeFieldWrap = '1';
        });
        nextMains.forEach(el => {
            if (el.dataset.pkeFieldMain !== '1') el.dataset.pkeFieldMain = '1';
        });

        stabilizedWraps = Array.from(nextWraps);
        stabilizedMains = Array.from(nextMains);
    }

    function findAmountCurrencyButtons(amountBox, amountInput) {
        const map = { USD: null, KZT: null, RUB: null };
        if (!amountBox) return map;

        const getControlRoot = el => {
            if (!el) return null;
            const interactive = el.closest('button, [role="button"], label');
            if (interactive && amountBox.contains(interactive) && (!amountInput || !interactive.contains(amountInput))) {
                return interactive;
            }
            let cur = el;
            while (cur && cur.parentElement && cur.parentElement !== amountBox) {
                const p = cur.parentElement;
                if (amountInput && p.contains(amountInput)) break;
                const r = p.getBoundingClientRect();
                if (r.width > 48 || r.height > 48) break;
                if (p.querySelectorAll('svg').length > 1) break;
                cur = p;
            }
            return cur;
        };

        const uses = amountBox.querySelectorAll('use');
        for (let i = 0; i < uses.length; i++) {
            const href = uses[i].getAttribute('href') || uses[i].getAttribute('xlink:href') || '';
            let cur = null;
            if (/currency-usd/i.test(href)) cur = 'USD';
            else if (/currency-kzt/i.test(href)) cur = 'KZT';
            else if (/currency-rub/i.test(href)) cur = 'RUB';
            if (cur && !map[cur]) {
                const ctrl = getControlRoot(uses[i].closest('svg') || uses[i]);
                if (ctrl) map[cur] = ctrl;
            }
        }

        if (!map.USD || !map.KZT || !map.RUB) {
            const els = amountBox.querySelectorAll('button, [role="button"], label, div, span');
            for (let i = 0; i < els.length; i++) {
                const el = els[i];
                if (amountInput && el.contains(amountInput)) continue;
                const r = el.getBoundingClientRect();
                if (r.width < 12 || r.width > 48 || r.height < 12 || r.height > 48) continue;

                const aria = (el.getAttribute('aria-label') || el.getAttribute('title') || '').trim();
                const txt = (el.textContent || '').trim();
                let cur = null;
                if (txt === '$' || /\bUSD\b|долл/i.test(aria)) cur = 'USD';
                else if (txt === '₸' || /\bKZT\b|тенг/i.test(aria)) cur = 'KZT';
                else if (txt === '₽' || /\bRUB\b|рубл/i.test(aria)) cur = 'RUB';

                if (cur && !map[cur]) {
                    const ctrl = getControlRoot(el);
                    if (ctrl) map[cur] = ctrl;
                }
            }
        }

        if (!map.USD || !map.KZT || !map.RUB) {
            const items = [];
            const seen = new Set();
            const nodes = amountBox.querySelectorAll('button, [role="button"], label, svg');
            for (let i = 0; i < nodes.length; i++) {
                const ctrl = getControlRoot(nodes[i]);
                if (!ctrl || seen.has(ctrl) || (amountInput && ctrl.contains(amountInput))) continue;
                const r = ctrl.getBoundingClientRect();
                if (r.width >= 16 && r.width <= 46 && r.height >= 16 && r.height <= 46 && Math.abs(r.width - r.height) <= 10) {
                    seen.add(ctrl);
                    items.push({ el: ctrl, left: r.left });
                }
            }
            if (items.length === 3) {
                items.sort((a, b) => a.left - b.left);
                if (!map.USD) map.USD = items[0].el;
                if (!map.KZT) map.KZT = items[1].el;
                if (!map.RUB) map.RUB = items[2].el;
            }
        }

        return map;
    }

    function extractBlueScoreFromColorStr(colorStr) {
        if (!colorStr || colorStr === 'none' || colorStr === 'transparent') return -999;
        let best = -999;
        const re = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/g;
        let m;
        while ((m = re.exec(colorStr)) !== null) {
            if (m[4] !== undefined && parseFloat(m[4]) < 0.25) continue;
            const r = Number(m[1]);
            const b = Number(m[3]);
            const diff = b - r;
            if (diff > best) best = diff;
        }
        return best;
    }

    function getControlActiveBlueScore(ctrl) {
        if (!ctrl) return -999;
        let best = -999;
        const check = el => {
            if (!el || el.nodeType !== 1) return;
            const cs = getComputedStyle(el);
            best = Math.max(
                best,
                extractBlueScoreFromColorStr(cs.backgroundColor),
                extractBlueScoreFromColorStr(cs.backgroundImage),
                extractBlueScoreFromColorStr(cs.borderTopColor)
            );
            if (el.tagName && el.tagName.toLowerCase() === 'svg') {
                best = Math.max(best, extractBlueScoreFromColorStr(cs.fill));
            }
        };
        check(ctrl);
        if (best >= 100) return best;
        const descendants = ctrl.querySelectorAll('*');
        for (let i = 0; i < descendants.length; i++) {
            check(descendants[i]);
            if (best >= 100) return best;
        }
        return best;
    }

    function detectCurrencyGlyphOutsideButtons(amountBox, btns) {
        if (!amountBox) return null;
        const btnList = [btns.USD, btns.KZT, btns.RUB].filter(Boolean);
        const isInsideAnyBtn = node => {
            const el = node.nodeType === 1 ? node : node.parentElement;
            if (!el) return false;
            for (let i = 0; i < btnList.length; i++) {
                if (btnList[i].contains(el)) return true;
            }
            return false;
        };

        const walker = document.createTreeWalker(amountBox, NodeFilter.SHOW_TEXT, null);
        while (walker.nextNode()) {
            const node = walker.currentNode;
            if (isInsideAnyBtn(node)) continue;
            const t = (node.nodeValue || '').trim();
            if (!t || t.length > 16 || /[а-яёa-z]{3,}/i.test(t)) continue;
            if (t.indexOf('$') !== -1) return 'USD';
            if (t.indexOf('₸') !== -1) return 'KZT';
            if (t.indexOf('₽') !== -1) return 'RUB';
        }
        return null;
    }

    function detectPlayerokAmountCurrency(amountInput, amountBox) {
        const raw = amountInput ? String(amountInput.value || '') : '';
        if (raw.indexOf('$') !== -1) return 'USD';
        if (raw.indexOf('₸') !== -1) return 'KZT';
        if (raw.indexOf('₽') !== -1) return 'RUB';

        const btns = findAmountCurrencyButtons(amountBox, amountInput);

        const order = ['USD', 'KZT', 'RUB'];
        for (let i = 0; i < order.length; i++) {
            const cur = order[i];
            const btn = btns[cur];
            if (!btn) continue;
            const radio = btn.querySelector('input[type="radio"]');
            if (
                (radio && radio.checked) ||
                btn.getAttribute('aria-pressed') === 'true' ||
                btn.getAttribute('aria-selected') === 'true' ||
                btn.getAttribute('aria-checked') === 'true' ||
                btn.getAttribute('data-active') === 'true' ||
                btn.getAttribute('data-selected') === 'true'
            ) {
                return cur;
            }
        }

        let bestCur = null;
        let bestScore = 35;
        for (let i = 0; i < order.length; i++) {
            const cur = order[i];
            const score = getControlActiveBlueScore(btns[cur]);
            if (score > bestScore) {
                bestScore = score;
                bestCur = cur;
            }
        }
        if (bestCur) return bestCur;

        return detectCurrencyGlyphOutsideButtons(amountBox, btns);
    }

    function parseAmountFromPageInput(amountInput) {
        if (!amountInput) return NaN;
        const raw = String(amountInput.value || '').trim();
        if (!raw) return NaN;
        const m = raw.match(/\d[\d\s\u00a0\u202f.,]*/);
        if (!m) return NaN;
        const num = parseDecimalInput(m[0].replace(/[.,]+$/, ''), true);
        return isFinite(num) && num >= 0 ? num : NaN;
    }

    function findPromoInput() {
        const inputs = document.querySelectorAll('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="submit"])');
        for (let i = 0; i < inputs.length; i++) {
            const inp = inputs[i];
            if (inp.closest('#' + BAR_ID) || !isVisible(inp)) continue;
            const meta = [
                inp.getAttribute('placeholder') || '',
                inp.getAttribute('name') || '',
                inp.getAttribute('id') || '',
                inp.getAttribute('aria-label') || ''
            ].join(' ');
            if (/поиск|search/i.test(meta)) continue;
            if (/промокод|promo|купон|coupon/i.test(meta)) return inp;

            let cur = inp.parentElement;
            for (let lvl = 0; lvl < 3 && cur && cur !== document.body; lvl++, cur = cur.parentElement) {
                const txt = (cur.textContent || '').trim();
                if (txt.length > 0 && txt.length < 80 && /промокод|promo|купон/i.test(txt) && cur.querySelectorAll('input').length === 1) {
                    return inp;
                }
            }
        }
        return null;
    }

    function findPromoTriggerOnCard() {
        if (!currentCardEl || !currentCardEl.isConnected) return null;
        const els = currentCardEl.querySelectorAll('button, a, [role="button"], span, div');
        for (let i = 0; i < els.length; i++) {
            const el = els[i];
            if (el.childElementCount > 2 || !isVisible(el)) continue;
            const txt = (el.textContent || '').trim();
            if (/^(?:Ввести\s+промокод|Enter\s+promo\s*code)/i.test(txt) && txt.length < 30) {
                return el.closest('button, a, [role="button"]') || el;
            }
        }
        return null;
    }

    /* ================= КНОПКА «ВСТАВИТЬ» ВНУТРИ ПОЛЯ «ЛОГИН STEAM» ================= */
    const inlineInsertBtn = document.createElement('button');
    inlineInsertBtn.id = INLINE_BTN_ID;
    inlineInsertBtn.type = 'button';
    inlineInsertBtn.textContent = 'Вставить';
    preventFocusOnClick(inlineInsertBtn);

    function updateInlineLoginBtnTooltip() {
        const active = getActiveLogin();
        inlineInsertBtn.title = active
            ? 'ЛКМ — вставить логин Steam\nПКМ — изменить или сбросить логин'
            : 'Указать логин Steam (ПКМ — настроить)';
    }

    function promptEditSteamLogin() {
        const current = loginState.manual || '';
        const info = loginState.auto ? ' (авто из Steam: ' + loginState.auto + ')' : '';
        const next = prompt('Введите логин Steam' + info + '.\nОставьте пустым, чтобы использовать автоопределение из Steam:', current);
        if (next === null) return;
        const clean = sanitizeControlChars(next, 64);
        loginState.manual = clean;
        saveLoginState();
        updateInlineLoginBtnTooltip();
        if (clean) {
            showToast('Логин Steam сохранён');
        } else {
            showToast('Включён авто-логин из Steam');
            if (!loginState.auto) fetchSteamLoginFromSession(false);
        }
    }

    inlineInsertBtn.addEventListener('click', ev => {
        ev.preventDefault();
        ev.stopPropagation();
        let login = getActiveLogin();
        if (!login) {
            promptEditSteamLogin();
            login = getActiveLogin();
            if (!login) return;
        }
        const inp = findSteamLoginInput();
        if (inp && fillReactInput(inp, login, true)) {
            inlineInsertBtn.classList.add('pke-inserted');
            inlineInsertBtn.textContent = 'Вставлено';
            clearTimeout(inlineInsertBtn._t);
            inlineInsertBtn._t = setTimeout(() => {
                inlineInsertBtn.classList.remove('pke-inserted');
                inlineInsertBtn.textContent = 'Вставить';
            }, 1200);
        } else {
            showToast('Поле «Логин Steam» не найдено');
        }
    });

    inlineInsertBtn.addEventListener('contextmenu', ev => {
        ev.preventDefault();
        ev.stopPropagation();
        promptEditSteamLogin();
    });

    function collectInfoElementsNearLogin(visualBox, loginInput) {
        const targets = new Set();
        const scopes = [visualBox];

        let up = visualBox ? visualBox.parentElement : null;
        for (let lvl = 0; lvl < 2 && up && up !== currentCardEl && up !== document.body; lvl++, up = up.parentElement) {
            if (up.querySelectorAll('input:not([type="hidden"])').length === 1) {
                scopes.push(up);
            } else {
                break;
            }
        }

        const addTarget = el => {
            if (!el || el === visualBox || el === loginInput || el.id === INLINE_BTN_ID) return;
            if (el.contains(loginInput) || el.contains(inlineInsertBtn)) return;
            targets.add(el);
        };

        for (let s = 0; s < scopes.length; s++) {
            const scope = scopes[s];
            if (!scope) continue;

            const svgs = scope.querySelectorAll('svg');
            for (let i = 0; i < svgs.length; i++) {
                const svg = svgs[i];
                if (svg.closest('#' + INLINE_BTN_ID)) continue;
                const r = svg.getBoundingClientRect();
                if (r.width > 38 || r.height > 38) continue;

                addTarget(svg);
                const btn = svg.closest('button, [role="button"]');
                if (btn && scope.contains(btn)) addTarget(btn);
                const p = svg.parentElement;
                if (p && p !== scope && p !== visualBox && p.childElementCount === 1) addTarget(p);
            }

            const boxRect = visualBox.getBoundingClientRect();
            const nodes = scope.querySelectorAll('button, [role="button"], span, div');
            for (let i = 0; i < nodes.length; i++) {
                const el = nodes[i];
                if (el === visualBox || el.id === INLINE_BTN_ID || el.contains(loginInput) || el.contains(inlineInsertBtn)) continue;

                if (el.dataset && el.dataset.pkeHiddenInfo === '1') {
                    addTarget(el);
                    continue;
                }

                const txt = (el.textContent || '').trim();
                const r = el.getBoundingClientRect();
                if (r.width === 0 || r.height === 0 || r.width > 38 || r.height > 38) continue;

                const isRightHalf = r.left >= boxRect.left + boxRect.width * 0.65;
                const isInsideBoxY = r.top >= boxRect.top - 6 && r.bottom <= boxRect.bottom + 6;
                if (isRightHalf && isInsideBoxY && (txt === '' || txt === 'i' || txt === 'ℹ' || txt === '?')) {
                    addTarget(el);
                }
            }
        }

        return Array.from(targets);
    }

    function clearHiddenInfoMarkers() {
        for (let i = 0; i < hiddenInfoEls.length; i++) {
            if (hiddenInfoEls[i] && hiddenInfoEls[i].dataset) {
                delete hiddenInfoEls[i].dataset.pkeHiddenInfo;
            }
        }
        hiddenInfoEls = [];
    }

    function restoreLoginBoxState(box) {
        if (!box || !box.dataset) return;
        if (box.dataset.pkeLoginBox === '1') delete box.dataset.pkeLoginBox;
        if (box.dataset.pkeSetPos === '1') {
            box.style.position = '';
            delete box.dataset.pkeSetPos;
        }
    }

    function detachInlineLoginBtn() {
        clearTimeout(inlineInsertBtn._t);
        inlineInsertBtn.classList.remove('pke-inserted');
        inlineInsertBtn.textContent = 'Вставить';
        clearHiddenInfoMarkers();
        if (styledLoginInput && styledLoginInput.dataset) {
            delete styledLoginInput.dataset.pkeLoginInput;
        }
        restoreLoginBoxState(inlineInsertBtn.parentElement);
        if (inlineInsertBtn.isConnected) inlineInsertBtn.remove();
        styledLoginInput = null;
    }

    function mountInlineLoginButton(controls = null) {
        if (!currentCardEl || !currentCardEl.isConnected) {
            detachInlineLoginBtn();
            return;
        }
        const loginInput = controls ? controls.loginInput : findSteamLoginInput();
        if (!loginInput) {
            detachInlineLoginBtn();
            return;
        }
        const visualBox = controls ? controls.loginBox : findVisualInputBox(loginInput, currentCardEl);
        if (!visualBox) return;

        const nextHidden = collectInfoElementsNearLogin(visualBox, loginInput);
        const nextSet = new Set(nextHidden);
        const needBoxPosition = getComputedStyle(visualBox).position === 'static';

        for (let i = 0; i < hiddenInfoEls.length; i++) {
            if (!nextSet.has(hiddenInfoEls[i]) && hiddenInfoEls[i] && hiddenInfoEls[i].dataset) {
                delete hiddenInfoEls[i].dataset.pkeHiddenInfo;
            }
        }
        for (let i = 0; i < nextHidden.length; i++) {
            if (nextHidden[i].dataset.pkeHiddenInfo !== '1') {
                nextHidden[i].dataset.pkeHiddenInfo = '1';
            }
        }

        if (styledLoginInput && styledLoginInput !== loginInput && styledLoginInput.dataset) {
            delete styledLoginInput.dataset.pkeLoginInput;
        }
        if (loginInput.dataset.pkeLoginInput !== '1') {
            loginInput.dataset.pkeLoginInput = '1';
        }

        if (needBoxPosition) {
            visualBox.style.position = 'relative';
            visualBox.dataset.pkeSetPos = '1';
        }
        if (visualBox.dataset.pkeLoginBox !== '1') {
            visualBox.dataset.pkeLoginBox = '1';
        }
        if (inlineInsertBtn.parentElement !== visualBox) {
            restoreLoginBoxState(inlineInsertBtn.parentElement);
            visualBox.appendChild(inlineInsertBtn);
        }

        hiddenInfoEls = nextHidden;
        styledLoginInput = loginInput;
        updateInlineLoginBtnTooltip();
    }

    /* ================= ДВУСТОРОННЯЯ СИНХРОНИЗАЦИЯ СУММЫ (PLAYEROK ↔ КОНВЕРТЕР) ================= */
    function unbindAmountInputListeners() {
        for (let i = 0; i < amountInputUnbindFns.length; i++) {
            try { amountInputUnbindFns[i](); } catch (e) {}
        }
        amountInputUnbindFns = [];
        boundAmountInput = null;
    }

    function unbindAmountBoxListeners() {
        for (let i = 0; i < amountBoxUnbindFns.length; i++) {
            try { amountBoxUnbindFns[i](); } catch (e) {}
        }
        amountBoxUnbindFns = [];
        if (amountBoxObserver) {
            amountBoxObserver.disconnect();
            amountBoxObserver = null;
        }
        boundAmountBox = null;
    }

    function highlightLinkedCurrencyInConverter() {
        CURRENCIES.forEach(cur => {
            if (convFields[cur]) {
                convFields[cur].classList.toggle('page-linked', cur === pageSelectedCur);
            }
        });
    }

    function syncAmountFromPlayerok(force = false, clickedCurHint = null, expectedSeq = null, controls = null) {
        if (expectedSeq !== null && expectedSeq !== currencyClickSeq) return;
        if (!currentCardEl || !currentCardEl.isConnected) return;

        const amountInput = controls ? controls.amountInput : findAmountInputOnCard();
        if (!amountInput) {
            unbindAmountInputListeners();
            unbindAmountBoxListeners();
            return;
        }

        const amountBox = controls ? controls.amountBox : findAmountBoxWithButtons(amountInput);

        if (boundAmountInput !== amountInput) {
            unbindAmountInputListeners();
            boundAmountInput = amountInput;
            const onPageAmountEvent = ev => {
                if (ev && ev.isTrusted) {
                    suppressAmountSyncUntil = 0;
                } else if (Date.now() < suppressAmountSyncUntil) {
                    return;
                }
                clearTimeout(pushToPageTimer);
                pushToPageSeq++;
                const seq = ++currencyClickSeq;
                setTimeout(() => syncAmountFromPlayerok(true, null, seq), 20);
            };
            ['input', 'change'].forEach(evt => {
                amountInput.addEventListener(evt, onPageAmountEvent);
                amountInputUnbindFns.push(() => amountInput.removeEventListener(evt, onPageAmountEvent));
            });
        }

        if (!amountBox && boundAmountBox) {
            unbindAmountBoxListeners();
        } else if (amountBox && boundAmountBox !== amountBox) {
            unbindAmountBoxListeners();
            boundAmountBox = amountBox;

            const onAmountBoxClick = ev => {
                if (ev.target && ev.target.tagName === 'INPUT' && ev.target.type !== 'radio') return;

                const liveInput = (boundAmountInput && boundAmountInput.isConnected)
                    ? boundAmountInput
                    : findAmountInputOnCard();
                const btns = findAmountCurrencyButtons(amountBox, liveInput);
                let hint = null;
                if (ev.target) {
                    if (btns.USD && btns.USD.contains(ev.target)) hint = 'USD';
                    else if (btns.KZT && btns.KZT.contains(ev.target)) hint = 'KZT';
                    else if (btns.RUB && btns.RUB.contains(ev.target)) hint = 'RUB';
                }
                if (!hint) return;

                suppressAmountSyncUntil = 0;
                clearTimeout(pushToPageTimer);
                pushToPageSeq++;

                const seq = ++currencyClickSeq;
                setTimeout(() => syncAmountFromPlayerok(true, hint, seq), 30);
                setTimeout(() => syncAmountFromPlayerok(false, hint, seq), 140);
                setTimeout(() => syncAmountFromPlayerok(false, hint, seq), 320);
            };
            amountBox.addEventListener('click', onAmountBoxClick, true);
            amountBoxUnbindFns.push(() => amountBox.removeEventListener('click', onAmountBoxClick, true));

            amountBoxObserver = new MutationObserver(() => {
                if (Date.now() < suppressAmountSyncUntil) return;
                const seq = currencyClickSeq;
                setTimeout(() => syncAmountFromPlayerok(false, null, seq), 35);
            });
            amountBoxObserver.observe(amountBox, {
                attributes: true,
                attributeFilter: ['class', 'style', 'aria-pressed', 'aria-selected', 'aria-checked', 'data-active', 'data-selected'],
                subtree: true,
                childList: true,
                characterData: true
            });
        }

        const domCur = detectPlayerokAmountCurrency(amountInput, amountBox);
        const detectedCur = domCur || clickedCurHint || pageSelectedCur || 'RUB';
        const curChanged = detectedCur !== pageSelectedCur;
        pageSelectedCur = detectedCur;
        highlightLinkedCurrencyInConverter();

        if (!force && Date.now() < suppressAmountSyncUntil) return;

        const activeEl = document.activeElement;
        if (!curChanged && activeEl && barEl.contains(activeEl) && activeEl.classList.contains('pke-field-inp')) {
            return;
        }

        const val = parseAmountFromPageInput(amountInput);
        const key = (isFinite(val) ? String(val) : '') + '|' + detectedCur;
        const prevHadAmount = lastSyncedPageAmountKey !== '' && !lastSyncedPageAmountKey.startsWith('|');

        if (!force && !curChanged && key === lastSyncedPageAmountKey) return;
        lastSyncedPageAmountKey = key;

        if (isFinite(val) && val > 0) {
            convLastOrigin = 'page';
            setConvInputFormatted(detectedCur, val);
            recalcConverter(detectedCur, String(val), false);
        } else if ((force || prevHadAmount) && (!isFinite(val) || val <= 0)) {
            clearConverterValues(false, false);
        }
    }

    function pushConvertedAmountToPlayerok(sourceCur, sourceVal) {
        clearTimeout(pushToPageTimer);
        const seq = ++pushToPageSeq;

        pushToPageTimer = setTimeout(() => {
            if (seq !== pushToPageSeq) return;
            if (!currentCardEl || !currentCardEl.isConnected) return;
            const amountInput = findAmountInputOnCard();
            if (!amountInput) return;

            const amountBox = findAmountBoxWithButtons(amountInput);
            const targetCur = detectPlayerokAmountCurrency(amountInput, amountBox) || pageSelectedCur || 'RUB';
            pageSelectedCur = targetCur;
            highlightLinkedCurrencyInConverter();

            suppressAmountSyncUntil = Date.now() + 550;

            if (!isFinite(sourceVal) || sourceVal <= 0) {
                lastSyncedPageAmountKey = '|' + targetCur;
                fillReactInput(amountInput, '', false);
                return;
            }

            const converted = sourceCur === targetCur
                ? sourceVal
                : convertInConverter(sourceVal, sourceCur, targetCur);

            if (!isFinite(converted) || converted <= 0) return;

            const prepared = targetCur === 'USD'
                ? Math.round(converted * 100) / 100
                : Math.round(converted);

            const safeVal = prepared > 0 ? prepared : (targetCur === 'USD' ? 0.01 : 1);
            const strVal = String(safeVal);
            lastSyncedPageAmountKey = strVal + '|' + targetCur;
            fillReactInput(amountInput, strVal, false);

            if (targetCur === 'USD' && !Number.isInteger(safeVal)) {
                setTimeout(() => {
                    if (seq !== pushToPageSeq || !amountInput.isConnected) return;
                    const readBack = parseAmountFromPageInput(amountInput);
                    if (isFinite(readBack) && readBack > safeVal * 4) {
                        const intVal = Math.max(1, Math.round(safeVal));
                        suppressAmountSyncUntil = Date.now() + 450;
                        lastSyncedPageAmountKey = String(intVal) + '|' + targetCur;
                        fillReactInput(amountInput, String(intVal), false);
                    }
                }, 40);
            }
        }, 120);
    }

    /* ================= АВТООПРЕДЕЛЕНИЕ ЛОГИНА ИЗ СЕССИИ STEAM ================= */
    function isValidSteamLogin(s) {
        if (typeof s !== 'string') return false;
        const clean = s.trim();
        if (clean.length < 2 || clean.length > 64) return false;
        if (!/^[a-zA-Z0-9._@-]+$/.test(clean)) return false;
        if (/^(steam|wallet|your|login|account|sign|войти|аккаунт|баланс|для)$/i.test(clean)) return false;
        return true;
    }

    function extractSteamLoginFromHtml(html) {
        if (typeof html !== 'string' || !html || html.length > MAX_HTML_LEN) return '';
        let doc = null;
        try {
            doc = new DOMParser().parseFromString(html, 'text/html');
        } catch (e) {}

        if (doc) {
            const pulldown = doc.querySelector('#account_pulldown');
            if (pulldown) {
                const txt = (pulldown.textContent || '').trim();
                if (isValidSteamLogin(txt)) return txt;
            }

            const reAddFunds = /(?:Пополнить баланс кошелька|Поповнити баланс гаманця|Add funds to your Steam Wallet|Add funds to)[:\s\u00a0]+([a-zA-Z0-9._@-]{2,64})/i;
            const bodyTxt = doc.body ? (doc.body.textContent || '') : '';
            const mAf = bodyTxt.match(reAddFunds);
            if (mAf && isValidSteamLogin(mAf[1])) {
                return mAf[1].replace(/[.,:;!?]+$/, '');
            }

            const appCfg = doc.querySelector('#application_config[data-userinfo]');
            if (appCfg) {
                try {
                    const info = JSON.parse(appCfg.getAttribute('data-userinfo') || '{}');
                    if (info && info.logged_in && isValidSteamLogin(info.account_name)) {
                        return info.account_name.trim();
                    }
                } catch (e) {}
            }
        }

        const mJs = html.match(/g_strAccountName\s*=\s*["']([^"']{2,64})["']/);
        if (mJs && isValidSteamLogin(mJs[1])) return mJs[1].trim();
        return '';
    }

    function fetchSteamLoginFromSession(silent = false) {
        if (isFetchingSteam) return;
        isFetchingSteam = true;
        let finished = false;

        const finish = detected => {
            if (finished) return;
            finished = true;
            isFetchingSteam = false;
            if (detected) {
                loginState.auto = detected;
                if (!silent) loginState.manual = '';
                loginState.updatedAt = Date.now();
                saveLoginState();
                updateInlineLoginBtnTooltip();
                if (!silent) showToast('Логин Steam подтянут автоматически');
            } else {
                updateInlineLoginBtnTooltip();
                if (!silent) showToast('Не удалось получить логин — проверьте вход в Steam');
            }
        };

        const tryEndpoint = idx => {
            if (finished) return;
            if (idx >= STEAM_LOGIN_ENDPOINTS.length) {
                finish('');
                return;
            }

            gmRequestSafe({
                url: STEAM_LOGIN_ENDPOINTS[idx],
                timeout: 9000,
                onload(res) {
                    let detected = '';
                    try {
                        if (res.status >= 200 && res.status < 300 && typeof res.responseText === 'string') {
                            detected = extractSteamLoginFromHtml(res.responseText);
                        }
                    } catch (e) {}
                    if (detected) finish(detected);
                    else tryEndpoint(idx + 1);
                },
                onfail() { tryEndpoint(idx + 1); }
            });
        };

        tryEndpoint(0);
    }

    /* ================= КУРСЫ ВАЛЮТ (RUB, KZT, USD ОТНОСИТЕЛЬНО UAH) ================= */
    function isInRateFailBackoff() {
        return isTimestampFresh(safeGetValue(KEY_RATES_FAIL, 0), RATE_BACKOFF_MS);
    }

    function tryRateSource(i, done, partial = { RUB: 0, KZT: 0, USD: 0 }) {
        if (i >= RATE_SOURCES.length) {
            safeSetValue(KEY_RATES_FAIL, Date.now());
            const exp = cachedRates(true);
            done({
                RUB: partial.RUB || exp.RUB || DEFAULT_RATES.RUB,
                KZT: partial.KZT || exp.KZT || DEFAULT_RATES.KZT,
                USD: partial.USD || exp.USD || DEFAULT_RATES.USD
            }, false);
            return;
        }

        const src = RATE_SOURCES[i];
        gmRequestSafe({
            url: src.url,
            anonymous: true,
            responseType: 'json',
            timeout: 8000,
            onload(res) {
                let picked = null;
                try {
                    if (res.status >= 200 && res.status < 300) {
                        let json = res.response;
                        if (!json && typeof res.responseText === 'string') {
                            json = JSON.parse(res.responseText);
                        }
                        picked = src.pick(json);
                    }
                } catch (e) {}

                const norm = normalizeRates(picked);
                const merged = {
                    RUB: partial.RUB || norm.RUB,
                    KZT: partial.KZT || norm.KZT,
                    USD: partial.USD || norm.USD
                };

                if (isCompleteRates(merged)) {
                    safeSetValue(KEY_RATES_CACHE, { t: Date.now(), rates: merged });
                    safeSetValue(KEY_RATES_FAIL, 0);
                    done(merged, true);
                } else {
                    tryRateSource(i + 1, done, merged);
                }
            },
            onfail() { tryRateSource(i + 1, done, partial); }
        });
    }

    function fetchRates(force = false, silent = true) {
        const manual = getManualRates();
        const cache = cachedRates(false);

        if (!force && isCompleteRates(manual)) {
            rates = manual;
            renderConverterUI();
            return;
        }
        if (!force && isCompleteRates(cache)) {
            rates = {
                RUB: manual.RUB || cache.RUB,
                KZT: manual.KZT || cache.KZT,
                USD: manual.USD || cache.USD
            };
            renderConverterUI();
            return;
        }
        if (!force && isInRateFailBackoff()) {
            rates = computeEffectiveRates();
            renderConverterUI();
            return;
        }
        if (isFetchingRates) return;
        isFetchingRates = true;
        renderRatesDrawerUI();

        let finished = false;
        tryRateSource(0, (fetched, fromNet) => {
            if (finished) return;
            finished = true;
            isFetchingRates = false;
            const prevRates = rates;
            const freshManual = getManualRates();
            rates = {
                RUB: freshManual.RUB || fetched.RUB || DEFAULT_RATES.RUB,
                KZT: freshManual.KZT || fetched.KZT || DEFAULT_RATES.KZT,
                USD: freshManual.USD || fetched.USD || DEFAULT_RATES.USD
            };
            renderConverterUI(convLastOrigin === 'manual' && !sameRates(prevRates, rates));
            if (!silent) {
                showToast(fromNet ? 'Курсы валют обновлены' : 'Не удалось обновить курсы');
            }
        });
    }

    /* ================= ПАРСЕР ПРОМОКОДОВ ================= */
    function isLikelyPromoCode(raw, strict = false) {
        if (typeof raw !== 'string') return false;
        const s = raw.trim();
        if (s.length < 4 || s.length > 22) return false;
        if (!/^[A-Za-z0-9][A-Za-z0-9_-]{2,20}[A-Za-z0-9]$/.test(s)) return false;
        if (!/[A-Za-z]/.test(s)) return false;
        const upper = s.toUpperCase();
        if (PROMO_STOPWORDS.has(upper)) return false;
        if (/^(?:ERR_|HTTP_|STATUS_|CODE_)/i.test(upper)) return false;
        if (s.length >= 12 && /^[0-9A-Fa-f]+$/.test(s)) return false;
        if (!strict) {
            if (s !== upper) return false;
            if (!/\d/.test(s) && s.length < 5) return false;
        }
        return true;
    }

    function decodeJsonStringLiteral(rawInsideQuotes) {
        if (typeof rawInsideQuotes !== 'string') return '';
        const safe = rawInsideQuotes.replace(/[\r\n]+/g, ' ');
        try {
            return JSON.parse('"' + safe + '"');
        } catch (e) {
            return safe.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
        }
    }

    function extractEnclosingJsonObject(txt, index) {
        let depth = 0;
        let inStr = false;
        let start = -1;
        const minPos = Math.max(0, index - 1600);

        for (let i = index - 1; i >= minPos; i--) {
            const ch = txt[i];
            if (ch === '"') {
                let bs = 0;
                for (let k = i - 1; k >= 0 && txt[k] === '\\'; k--) bs++;
                if (bs % 2 === 0) inStr = !inStr;
                continue;
            }
            if (inStr) continue;
            if (ch === '}') depth++;
            else if (ch === '{') {
                if (depth === 0) {
                    start = i;
                    break;
                }
                depth--;
            }
        }
        if (start === -1) return '';

        depth = 0;
        inStr = false;
        const maxPos = Math.min(txt.length, start + 3000);
        for (let i = start; i < maxPos; i++) {
            const ch = txt[i];
            if (ch === '"') {
                let bs = 0;
                for (let k = i - 1; k >= start && txt[k] === '\\'; k--) bs++;
                if (bs % 2 === 0) inStr = !inStr;
                continue;
            }
            if (inStr) continue;
            if (ch === '{') depth++;
            else if (ch === '}') {
                depth--;
                if (depth === 0) return txt.slice(start, i + 1);
            }
        }
        return '';
    }

    function extractInfoFromDomCard(cardEl) {
        if (!cardEl) return { desc: '', expires: '', expired: false };
        const cls = typeof cardEl.className === 'string' ? cardEl.className : '';
        const text = (cardEl.textContent || '').replace(/\s+/g, ' ').trim();
        let expired = /expired|inactive/i.test(cls) || /срок\s+акции\s+ист[её]к|акция\s+завершена/i.test(text);

        let desc = '';
        const heading = cardEl.querySelector('h1, h2, h3, h4, [class*="title"], [class*="name"]');
        if (heading) desc = sanitizeControlChars(heading.textContent || '', 120);

        let expires = '';
        if (!expired) {
            const expRe = /(?<![а-яёa-z])(?:(?:действует|годен)\s+до|до)\s+(\d{1,2}\s+[а-яё.]+(?:\s+\d{4})?|\d{1,2}[./-]\d{1,2}[./-]\d{2,4})/gi;
            let em;
            while ((em = expRe.exec(text)) !== null) {
                const parsed = formatExpiryValue(em[0]);
                if (parsed.expired) {
                    expired = true;
                    break;
                }
                if (parsed.text) {
                    expires = parsed.text;
                    break;
                }
            }
            if (!expired && !expires && /бессрочн/i.test(text)) {
                expires = 'бессрочно';
            }
        }

        return { desc, expires, expired };
    }

    function extractPromosFromHtml(html, sourceName) {
        if (typeof html !== 'string' || !html || html.length > MAX_HTML_LEN) return [];
        const found = new Map();
        const add = (codeRaw, descRaw, expiresRaw, expiredFlag, strict = false) => {
            if (!isLikelyPromoCode(codeRaw, strict)) return;
            const code = codeRaw.trim().toUpperCase();
            const desc = sanitizeControlChars(descRaw || '', 120);
            const expires = sanitizeControlChars(expiresRaw || '', 40);
            const expired = !!expiredFlag || /срок\s+акции\s+ист|ист[её]к|неактив|заверш/i.test(desc);

            const prev = found.get(code);
            if (!prev) {
                found.set(code, {
                    code,
                    desc: desc || 'Промокод Playerok',
                    expires,
                    expired,
                    source: sourceName
                });
                return;
            }
            if (expired) prev.expired = true;
            if (desc.length > prev.desc.length && (prev.desc === 'Промокод Playerok' || prev.desc.length < 18)) {
                prev.desc = desc;
            }
            if (expires && !prev.expires) {
                prev.expires = expires;
            }
        };

        let doc = null;
        try {
            doc = new DOMParser().parseFromString(html, 'text/html');
        } catch (e) {}

        if (doc) {
            const scripts = doc.querySelectorAll('script');
            const jsonCodeRe = /"(?:promo_?code|coupon_?code|code)"\s*:\s*"([A-Za-z0-9_-]{4,22})"/gi;
            const jsonDescRe = /"(?:title|name|description|short_description|label)"\s*:\s*"((?:[^"\\]|\\.){4,220})"/i;
            const jsonDescReG = /"(?:title|name|description|short_description|label)"\s*:\s*"((?:[^"\\]|\\.){4,220})"/gi;
            const jsonDateStrRe = /"(?:end_?date|date_?end|date_?to|valid_?until|valid_?to|expires?_?at|finish_?date|finish_?at|ends?_?at|active_?to|expire_?date|deadline)"\s*:\s*"([^"]{4,40})"/i;
            const jsonDateNumRe = /"(?:end_?date|date_?end|date_?to|valid_?until|valid_?to|expires?_?at|finish_?at|ends?_?at|active_?to|expire_?at)"\s*:\s*(\d{9,13})/i;
            const jsonIdRe = /"(?:id|coupon_?id|offer_?id)"\s*:\s*"?(\d{4,12})"?/i;

            for (let i = 0; i < scripts.length; i++) {
                const txt = scripts[i].textContent || '';
                if (!txt || txt.length > 900000) continue;
                if (!/promo|coupon|code/i.test(txt)) continue;

                jsonCodeRe.lastIndex = 0;
                let parsedInScript = 0;
                let m;
                while ((m = jsonCodeRe.exec(txt)) !== null) {
                    const code = m[1];
                    if (!isLikelyPromoCode(code, true)) continue;
                    if (++parsedInScript > MAX_JSON_PARSES_PER_SCRIPT) break;

                    let desc = '';
                    let expires = '';
                    let expired = false;
                    let couponId = '';

                    const objStr = extractEnclosingJsonObject(txt, m.index);
                    let parsedObj = null;
                    if (objStr) {
                        try {
                            parsedObj = JSON.parse(objStr);
                        } catch (e) {}
                    }

                    if (parsedObj && typeof parsedObj === 'object') {
                        if (parsedObj.id != null) couponId = String(parsedObj.id);
                        desc = pickFirstString(
                            parsedObj.title,
                            parsedObj.name,
                            parsedObj.short_description,
                            parsedObj.description,
                            parsedObj.label
                        );

                        if (
                            parsedObj.is_expired === true ||
                            parsedObj.expired === true ||
                            parsedObj.is_active === false ||
                            parsedObj.active === false ||
                            /^(expired|inactive|archived|disabled)$/i.test(String(parsedObj.status || ''))
                        ) {
                            expired = true;
                        }

                        const rawDate =
                            parsedObj.end_date ?? parsedObj.date_end ?? parsedObj.date_to ??
                            parsedObj.endDate ?? parsedObj.dateEnd ?? parsedObj.dateTo ??
                            parsedObj.valid_until ?? parsedObj.valid_to ?? parsedObj.validUntil ??
                            parsedObj.expires_at ?? parsedObj.expired_at ?? parsedObj.expiresAt ??
                            parsedObj.finish_date ?? parsedObj.finish_at ?? parsedObj.ends_at ??
                            parsedObj.active_to ?? parsedObj.expire_date ?? parsedObj.deadline;

                        if (rawDate != null) {
                            const expInfo = formatExpiryValue(rawDate);
                            if (expInfo.text) expires = expInfo.text;
                            if (expInfo.expired) expired = true;
                        }
                    } else {
                        const scope = objStr || txt.slice(Math.max(0, m.index - 280), Math.min(txt.length, m.index + m[0].length + 340));
                        const idM = scope.match(jsonIdRe);
                        if (idM) couponId = idM[1];

                        if (/"(?:is_?expired|expired)"\s*:\s*true|"(?:is_?active|active)"\s*:\s*false|"status"\s*:\s*"(?:expired|inactive|archived)"/i.test(scope)) {
                            expired = true;
                        }

                        const dStrM = scope.match(jsonDateStrRe);
                        const dNumM = !dStrM ? scope.match(jsonDateNumRe) : null;
                        if (dStrM || dNumM) {
                            const expInfo = formatExpiryValue(dStrM ? dStrM[1] : Number(dNumM[1]));
                            if (expInfo.text) expires = expInfo.text;
                            if (expInfo.expired) expired = true;
                        }

                        const afterSlice = txt.slice(m.index + m[0].length, Math.min(txt.length, m.index + m[0].length + 340));
                        const afterMatch = afterSlice.match(jsonDescRe);
                        if (afterMatch) {
                            desc = decodeJsonStringLiteral(afterMatch[1]);
                        } else {
                            const beforeSlice = txt.slice(Math.max(0, m.index - 280), m.index);
                            let bm;
                            let lastRaw = '';
                            jsonDescReG.lastIndex = 0;
                            while ((bm = jsonDescReG.exec(beforeSlice)) !== null) {
                                lastRaw = bm[1];
                            }
                            if (lastRaw) desc = decodeJsonStringLiteral(lastRaw);
                        }
                    }

                    if (couponId) {
                        const domCard = doc.getElementById(couponId);
                        if (domCard && /coupon|promo|offer|block/i.test(String(domCard.className || ''))) {
                            const domInfo = extractInfoFromDomCard(domCard);
                            if (domInfo.expired) expired = true;
                            if (domInfo.expires && !expires) expires = domInfo.expires;
                            if (domInfo.desc && (!desc || desc.length < 10)) desc = domInfo.desc;
                        }
                    }

                    add(code, desc, expires, expired, true);
                }
            }

            const dataEls = doc.querySelectorAll('[data-code], [data-clipboard-text], [data-promocode], [data-coupon], [data-copy]');
            for (let i = 0; i < dataEls.length; i++) {
                const el = dataEls[i];
                const code = el.getAttribute('data-code') ||
                    el.getAttribute('data-clipboard-text') ||
                    el.getAttribute('data-promocode') ||
                    el.getAttribute('data-coupon') ||
                    el.getAttribute('data-copy') || '';
                const card = el.closest('article, [class*="offer"], [class*="coupon"], [class*="promo"], [class*="card"], li');
                const domInfo = extractInfoFromDomCard(card);
                add(code, domInfo.desc, domInfo.expires, domInfo.expired, true);
            }

            const cards = doc.querySelectorAll('article, [class*="offer"], [class*="coupon"], [class*="promo"], [class*="card"]');
            const textCodeRe = /(?:промокод|код|купон)\s*[:—–-]\s*([A-Za-z0-9][A-Za-z0-9_-]{3,20})/gi;

            for (let i = 0; i < cards.length; i++) {
                const card = cards[i];
                const cardText = (card.textContent || '').trim();
                if (!cardText || cardText.length > 1500) continue;

                const domInfo = extractInfoFromDomCard(card);
                const readonlyInps = card.querySelectorAll('input[readonly], input[value], code');
                for (let j = 0; j < readonlyInps.length; j++) {
                    const r = readonlyInps[j];
                    const val = r.tagName === 'INPUT' ? (r.getAttribute('value') || '') : (r.textContent || '');
                    add(val, domInfo.desc, domInfo.expires, domInfo.expired, false);
                }

                textCodeRe.lastIndex = 0;
                let tm;
                while ((tm = textCodeRe.exec(cardText)) !== null) {
                    add(tm[1], domInfo.desc, domInfo.expires, domInfo.expired, true);
                }
            }
        }

        const list = Array.from(found.values()).filter(item => !item.expired);

        list.sort((a, b) => {
            const score = item => {
                const d = (item.desc + ' ' + item.code).toLowerCase();
                let s = 0;
                if (/steam|стим|пополн|баланс|кошел/.test(d)) s += 10;
                if (/0%|комисси|бесплатн/.test(d)) s += 5;
                if (/%|₽|руб|скидк/.test(d)) s += 3;
                if (item.expires) s += 2;
                if (item.desc && item.desc !== 'Промокод Playerok') s += 2;
                return s;
            };
            return score(b) - score(a);
        });

        return list.slice(0, 10).map(({ code, desc, expires, source }) => ({
            code,
            desc,
            expires: expires || '',
            source
        }));
    }

    function isInPromoFailBackoff() {
        return isTimestampFresh(safeGetValue(KEY_PROMO_FAIL, 0), PROMO_BACKOFF_MS);
    }

    function tryPromoSource(i, done) {
        if (i >= PROMO_SOURCES.length) {
            safeSetValue(KEY_PROMO_FAIL, Date.now());
            done(null);
            return;
        }
        const src = PROMO_SOURCES[i];
        gmRequestSafe({
            url: src.url,
            anonymous: true,
            timeout: 9000,
            onload(res) {
                let payload = null;
                try {
                    if (res.status >= 200 && res.status < 300 && typeof res.responseText === 'string') {
                        const items = extractPromosFromHtml(res.responseText, src.name);
                        if (items.length) {
                            payload = { t: Date.now(), source: src.name, items };
                            safeSetValue(KEY_PROMO_CACHE, payload);
                            safeSetValue(KEY_PROMO_FAIL, 0);
                        }
                    }
                } catch (e) {}

                if (payload) done(payload);
                else tryPromoSource(i + 1, done);
            },
            onfail() { tryPromoSource(i + 1, done); }
        });
    }

    function fetchPromos(force = false) {
        const fresh = promoData.items.length > 0 && isTimestampFresh(promoData.t, PROMO_CACHE_TTL_MS);
        if (!force && (fresh || isInPromoFailBackoff())) {
            renderPromosUI();
            return;
        }
        if (isFetchingPromos) return;
        isFetchingPromos = true;
        renderPromosUI();

        let finished = false;
        tryPromoSource(0, result => {
            if (finished) return;
            finished = true;
            isFetchingPromos = false;
            if (result) {
                promoData = result;
                if (force) showToast('Промокоды обновлены (' + result.items.length + ')');
            } else if (force) {
                showToast('Не удалось обновить промокоды');
            }
            renderPromosUI();
        });
    }

    function formatShortDate(ts) {
        const d = new Date(ts);
        if (isNaN(d.getTime())) return 'по умолчанию';
        const dt = d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' });
        const tm = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
        return dt + ' ' + tm;
    }

    /* ================= ПОСТРОЕНИЕ ПАНЕЛИ (2 СТРОКИ) ================= */
    const barEl = document.createElement('div');
    barEl.id = BAR_ID;

    /* --- СТРОКА 1: АКТУАЛЬНЫЕ ПРОМОКОДЫ --- */
    const secPromos = document.createElement('section');
    secPromos.className = 'pke-row-sec';

    const promoHead = document.createElement('div');
    promoHead.className = 'pke-sec-head';

    const promoTitle = document.createElement('div');
    promoTitle.className = 'pke-sec-title violet';
    promoTitle.append(createSvg(ICONS.ticket), document.createTextNode('Актуальные промокоды'));
    promoHead.append(promoTitle);

    const promoRow = document.createElement('div');
    promoRow.className = 'pke-promo-row';

    const promoMain = document.createElement('div');
    promoMain.className = 'pke-promo-main';

    const promoGridEl = document.createElement('div');
    promoGridEl.className = 'pke-promo-grid';

    const promoMoreBtn = document.createElement('button');
    promoMoreBtn.type = 'button';
    promoMoreBtn.className = 'pke-more-btn';
    promoMoreBtn.style.display = 'none';
    preventFocusOnClick(promoMoreBtn);
    promoMoreBtn.addEventListener('click', () => {
        showAllPromos = !showAllPromos;
        renderPromosUI();
    });

    promoMain.append(promoGridEl, promoMoreBtn);

    const promoSideActions = document.createElement('div');
    promoSideActions.className = 'pke-side-actions';

    const btnRefreshPromos = document.createElement('button');
    btnRefreshPromos.type = 'button';
    btnRefreshPromos.className = 'pke-side-btn';
    btnRefreshPromos.title = 'Обновить список промокодов сейчас';
    btnRefreshPromos.append(createSvg(ICONS.refresh), document.createTextNode('Обновить'));
    preventFocusOnClick(btnRefreshPromos);
    btnRefreshPromos.addEventListener('click', () => fetchPromos(true));

    const btnViewPromos = document.createElement('a');
    btnViewPromos.className = 'pke-side-btn';
    btnViewPromos.href = PIKABU_PROMO_URL;
    btnViewPromos.target = '_blank';
    btnViewPromos.rel = 'noopener noreferrer';
    btnViewPromos.title = 'Открыть страницу промокодов Playerok на Pikabu';
    btnViewPromos.append(createSvg(ICONS.ext), document.createTextNode('Посмотреть промокоды'));

    promoSideActions.append(btnRefreshPromos, btnViewPromos);
    promoRow.append(promoMain, promoSideActions);

    secPromos.append(promoHead, promoRow);

    /* --- СТРОКА 2: КОНВЕРТЕР ВАЛЮТ (RUB / UAH / KZT / USD + КНОПКИ) --- */
    const secConv = document.createElement('section');
    secConv.className = 'pke-row-sec';

    const convHead = document.createElement('div');
    convHead.className = 'pke-sec-head';

    const convTitle = document.createElement('div');
    convTitle.className = 'pke-sec-title green';
    convTitle.append(createSvg(ICONS.swap), document.createTextNode('Конвертер валют'));
    convHead.append(convTitle);

    const convGrid = document.createElement('div');
    convGrid.className = 'pke-conv-grid';

    const convFields = {};
    const convInputs = {};

    function setConvInputFormatted(cur, val) {
        const inp = convInputs[cur];
        if (!inp) return;
        const formatted = fmtConvInput(val);
        inp.value = formatted;
        inp.title = formatted ? formatted + ' ' + CUR_SYMBOL[cur] : '';
    }

    function clearConverterValues(alsoClearPage = false, resetPageKey = true) {
        convLastSourceCur = null;
        convLastSourceVal = NaN;
        CURRENCIES.forEach(cur => {
            if (convInputs[cur]) {
                convInputs[cur].value = '';
                convInputs[cur].title = '';
            }
        });
        if (resetPageKey) lastSyncedPageAmountKey = '';
        syncConvClearBtn();

        if (alsoClearPage) {
            currencyClickSeq++;
            pushConvertedAmountToPlayerok(pageSelectedCur, NaN);
        }
    }

    function recalcConverter(sourceCur, rawValue, pushToPage = false) {
        if (pushToPage) currencyClickSeq++;

        const rawStr = String(rawValue == null ? '' : rawValue).trim();
        const val = rawStr === '' ? NaN : parseDecimalInput(rawStr);

        if (rawStr === '' || !isFinite(val) || val < 0) {
            convLastSourceCur = null;
            convLastSourceVal = NaN;
            CURRENCIES.forEach(cur => {
                if (convInputs[cur]) {
                    if (cur !== sourceCur) convInputs[cur].value = '';
                    convInputs[cur].title = '';
                }
            });
            syncConvClearBtn();
            if (pushToPage) {
                if (rawStr === '') {
                    pushConvertedAmountToPlayerok(sourceCur, NaN);
                } else {
                    clearTimeout(pushToPageTimer);
                    pushToPageSeq++;
                }
            }
            return;
        }

        const clamped = Math.min(val, MAX_CONV_VAL);
        convLastSourceCur = sourceCur;
        convLastSourceVal = clamped;

        if (convInputs[sourceCur]) {
            const fmtSelf = fmtConvInput(clamped);
            convInputs[sourceCur].title = fmtSelf ? fmtSelf + ' ' + CUR_SYMBOL[sourceCur] : '';
        }

        CURRENCIES.forEach(cur => {
            if (cur === sourceCur || !convInputs[cur]) return;
            const converted = convertInConverter(clamped, sourceCur, cur);
            setConvInputFormatted(cur, converted);
        });

        syncConvClearBtn();
        if (pushToPage) {
            pushConvertedAmountToPlayerok(sourceCur, clamped);
        }
    }

    CURRENCIES.forEach(cur => {
        const field = document.createElement('label');
        field.className = 'pke-field';
        field.title = CUR_FULL[cur];

        const inp = document.createElement('input');
        inp.type = 'text';
        inp.inputMode = 'decimal';
        inp.className = 'pke-field-inp';
        inp.placeholder = '0';
        inp.autocomplete = 'off';

        let justFocused = false;
        inp.addEventListener('focus', () => {
            justFocused = true;
            if (inp.value) inp.select();
        });
        inp.addEventListener('mouseup', ev => {
            if (justFocused) {
                ev.preventDefault();
                justFocused = false;
            }
        });
        inp.addEventListener('input', () => {
            justFocused = false;
            convLastOrigin = 'manual';
            recalcConverter(cur, inp.value, true);
        });
        inp.addEventListener('blur', () => {
            justFocused = false;
            if (convLastSourceCur === cur && isFinite(convLastSourceVal)) {
                setConvInputFormatted(cur, convLastSourceVal);
            }
        });

        const curBadge = document.createElement('span');
        curBadge.className = 'pke-field-cur';
        curBadge.append(createFlag(FLAG_BY_CUR[cur]), document.createTextNode(cur));

        field.append(inp, curBadge);
        convGrid.append(field);

        convFields[cur] = field;
        convInputs[cur] = inp;
    });

    const convSideActions = document.createElement('div');
    convSideActions.className = 'pke-side-actions';

    const btnRatesDrawer = document.createElement('button');
    btnRatesDrawer.type = 'button';
    btnRatesDrawer.className = 'pke-side-btn';
    btnRatesDrawer.title = 'Настроить или обновить курсы валют';
    btnRatesDrawer.append(createSvg(ICONS.sliders), document.createTextNode('Курсы валют'));
    preventFocusOnClick(btnRatesDrawer);
    btnRatesDrawer.addEventListener('click', () => {
        isRatesDrawerOpen = !isRatesDrawerOpen;
        drawerRates.classList.toggle('open', isRatesDrawerOpen);
        btnRatesDrawer.classList.toggle('active', isRatesDrawerOpen);
        if (isRatesDrawerOpen) renderRatesDrawerUI();
    });

    const btnClearConv = document.createElement('button');
    btnClearConv.type = 'button';
    btnClearConv.className = 'pke-side-btn';
    btnClearConv.title = 'Очистить поля конвертера и сумму';
    btnClearConv.append(createSvg(ICONS.clear), document.createTextNode('Очистить'));
    preventFocusOnClick(btnClearConv);
    btnClearConv.addEventListener('click', () => clearConverterValues(true, true));

    convSideActions.append(btnRatesDrawer, btnClearConv);
    convGrid.append(convSideActions);

    /* --- ПАНЕЛЬ КУРСОВ ВАЛЮТ (В ЕДИНОМ СТИЛЕ С КОНВЕРТЕРОМ) --- */
    const drawerRates = document.createElement('div');
    drawerRates.className = 'pke-drawer';

    const drawerHead = document.createElement('div');
    drawerHead.className = 'pke-drawer-head';

    const drawerMeta = document.createElement('div');
    drawerMeta.className = 'pke-drawer-meta';

    const ratesStatusEl = document.createElement('span');
    ratesStatusEl.className = 'pke-rate-status auto';
    const ratesStatusDot = document.createElement('span');
    ratesStatusDot.className = 'pke-status-dot';
    const ratesStatusText = document.createTextNode('');
    ratesStatusEl.append(ratesStatusDot, ratesStatusText);

    const ratesHintEl = document.createElement('span');
    ratesHintEl.className = 'pke-hint';

    drawerMeta.append(ratesStatusEl, ratesHintEl);

    const btnResetRates = document.createElement('button');
    btnResetRates.type = 'button';
    btnResetRates.className = 'pke-reset-btn';
    btnResetRates.title = 'Сбросить ручные значения и загрузить актуальный авто-курс';
    btnResetRates.append(createSvg(ICONS.undo), document.createTextNode('Сбросить на авто'));
    preventFocusOnClick(btnResetRates);
    btnResetRates.addEventListener('click', () => {
        saveManualRates({ RUB: 0, KZT: 0, USD: 0 });
        rateRub.inp.value = '';
        rateKzt.inp.value = '';
        rateUsd.inp.value = '';
        rates = computeEffectiveRates();
        renderConverterUI(convLastOrigin === 'manual');
        if (isFetchingRates) showToast('Ручной курс сброшен');
        else fetchRates(true, false);
    });

    drawerHead.append(drawerMeta, btnResetRates);

    const ratesGrid = document.createElement('div');
    ratesGrid.className = 'pke-rates-grid';

    const mkRateCard = (curCode, pairLabel, tooltip) => {
        const card = document.createElement('label');
        card.className = 'pke-rate-card';
        card.title = tooltip;

        const col = document.createElement('span');
        col.className = 'pke-rate-col';

        const lbl = document.createElement('span');
        lbl.className = 'pke-rate-lbl';
        lbl.textContent = pairLabel;

        const inp = document.createElement('input');
        inp.type = 'text';
        inp.inputMode = 'decimal';
        inp.className = 'pke-rate-inp';
        inp.placeholder = 'Авто';
        inp.autocomplete = 'off';

        let justFocused = false;
        inp.addEventListener('focus', () => {
            justFocused = true;
            if (inp.value) inp.select();
        });
        inp.addEventListener('mouseup', ev => {
            if (justFocused) {
                ev.preventDefault();
                justFocused = false;
            }
        });
        inp.addEventListener('blur', () => { justFocused = false; });

        col.append(lbl, inp);

        const curBadge = document.createElement('span');
        curBadge.className = 'pke-field-cur';
        curBadge.append(createFlag(FLAG_BY_CUR[curCode]), document.createTextNode(curCode));

        card.append(col, curBadge);
        return { box: card, inp };
    };

    const rateRub = mkRateCard('RUB', '1 ₴ → ₽', 'Сколько рублей за 1 гривну (пусто — авто-курс)');
    const rateKzt = mkRateCard('KZT', '1 ₴ → ₸', 'Сколько тенге за 1 гривну (пусто — авто-курс)');
    const rateUsd = mkRateCard('USD', '1 $ → ₴', 'Сколько гривен за 1 доллар (пусто — авто-курс)');

    function isRatesInputDirty() {
        const manual = getManualRates();
        const savedRub = manual.RUB > 0 ? fmtRateInput(manual.RUB) : '';
        const savedKzt = manual.KZT > 0 ? fmtRateInput(manual.KZT) : '';
        const savedUsd = manual.USD > 0 ? fmtRateInput(1 / manual.USD) : '';
        return (
            rateRub.inp.value.trim() !== savedRub ||
            rateKzt.inp.value.trim() !== savedKzt ||
            rateUsd.inp.value.trim() !== savedUsd
        );
    }

    function syncRatesSaveBtnState() {
        const dirty = isRatesInputDirty();
        btnSaveRates.classList.toggle('primary', dirty);
        btnSaveRates.classList.toggle('accent', !dirty);
    }

    const commitManualRates = () => {
        const rubRaw = rateRub.inp.value.trim();
        const kztRaw = rateKzt.inp.value.trim();
        const usdRaw = rateUsd.inp.value.trim();

        const vRub = rubRaw === '' || rubRaw === '0' ? 0 : parseDecimalInput(rubRaw);
        const vKzt = kztRaw === '' || kztRaw === '0' ? 0 : parseDecimalInput(kztRaw);
        const vUsdUah = usdRaw === '' || usdRaw === '0' ? 0 : parseDecimalInput(usdRaw);
        const usdRate = vUsdUah > 0 ? (1 / vUsdUah) : 0;

        if (
            (vRub !== 0 && !isValidRate(vRub)) ||
            (vKzt !== 0 && !isValidRate(vKzt)) ||
            (vUsdUah !== 0 && (!isValidRate(vUsdUah) || !isValidRate(usdRate)))
        ) {
            showToast('Некорректное значение курса');
            return;
        }
        saveManualRates({
            RUB: vRub,
            KZT: vKzt,
            USD: usdRate
        });
        rateRub.inp.value = vRub > 0 ? fmtRateInput(vRub) : '';
        rateKzt.inp.value = vKzt > 0 ? fmtRateInput(vKzt) : '';
        rateUsd.inp.value = vUsdUah > 0 ? fmtRateInput(vUsdUah) : '';

        rates = computeEffectiveRates();
        renderConverterUI(convLastOrigin === 'manual');
        showToast(vRub || vKzt || vUsdUah ? 'Ручной курс сохранён' : 'Включён авто-курс');
    };

    [rateRub.inp, rateKzt.inp, rateUsd.inp].forEach(inp => {
        inp.addEventListener('input', syncRatesSaveBtnState);
        inp.addEventListener('keydown', ev => {
            if (ev.key === 'Enter') commitManualRates();
            if (ev.key === 'Escape') {
                isRatesDrawerOpen = false;
                drawerRates.classList.remove('open');
                btnRatesDrawer.classList.remove('active');
                inp.blur();
            }
        });
    });

    const ratesSideActions = document.createElement('div');
    ratesSideActions.className = 'pke-side-actions';

    const btnSaveRates = document.createElement('button');
    btnSaveRates.type = 'button';
    btnSaveRates.className = 'pke-side-btn accent';
    btnSaveRates.title = 'Применить указанные курсы (Enter)';
    btnSaveRates.append(createSvg(ICONS.check), document.createTextNode('Сохранить'));
    preventFocusOnClick(btnSaveRates);
    btnSaveRates.addEventListener('click', commitManualRates);

    const btnRefreshRates = document.createElement('button');
    btnRefreshRates.type = 'button';
    btnRefreshRates.className = 'pke-side-btn';
    btnRefreshRates.title = 'Загрузить свежие курсы из сети';
    btnRefreshRates.append(createSvg(ICONS.refresh), document.createTextNode('Обновить из сети'));
    preventFocusOnClick(btnRefreshRates);
    btnRefreshRates.addEventListener('click', () => {
        const manual = getManualRates();
        if (isCompleteRates(manual)) {
            showToast('Сначала сбросьте ручной курс');
            return;
        }
        fetchRates(true, false);
    });

    ratesSideActions.append(btnSaveRates, btnRefreshRates);
    ratesGrid.append(rateRub.box, rateKzt.box, rateUsd.box, ratesSideActions);
    drawerRates.append(drawerHead, ratesGrid);

    secConv.append(convHead, convGrid, drawerRates);
    barEl.append(secPromos, secConv);

    /* ================= РЕНДЕР UI ================= */
    function syncConvClearBtn() {
        const hasAny = CURRENCIES.some(c => convInputs[c] && convInputs[c].value.trim() !== '');
        btnClearConv.disabled = !hasAny;
    }

    function renderRatesDrawerUI() {
        const manual = getManualRates();
        const cache = cachedRates(true);
        const autoRub = cache.RUB || DEFAULT_RATES.RUB;
        const autoKzt = cache.KZT || DEFAULT_RATES.KZT;
        const autoUsdUah = 1 / (cache.USD || DEFAULT_RATES.USD);

        if (document.activeElement !== rateRub.inp) {
            rateRub.inp.value = manual.RUB > 0 ? fmtRateInput(manual.RUB) : '';
            rateRub.inp.placeholder = autoRub.toFixed(2);
        }
        if (document.activeElement !== rateKzt.inp) {
            rateKzt.inp.value = manual.KZT > 0 ? fmtRateInput(manual.KZT) : '';
            rateKzt.inp.placeholder = autoKzt.toFixed(2);
        }
        if (document.activeElement !== rateUsd.inp) {
            rateUsd.inp.value = manual.USD > 0 ? fmtRateInput(1 / manual.USD) : '';
            rateUsd.inp.placeholder = autoUsdUah.toFixed(2);
        }

        rateRub.box.classList.toggle('is-manual', manual.RUB > 0);
        rateKzt.box.classList.toggle('is-manual', manual.KZT > 0);
        rateUsd.box.classList.toggle('is-manual', manual.USD > 0);

        const hasManual = manual.RUB > 0 || manual.KZT > 0 || manual.USD > 0;
        btnRefreshRates.classList.toggle('spin', isFetchingRates);
        btnRefreshRates.disabled = isFetchingRates;
        btnResetRates.style.display = hasManual ? '' : 'none';
        syncRatesSaveBtnState();

        if (isFetchingRates) {
            ratesStatusEl.className = 'pke-rate-status fetching';
            ratesStatusText.nodeValue = 'Обновление курсов...';
            ratesHintEl.textContent = '';
        } else if (hasManual) {
            ratesStatusEl.className = 'pke-rate-status manual';
            ratesStatusText.nodeValue = 'Ручной курс';
            ratesHintEl.textContent = 'Пустое поле возвращает авто-курс';
        } else {
            const c = getRateCacheObj();
            const dt = c && typeof c.t === 'number' && isFinite(c.t) ? formatShortDate(c.t) : 'по умолчанию';
            ratesStatusEl.className = 'pke-rate-status auto';
            ratesStatusText.nodeValue = 'Авто-курс · ' + dt;
            ratesHintEl.textContent = 'Обновление раз в 24 ч · пустое поле — авто';
        }
    }

    function renderConverterUI(pushIfManual = false) {
        highlightLinkedCurrencyInConverter();

        if (convLastSourceCur && isFinite(convLastSourceVal)) {
            CURRENCIES.forEach(cur => {
                if (!convInputs[cur] || document.activeElement === convInputs[cur]) return;
                const val = cur === convLastSourceCur
                    ? convLastSourceVal
                    : convertInConverter(convLastSourceVal, convLastSourceCur, cur);
                setConvInputFormatted(cur, val);
            });
            if (pushIfManual) {
                pushConvertedAmountToPlayerok(convLastSourceCur, convLastSourceVal);
            }
        }

        syncConvClearBtn();
        renderRatesDrawerUI();
    }

    function applyPromoClick(item, el, icoWrap) {
        const seq = ++promoFillSeq;

        copyText(item.code, ok => {
            if (ok) {
                el.classList.add('copied');
                if (icoWrap) icoWrap.replaceChildren(createSvg(ICONS.check));
                clearTimeout(el._copyTimer);
                el._copyTimer = setTimeout(() => {
                    el.classList.remove('copied');
                    if (icoWrap) icoWrap.replaceChildren(createSvg(ICONS.copy));
                }, 1300);
            }
        });

        const existingInp = findPromoInput();
        if (existingInp && fillReactInput(existingInp, item.code, true)) {
            showToast('Промокод ' + item.code + ' вставлен и скопирован');
            return;
        }

        const trigger = findPromoTriggerOnCard();
        if (trigger) {
            try { trigger.click(); } catch (e) {}
            const tryFillLater = attempt => {
                if (seq !== promoFillSeq) return;
                const inp = findPromoInput();
                if (inp && fillReactInput(inp, item.code, true)) {
                    showToast('Промокод ' + item.code + ' вставлен и скопирован');
                } else if (attempt < 5) {
                    setTimeout(() => tryFillLater(attempt + 1), 120);
                } else {
                    showToast('Скопировано: ' + item.code);
                }
            };
            setTimeout(() => tryFillLater(0), 100);
        } else {
            showToast('Скопировано: ' + item.code);
        }
    }

    function renderPromosUI() {
        btnRefreshPromos.classList.toggle('spin', isFetchingPromos);
        btnRefreshPromos.disabled = isFetchingPromos;

        const list = [];
        const seen = new Set();
        promoData.items.forEach(item => {
            const c = item.code.trim().toUpperCase();
            if (!seen.has(c)) {
                seen.add(c);
                list.push({
                    code: c,
                    desc: item.desc || 'Промокод Playerok',
                    expires: item.expires || ''
                });
            }
        });

        if (list.length) {
            const visible = showAllPromos ? list : list.slice(0, VISIBLE_PROMOS_INIT);
            promoGridEl.replaceChildren(...visible.map(item => {
                const card = document.createElement('div');
                card.className = 'pke-promo-card';
                card.title = item.code + ' — ' + item.desc + (item.expires ? ' (' + item.expires + ')' : '') + '\nКлик: вставить и скопировать';

                const badge = document.createElement('span');
                badge.className = 'pke-promo-badge';
                const icoWrap = document.createElement('span');
                icoWrap.style.display = 'inline-flex';
                icoWrap.append(createSvg(ICONS.copy));
                badge.append(document.createTextNode(item.code), icoWrap);

                const meta = document.createElement('div');
                meta.className = 'pke-promo-meta';

                if (item.expires) {
                    const expEl = document.createElement('span');
                    expEl.className = 'pke-promo-exp';
                    expEl.append(createSvg(ICONS.clock), document.createTextNode(item.expires));
                    meta.append(expEl);
                }

                const descEl = document.createElement('div');
                descEl.className = 'pke-promo-desc';
                descEl.textContent = item.desc;
                meta.append(descEl);

                card.addEventListener('click', () => applyPromoClick(item, card, icoWrap));
                card.append(badge, meta);
                return card;
            }));

            const hiddenCount = list.length - VISIBLE_PROMOS_INIT;
            if (hiddenCount > 0) {
                promoMoreBtn.style.display = '';
                promoMoreBtn.textContent = showAllPromos ? 'Свернуть' : 'Показать ещё (' + hiddenCount + ')';
            } else {
                promoMoreBtn.style.display = 'none';
            }
        } else {
            promoMoreBtn.style.display = 'none';
            const empty = document.createElement('div');
            empty.className = 'pke-promo-empty';
            empty.textContent = isFetchingPromos ? 'Загрузка актуальных промокодов...' : 'Актуальные промокоды не найдены.';
            promoGridEl.replaceChildren(empty);
        }
    }

    function ensureSteamDataLoaded() {
        if (steamDataLoaded) return;
        steamDataLoaded = true;
        if (pendingRemotePromos) {
            pendingRemotePromos = false;
            promoData = loadCachedPromos();
        }
        if (pendingRemoteRates) {
            pendingRemoteRates = false;
            rates = computeEffectiveRates();
        }
        if (pendingRemoteLogin) {
            pendingRemoteLogin = false;
            loginState = loadLoginState();
        }
        renderPromosUI();
        renderConverterUI(false);
        fetchPromos(false);
        fetchRates(false, true);
        if (!loginState.manual && !loginState.auto) {
            fetchSteamLoginFromSession(true);
        }
    }

    /* ================= ПОИСК КАРТОЧКИ «ПОПОЛНЕНИЕ STEAM» И ОПТИМИЗИРОВАННОЕ МОНТИРОВАНИЕ ================= */
    function isSteamTopUpCardEl(el) {
        if (!el || !el.isConnected || !isVisible(el)) return false;
        const txt = el.textContent || '';
        return /Пополнение\s+Steam|Steam\s+Top[- ]?Up/i.test(txt) && !!el.querySelector('input');
    }

    function findSteamTopUpCard() {
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
            acceptNode(node) {
                const txt = (node.nodeValue || '').trim();
                if (!txt || txt.length > 36) return NodeFilter.FILTER_SKIP;
                if (!/^(?:Пополнение\s+Steam|Steam\s+Top[- ]?Up)$/i.test(txt)) return NodeFilter.FILTER_SKIP;
                const p = node.parentElement;
                if (!p || p.closest('#' + BAR_ID) || !isVisible(p)) return NodeFilter.FILTER_REJECT;
                return NodeFilter.FILTER_ACCEPT;
            }
        });

        while (walker.nextNode()) {
            const titleEl = walker.currentNode.parentElement;
            if (!titleEl) continue;

            let cur = titleEl.parentElement;
            let fallbackCard = null;

            for (let depth = 0; depth < 9 && cur && cur !== document.body && cur.tagName !== 'MAIN'; depth++, cur = cur.parentElement) {
                const rect = cur.getBoundingClientRect();
                if (rect.width < 320 || rect.height < 110) continue;
                if (rect.height > 540) break;
                if (cur.querySelector('header, nav')) break;

                const txt = cur.textContent || '';
                if (/Поиск игр и приложений|Вы смотрели|Всего\s+\d/i.test(txt)) break;

                const hasInput = !!cur.querySelector('input');
                const hasAction = /Оплатить|Ввести промокод|Комиссия|Pay|Promo/i.test(txt) || !!cur.querySelector('button');
                if (!hasInput || !hasAction) continue;

                const cs = getComputedStyle(cur);
                const radius = parseFloat(cs.borderTopLeftRadius) || 0;
                const bg = cs.backgroundColor || '';
                const hasBg = bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)';
                const hasBorder = (parseFloat(cs.borderTopWidth) || 0) > 0 || (parseFloat(cs.borderBottomWidth) || 0) > 0;
                const hasShadow = cs.boxShadow && cs.boxShadow !== 'none';

                fallbackCard = cur;
                if (radius >= 8 && (hasBg || hasBorder || hasShadow)) {
                    return cur;
                }
            }

            if (fallbackCard) return fallbackCard;
        }
        return null;
    }

    function findNextSectionAnchorBelow(card) {
        const cardRect = card.getBoundingClientRect();
        const textRe = /^(Вы смотрели|Пополнение баланса|Аккаунты|Всего\s+\d[\d\s\u00a0]*)$/i;

        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
            acceptNode(node) {
                const txt = (node.nodeValue || '').trim();
                if (!txt || txt.length > 32) return NodeFilter.FILTER_SKIP;
                if (!textRe.test(txt)) return NodeFilter.FILTER_SKIP;
                const p = node.parentElement;
                if (!p || p.closest('#' + BAR_ID) || card.contains(p) || !isVisible(p)) return NodeFilter.FILTER_REJECT;
                const r = p.getBoundingClientRect();
                if (r.top < cardRect.bottom - 120 || r.top > cardRect.bottom + 520) return NodeFilter.FILTER_SKIP;
                return NodeFilter.FILTER_ACCEPT;
            }
        });
        if (walker.nextNode()) {
            return walker.currentNode.parentElement;
        }

        const links = document.querySelectorAll('a[href*="/products/"]');
        let nearest = null;
        let nearestTop = Infinity;
        for (let i = 0; i < links.length; i++) {
            const a = links[i];
            if (a.closest('#' + BAR_ID) || card.contains(a) || !isVisible(a)) continue;
            const r = a.getBoundingClientRect();
            if (r.top >= cardRect.bottom - 100 && r.top < nearestTop) {
                nearestTop = r.top;
                nearest = a;
            }
        }
        return nearest;
    }

    function isHorizontalRowContainer(el) {
        if (!el || el === document.body) return false;
        const cs = getComputedStyle(el);
        return cs.display.indexOf('flex') !== -1 && cs.flexDirection.indexOf('row') === 0 && cs.flexWrap === 'nowrap';
    }

    function hasConstrainedBox(el) {
        if (!el || el === document.body || el.tagName === 'MAIN') return false;
        const cs = getComputedStyle(el);
        if (cs.overflowY === 'hidden' || cs.overflowY === 'clip' || cs.overflow === 'hidden' || cs.overflow === 'clip') {
            return true;
        }
        if (cs.maxHeight && cs.maxHeight !== 'none') return true;
        if (el.style && el.style.height && el.style.height !== 'auto') return true;
        const cls = typeof el.className === 'string' ? el.className : '';
        if (/(?:^|\s)h-(?:full|\[|\d)/.test(cls)) return true;
        return false;
    }

    function resolveMountInsertion(card) {
        const nextAnchor = findNextSectionAnchorBelow(card);
        if (nextAnchor) {
            const cardAncestors = new Set();
            let a = card;
            while (a && a !== document.documentElement) {
                cardAncestors.add(a);
                a = a.parentElement;
            }

            let nextBranch = nextAnchor;
            while (nextBranch && nextBranch.parentElement && !cardAncestors.has(nextBranch.parentElement)) {
                nextBranch = nextBranch.parentElement;
            }

            const lca = nextBranch ? nextBranch.parentElement : null;
            if (lca && lca !== document.documentElement && !isHorizontalRowContainer(lca)) {
                let steamBranch = card;
                while (steamBranch && steamBranch.parentElement !== lca) {
                    steamBranch = steamBranch.parentElement;
                }
                if (steamBranch && steamBranch !== nextBranch) {
                    return { steamBranch, nextBranch, parent: lca };
                }
            }
        }

        let target = card;
        while (target.parentElement && target.parentElement !== document.body && target.parentElement.tagName !== 'MAIN') {
            const p = target.parentElement;
            if (p.querySelector('header, nav')) break;

            const pCs = getComputedStyle(p);
            const pRect = p.getBoundingClientRect();
            const tRect = target.getBoundingClientRect();

            const isRowWithSide = (pRect.width - tRect.width) > 36 &&
                ((pCs.display.indexOf('flex') !== -1 && pCs.flexDirection.indexOf('row') === 0) ||
                    pCs.display.indexOf('grid') !== -1);

            const tCls = typeof target.className === 'string' ? target.className : '';
            const isFullHeightChild = /(?:^|\s)h-full(?:\s|$)/.test(tCls);
            const nonBarChildren = Array.from(p.children).filter(c => c.id !== BAR_ID);
            const isSingleWrapper = nonBarChildren.length === 1;

            if (isRowWithSide || isHorizontalRowContainer(p) || hasConstrainedBox(p) || isFullHeightChild || isSingleWrapper) {
                target = p;
            } else {
                break;
            }
        }

        return { steamBranch: target, nextBranch: null, parent: target.parentElement };
    }

    function syncBarGeometry(force = false) {
        if (!barEl.isConnected || !currentCardEl || !currentCardEl.isConnected) return;
        const hostParent = barEl.parentElement;
        if (!hostParent) return;

        // Фаза 1: чтение геометрии и нейтральных токенов стиля с карточки и поля ввода
        const cardCs = getComputedStyle(currentCardEl);
        const hostCs = getComputedStyle(hostParent);
        const bodyCs = getComputedStyle(document.body);
        const fieldRef = (boundAmountBox && boundAmountBox.isConnected)
            ? boundAmountBox
            : (inlineInsertBtn.isConnected ? inlineInsertBtn.parentElement : null);
        const fieldCs = fieldRef ? getComputedStyle(fieldRef) : null;

        const cardRect = currentCardEl.getBoundingClientRect();
        const hostRect = hostParent.getBoundingClientRect();
        const barRect = barEl.getBoundingClientRect();

        if (cardRect.width < 200 || barRect.height === 0) return;

        const bg = cardCs.backgroundColor;
        const borderCol = cardCs.borderTopColor;
        const borderW = parseFloat(cardCs.borderTopWidth) || 0;
        const radius = parseFloat(cardCs.borderTopLeftRadius) || 0;

        const nextBg = isNeutralColorStr(bg) ? bg : '';
        const nextBorder = (borderW > 0 && isNeutralColorStr(borderCol)) ? borderCol : '';
        const nextRadius = radius >= 12 ? Math.min(22, Math.round(radius)) + 'px' : '';

        const nextFont = cardCs.fontFamily || bodyCs.fontFamily || '';
        const nextTextColor = isNeutralColorStr(cardCs.color) ? cardCs.color : '';

        let nextFieldBg = '';
        let nextFieldBorder = '';
        let nextFieldRadius = '';
        let nextBtnRadius = '';
        if (fieldCs) {
            const fBg = fieldCs.backgroundColor;
            if (isNeutralColorStr(fBg) && fBg !== nextBg) {
                nextFieldBg = fBg;
            }
            const fBw = parseFloat(fieldCs.borderTopWidth) || 0;
            const fBc = fieldCs.borderTopColor;
            if (fBw > 0 && isNeutralColorStr(fBc)) {
                nextFieldBorder = fBc;
            }
            const fRad = parseFloat(fieldCs.borderTopLeftRadius) || 0;
            if (fRad >= 8 && fRad <= 20) {
                const rInt = Math.round(fRad);
                nextFieldRadius = rInt + 'px';
                nextBtnRadius = Math.max(8, Math.min(12, rInt - 2)) + 'px';
            }
        }

        const padLeft = parseFloat(hostCs.paddingLeft) || 0;
        const borderLeft = parseFloat(hostCs.borderLeftWidth) || 0;
        const hostContentLeft = hostRect.left + padLeft + borderLeft;
        const offsetLeft = Math.max(0, Math.round(cardRect.left - hostContentLeft));
        const targetWidth = Math.round(cardRect.width);
        const gridCol = hostCs.display.indexOf('grid') !== -1 ? '1 / -1' : '';

        const curMt = parseFloat(barEl.style.marginTop) || 0;
        const naturalGap = (barRect.top - curMt) - cardRect.bottom;
        const marginTop = (isFinite(naturalGap) && naturalGap > -60 && naturalGap < 180)
            ? Math.max(-56, Math.min(12, Math.round(8 - naturalGap)))
            : 8;

        const rowGap = parseFloat(hostCs.rowGap) || 0;
        const nextMt = currentNextBranch && currentNextBranch.isConnected
            ? (parseFloat(getComputedStyle(currentNextBranch).marginTop) || 0)
            : 0;
        const marginBottom = Math.max(0, Math.round(14 - rowGap - nextMt));

        const themeKey = [
            nextBg, nextBorder, nextRadius, nextFont, nextTextColor,
            nextFieldBg, nextFieldBorder, nextFieldRadius, nextBtnRadius
        ].join('|');
        const geomKey = offsetLeft + '|' + targetWidth + '|' + gridCol + '|' + marginTop + '|' + marginBottom;

        if (!force && themeKey === lastBarThemeKey && geomKey === lastBarGeomKey) return;
        lastBarThemeKey = themeKey;
        lastBarGeomKey = geomKey;

        // Фаза 2: пакетная запись
        barEl.style.backgroundColor = nextBg;
        barEl.style.borderColor = nextBorder;
        barEl.style.borderRadius = nextRadius;

        const setVar = (el, name, val) => {
            if (val) el.style.setProperty(name, val);
            else el.style.removeProperty(name);
        };
        setVar(barEl, '--pke-font', nextFont);
        setVar(barEl, '--pke-text-color', nextTextColor);
        setVar(barEl, '--pke-field-bg', nextFieldBg);
        setVar(barEl, '--pke-field-border', nextFieldBorder);
        setVar(barEl, '--pke-field-radius', nextFieldRadius);
        setVar(barEl, '--pke-btn-radius', nextBtnRadius);
        setVar(toastEl, '--pke-font', nextFont);

        barEl.style.gridColumn = gridCol;
        barEl.style.alignSelf = 'flex-start';
        barEl.style.marginLeft = offsetLeft + 'px';
        barEl.style.width = targetWidth + 'px';
        barEl.style.maxWidth = '100%';
        barEl.style.marginTop = marginTop + 'px';
        barEl.style.marginBottom = marginBottom + 'px';
    }

    function detachSteamWidgets() {
        clearTimeout(pushToPageTimer);
        if (barResizeRaf) {
            cancelAnimationFrame(barResizeRaf);
            barResizeRaf = 0;
        }
        pushToPageSeq++;
        currencyClickSeq++;
        promoFillSeq++;
        cardDomMutated = false;
        hostDomMutated = false;

        if (cardResizeObserver) {
            cardResizeObserver.disconnect();
            cardResizeObserver = null;
        }
        if (cardContentObserver) {
            cardContentObserver.disconnect();
            cardContentObserver = null;
        }
        unbindAmountInputListeners();
        unbindAmountBoxListeners();
        clearFieldStabilizers();
        detachInlineLoginBtn();

        currentCardEl = null;
        currentSteamBranch = null;
        currentNextBranch = null;
        lastSyncedPageAmountKey = '';
        lastBarGeomKey = '';
        lastBarThemeKey = '';
        if (barEl.isConnected) barEl.remove();
    }

    function mountUnderSteamCard(forceGeom = false) {
        if (!isSteamWidgetCandidatePage()) {
            detachSteamWidgets();
            return;
        }

        if (currentCardEl && currentCardEl.isConnected && barEl.isConnected) {
            const wrapsValid = stabilizedWraps.length > 0 && stabilizedWraps.every(el => el.isConnected);
            const needCardCheck =
                cardDomMutated ||
                !inlineInsertBtn.isConnected ||
                !boundAmountInput ||
                !boundAmountInput.isConnected ||
                (styledLoginInput && !styledLoginInput.isConnected) ||
                !wrapsValid;

            if (!needCardCheck && !hostDomMutated && !forceGeom) {
                return;
            }

            if (isSteamTopUpCardEl(currentCardEl)) {
                if (needCardCheck) {
                    cardDomMutated = false;
                    const controls = resolveCardControls();
                    mountInlineLoginButton(controls);
                    stabilizeTopUpFormFields(controls);
                    syncAmountFromPlayerok(false, null, null, controls);
                }
                if (hostDomMutated || needCardCheck || forceGeom) {
                    hostDomMutated = false;
                    syncBarGeometry(forceGeom);
                }
                return;
            }
        }

        const card = findSteamTopUpCard();
        if (!card) {
            detachSteamWidgets();
            return;
        }

        const target = resolveMountInsertion(card);
        if (!target || !target.steamBranch || !target.parent) {
            detachSteamWidgets();
            return;
        }

        ensureSteamDataLoaded();

        const alreadyMountedHere =
            card === currentCardEl &&
            barEl.isConnected &&
            barEl.parentElement === target.parent &&
            (target.nextBranch
                ? barEl.nextElementSibling === target.nextBranch
                : barEl.previousElementSibling === target.steamBranch);

        currentCardEl = card;
        currentSteamBranch = target.steamBranch;
        currentNextBranch = target.nextBranch;
        cardDomMutated = false;
        hostDomMutated = false;

        if (!alreadyMountedHere) {
            lastBarGeomKey = '';
            lastBarThemeKey = '';
            barEl.style.marginTop = '0px';
            if (target.nextBranch && target.nextBranch.parentElement === target.parent) {
                target.nextBranch.before(barEl);
            } else {
                target.steamBranch.after(barEl);
            }

            if (cardResizeObserver) cardResizeObserver.disconnect();
            if (typeof ResizeObserver === 'function') {
                cardResizeObserver = new ResizeObserver(() => {
                    if (barResizeRaf) return;
                    barResizeRaf = requestAnimationFrame(() => {
                        barResizeRaf = 0;
                        if (!isSteamTopUpCardEl(currentCardEl)) {
                            scheduleMount();
                            return;
                        }
                        syncBarGeometry(false);
                    });
                });
                cardResizeObserver.observe(card);
            }

            if (cardContentObserver) cardContentObserver.disconnect();
            cardContentObserver = new MutationObserver(muts => {
                for (let i = 0; i < muts.length; i++) {
                    if (isOnlyOwnMutation(muts[i])) continue;
                    cardDomMutated = true;
                    scheduleMount();
                    return;
                }
            });
            cardContentObserver.observe(card, { childList: true, subtree: true, characterData: true });
        }

        const controls = resolveCardControls();
        mountInlineLoginButton(controls);
        stabilizeTopUpFormFields(controls);
        syncAmountFromPlayerok(false, null, null, controls);
        syncBarGeometry(true);
        requestAnimationFrame(() => syncBarGeometry(false));
    }

    function handleRouteChangeIfNeeded() {
        if (location.pathname !== lastPathname) {
            lastPathname = location.pathname;
            lastSyncedPageAmountKey = '';
            lastBarGeomKey = '';
            lastAuthStyleKey = '';
            cachedAuthRef = null;
            cardDomMutated = true;
            hostDomMutated = true;
            pruneHiddenBannersForRoute();
            bannerScanUntil = Date.now() + BANNER_SCAN_WINDOW_MS;
            cookieScanUntil = Date.now() + COOKIE_SCAN_WINDOW_MS;
            pendingCookieRoots.add(document.body);
        }
    }

    function flushCookieScan() {
        pruneHiddenCookieEls();
        if (hiddenCookieEls.length > 0) {
            pendingCookieRoots.clear();
            return;
        }
        if (pendingCookieRoots.size === 0) return;
        const roots = Array.from(pendingCookieRoots);
        pendingCookieRoots.clear();

        if (roots.indexOf(document.body) !== -1) {
            hideCookieBannersIn(document.body);
            return;
        }
        for (let i = 0; i < roots.length; i++) {
            if (roots[i] && roots[i].isConnected) {
                hideCookieBannersIn(roots[i]);
                if (hiddenCookieEls.length > 0) break;
            }
        }
    }

    function syncPageWidgets(forceStyle = false) {
        handleRouteChangeIfNeeded();
        flushCookieScan();
        mountUnderSteamCard(forceStyle);
        syncTopBanners(forceStyle);
        mountAuthTempMailButton(forceStyle);
    }

    /* ================= НАБЛЮДЕНИЕ ЗА DOM, SPA-ПЕРЕХОДАМИ И СМЕНОЙ ТЕМЫ ================= */
    let mountTimer = 0;
    function scheduleMount() {
        if (mountTimer) return;
        mountTimer = setTimeout(() => {
            mountTimer = 0;
            syncPageWidgets(false);
        }, 120);
    }

    const domObserver = new MutationObserver(muts => {
        const now = Date.now();
        const routeChanged = location.pathname !== lastPathname;
        const onCandidate = isSteamWidgetCandidatePage();
        const onAuth = isAuthPage();
        const hasHiddenBanner = hiddenBannerEls.some(el => el && el.isConnected);
        const lostHiddenBanner = hiddenBannerEls.length > 0 && !hasHiddenBanner;
        if (lostHiddenBanner) {
            bannerScanUntil = now + BANNER_SCAN_WINDOW_MS;
        }
        const needBannerScan = hideBanners && isBannerCandidatePage() && !hasHiddenBanner && now < bannerScanUntil;
        const needCookieScan = !hiddenCookieEls.some(el => el && el.isConnected);
        const inCookieWindow = needCookieScan && now < cookieScanUntil;

        let needSchedule = routeChanged || lostHiddenBanner;
        const barParent = barEl.isConnected ? barEl.parentElement : null;
        const cardMounted = !!(currentCardEl && currentCardEl.isConnected && barEl.isConnected);

        for (let i = 0; i < muts.length; i++) {
            const m = muts[i];
            if (isOnlyOwnMutation(m)) continue;

            if (needCookieScan && m.addedNodes && m.addedNodes.length) {
                const t = m.target;
                const isTopTarget =
                    t === document.body ||
                    (t && (t.id === '__next' || (t.parentElement && t.parentElement.id === '__next')));
                if (isTopTarget || inCookieWindow) {
                    for (let j = 0; j < m.addedNodes.length; j++) {
                        const n = m.addedNodes[j];
                        if (n.nodeType !== 1 || OWN_ROOT_IDS.has(n.id)) continue;
                        if (!isTopTarget && n.childElementCount > 12) continue;
                        if (n.querySelector && n.querySelector('main, header, nav')) continue;
                        if (COOKIE_TEXT_RE.test(n.textContent || '')) {
                            if (pendingCookieRoots.size < 16) pendingCookieRoots.add(n);
                            needSchedule = true;
                        }
                    }
                }
            }

            if (needBannerScan) {
                needSchedule = true;
            }

            if (!onCandidate && !onAuth && !barEl.isConnected && !authMailBtn.isConnected) {
                continue;
            }

            const t = m.target;
            if (cardMounted && !onAuth) {
                if (t && currentCardEl.contains(t)) {
                    if (!cardContentObserver) {
                        cardDomMutated = true;
                        needSchedule = true;
                    }
                    continue;
                }
                if (t && (t === barParent || (currentSteamBranch && currentSteamBranch.contains(t)))) {
                    hostDomMutated = true;
                    needSchedule = true;
                }
            } else {
                needSchedule = true;
            }
        }

        if (needSchedule) scheduleMount();
    });
    domObserver.observe(document.body, { childList: true, subtree: true });

    let themeSyncTimer = 0;
    const themeObserver = new MutationObserver(() => {
        const onAuth = isAuthPage();
        if (!barEl.isConnected && !onAuth) return;

        syncBarGeometry(true);
        if (onAuth) mountAuthTempMailButton(true);
        clearTimeout(themeSyncTimer);
        themeSyncTimer = setTimeout(() => {
            syncBarGeometry(true);
            if (isAuthPage()) mountAuthTempMailButton(true);
        }, 300);
    });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-mui-color-scheme'] });

    let resizeRaf = 0;
    window.addEventListener('resize', () => {
        if (resizeRaf) return;
        resizeRaf = requestAnimationFrame(() => {
            resizeRaf = 0;
            syncBarGeometry(false);
            if (isAuthPage()) mountAuthTempMailButton(false);
        });
    }, { passive: true });

    document.addEventListener('click', () => {
        if (!barEl.isConnected && isSteamWidgetCandidatePage()) {
            scheduleMount();
        }
    }, { passive: true });

    if (document.readyState !== 'complete') {
        window.addEventListener('load', () => {
            if (hideBanners && isBannerCandidatePage() && !hiddenBannerEls.some(el => el && el.isConnected)) {
                syncTopBanners(true);
            }
            if (!hiddenCookieEls.some(el => el && el.isConnected)) {
                hideCookieBannersIn(document.body);
            }
        }, { once: true });
    }

    window.addEventListener('popstate', scheduleMount);
    window.addEventListener('hashchange', scheduleMount);
    if (window.navigation && typeof window.navigation.addEventListener === 'function') {
        try {
            window.navigation.addEventListener('navigatesuccess', scheduleMount);
        } catch (e) {}
    }

    /* ================= СИНХРОНИЗАЦИЯ ВКЛАДОК (ОТЛОЖЕННЫЙ РЕНДЕР ДЛЯ ФОНА) ================= */
    function flushPendingTabSync() {
        if (pendingRemoteBanners) {
            pendingRemoteBanners = false;
            hideBanners = loadHideBanners();
            registerMenuCommands();
            syncTopBanners(true);
        }
        if (pendingRemotePromos) {
            pendingRemotePromos = false;
            promoData = loadCachedPromos();
            if (steamDataLoaded) renderPromosUI();
        }
        if (pendingRemoteRates) {
            pendingRemoteRates = false;
            const next = computeEffectiveRates();
            const changed = !sameRates(rates, next);
            rates = next;
            if (steamDataLoaded) {
                if (changed) renderConverterUI(false);
                else if (isRatesDrawerOpen) renderRatesDrawerUI();
            }
        }
        if (pendingRemoteLogin) {
            pendingRemoteLogin = false;
            loginState = loadLoginState();
            updateInlineLoginBtnTooltip();
        }
    }

    if (typeof GM_addValueChangeListener === 'function') {
        GM_addValueChangeListener(KEY_HIDE_BANNERS, (_k, _o, _n, remote) => {
            if (!remote) return;
            if (document.hidden) {
                pendingRemoteBanners = true;
                return;
            }
            hideBanners = loadHideBanners();
            registerMenuCommands();
            syncTopBanners(true);
        });

        GM_addValueChangeListener(KEY_PROMO_CACHE, (_k, _o, _n, remote) => {
            if (!remote) return;
            if (document.hidden || !steamDataLoaded) {
                pendingRemotePromos = true;
                return;
            }
            promoData = loadCachedPromos();
            renderPromosUI();
        });

        GM_addValueChangeListener(KEY_LOGIN, (_k, _o, _n, remote) => {
            if (!remote) return;
            if (document.hidden) {
                pendingRemoteLogin = true;
                return;
            }
            loginState = loadLoginState();
            updateInlineLoginBtnTooltip();
        });

        const onRatesChange = (_k, _o, _n, remote) => {
            if (!remote) return;
            if (document.hidden || !steamDataLoaded) {
                pendingRemoteRates = true;
                return;
            }
            const next = computeEffectiveRates();
            const changed = !sameRates(rates, next);
            rates = next;
            if (changed) renderConverterUI(false);
            else if (isRatesDrawerOpen) renderRatesDrawerUI();
        };
        GM_addValueChangeListener(KEY_RATES_CACHE, onRatesChange);
        GM_addValueChangeListener(KEY_RATES_MANUAL, onRatesChange);

        document.addEventListener('visibilitychange', () => {
            if (!document.hidden) flushPendingTabSync();
        });
    }

    /* ================= МЕНЮ TAMPERMONKEY ================= */
    function registerMenuCommands() {
        if (typeof GM_registerMenuCommand !== 'function') return;

        const canUnregister = typeof GM_unregisterMenuCommand === 'function';
        if (!canUnregister && menuRegisteredOnce) return;

        if (canUnregister) {
            for (let i = 0; i < menuIds.length; i++) {
                try { GM_unregisterMenuCommand(menuIds[i]); } catch (e) {}
            }
        }
        menuIds = [];
        menuRegisteredOnce = true;

        const bannerLabel = canUnregister
            ? (hideBanners ? '🚫 Баннеры: скрыты (включить)' : '🖼️ Баннеры: показаны (скрыть)')
            : '🖼️ Переключить баннеры (вкл/выкл)';

        const pushCmd = id => {
            if (id !== undefined && id !== null) menuIds.push(id);
        };

        pushCmd(GM_registerMenuCommand(bannerLabel, toggleHideBanners));
        pushCmd(GM_registerMenuCommand('✏️ Задать / изменить логин Steam', promptEditSteamLogin));
        pushCmd(GM_registerMenuCommand('👤 Подтянуть логин из Steam', () => fetchSteamLoginFromSession(false)));
        pushCmd(GM_registerMenuCommand('🔄 Обновить промокоды Playerok', () => fetchPromos(true)));
        pushCmd(GM_registerMenuCommand('💱 Обновить курсы валют', () => fetchRates(true, false)));
        pushCmd(GM_registerMenuCommand('✉️ Изменить URL временной почты', () => {
            const current = getTempMailUrl();
            const next = prompt('URL сервиса временной почты (https://...):', current);
            if (next === null) return;
            const clean = next.trim();
            if (!clean) {
                safeSetValue(KEY_TEMPMAIL_URL, DEFAULT_TEMPMAIL_URL);
                showToast('Восстановлен Temp-Mail по умолчанию');
            } else if (isSafeHttpUrl(clean)) {
                safeSetValue(KEY_TEMPMAIL_URL, clean);
                showToast('Адрес временной почты обновлён');
            } else {
                showToast('Укажите корректный http(s):// адрес');
            }
        }));
    }

    /* ================= СТАРТ ================= */
    registerMenuCommands();
    pendingCookieRoots.add(document.body);
    syncPageWidgets(true);
})();
